// Estate administration after a death or incapacity: the administration record, recorded events,
// the inventory (probate vs. non-probate, date-of-death values), the ledger and accounting, the
// "who gets what" schedule, and the adaptive timeline kept in estate_timeline.
//
// ADAPTIVE: sync() recomputes the whole timeline from the file. It runs after every change made
// through this area (an event recorded, edited or deleted, a path or fact changed, a ledger entry)
// and whenever the timeline is read, so changes to people and assets made elsewhere (a date of death
// typed on the People tab, an asset retitled) show up the next time anyone looks. Status (done, not
// applicable, waived), notes, linked tasks and calendar entries survive recomputation; rows whose
// rule no longer applies are marked stale, never deleted; linked open tasks and calendar entries
// follow a date that moves.
//
// Not legal advice: every rule and date needs attorney review (see timeline/rules.ts).

import type { DB } from "../db.ts";
import { tx } from "../db.ts";
import { EngineError, type Engine } from "../engine.ts";
import { isISODate, type ISODate } from "../dates.ts";
import { Calendar } from "../calendar/calendar.ts";
import { Estate, fullName, nowIso, type Actor } from "./store.ts";
import { ADMIN_PATHS, CLAIM_STATUSES, LEDGER_KINDS, LIFE_EVENTS, TIMELINE_STATUSES } from "./schema.ts";
import { addDays, addMonths, fmt, laterOf } from "./timeline/dates.ts";
import { computeAdministration, computeLiving, earliestClose, triggerLabel, type AdminIn, type EventIn, type Item } from "./timeline/engine.ts";
import { isProbatePath, type Facts } from "./timeline/rules.ts";

export const DISCLAIMER =
  "Calculated by Lawdesk from the facts and events on this file. Not legal advice: the rules need review by a Kansas probate attorney, and every date must be checked against the statute, local rules and any court order before anyone relies on it.";

/** $75,000: the small estate affidavit ceiling, K.S.A. 59-1507b (as amended by L. 2023, ch. 77). */
export const SMALL_ESTATE_CAP_CENTS = 7_500_000;
/** Form 706 filing threshold for 2026 deaths (Form 706 instructions). Other years: not loaded. */
const ESTATE_TAX_THRESHOLD: Record<number, number> = { 2026: 1_500_000_000 };

const ADMIN_EVENT_KINDS = new Set([
  "petition_filed", "order_fixing_hearing", "first_publication", "last_publication", "hearing_held", "letters_issued", "pr_qualified",
  "spousal_notice_sent", "inventory_filed", "creditor_actual_notice", "trusteeship_accepted", "trustee_knows_irrevocable", "trust_contest_notice_sent",
  "guardian_appointed", "conservator_appointed", "emergency_guardian_appointed", "plan_filed", "court_order_on_assets", "final_settlement_petition", "estate_closed", "other",
]);
const INCAPACITY_KINDS = new Set(["incapacity", "capacity_restored", "guardian_appointed", "conservator_appointed", "emergency_guardian_appointed", "plan_filed", "court_order_on_assets"]);
const LIVING_KINDS = new Set(["marriage", "divorce", "birth_or_adoption", "moved_state", "asset_change", "capacity_restored"]);

/** Triggers recorded as kind "other" with details.trigger, for steps that aren't in LIFE_EVENTS. */
export const OTHER_TRIGGERS = [
  "will_filed_59_618a", "will_knowledge", "hearing_notice_mailed", "contestant_notice_sent", "poa_account_received",
  "extension_4768_filed", "form_706_filed", "form_1041_filed", "form_8855_filed", "final_1040_filed", "form_56_filed", "ein_obtained", "ssa_notified",
  "prompt_assessment_request", "discharge_request", "estate_tax_final_determination",
] as const;

const NON_PROBATE_OWNERSHIP = new Set(["pod_tod", "beneficiary_designation", "trust"]);
const j = (s: string | null | undefined, d: any = {}) => {
  try {
    return s ? JSON.parse(s) : d;
  } catch {
    return d;
  }
};
const age = (dob: string | null, on: ISODate) => {
  if (!dob) return null;
  const [y, m, d] = dob.split("-").map(Number);
  const [Y, M, D] = on.split("-").map(Number);
  return Y - y - (M < m || (M === m && D < d) ? 1 : 0);
};

export interface AdminRow {
  id: number;
  household_id: number;
  subject_person_id: number;
  kind: "death" | "incapacity";
  path: string;
  fiduciary_person_id: number | null;
  court_county: string | null;
  case_number: string | null;
  has_will: number | null;
  will_vault_item_id: number | null;
  estate_tax_return_required: number | null;
  matter_id: number | null;
  status: "open" | "closed";
  opened_on: string;
  closed_on: string | null;
  notes: string | null;
}

export class Administration {
  db: DB;
  est: Estate;
  engine: Engine | null;
  constructor(db: DB, engine: Engine | null = null) {
    this.db = db;
    this.est = new Estate(db);
    this.engine = engine;
  }

  private log(hid: number, actor: Actor, kind: string, detail: string) {
    const h = this.est.household(hid);
    if (this.engine) this.engine.log(kind, `${h.name}: ${detail}`, { userId: actor.userId, matterId: h.matterId ?? null });
  }

  // ------------------------------------------------------------------ administrations

  admins(hid: number): AdminRow[] {
    return this.db.prepare("SELECT * FROM estate_administrations WHERE household_id = ? ORDER BY kind = 'incapacity', opened_on, id").all(hid) as any[];
  }

  admin(hid: number, aid: number): AdminRow {
    const a = this.db.prepare("SELECT * FROM estate_administrations WHERE id = ? AND household_id = ?").get(aid, hid) as any;
    if (!a) throw new EngineError("No such administration on this file", 404);
    return a;
  }

  facts(aid: number): Record<string, any> {
    const r = this.db.prepare("SELECT facts FROM estate_admin_facts WHERE administration_id = ?").get(aid) as any;
    return j(r?.facts);
  }

  private setFacts(aid: number, patch: Record<string, any>) {
    const cur = this.facts(aid);
    for (const [k, v] of Object.entries(patch)) {
      if (!/^[a-zA-Z]{1,40}$/.test(k)) throw new EngineError(`Unknown fact ${k}`);
      if (v === null || v === "" || v === undefined) delete cur[k];
      else cur[k] = v;
    }
    if (cur.taxYearEnd && !isISODate(cur.taxYearEnd)) throw new EngineError("Tax year end must be a date");
    this.db
      .prepare("INSERT INTO estate_admin_facts (administration_id, facts, updated_at) VALUES (?, ?, ?) ON CONFLICT (administration_id) DO UPDATE SET facts = excluded.facts, updated_at = excluded.updated_at")
      .run(aid, JSON.stringify(cur), nowIso());
  }

  /** Start an administration for a person: records the death or incapacity if it isn't already. */
  start(hid: number, input: any, actor: Actor, today: ISODate) {
    const kind = input.kind === "incapacity" ? "incapacity" : "death";
    const personId = Number(input.personId);
    const person = this.est.get(hid, "people", personId);
    const date: string | undefined = input.date ?? (kind === "death" ? person.deceasedOn : person.incapacitatedOn) ?? undefined;
    if (!date || !isISODate(date)) throw new EngineError(kind === "death" ? "Give the date of death" : "Give the date of incapacity");
    if (date > today) throw new EngineError("That date is in the future");
    return tx(this.db, () => {
      const existing = this.db.prepare("SELECT id FROM estate_administrations WHERE subject_person_id = ? AND kind = ?").get(personId, kind) as any;
      const hasEvent = this.db.prepare("SELECT id FROM estate_events WHERE household_id = ? AND person_id = ? AND kind = ? AND deleted_at IS NULL").get(hid, personId, kind) as any;
      if (!hasEvent) this.recordEvent(hid, { personId, kind, onDate: date }, actor, today, { sync: false });
      else this.est.update(hid, "people", personId, kind === "death" ? { deceasedOn: date } : { incapacitatedOn: date }, actor);
      const aid = existing?.id ?? this.createAdmin(hid, personId, kind, today);
      const patch: any = {};
      for (const k of ["path", "fiduciaryPersonId", "courtCounty", "caseNumber", "hasWill", "estateTaxReturnRequired", "matterId", "notes"]) if (input[k] !== undefined) patch[k] = input[k];
      if (Object.keys(patch).length) this.updateAdmin(hid, aid, patch, actor, today, { sync: false });
      this.log(hid, actor, "estate_admin_started", `${kind === "death" ? "Estate administration" : "Incapacity plan"} started for ${fullName(person)}`);
      this.sync(hid, today, actor);
      return this.admin(hid, aid);
    });
  }

  private createAdmin(hid: number, personId: number, kind: "death" | "incapacity", today: ISODate): number {
    const b = this.est.bundle(hid);
    const p = b.people.find((x: any) => x.id === personId);
    const fid = b.fiduciaries
      .filter((f: any) => f.forPersonId === personId && f.role === (kind === "death" ? "executor" : "financial_agent"))
      .sort((x: any, y: any) => x.rank - y.rank)
      .find((f: any) => !b.people.find((q: any) => q.id === f.personId)?.deceasedOn);
    const will = b.vault.find((v: any) => v.ownerPersonId === personId && /will/i.test(v.kind));
    const county = p?.address?.county || b.household.county || null;
    const r = this.db
      .prepare("INSERT INTO estate_administrations (household_id, subject_person_id, kind, path, fiduciary_person_id, court_county, has_will, will_vault_item_id, matter_id, status, opened_on) VALUES (?, ?, ?, 'undecided', ?, ?, ?, ?, ?, 'open', ?)")
      .run(hid, personId, kind, fid?.personId ?? null, county, will ? 1 : null, will?.id ?? null, b.household.matterId ?? null, today);
    if (kind === "death" && !["administration", "closed"].includes(b.household.status)) this.db.prepare("UPDATE estate_households SET status = 'administration', updated_at = ? WHERE id = ?").run(nowIso(), hid);
    return Number(r.lastInsertRowid);
  }

  /** A client recorded as dead or incapacitated starts that timeline automatically. */
  ensureAdministrations(hid: number, today: ISODate): number[] {
    const made: number[] = [];
    const people = this.est.list(hid, "people") as any[];
    const events = this.events(hid);
    for (const p of people.filter((x) => x.role === "client" || x.role === "spouse")) {
      for (const kind of ["death", "incapacity"] as const) {
        const date = kind === "death" ? p.deceasedOn ?? events.find((e) => e.personId === p.id && e.kind === "death")?.onDate : p.incapacitatedOn ?? events.find((e) => e.personId === p.id && e.kind === "incapacity")?.onDate;
        if (!date) continue;
        if (kind === "incapacity" && p.deceasedOn) continue;
        if (this.db.prepare("SELECT 1 FROM estate_administrations WHERE subject_person_id = ? AND kind = ?").get(p.id, kind)) continue;
        made.push(this.createAdmin(hid, p.id, kind, today));
      }
    }
    return made;
  }

  updateAdmin(hid: number, aid: number, input: any, actor: Actor, today: ISODate, opts: { sync?: boolean } = {}) {
    const a = this.admin(hid, aid);
    const map: Record<string, string> = { path: "path", fiduciaryPersonId: "fiduciary_person_id", courtCounty: "court_county", caseNumber: "case_number", hasWill: "has_will", estateTaxReturnRequired: "estate_tax_return_required", matterId: "matter_id", status: "status", closedOn: "closed_on", notes: "notes" };
    const sets: string[] = [];
    const vals: any[] = [];
    for (const [k, col] of Object.entries(map)) {
      let v = input[k];
      if (v === undefined) continue;
      if (v === "") v = null;
      if (k === "path" && !(ADMIN_PATHS as readonly string[]).includes(v)) throw new EngineError("Unknown administration path");
      if (k === "status" && !["open", "closed"].includes(v)) throw new EngineError("Status must be open or closed");
      if (k === "fiduciaryPersonId" && v != null) this.est.get(hid, "people", Number(v));
      if ((k === "hasWill" || k === "estateTaxReturnRequired") && v != null) v = v === true || v === 1 || v === "1" || v === "yes" || v === "true" ? 1 : 0;
      if (k === "closedOn" && v != null && !isISODate(v)) throw new EngineError("Closed on must be a date");
      if (k === "matterId" && v != null && !this.db.prepare("SELECT 1 FROM matters WHERE id = ?").get(Number(v))) throw new EngineError("Matter not found", 404);
      if ((k === "courtCounty" || k === "caseNumber") && v != null && String(v).length > 100) throw new EngineError(`${k} is too long`);
      sets.push(`${col} = ?`);
      vals.push(v);
    }
    if (input.status === "closed" && input.closedOn === undefined && !a.closed_on) (sets.push("closed_on = ?"), vals.push(today));
    if (sets.length) this.db.prepare(`UPDATE estate_administrations SET ${sets.join(", ")} WHERE id = ?`).run(...vals, aid);
    if (input.facts && typeof input.facts === "object") this.setFacts(aid, input.facts);
    if (input.path !== undefined && input.path !== a.path) this.log(hid, actor, "estate_admin_path", `Administration path changed from ${a.path} to ${input.path}`);
    if (opts.sync !== false) this.sync(hid, today, actor);
    return this.admin(hid, aid);
  }

  // ------------------------------------------------------------------ events

  events(hid: number): any[] {
    return (this.db.prepare("SELECT e.*, u.name AS recorded_by_name FROM estate_events e LEFT JOIN users u ON u.id = e.recorded_by WHERE e.household_id = ? AND e.deleted_at IS NULL ORDER BY e.on_date, e.id").all(hid) as any[]).map((e) => ({
      id: e.id,
      personId: e.person_id,
      kind: e.kind,
      onDate: e.on_date,
      details: j(e.details),
      recordedBy: e.recorded_by_name,
      createdAt: e.created_at,
    }));
  }

  private checkEvent(hid: number, input: any, partial = false) {
    const out: any = {};
    if (!partial || input.kind !== undefined) {
      if (!(LIFE_EVENTS as readonly string[]).includes(input.kind)) throw new EngineError("Unknown kind of event");
      out.kind = input.kind;
    }
    if (!partial || input.onDate !== undefined) {
      if (!isISODate(input.onDate)) throw new EngineError("Give the date it happened (yyyy-mm-dd)");
      out.onDate = input.onDate;
    }
    if (input.personId !== undefined) {
      if (input.personId != null && input.personId !== "") this.est.get(hid, "people", Number(input.personId));
      out.personId = input.personId == null || input.personId === "" ? null : Number(input.personId);
    }
    if (input.details !== undefined) {
      const d = input.details ?? {};
      if (typeof d !== "object" || Array.isArray(d)) throw new EngineError("Details must be an object");
      if (d.trigger !== undefined && !(OTHER_TRIGGERS as readonly string[]).includes(d.trigger)) throw new EngineError("Unknown step");
      const s = JSON.stringify(d);
      if (s.length > 5000) throw new EngineError("Details too long");
      out.details = s;
    }
    return out;
  }

  recordEvent(hid: number, input: any, actor: Actor, today: ISODate, opts: { sync?: boolean } = {}) {
    this.est.household(hid);
    const e = this.checkEvent(hid, input);
    if (e.onDate > today) throw new EngineError("That date is in the future. Use \"What if\" on the Timeline to try a future date.");
    if (e.kind === "other" && !j(e.details).trigger) throw new EngineError("Say which step this was");
    if ((e.kind === "death" || e.kind === "incapacity") && !e.personId) throw new EngineError("Say who this happened to");
    const r = this.db
      .prepare("INSERT INTO estate_events (household_id, person_id, kind, on_date, details, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(hid, e.personId ?? null, e.kind, e.onDate, e.details ?? "{}", actor.userId ?? null, nowIso());
    const id = Number(r.lastInsertRowid);
    if (e.kind === "death") this.est.update(hid, "people", e.personId, { deceasedOn: e.onDate }, actor);
    if (e.kind === "incapacity") this.est.update(hid, "people", e.personId, { incapacitatedOn: e.onDate }, actor);
    if (e.kind === "capacity_restored" && e.personId) this.est.update(hid, "people", e.personId, { incapacitatedOn: null }, actor);
    if (e.kind === "estate_closed") {
      const a = this.adminForEvent(hid, { personId: e.personId, kind: e.kind, details: j(e.details) });
      if (a) this.db.prepare("UPDATE estate_administrations SET status = 'closed', closed_on = ? WHERE id = ?").run(e.onDate, a.id);
    }
    this.log(hid, actor, "estate_event", `Recorded ${this.eventLabel(e.kind, j(e.details))} on ${e.onDate}`);
    if (opts.sync !== false) this.sync(hid, today, actor);
    return this.events(hid).find((x) => x.id === id);
  }

  updateEvent(hid: number, id: number, input: any, actor: Actor, today: ISODate) {
    const cur = this.events(hid).find((x) => x.id === id);
    if (!cur) throw new EngineError("Event not found", 404);
    const e = this.checkEvent(hid, input, true);
    const sets: string[] = [];
    const vals: any[] = [];
    if (e.kind) (sets.push("kind = ?"), vals.push(e.kind));
    if (e.onDate) (sets.push("on_date = ?"), vals.push(e.onDate));
    if ("personId" in e) (sets.push("person_id = ?"), vals.push(e.personId));
    if (e.details) (sets.push("details = ?"), vals.push(e.details));
    if (sets.length) this.db.prepare(`UPDATE estate_events SET ${sets.join(", ")} WHERE id = ?`).run(...vals, id);
    const kind = e.kind ?? cur.kind;
    const pid = "personId" in e ? e.personId : cur.personId;
    if (e.onDate && pid && kind === "death") this.est.update(hid, "people", pid, { deceasedOn: e.onDate }, actor);
    if (e.onDate && pid && kind === "incapacity") this.est.update(hid, "people", pid, { incapacitatedOn: e.onDate }, actor);
    this.log(hid, actor, "estate_event", `Changed ${this.eventLabel(kind, cur.details)} to ${e.onDate ?? cur.onDate}`);
    this.sync(hid, today, actor);
    return this.events(hid).find((x) => x.id === id);
  }

  deleteEvent(hid: number, id: number, actor: Actor, today: ISODate) {
    const cur = this.events(hid).find((x) => x.id === id);
    if (!cur) throw new EngineError("Event not found", 404);
    this.db.prepare("UPDATE estate_events SET deleted_at = ? WHERE id = ?").run(nowIso(), id);
    if (cur.personId && (cur.kind === "death" || cur.kind === "incapacity")) {
      const p = this.est.get(hid, "people", cur.personId);
      const field = cur.kind === "death" ? "deceasedOn" : "incapacitatedOn";
      const still = this.events(hid).find((x) => x.personId === cur.personId && x.kind === cur.kind);
      if (p[field] === cur.onDate) this.est.update(hid, "people", cur.personId, { [field]: still?.onDate ?? null }, actor);
    }
    this.log(hid, actor, "estate_event", `Deleted ${this.eventLabel(cur.kind, cur.details)} of ${cur.onDate}`);
    this.sync(hid, today, actor);
    return { ok: true };
  }

  eventLabel(kind: string, details: any = {}): string {
    if (kind === "other" && details?.trigger) return triggerLabel(details.trigger).toLowerCase();
    if (kind === "spousal_notice_sent") return "elective-share notice to spouse";
    return kind.replace(/_/g, " ");
  }

  /** Which administration an event belongs to. */
  private adminForEvent(hid: number, e: { personId: number | null; kind: string; details: any }, admins = this.admins(hid)): AdminRow | null {
    if (e.details?.administrationId) return admins.find((a) => a.id === Number(e.details.administrationId)) ?? null;
    if (LIVING_KINDS.has(e.kind) && e.kind !== "capacity_restored") return null;
    const mine = admins.filter((a) => e.personId == null || a.subject_person_id === e.personId);
    const death = mine.find((a) => a.kind === "death");
    const inc = mine.find((a) => a.kind === "incapacity");
    if (e.kind === "death") return death ?? null;
    if (INCAPACITY_KINDS.has(e.kind)) return inc ?? death ?? null;
    return death ?? inc ?? null;
  }

  // ------------------------------------------------------------------ facts, inventory, path suggestion

  /** How an asset of the subject passes at death: through probate or outside it, and to whom. */
  classify(asset: any, subjectId: number, people: any[], on: ISODate | null): { probate: boolean; how: string; to: string[]; toPersonId?: number } {
    const name = (id: number | null) => fullName(people.find((p) => p.id === id)) || "someone";
    const desig = (asset.designations || []) as any[];
    const designees = desig.filter((d) => d.kind !== "contingent").map((d) => `${d.personId ? name(d.personId) : d.name || "unnamed"}${d.pct != null ? ` (${d.pct}%)` : ""}`);
    if (asset.ownership === "trust") return { probate: false, how: "Owned by the trust", to: ["Trustee, under the trust"] };
    if (NON_PROBATE_OWNERSHIP.has(asset.ownership) || desig.length) {
      if (!desig.length && !asset.titleNotes) return { probate: true, how: "Beneficiary designation not on file: treated as probate until confirmed", to: [] };
      return { probate: false, how: asset.ownership === "pod_tod" ? "Payable / transfer on death" : "Beneficiary designation", to: designees.length ? designees : [asset.titleNotes] };
    }
    if (asset.ownership === "joint_survivorship") {
      const other = asset.ownerPersonId === subjectId ? asset.jointOwnerPersonId : asset.ownerPersonId;
      const op = people.find((p) => p.id === other);
      if (op && !(op.deceasedOn && on && op.deceasedOn <= on)) return { probate: false, how: "Joint with right of survivorship", to: [fullName(op)], toPersonId: op.id };
      return { probate: true, how: "Joint owner did not survive: probate", to: [] };
    }
    if (asset.ownership === "tenants_in_common") return { probate: true, how: "Tenants in common: the decedent's share goes through probate", to: [] };
    return { probate: true, how: "In the decedent's name alone", to: [] };
  }

  inventory(hid: number, aid: number, bundle = this.est.bundle(hid)) {
    const a = this.admin(hid, aid);
    const subject = bundle.people.find((p: any) => p.id === a.subject_person_id);
    const on = subject?.deceasedOn ?? null;
    const rows = bundle.assets
      .filter((x: any) => x.ownerPersonId === a.subject_person_id || x.jointOwnerPersonId === a.subject_person_id)
      .map((x: any) => {
        const c = this.classify(x, a.subject_person_id, bundle.people, on);
        const value = x.dodValueCents ?? x.valueCents ?? 0;
        return { id: x.id, category: x.category, description: x.description, institution: x.institution, accountLast4: x.accountLast4, ownership: x.ownership, probate: c.probate, how: c.how, passesTo: c.to, passesToPersonId: c.toPersonId ?? null, valueCents: x.valueCents, dodValueCents: x.dodValueCents, dodValueSource: x.dodValueSource, estimated: x.dodValueCents == null, inventoryCents: value, adminStatus: x.adminStatus, county: x.county };
      });
    const probate = rows.filter((r: any) => r.probate);
    const non = rows.filter((r: any) => !r.probate);
    const sum = (xs: any[]) => xs.reduce((s, r) => s + (r.inventoryCents || 0), 0);
    return { assets: rows, probateCents: sum(probate), nonProbateCents: sum(non), probateRealEstate: probate.some((r: any) => r.category === "real_estate"), missingValues: rows.filter((r: any) => r.estimated).length };
  }

  suggestPath(hid: number, aid: number, bundle = this.est.bundle(hid)) {
    const a = this.admin(hid, aid);
    const subject = bundle.people.find((p: any) => p.id === a.subject_person_id);
    const facts = this.facts(aid);
    const money = (c: number) => "$" + Math.round(c / 100).toLocaleString("en-US");
    if (a.kind === "incapacity") {
      const trust = this.trustExists(bundle, a.subject_person_id, facts);
      const agent = bundle.fiduciaries.some((f: any) => f.forPersonId === a.subject_person_id && f.role === "financial_agent");
      const options = [
        { path: "trust_administration", fit: trust ? "good" : "no", why: trust ? "A trust holds assets: the successor trustee can act without a court." : "No trust on file." },
        { path: "undecided", fit: agent ? "good" : "no", why: agent ? "A financial agent is named: the power of attorney may avoid a court case (check whether it is durable or springing)." : "No financial agent named." },
        { path: "guardianship_conservatorship", fit: trust || agent ? "possible" : "good", why: trust || agent ? "Only if the documents don't cover what's needed or someone challenges the agents." : "No agent or trust on file: a guardian and/or conservator may need to be appointed (new act for petitions from Jan 1, 2026)." },
      ];
      const best = options.find((o) => o.fit === "good")!;
      return { suggested: best.path, reasons: [best.why], options, probateCents: null, nonProbateCents: null };
    }
    const inv = this.inventory(hid, aid, bundle);
    const hasWill = a.has_will == null ? null : !!a.has_will;
    const debts = bundle.debts.filter((d: any) => d.ownerPersonId === a.subject_person_id || (!d.ownerPersonId && !d.joint)).reduce((s: number, d: any) => s + (d.balanceCents || 0), 0);
    const insolvent = debts > 0 && debts > inv.probateCents;
    const options: { path: string; fit: "good" | "possible" | "no"; why: string }[] = [];
    options.push(
      inv.probateCents === 0
        ? { path: "non_probate_only", fit: "good", why: "Everything on file passes by title, POD/TOD, beneficiary designation or trust." }
        : { path: "non_probate_only", fit: "no", why: `${money(inv.probateCents)} on file would still pass through probate.` },
    );
    options.push(
      inv.probateCents > 0 && !inv.probateRealEstate && inv.probateCents <= SMALL_ESTATE_CAP_CENTS
        ? { path: "small_estate_affidavit", fit: "good", why: `Probate assets of ${money(inv.probateCents)} are personal property within the $75,000 limit (K.S.A. 59-1507b). No waiting period.` }
        : { path: "small_estate_affidavit", fit: "no", why: inv.probateRealEstate ? "Real estate would pass through probate; the affidavit covers personal property only." : `Probate assets of ${money(inv.probateCents)} are over the $75,000 limit.` },
    );
    options.push(
      insolvent
        ? { path: "supervised", fit: "good", why: `Debts on file (${money(debts)}) are more than the probate assets (${money(inv.probateCents)}): court supervision of claims may be needed.` }
        : { path: "supervised", fit: "possible", why: "If there is a dispute, an insolvency, or the family wants the court to supervise each step." },
    );
    options.push(
      inv.probateCents > SMALL_ESTATE_CAP_CENTS || inv.probateRealEstate
        ? { path: "simplified", fit: "good", why: `${inv.probateRealEstate ? "Real estate" : "Probate assets"} (${money(inv.probateCents)} in probate) ${hasWill ? "with a will" : "without a will"}; no dispute recorded. Simplified administration needs no court supervision between letters and the closing order (K.S.A. 59-3205).` }
        : { path: "simplified", fit: inv.probateCents > 0 ? "possible" : "no", why: inv.probateCents > 0 ? "Available, but a small estate affidavit may be enough." : "Nothing to probate." },
    );
    options.push(
      hasWill === false && inv.probateRealEstate
        ? { path: "determination_of_descent", fit: "possible", why: "No will and real estate in probate: descent can be determined after six months (K.S.A. 59-2250). If no petition is filed within six months, creditors keep only liens (K.S.A. 59-2239(1))." }
        : { path: "determination_of_descent", fit: "no", why: hasWill ? "There is a will: it must be probated within six months to pass property (K.S.A. 59-617)." : "No real estate in probate to clear title to." },
    );
    const order = insolvent ? ["non_probate_only", "small_estate_affidavit", "supervised", "simplified", "determination_of_descent"] : ["non_probate_only", "small_estate_affidavit", "simplified", "supervised", "determination_of_descent"];
    const best = order.map((p) => options.find((o) => o.path === p)!).find((o) => o.fit === "good") ?? options.find((o) => o.fit === "possible")!;
    const reasons = [best.why, `Probate: ${money(inv.probateCents)}. Outside probate: ${money(inv.nonProbateCents)}.`];
    if (inv.missingValues) reasons.push(`${inv.missingValues} asset${inv.missingValues > 1 ? "s have" : " has"} no date-of-death value yet; the estimate uses the last known value.`);
    if (hasWill == null) reasons.push("Whether there is a will isn't recorded.");
    if (subject?.deceasedOn && addMonths(subject.deceasedOn, 6) > (this.engine?.today() ?? subject.deceasedOn)) {
      /* within six months of death: every path is still open */
    }
    return { suggested: best.path, reasons, options, probateCents: inv.probateCents, nonProbateCents: inv.nonProbateCents };
  }

  private trustExists(bundle: any, pid: number, facts: any): boolean {
    if (typeof facts.trustExists === "boolean") return facts.trustExists;
    return (
      bundle.assets.some((x: any) => x.ownership === "trust" && (x.ownerPersonId === pid || x.jointOwnerPersonId === pid)) ||
      bundle.fiduciaries.some((f: any) => f.forPersonId === pid && f.role === "trustee") ||
      bundle.vault.some((v: any) => v.ownerPersonId === pid && /trust/i.test(v.kind))
    );
  }

  /** Everything the engine needs about one administration. */
  adminInput(a: AdminRow, bundle: any, events: any[], today: ISODate, extra: EventIn[] = []): AdminIn {
    const people = bundle.people as any[];
    const subject = people.find((p) => p.id === a.subject_person_id);
    const facts = this.facts(a.id);
    const admins = this.admins(a.household_id);
    const mine = events.filter((e) => this.adminForEvent(a.household_id, e, admins)?.id === a.id);
    const evIn: EventIn[] = mine.map((e) => ({ id: e.id, trigger: this.triggerOf(e, mine), date: e.onDate, label: e.details?.creditor || e.details?.party || e.details?.label || null }));
    const all = [...evIn, ...extra];
    const startDate = a.kind === "death" ? subject?.deceasedOn ?? null : subject?.incapacitatedOn ?? null;
    const at = startDate ?? today;
    const clients = people.filter((p) => (p.role === "client" || p.role === "spouse") && p.id !== a.subject_person_id);
    const spouse = clients.find((p) => !(p.deceasedOn && p.deceasedOn <= at));
    const married = subject?.maritalStatus ? subject.maritalStatus === "married" : !!spouse;
    const survivingSpouse = typeof facts.survivingSpouse === "boolean" ? facts.survivingSpouse : !!spouse && married;
    const trustExists = this.trustExists(bundle, a.subject_person_id, facts);
    const financialAgent = bundle.fiduciaries.some((f: any) => f.forPersonId === a.subject_person_id && f.role === "financial_agent");
    const children = people.filter((p) => p.role === "child");
    const minors = people.filter((p) => ["child", "grandchild", "beneficiary"].includes(p.role) && (age(p.dob, today) ?? 99) < 21);
    const incAdmin = admins.find((x) => x.subject_person_id === a.subject_person_id && x.kind === "incapacity");
    const incEvents = incAdmin ? events.filter((e) => this.adminForEvent(a.household_id, e, admins)?.id === incAdmin.id) : [];
    const petition = a.kind === "incapacity" ? mine.find((e) => e.kind === "petition_filed") : null;
    let estateTax: boolean | null = a.estate_tax_return_required == null ? null : !!a.estate_tax_return_required;
    if (estateTax == null && startDate) {
      const threshold = ESTATE_TAX_THRESHOLD[Number(startDate.slice(0, 4))];
      const gross = bundle.assets.filter((x: any) => x.ownerPersonId === a.subject_person_id || x.jointOwnerPersonId === a.subject_person_id).reduce((s: number, x: any) => s + (x.dodValueCents ?? x.valueCents ?? 0) + (x.category === "life_insurance" ? x.faceAmountCents ?? 0 : 0), 0);
      if (threshold && gross * 2 < threshold) estateTax = false; // well under the threshold even if every value is low by half
    }
    const f: Facts = {
      kind: a.kind,
      path: a.path,
      hasWill: a.has_will == null ? null : !!a.has_will,
      survivingSpouse,
      estateTaxReturn: estateTax,
      trustExists,
      financialAgent,
      wasIncapacitated: !!subject?.incapacitatedOn || !!incAdmin,
      hadGuardianOrConservator: incEvents.some((e) => ["guardian_appointed", "conservator_appointed"].includes(e.kind)),
      newGuardianshipAct: petition ? petition.onDate >= "2026-01-01" : null,
      spouseOrChildren: survivingSpouse || children.length > 0,
      minorBeneficiaries: minors.length > 0,
      estateTaxExtension: all.some((e) => e.trigger === "extension_4768_filed"),
    };
    const own = bundle.assets.filter((x: any) => x.ownerPersonId === a.subject_person_id);
    const retirement = own
      .filter((x: any) => x.category === "retirement")
      .map((x: any) => {
        const d = ((x.designations || []) as any[]).filter((y) => y.kind !== "contingent");
        const persons = d.map((y) => people.find((p) => p.id === y.personId)).filter(Boolean);
        return {
          id: x.id,
          description: x.institution ? `${x.institution} ${x.description}` : x.description,
          beneficiaries: d.map((y) => (y.personId ? fullName(people.find((p) => p.id === y.personId)) : y.name || "unnamed")),
          individualBeneficiary: persons.some((p: any) => !p.organization),
          eligibleBeneficiary: persons.some((p: any) => p.id === spouse?.id || (age(p.dob, at) ?? 99) < 18 || p.specialNeeds),
        };
      });
    const tod = own.filter((x: any) => x.category === "real_estate" && x.ownership === "pod_tod").map((x: any) => ({ id: x.id, description: x.description }));
    const fid = people.find((p) => p.id === a.fiduciary_person_id);
    return {
      id: a.id,
      kind: a.kind,
      path: a.path,
      status: a.status,
      subjectName: fullName(subject),
      startDate,
      fiduciaryName: fid ? fullName(fid) : null,
      facts: f,
      events: all,
      taxYearEnd: facts.taxYearEnd ?? null,
      retirement,
      todRealEstate: tod,
      knownCreditors: bundle.debts.filter((d: any) => d.ownerPersonId === a.subject_person_id || !d.ownerPersonId).map((d: any) => d.creditor),
    };
  }

  private triggerOf(e: any, siblings: any[]): string {
    switch (e.kind) {
      case "death":
        return "date_of_death";
      case "incapacity":
        return "springing_event";
      case "spousal_notice_sent":
        return "spousal_notice_59_2233";
      case "plan_filed": {
        if (e.details?.of === "conservator") return "conservator_plan_filed";
        if (e.details?.of === "guardian") return "guardian_plan_filed";
        const g = siblings.some((x) => x.kind === "guardian_appointed" || x.kind === "emergency_guardian_appointed");
        const c = siblings.some((x) => x.kind === "conservator_appointed");
        return c && !g ? "conservator_plan_filed" : "guardian_plan_filed";
      }
      case "other":
        return e.details?.trigger || "other";
      default:
        return e.kind;
    }
  }

  // ------------------------------------------------------------------ computing and storing the timeline

  /** Compute without saving anything (what sync stores, and what "what if" shows). */
  compute(hid: number, today: ISODate, whatIf: { administrationId: number; events: { kind: string; date: string; label?: string }[] } | null = null) {
    const bundle = this.est.bundle(hid);
    const events = this.events(hid);
    const items: Item[] = [];
    const admins: any[] = [];
    for (const a of this.admins(hid)) {
      let extra: EventIn[] = [];
      if (whatIf && whatIf.administrationId === a.id)
        extra = whatIf.events.map((e, i) => {
          if (!isISODate(e.date)) throw new EngineError("Each what-if step needs a date");
          const trigger = e.kind === "death" ? "date_of_death" : e.kind === "spousal_notice_sent" ? "spousal_notice_59_2233" : e.kind === "plan_filed" ? "guardian_plan_filed" : e.kind;
          return { id: -(i + 1), trigger, date: e.date, label: e.label ?? null, hypothetical: true };
        });
      const input = this.adminInput(a, bundle, events, today, extra);
      if (whatIf && whatIf.administrationId === a.id && extra.some((e) => e.trigger === "date_of_death")) input.startDate = extra.find((e) => e.trigger === "date_of_death")!.date;
      const its = a.status === "closed" ? computeAdministration(input, today).filter((i) => i.kind !== "note") : computeAdministration(input, today);
      items.push(...its);
      admins.push({ row: a, input, close: earliestClose(input, today) });
    }
    const living = this.livingInput(hid, bundle, events);
    items.push(...computeLiving(living, today));
    return { items, admins, bundle };
  }

  private livingInput(hid: number, bundle: any, events: any[]) {
    const h = bundle.household;
    const clients = bundle.people.filter((p: any) => p.role === "client" || p.role === "spouse");
    return {
      householdId: hid,
      reviewFrequency: h.reviewFrequency,
      nextReviewOn: h.nextReviewOn,
      anyClientAlive: clients.some((p: any) => !p.deceasedOn),
      ownerName: h.ownerName ?? null,
      events: events.filter((e) => LIVING_KINDS.has(e.kind)).map((e) => ({ id: e.id, kind: e.kind, date: e.onDate, personName: e.personId ? bundle.people.find((p: any) => p.id === e.personId)?.firstName ?? null : null })),
    };
  }

  /** Recompute and store. Returns the list the Timeline screen shows. */
  sync(hid: number, today: ISODate, actor: Actor = { userId: null }) {
    return tx(this.db, () => {
      this.ensureAdministrations(hid, today);
      const { items } = this.compute(hid, today);
      const now = nowIso();
      const rows = this.db.prepare("SELECT t.*, m.auto_done, m.cal_event_id FROM estate_timeline t LEFT JOIN estate_timeline_meta m ON m.timeline_id = t.id WHERE t.household_id = ?").all(hid) as any[];
      const byKey = new Map(rows.map((r) => [`${r.administration_id ?? 0}:${r.rule_id}:${r.instance}`, r]));
      const seen = new Set<number>();
      const cal = new Calendar(this.db);
      for (const it of items) {
        if (it.projected || it.hypothetical || it.kind === "note") continue;
        const row = byKey.get(it.key);
        const details = JSON.stringify({ what: it.what, responsible: it.responsible, category: it.category, kind: it.kind, caveat: it.caveat, assumption: it.assumption, rolledFrom: it.rolledFrom, courtDayNote: it.courtDayNote, own: it.own, party: it.party });
        let id: number;
        if (!row) {
          id = Number(
            this.db
              .prepare("INSERT INTO estate_timeline (household_id, administration_id, rule_id, instance, title, who, earliest_on, due_on, basis, citation, url, status, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'open', ?)")
              .run(hid, it.administrationId, it.ruleId, it.instance, it.title, it.who, it.earliestOn, it.dueOn, it.basis, it.citation, it.url, now).lastInsertRowid,
          );
          this.db.prepare("INSERT INTO estate_timeline_meta (timeline_id, details) VALUES (?, ?)").run(id, details);
        } else {
          id = row.id;
          const changed = row.title !== it.title || row.earliest_on !== it.earliestOn || row.due_on !== it.dueOn || row.basis !== it.basis || row.stale || row.who !== it.who || row.citation !== it.citation;
          if (changed)
            this.db
              .prepare("UPDATE estate_timeline SET title = ?, who = ?, earliest_on = ?, due_on = ?, basis = ?, citation = ?, url = ?, stale = 0, updated_at = ? WHERE id = ?")
              .run(it.title, it.who, it.earliestOn, it.dueOn, it.basis, it.citation, it.url, now, id);
          this.db.prepare("INSERT INTO estate_timeline_meta (timeline_id, details) VALUES (?, ?) ON CONFLICT (timeline_id) DO UPDATE SET details = excluded.details").run(id, details);
          // A date that moved: move the open task and the calendar entry with it.
          if (row.due_on !== it.dueOn && it.dueOn) {
            if (row.task_id && this.engine) {
              const t = this.db.prepare("SELECT status FROM tasks WHERE id = ?").get(row.task_id) as any;
              if (t && (t.status === "open" || t.status === "waiting")) this.engine.updateTask(row.task_id, { dueDate: it.dueOn }, actor.userId);
            }
            if (row.cal_event_id && this.db.prepare("SELECT 1 FROM cal_events WHERE id = ?").get(row.cal_event_id)) cal.updateEvent(row.cal_event_id, { start: it.dueOn, end: it.dueOn }, actor.userId);
          }
        }
        seen.add(id);
        const status = row?.status ?? "open";
        if (it.autoDone && status === "open") {
          this.db.prepare("UPDATE estate_timeline SET status = 'done', done_on = ?, updated_at = ? WHERE id = ?").run(it.autoDone.on, now, id);
          this.db.prepare("UPDATE estate_timeline_meta SET auto_done = 1, note = ?, status_at = ? WHERE timeline_id = ?").run(`Done: ${it.autoDone.by.toLowerCase()} recorded for ${fmt(it.autoDone.on)}.`, now, id);
        } else if (!it.autoDone && row?.auto_done && status === "done") {
          this.db.prepare("UPDATE estate_timeline SET status = 'open', done_on = NULL, updated_at = ? WHERE id = ?").run(now, id);
          this.db.prepare("UPDATE estate_timeline_meta SET auto_done = 0, note = NULL WHERE timeline_id = ?").run(id);
        }
      }
      for (const r of rows) if (!seen.has(r.id) && !r.stale) this.db.prepare("UPDATE estate_timeline SET stale = 1, updated_at = ? WHERE id = ?").run(now, r.id);
      return this.view(hid, today, items);
    });
  }

  /** Stored rows merged with what was just computed, plus projected items and notes (id null). */
  view(hid: number, today: ISODate, items: Item[]) {
    const rows = this.db
      .prepare(
        `SELECT t.*, m.note, m.auto_done, m.cal_event_id, m.details, m.status_at, u.name AS status_by_name, tk.status AS task_status
           FROM estate_timeline t LEFT JOIN estate_timeline_meta m ON m.timeline_id = t.id
           LEFT JOIN users u ON u.id = m.status_by LEFT JOIN tasks tk ON tk.id = t.task_id
          WHERE t.household_id = ?`,
      )
      .all(hid) as any[];
    const byKey = new Map(items.map((i) => [i.key, i]));
    const out: any[] = rows.map((r) => {
      const it = byKey.get(`${r.administration_id ?? 0}:${r.rule_id}:${r.instance}`);
      const d = j(r.details);
      return {
        ...(it ?? { ...d, verified: true, projected: false, hypothetical: false, autoDone: null }),
        key: `${r.administration_id ?? 0}:${r.rule_id}:${r.instance}`,
        id: r.id,
        administrationId: r.administration_id,
        ruleId: r.rule_id,
        instance: r.instance,
        title: r.title,
        who: r.who,
        earliestOn: r.earliest_on,
        dueOn: r.due_on,
        basis: r.basis,
        citation: r.citation,
        url: r.url,
        status: r.status,
        doneOn: r.done_on,
        note: r.note,
        statusBy: r.status_by_name,
        statusAt: r.status_at,
        autoMarked: !!r.auto_done,
        taskId: r.task_id,
        taskStatus: r.task_status ?? null,
        calEventId: r.cal_event_id,
        stale: !!r.stale,
      };
    });
    for (const it of items) if (it.projected || it.kind === "note") out.push({ ...it, id: null, status: "open", doneOn: null, note: null, taskId: null, calEventId: null, stale: false });
    const sortKey = (x: any) => x.dueOn ?? x.earliestOn ?? "9999";
    out.sort((x, y) => sortKey(x).localeCompare(sortKey(y)) || String(x.title).localeCompare(String(y.title)));
    return out;
  }

  /** GET /timeline: sync, then the list plus each administration's summary. */
  timeline(hid: number, today: ISODate, actor: Actor, opts: { all?: boolean } = {}) {
    const items = this.sync(hid, today, actor);
    const { admins, bundle } = this.compute(hid, today);
    return {
      today,
      disclaimer: DISCLAIMER,
      items: opts.all ? items : items.filter((i: any) => !i.projected && i.kind !== "note"),
      administrations: admins.map(({ row, input, close }) => ({
        ...this.adminOut(row, bundle),
        facts: input.facts,
        close,
        suggestion: row.status === "open" ? this.suggestPath(hid, row.id, bundle) : null,
      })),
    };
  }

  adminOut(a: AdminRow, bundle: any) {
    const subject = bundle.people.find((p: any) => p.id === a.subject_person_id);
    const fid = bundle.people.find((p: any) => p.id === a.fiduciary_person_id);
    return {
      id: a.id,
      kind: a.kind,
      path: a.path,
      subjectPersonId: a.subject_person_id,
      subjectName: fullName(subject),
      date: a.kind === "death" ? subject?.deceasedOn ?? null : subject?.incapacitatedOn ?? null,
      fiduciaryPersonId: a.fiduciary_person_id,
      fiduciaryName: fid ? fullName(fid) : null,
      courtCounty: a.court_county,
      caseNumber: a.case_number,
      hasWill: a.has_will == null ? null : !!a.has_will,
      estateTaxReturnRequired: a.estate_tax_return_required == null ? null : !!a.estate_tax_return_required,
      matterId: a.matter_id,
      status: a.status,
      openedOn: a.opened_on,
      closedOn: a.closed_on,
      notes: a.notes,
      factOverrides: this.facts(a.id),
    };
  }

  /** "What if": the timeline with hypothetical steps added. Nothing is saved. */
  whatIf(hid: number, today: ISODate, input: any) {
    const aid = Number(input?.administrationId);
    const a = this.admin(hid, aid);
    const evs = Array.isArray(input?.events) ? input.events : [];
    if (!evs.length || evs.length > 10) throw new EngineError("Give one to ten what-if steps");
    for (const e of evs) if (!(LIFE_EVENTS as readonly string[]).includes(e.kind) && !(OTHER_TRIGGERS as readonly string[]).includes(e.kind)) throw new EngineError("Unknown step");
    const before = this.compute(hid, today).items.filter((i) => i.administrationId === a.id);
    const after = this.compute(hid, today, { administrationId: aid, events: evs });
    const items = after.items.filter((i) => i.administrationId === a.id);
    const old = new Map(before.map((i) => [i.key, i]));
    const changes = items
      .filter((i) => i.kind !== "note")
      .map((i) => {
        const o = old.get(i.key);
        return { key: i.key, title: i.title, category: i.category, kind: i.kind, before: o ? { dueOn: o.dueOn, earliestOn: o.earliestOn, projected: o.projected } : null, after: { dueOn: i.dueOn, earliestOn: i.earliestOn, projected: i.projected }, basis: i.basis, citation: i.citation };
      })
      .filter((c) => !c.before || c.before.dueOn !== c.after.dueOn || c.before.earliestOn !== c.after.earliestOn || c.before.projected !== c.after.projected)
      .sort((x, y) => (x.after.dueOn ?? x.after.earliestOn ?? "9999").localeCompare(y.after.dueOn ?? y.after.earliestOn ?? "9999"));
    const close = after.admins.find((x: any) => x.row.id === aid)?.close ?? null;
    return { administrationId: aid, events: evs, changes, close, items, saved: false };
  }

  // ------------------------------------------------------------------ status, tasks, calendar

  private row(hid: number, id: number) {
    const r = this.db.prepare("SELECT * FROM estate_timeline WHERE id = ? AND household_id = ?").get(id, hid) as any;
    if (!r) throw new EngineError("Timeline item not found", 404);
    return r;
  }

  setStatus(hid: number, id: number, input: any, actor: Actor, today: ISODate) {
    const r = this.row(hid, id);
    const status = String(input?.status ?? "");
    if (!(TIMELINE_STATUSES as readonly string[]).includes(status)) throw new EngineError("Status must be open, done, not applicable or waived");
    const note = input?.note == null ? null : String(input.note).trim().slice(0, 2000) || null;
    if ((status === "waived" || status === "not_applicable") && !note) throw new EngineError("Say why, in a short note");
    const doneOn = status === "done" ? (isISODate(input?.doneOn) ? input.doneOn : today) : null;
    this.db.prepare("UPDATE estate_timeline SET status = ?, done_on = ?, updated_at = ? WHERE id = ?").run(status, doneOn, nowIso(), id);
    this.db
      .prepare("INSERT INTO estate_timeline_meta (timeline_id, note, status_by, status_at, auto_done) VALUES (?, ?, ?, ?, 0) ON CONFLICT (timeline_id) DO UPDATE SET note = excluded.note, status_by = excluded.status_by, status_at = excluded.status_at, auto_done = 0")
      .run(id, note, actor.userId ?? null, nowIso());
    if (status === "done" && r.task_id && this.engine) {
      const t = this.db.prepare("SELECT status FROM tasks WHERE id = ?").get(r.task_id) as any;
      if (t && t.status !== "done" && t.status !== "skipped") this.engine.completeTask(r.task_id, actor.userId);
    }
    this.log(hid, actor, "estate_timeline_status", `"${r.title}" marked ${status.replace("_", " ")}${note ? `: ${note}` : ""}`);
    return this.sync(hid, today, actor).find((x: any) => x.id === id);
  }

  private matterFor(hid: number, aid: number | null) {
    const h = this.est.household(hid);
    const a = aid ? (this.db.prepare("SELECT matter_id FROM estate_administrations WHERE id = ?").get(aid) as any) : null;
    return { matterId: a?.matter_id ?? h.matterId ?? null, ownerId: h.ownerId ?? null, name: h.name };
  }

  addTask(hid: number, id: number, actor: Actor, today: ISODate) {
    if (!this.engine) throw new EngineError("Tasks aren't available");
    const r = this.row(hid, id);
    if (r.task_id && this.db.prepare("SELECT 1 FROM tasks WHERE id = ?").get(r.task_id)) return { taskId: r.task_id, created: false };
    if (r.stale) throw new EngineError("This item no longer applies");
    const due = r.due_on ?? r.earliest_on;
    const m = this.matterFor(hid, r.administration_id);
    const meta = j((this.db.prepare("SELECT details FROM estate_timeline_meta WHERE timeline_id = ?").get(id) as any)?.details);
    const desc = [meta.what, `When: ${r.due_on ? `due ${fmt(r.due_on)}` : r.earliest_on ? `not before ${fmt(r.earliest_on)}` : "as soon as possible"}. ${r.basis ?? ""}`, meta.caveat, `Rule: ${r.citation}${r.url ? ` (${r.url})` : ""}`, `Client file: ${m.name}. ${DISCLAIMER}`].filter(Boolean).join("\n\n");
    const taskId = this.engine.addTask({ matterId: m.matterId, title: `${r.title} (${m.name})`, description: desc, assigneeId: m.ownerId, dueDate: r.due_on ?? null, priority: ["court", "tax"].includes(meta.category) ? "high" : "normal" }, actor.userId);
    this.db.prepare("UPDATE estate_timeline SET task_id = ?, updated_at = ? WHERE id = ?").run(taskId, nowIso(), id);
    void due;
    void today;
    return { taskId, created: true };
  }

  /** Put every open, dated deadline (not projected, not a note) on the firm calendar. */
  addToCalendar(hid: number, actor: Actor, today: ISODate, ids: number[] | null = null) {
    const items = this.sync(hid, today, actor);
    const cal = new Calendar(this.db);
    const h = this.est.household(hid);
    let added = 0;
    let skipped = 0;
    return tx(this.db, () => {
      for (const it of items) {
        if (it.id == null || it.stale || it.status !== "open" || !it.dueOn || (ids && !ids.includes(it.id))) continue;
        if (it.calEventId && this.db.prepare("SELECT 1 FROM cal_events WHERE id = ?").get(it.calEventId)) {
          skipped++;
          continue;
        }
        const m = this.matterFor(hid, it.administrationId);
        const { event } = cal.createEvent(
          {
            title: `${it.title} (${h.name})`,
            matterId: m.matterId,
            kind: it.category === "court" && it.own ? "court_deadline" : "reminder",
            source: "estate_timeline",
            sourceRef: `estate_timeline:${it.id}`,
            allDay: true,
            start: it.dueOn,
            end: it.dueOn,
            attendees: m.ownerId ? [m.ownerId] : [],
            reminders: [10080, 1440],
            notes: `${it.basis}\nRule: ${it.citation}\n${DISCLAIMER}`,
          },
          actor.userId,
        );
        this.db.prepare("INSERT INTO estate_timeline_meta (timeline_id, cal_event_id) VALUES (?, ?) ON CONFLICT (timeline_id) DO UPDATE SET cal_event_id = excluded.cal_event_id").run(it.id, event.id);
        added++;
      }
      if (added) this.log(hid, actor, "estate_timeline_calendar", `Added ${added} deadline${added === 1 ? "" : "s"} to the calendar`);
      return { added, skipped };
    });
  }

  // ------------------------------------------------------------------ ledger and accounting

  ledger(hid: number, aid: number) {
    this.admin(hid, aid);
    return (this.db.prepare("SELECT l.*, u.name AS created_by_name FROM estate_ledger l LEFT JOIN users u ON u.id = l.created_by WHERE l.administration_id = ? AND l.deleted_at IS NULL ORDER BY l.on_date, l.id").all(aid) as any[]).map((r) => ({
      id: r.id,
      kind: r.kind,
      onDate: r.on_date,
      amountCents: r.amount_cents,
      assetId: r.asset_id,
      party: r.party,
      partyPersonId: r.party_person_id,
      claimStatus: r.claim_status,
      memo: r.memo,
      createdBy: r.created_by_name,
    }));
  }

  private checkLedger(hid: number, input: any, partial: boolean) {
    const out: Record<string, any> = {};
    const has = (k: string) => input[k] !== undefined;
    if (!partial || has("kind")) {
      if (!(LEDGER_KINDS as readonly string[]).includes(input.kind)) throw new EngineError("Kind must be receipt, disbursement, claim, distribution or valuation");
      out.kind = input.kind;
    }
    if (!partial || has("onDate")) {
      if (!isISODate(input.onDate)) throw new EngineError("Give a date (yyyy-mm-dd)");
      out.on_date = input.onDate;
    }
    if (!partial || has("amountCents")) {
      const n = Number(input.amountCents);
      if (!Number.isInteger(n)) throw new EngineError("Amount must be a whole number of cents");
      out.amount_cents = n;
    }
    if (has("assetId")) {
      if (input.assetId != null && input.assetId !== "") this.est.get(hid, "assets", Number(input.assetId));
      out.asset_id = input.assetId == null || input.assetId === "" ? null : Number(input.assetId);
    }
    if (has("partyPersonId")) {
      if (input.partyPersonId != null && input.partyPersonId !== "") this.est.get(hid, "people", Number(input.partyPersonId));
      out.party_person_id = input.partyPersonId == null || input.partyPersonId === "" ? null : Number(input.partyPersonId);
    }
    if (has("party")) out.party = input.party == null ? null : String(input.party).trim().slice(0, 200) || null;
    if (has("memo")) out.memo = input.memo == null ? null : String(input.memo).trim().slice(0, 2000) || null;
    if (has("claimStatus")) {
      if (input.claimStatus != null && input.claimStatus !== "" && !(CLAIM_STATUSES as readonly string[]).includes(input.claimStatus)) throw new EngineError("Unknown claim status");
      out.claim_status = input.claimStatus || null;
    }
    return out;
  }

  addLedger(hid: number, aid: number, input: any, actor: Actor, today: ISODate) {
    this.admin(hid, aid);
    const v = this.checkLedger(hid, input ?? {}, false);
    if (v.kind !== "valuation" && v.amount_cents <= 0) throw new EngineError("Amount must be more than zero");
    if (v.kind === "claim" && !v.claim_status) v.claim_status = "filed";
    if (v.kind !== "claim") v.claim_status = null;
    const cols = Object.keys(v);
    const r = this.db.prepare(`INSERT INTO estate_ledger (administration_id, ${cols.join(", ")}, created_by, created_at) VALUES (?, ${cols.map(() => "?").join(", ")}, ?, ?)`).run(aid, ...cols.map((c) => v[c]), actor.userId ?? null, nowIso());
    this.log(hid, actor, "estate_ledger", `Ledger: ${v.kind} of $${(v.amount_cents / 100).toFixed(2)} on ${v.on_date}`);
    this.sync(hid, today, actor);
    return this.ledger(hid, aid).find((x) => x.id === Number(r.lastInsertRowid));
  }

  updateLedger(hid: number, aid: number, id: number, input: any, actor: Actor) {
    this.admin(hid, aid);
    if (!this.db.prepare("SELECT 1 FROM estate_ledger WHERE id = ? AND administration_id = ? AND deleted_at IS NULL").get(id, aid)) throw new EngineError("Ledger entry not found", 404);
    const v = this.checkLedger(hid, input ?? {}, true);
    const cols = Object.keys(v);
    if (cols.length) this.db.prepare(`UPDATE estate_ledger SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...cols.map((c) => v[c]), id);
    this.log(hid, actor, "estate_ledger", `Ledger entry changed`);
    return this.ledger(hid, aid).find((x) => x.id === id);
  }

  deleteLedger(hid: number, aid: number, id: number, actor: Actor) {
    this.admin(hid, aid);
    const r = this.db.prepare("UPDATE estate_ledger SET deleted_at = ? WHERE id = ? AND administration_id = ? AND deleted_at IS NULL").run(nowIso(), id, aid);
    if (!r.changes) throw new EngineError("Ledger entry not found", 404);
    this.log(hid, actor, "estate_ledger", `Ledger entry deleted`);
    return { ok: true };
  }

  /** Each claim's bar date (from the timeline's rules) and whether it was presented in time. */
  claimsWithBar(hid: number, aid: number, today: ISODate) {
    const a = this.admin(hid, aid);
    const bundle = this.est.bundle(hid);
    const input = this.adminInput(a, bundle, this.events(hid), today);
    const pub = input.events.find((e) => e.trigger === "first_publication");
    const notices = input.events.filter((e) => e.trigger === "creditor_actual_notice");
    const norm = (s: string | null | undefined) => String(s ?? "").toLowerCase().replace(/\(demo\)|[^a-z0-9]/g, "");
    return this.ledger(hid, aid)
      .filter((l) => l.kind === "claim")
      .map((l) => {
        const notice = notices.find((n) => n.label && norm(n.label) && (norm(n.label).includes(norm(l.party)) || norm(l.party).includes(norm(n.label))));
        const four = pub ? addMonths(pub.date, 4) : null;
        const bar = laterOf(four, notice ? addDays(notice.date, 30) : null);
        const basis = !pub ? "No first publication recorded yet" : notice ? `Later of first publication + 4 months (${fmt(four)}) and actual notice ${fmt(notice.date)} + 30 days (${fmt(addDays(notice.date, 30))})` : `First publication ${fmt(pub.date)} + 4 months`;
        return { ...l, barOn: bar, barBasis: basis, timely: bar ? l.onDate <= bar : null, citation: "K.S.A. 59-2239(1)" };
      });
  }

  /** Opening inventory + valuation changes + receipts − disbursements − paid claims − distributions = on hand. */
  static accounting(openingCents: number, ledger: { kind: string; amountCents: number; claimStatus?: string | null }[]) {
    const sum = (f: (l: any) => boolean) => ledger.filter(f).reduce((s, l) => s + l.amountCents, 0);
    const adjustments = sum((l) => l.kind === "valuation");
    const receipts = sum((l) => l.kind === "receipt");
    const disbursements = sum((l) => l.kind === "disbursement");
    const claimsPaid = sum((l) => l.kind === "claim" && l.claimStatus === "paid");
    const distributions = sum((l) => l.kind === "distribution");
    const claimsPending = sum((l) => l.kind === "claim" && (l.claimStatus === "filed" || l.claimStatus === "allowed"));
    const claimsAllowedUnpaid = sum((l) => l.kind === "claim" && l.claimStatus === "allowed");
    const onHand = openingCents + adjustments + receipts - disbursements - claimsPaid - distributions;
    return { openingCents, adjustmentsCents: adjustments, receiptsCents: receipts, disbursementsCents: disbursements, claimsPaidCents: claimsPaid, distributionsCents: distributions, onHandCents: onHand, claimsPendingCents: claimsPending, claimsAllowedUnpaidCents: claimsAllowedUnpaid };
  }

  /** Who gets what: non-probate transfers, gifts under the will, the estimated residue, and what's been distributed. */
  distribution(hid: number, aid: number, today: ISODate) {
    const a = this.admin(hid, aid);
    const bundle = this.est.bundle(hid);
    const inv = this.inventory(hid, aid, bundle);
    const ledger = this.ledger(hid, aid);
    const acct = Administration.accounting(inv.probateCents, ledger);
    const people = bundle.people as any[];
    const name = (id: number | null) => fullName(people.find((p) => p.id === id));
    const nonProbate: any[] = [];
    for (const x of inv.assets.filter((r: any) => !r.probate)) {
      const asset = bundle.assets.find((y: any) => y.id === x.id);
      const prim = ((asset.designations || []) as any[]).filter((d) => d.kind !== "contingent");
      if (prim.length) {
        let left = x.inventoryCents;
        prim.forEach((d, i) => {
          const share = i === prim.length - 1 ? left : Math.floor((x.inventoryCents * (Number(d.pct) || 0)) / 100);
          left -= share;
          nonProbate.push({ assetId: x.id, asset: x.description, how: x.how, personId: d.personId ?? null, name: d.personId ? name(d.personId) : d.name || "Unnamed", pct: d.pct ?? null, cents: share });
        });
      } else nonProbate.push({ assetId: x.id, asset: x.description, how: x.how, personId: x.passesToPersonId ?? null, name: x.passesTo.join(", ") || "See title", pct: null, cents: x.inventoryCents });
    }
    const gifts = bundle.gifts.filter((g: any) => g.forPersonId === a.subject_person_id).sort((x: any, y: any) => x.position - y.position);
    const specific = gifts.filter((g: any) => g.kind === "specific").map((g: any) => {
      const asset = g.assetId ? bundle.assets.find((y: any) => y.id === g.assetId) : null;
      return { giftId: g.id, kind: "specific", personId: g.beneficiaryPersonId, name: name(g.beneficiaryPersonId), description: g.description || asset?.description || "Specific gift", cents: asset ? asset.dodValueCents ?? asset.valueCents ?? 0 : 0, conditions: g.conditions };
    });
    const cash = gifts.filter((g: any) => g.kind === "cash").map((g: any) => ({ giftId: g.id, kind: "cash", personId: g.beneficiaryPersonId, name: name(g.beneficiaryPersonId), description: "Cash gift", cents: g.amountCents ?? 0, conditions: g.conditions }));
    const before = acct.onHandCents + acct.distributionsCents - acct.claimsPendingCents;
    const residueCents = Math.max(0, before - specific.reduce((s: number, g: any) => s + g.cents, 0) - cash.reduce((s: number, g: any) => s + g.cents, 0));
    const res = gifts.filter((g: any) => g.kind === "residuary");
    let left = residueCents;
    const totalPct = res.reduce((s: number, g: any) => s + (Number(g.sharePct) || 0), 0);
    const residuary = res.map((g: any, i: number) => {
      const share = i === res.length - 1 && totalPct === 100 ? left : Math.floor((residueCents * (Number(g.sharePct) || 0)) / 100);
      left -= share;
      return { giftId: g.id, kind: "residuary", personId: g.beneficiaryPersonId, name: name(g.beneficiaryPersonId), description: `${g.sharePct ?? "?"}% of the residue${g.perStirpes ? ", per stirpes" : ""}`, pct: g.sharePct, cents: share, conditions: g.conditions };
    });
    const probateGifts = [...specific, ...cash, ...residuary];
    const distributed = new Map<string, number>();
    for (const l of ledger.filter((l) => l.kind === "distribution")) {
      const k = l.partyPersonId ? `p${l.partyPersonId}` : `n${(l.party || "").toLowerCase()}`;
      distributed.set(k, (distributed.get(k) ?? 0) + l.amountCents);
    }
    const byPerson = new Map<string, any>();
    const bucket = (personId: number | null, nm: string) => {
      const k = personId ? `p${personId}` : `n${nm.toLowerCase()}`;
      if (!byPerson.has(k)) byPerson.set(k, { key: k, personId, name: nm, nonProbateCents: 0, probateCents: 0, distributedCents: distributed.get(k) ?? 0 });
      return byPerson.get(k);
    };
    for (const n of nonProbate) bucket(n.personId, n.name).nonProbateCents += n.cents;
    for (const g of probateGifts) bucket(g.personId, g.name || "Unnamed").probateCents += g.cents;
    for (const [k, v] of distributed) if (!byPerson.has(k)) byPerson.set(k, { key: k, personId: k.startsWith("p") ? Number(k.slice(1)) : null, name: k.startsWith("p") ? name(Number(k.slice(1))) : k.slice(1), nonProbateCents: 0, probateCents: 0, distributedCents: v });
    const people2 = [...byPerson.values()].map((p) => ({ ...p, remainingCents: Math.max(0, p.probateCents - p.distributedCents) }));
    const intestate = !gifts.length;
    return {
      nonProbate,
      probateGifts,
      residueCents,
      residueBasis: "Estimated: on hand plus distributions so far, less pending claims, specific gifts and cash gifts. Before expenses still to come.",
      beneficiaries: people2.sort((x, y) => y.probateCents + y.nonProbateCents - (x.probateCents + x.nonProbateCents)),
      intestate,
      note: intestate ? "No gifts recorded for this person: probate assets pass by intestate succession (not calculated here)." : null,
      today,
    };
  }

  /** Everything the Administration tab shows for one administration. */
  detail(hid: number, aid: number, today: ISODate) {
    const a = this.admin(hid, aid);
    const bundle = this.est.bundle(hid);
    const inv = this.inventory(hid, aid, bundle);
    const ledger = this.ledger(hid, aid);
    const claims = this.claimsWithBar(hid, aid, today);
    const evs = this.events(hid).filter((e) => this.adminForEvent(hid, e)?.id === aid);
    return {
      administration: this.adminOut(a, bundle),
      events: evs.map((e) => ({ ...e, label: this.eventLabel(e.kind, e.details) })),
      inventory: inv,
      ledger: ledger.map((l) => claims.find((c) => c.id === l.id) ?? l),
      accounting: Administration.accounting(inv.probateCents, ledger),
      distribution: a.kind === "death" ? this.distribution(hid, aid, today) : null,
      suggestion: this.suggestPath(hid, aid, bundle),
      close: earliestClose(this.adminInput(a, bundle, this.events(hid), today), today),
      nextSteps: this.nextSteps(a, evs),
      disclaimer: DISCLAIMER,
    };
  }

  /** The quick buttons: the next steps not yet recorded, in order. */
  nextSteps(a: AdminRow, evs: any[]): { kind: string; trigger?: string; label: string }[] {
    const has = (k: string, t?: string) => evs.some((e) => e.kind === k && (!t || e.details?.trigger === t));
    const steps: { kind: string; trigger?: string; label: string }[] = [];
    const add = (kind: string, label: string, trigger?: string) => !has(kind, trigger) && steps.push({ kind, label, ...(trigger ? { trigger } : {}) });
    if (a.kind === "death") {
      if (isProbatePath(a.path) || a.path === "undecided") {
        add("petition_filed", "Petition filed");
        add("order_fixing_hearing", "Order fixing hearing");
        add("first_publication", "First publication");
        add("last_publication", "Last publication");
        add("other", "Hearing notice mailed", "hearing_notice_mailed");
        add("hearing_held", "Hearing held");
        add("letters_issued", "Letters issued");
        add("other", "EIN obtained", "ein_obtained");
        add("other", "Form 56 filed", "form_56_filed");
        add("spousal_notice_sent", "Notice to spouse (59-2233)");
        add("inventory_filed", "Inventory filed");
        steps.push({ kind: "creditor_actual_notice", label: "Creditor notice given" });
        add("final_settlement_petition", "Final settlement petition");
        add("estate_closed", "Estate closed");
      }
      if (a.path === "determination_of_descent") (add("petition_filed", "Descent petition filed"), add("hearing_held", "Hearing held"), add("estate_closed", "Decree entered"));
      if (a.path === "trust_administration" || a.path === "undecided") (add("trusteeship_accepted", "Trusteeship accepted"), add("trust_contest_notice_sent", "Trust contest notice sent"));
      if (["non_probate_only", "small_estate_affidavit", "undecided"].includes(a.path)) add("other", "Will filed under 59-618a", "will_filed_59_618a");
      add("other", "Social Security notified", "ssa_notified");
      add("other", "Final 1040 filed", "final_1040_filed");
    } else {
      if (a.path === "guardianship_conservatorship") {
        add("petition_filed", "Petition filed");
        add("emergency_guardian_appointed", "Emergency guardian appointed");
        add("guardian_appointed", "Guardian appointed");
        add("conservator_appointed", "Conservator appointed");
        steps.push({ kind: "plan_filed", label: "Plan filed" });
        add("inventory_filed", "Conservator's inventory filed");
        steps.push({ kind: "court_order_on_assets", label: "Court order on assets" });
      }
      add("trusteeship_accepted", "Successor trustee accepted");
      steps.push({ kind: "other", trigger: "poa_account_received", label: "Agent's account received" });
      add("capacity_restored", "Capacity restored");
    }
    return steps;
  }
}
