// Two-way sync between a client file and Clio Manage.
//
// Push (our data → Clio): the people as contacts (matched by email, or name and date of birth,
// before anything is created), a matter for the plan and one per administration, each person
// tied to the matter by a relationship ("Spouse", "Child; Executor for Robert"), the firm's mapped
// custom fields, an intake-summary note, the inventory (note or document), and the timeline's
// deadlines as tasks and/or calendar entries. Every record we create is remembered in
// estate_sync_links, so pushing again updates instead of adding copies.
//
// Pull (Clio → our data): contact changes (name, email, phone, address, date of birth) through
// webhooks and an updated_since poll, compared three ways against what both sides agreed on at
// the last sync; tasks completed in Clio complete our timeline item. Importing a client file from
// an existing Clio matter is here too.
//
// Endpoints and fields follow Clio's API v4 documentation as summarised in docs/estate-sync.md.
// This has been tested only against a mocked Clio, never the real service.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DB } from "../../db.ts";
import { EngineError } from "../../engine.ts";
import { Estate, fullName, nowIso, type Actor } from "../store.ts";
import { ClioHttp, SyncHttpError } from "./http.ts";
import {
  CLIO_CONTACT_FIELDS,
  FIELD_LABELS,
  clioContactPayload,
  clioContactVals,
  customFieldValues,
  intakeSummary,
  inventoryHtml,
  isCompany,
  keyFacts,
  localVals,
  normEmail,
  relationshipDescription,
  roleFromDescription,
  threeWay,
  valsToPersonPatch,
  type PersonVals,
} from "./mapping.ts";
import { SyncStore, hashOf, type Link } from "./store.ts";

export const PRACTICE_PLANNING = "Estate Planning";
export const PRACTICE_ADMIN = "Probate/Estate Administration";
export const WEBHOOK_MODELS = ["contact", "matter", "task"] as const;
const WEBHOOK_FIELDS: Record<string, string> = {
  contact: "id,etag,updated_at",
  matter: "id,etag,status,updated_at",
  task: "id,etag,status,completed_at,updated_at",
};
const WEBHOOK_DAYS = 30; // Clio allows at most 31
const RENEW_WITHIN_DAYS = 7;
const DAY = 86_400_000;
const SYSTEM = "clio" as const;
const sysActor: Actor = { userId: null };

export interface PushResult {
  created: number;
  updated: number;
  unchanged: number;
  pulled: number;
  conflicts: number;
  problems: string[];
  matterIds: string[];
}

const isDate = (s: unknown) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s);

export class ClioSync {
  db: DB;
  http: ClioHttp;
  store: SyncStore;
  est: Estate;
  /** https://office.firm.com — where Clio can reach our webhooks. Null = webhooks off, polling only. */
  publicUrl: string | null;
  private running = new Set<number>();
  private cache: { practiceAreas?: Map<string, string>; user?: { id: number; name: string }; calendarId?: string } = {};
  /** Webhook work still running (tests await it). */
  pending: Promise<unknown>[] = [];

  constructor(db: DB, http: ClioHttp, opts: { publicUrl?: string | null; store?: SyncStore } = {}) {
    this.db = db;
    this.http = http;
    this.store = opts.store ?? new SyncStore(db);
    this.est = new Estate(db);
    this.publicUrl = opts.publicUrl && /^https:\/\//.test(opts.publicUrl) ? opts.publicUrl.replace(/\/+$/, "") : null;
  }

  settings() {
    const s = this.store.settings(SYSTEM);
    const c = s.config;
    return {
      ...s,
      deadlinesAs: (c.deadlinesAs ?? "tasks") as "tasks" | "calendar" | "both" | "off",
      conflictPolicy: (c.conflictPolicy ?? "review") as "review" | "newest",
      inventoryAs: (c.inventoryAs ?? "document") as "note" | "document" | "off",
      autoPushAdmin: c.autoPushAdmin !== false,
      customFields: (c.customFields ?? {}) as Record<string, { id: string; name: string; type: string } | null>,
    };
  }

  async idle() {
    while (this.pending.length) await Promise.allSettled(this.pending.splice(0));
  }

  // ================================================================== push

  async pushHousehold(hid: number, opts: { reason?: string } = {}): Promise<PushResult> {
    if (this.running.has(hid)) throw new EngineError("A Clio sync for this client file is already running", 409);
    this.running.add(hid);
    const r: PushResult = { created: 0, updated: 0, unchanged: 0, pulled: 0, conflicts: 0, problems: [], matterIds: [] };
    try {
      if (!this.http.connected()) throw new EngineError("Lawdesk isn't connected to Clio. Connect it in Settings > Clio and WealthCounsel sync.", 400);
      const set = this.settings();
      let bundle = this.est.bundle(hid);
      const people = bundle.people as any[];
      const contactOf = new Map<number, string>();
      // 1. People → contacts.
      for (const p of people) {
        if (!fullName(p).trim()) continue;
        try {
          const id = await this.pushPerson(hid, p, set.conflictPolicy, r);
          if (id) contactOf.set(p.id, id);
        } catch (e: any) {
          r.problems.push(`${fullName(p)}: ${e.message}`);
        }
      }
      bundle = this.est.bundle(hid); // a pull may have changed someone
      const clients = (bundle.people as any[]).filter((p) => p.role === "client" || p.role === "spouse").sort((a, b) => a.position - b.position);
      const admins = this.db.prepare("SELECT * FROM estate_administrations WHERE household_id = ? ORDER BY id").all(hid) as any[];
      const timeline = this.db.prepare("SELECT * FROM estate_timeline WHERE household_id = ? AND stale = 0 AND due_on IS NOT NULL ORDER BY due_on, id").all(hid) as any[];
      const nextDue = (adminId: number | null) => timeline.find((t) => t.status === "open" && (adminId == null || t.administration_id === adminId))?.due_on ?? null;

      // 2. The plan's matter (an administration-only file gets just the administration matter).
      const planLink = this.store.link(SYSTEM, "household", hid, "matter");
      const planNeeded = planLink || bundle.household.status !== "administration" || !admins.length;
      const client1 = clients[0] && contactOf.get(clients[0].id);
      let planMatter: string | null = planLink?.remoteId ?? null;
      if (planNeeded) {
        if (!client1) throw new EngineError("The first client has no name, so there is no Clio client for the matter", 400);
        planMatter = await this.pushMatter(
          "household",
          hid,
          {
            description: `${bundle.household.name}: estate plan`,
            practiceArea: PRACTICE_PLANNING,
            clientId: client1,
            facts: keyFacts(bundle, { nextDeadline: nextDue(null) }),
          },
          r,
        );
        r.matterIds.push(planMatter);
        for (const p of bundle.people as any[]) {
          if (p.id === clients[0].id || !contactOf.get(p.id)) continue;
          await this.pushRelationship(p, `household-${hid}`, planMatter, contactOf.get(p.id)!, relationshipDescription(p, bundle), r).catch((e) => r.problems.push(`${fullName(p)}: ${e.message}`));
        }
        await this.pushNote("note", hid, planMatter, `Intake summary: ${bundle.household.name}`, intakeSummary(bundle), r).catch((e) => r.problems.push(`Intake summary: ${e.message}`));
        if (set.inventoryAs === "note") await this.pushNote("inventory", hid, planMatter, `Inventory: ${bundle.household.name}`, inventoryText(bundle), r).catch((e) => r.problems.push(`Inventory: ${e.message}`));
        else if (set.inventoryAs === "document") await this.pushDocument("inventory", hid, planMatter, `Inventory - ${bundle.household.name}.html`, inventoryHtml(bundle), r).catch((e) => r.problems.push(`Inventory: ${e.message}`));
      }
      // 3. One matter per administration.
      const adminMatter = new Map<number, string>();
      for (const ad of admins) {
        const decedent = (bundle.people as any[]).find((p) => p.id === ad.subject_person_id);
        const pr = ad.fiduciary_person_id ? contactOf.get(ad.fiduciary_person_id) : null;
        const clientId = pr ?? (decedent && contactOf.get(decedent.id));
        if (!clientId) {
          r.problems.push("Administration: neither the fiduciary nor the person it is for could be sent to Clio");
          continue;
        }
        const mid = await this.pushMatter(
          "administration",
          ad.id,
          {
            description: `Estate of ${fullName(decedent)}: ${ad.kind === "death" ? "administration" : "incapacity"}`,
            practiceArea: PRACTICE_ADMIN,
            clientId,
            closed: ad.status === "closed",
            facts: keyFacts(bundle, { administration: ad, nextDeadline: nextDue(ad.id) }),
          },
          r,
        );
        adminMatter.set(ad.id, mid);
        r.matterIds.push(mid);
        for (const p of bundle.people as any[]) {
          const cid = contactOf.get(p.id);
          if (!cid || cid === clientId) continue;
          const extra = p.id === ad.subject_person_id ? ["Decedent"] : p.id === ad.fiduciary_person_id ? ["Personal representative"] : [];
          await this.pushRelationship(p, `administration-${ad.id}`, mid, cid, relationshipDescription(p, bundle, extra), r).catch((e) => r.problems.push(`${fullName(p)}: ${e.message}`));
        }
      }
      // 4. Deadlines → tasks / calendar entries.
      if (set.deadlinesAs !== "off") {
        for (const t of timeline) {
          const matter = (t.administration_id && adminMatter.get(t.administration_id)) || planMatter;
          if (!matter) continue;
          try {
            if (set.deadlinesAs === "tasks" || set.deadlinesAs === "both") await this.pushTask(t, matter, r);
            if (set.deadlinesAs === "calendar" || set.deadlinesAs === "both") await this.pushCalendar(t, matter, r);
          } catch (e: any) {
            r.problems.push(`${t.title}: ${e.message}`);
          }
        }
      }
      const summary = `Sent to Clio${opts.reason ? ` (${opts.reason})` : ""}: ${r.created} added, ${r.updated} updated, ${r.unchanged} unchanged${r.pulled ? `, ${r.pulled} changes taken from Clio` : ""}${r.conflicts ? `, ${r.conflicts} to review` : ""}${r.problems.length ? `, ${r.problems.length} problems` : ""}`;
      this.store.log(SYSTEM, hid, "push", r.problems.length === 0, summary, r.problems.length ? r.problems : null);
      return r;
    } catch (e: any) {
      this.store.log(SYSTEM, hid, "push", false, `Couldn't send to Clio: ${e.message}`, r.problems.length ? r.problems : null);
      throw e instanceof SyncHttpError ? new EngineError(e.message, e.status === 401 ? 400 : 502) : e;
    } finally {
      this.running.delete(hid);
    }
  }

  // ---------------------------------------------------------------- people

  /** Find a Clio contact that is this person: same email (and first name), or same name and date of birth. */
  async matchContact(p: any, taken: Set<string> = new Set()): Promise<any | null> {
    const ok = (c: any) => c && !taken.has(String(c.id));
    const first = String(p.firstName ?? "").trim().toLowerCase();
    const last = String(p.lastName ?? "").trim().toLowerCase();
    if (isCompany(p)) {
      const res = await this.http.get("/contacts.json", { query: p.organization, type: "Company", fields: CLIO_CONTACT_FIELDS, limit: 25 });
      return (res.data ?? []).find((c: any) => ok(c) && String(c.name ?? "").trim().toLowerCase() === String(p.organization).trim().toLowerCase()) ?? null;
    }
    const email = normEmail(p.email);
    if (email) {
      const res = await this.http.get("/contacts.json", { query: email, type: "Person", fields: CLIO_CONTACT_FIELDS, limit: 25 });
      const hit = (res.data ?? []).find(
        (c: any) => ok(c) && String(c.first_name ?? "").trim().toLowerCase() === first && (clioContactVals(c).email === email || (c.email_addresses ?? []).some((e: any) => normEmail(e.address) === email)),
      );
      if (hit) return hit;
    }
    if (!first || !last) return null;
    const res = await this.http.get("/contacts.json", { query: `${p.firstName} ${p.lastName}`, type: "Person", fields: CLIO_CONTACT_FIELDS, limit: 25 });
    const same = (res.data ?? []).filter((c: any) => ok(c) && String(c.first_name ?? "").trim().toLowerCase() === first && String(c.last_name ?? "").trim().toLowerCase() === last);
    if (p.dob) {
      const byDob = same.find((c: any) => c.date_of_birth === p.dob);
      if (byDob) return byDob;
      // Same name, no date of birth in Clio, and only one of them: treat as the same person.
      const undated = same.filter((c: any) => !c.date_of_birth);
      return same.length === 1 && undated.length === 1 ? undated[0] : null;
    }
    return same.length === 1 ? same[0] : null;
  }

  /** Create, link or update this person's Clio contact. Returns the contact id. */
  async pushPerson(hid: number, p: any, policy: "review" | "newest", r: PushResult): Promise<string | null> {
    let link = this.store.link(SYSTEM, "person", p.id, "contact");
    const hash = hashOf(clioContactPayload(p, null));
    if (link && link.localHash === hash) {
      r.unchanged++;
      return link.remoteId;
    }
    let remote: any = null;
    let etag: string | null = null;
    if (!link) {
      const taken = new Set(this.store.householdLinks(hid, SYSTEM).filter((l) => l.entity === "person" && l.remoteType === "contact").map((l) => l.remoteId));
      remote = await this.matchContact(p, taken);
      if (!remote) {
        const res = await this.http.request("POST", "/contacts.json", { query: { fields: CLIO_CONTACT_FIELDS }, body: { data: clioContactPayload(p, null) } });
        link = this.store.saveLink(SYSTEM, "person", p.id, "contact", String(res.data.id), { etag: res.data.etag ?? res.etag, hash, remoteUpdatedAt: res.data.updated_at ?? null });
        this.store.setBase(link.id, localVals(p));
        r.created++;
        return link.remoteId;
      }
      link = this.store.saveLink(SYSTEM, "person", p.id, "contact", String(remote.id), { etag: remote.etag ?? null, remoteUpdatedAt: remote.updated_at ?? null });
      etag = remote.etag ?? null;
    }
    // Read Clio's copy, take what changed there, then send ours with If-Match.
    for (let attempt = 0; attempt < 2; attempt++) {
      if (!remote || attempt > 0) {
        const res = await this.http.get(`/contacts/${link.remoteId}.json`, { fields: CLIO_CONTACT_FIELDS });
        remote = res.data;
        etag = res.data?.etag ?? res.etag;
      }
      const person = this.applyRemote(hid, p, link, remote, policy, r);
      const merged = { ...person };
      // Fields waiting for review keep Clio's value in Clio until someone chooses.
      const open = this.store.openConflictFields(SYSTEM, "person", p.id);
      const theirs = clioContactVals(remote);
      if (open.size) Object.assign(merged, valsToPersonPatch(Object.fromEntries([...open].map((f) => [f, (theirs as any)[f]]))));
      const ours = localVals(merged);
      if (Object.keys(ours).every((k) => (ours as any)[k] === (theirs as any)[k] || !(ours as any)[k])) {
        this.store.saveLink(SYSTEM, "person", p.id, "contact", link.remoteId, { etag, hash: hashOf(clioContactPayload(person, null)), remoteUpdatedAt: remote.updated_at ?? null });
        this.store.setBase(link.id, { ...theirs, ...pickFilled(ours) });
        r.unchanged++;
        return link.remoteId;
      }
      try {
        const res = await this.http.request("PATCH", `/contacts/${link.remoteId}.json`, { query: { fields: CLIO_CONTACT_FIELDS }, body: { data: clioContactPayload(merged, remote) }, ifMatch: etag });
        this.store.saveLink(SYSTEM, "person", p.id, "contact", link.remoteId, { etag: res.data?.etag ?? res.etag, hash: hashOf(clioContactPayload(person, null)), remoteUpdatedAt: res.data?.updated_at ?? null });
        this.store.setBase(link.id, res.data ? clioContactVals(res.data) : ours);
        r.updated++;
        return link.remoteId;
      } catch (e: any) {
        if (e.status === 412 && attempt === 0) {
          p = this.est.get(hid, "people", p.id);
          continue; // someone changed it in Clio meanwhile: read again and merge
        }
        throw e;
      }
    }
    return link.remoteId;
  }

  /** Bring Clio's changes to one person into our record (three-way). Returns the updated person. */
  applyRemote(hid: number, p: any, link: Link, remote: any, policy: "review" | "newest", r: { pulled: number; conflicts: number }): any {
    const base = this.store.base(link.id) as Partial<PersonVals>;
    const ours = localVals(p);
    const theirs = clioContactVals(remote);
    const skip = this.store.openConflictFields(SYSTEM, "person", p.id);
    const m = threeWay(ours, theirs, base, { policy, oursAt: p.updatedAt, theirsAt: remote.updated_at ?? null, skip });
    for (const c of m.conflicts) {
      this.store.addConflict({ householdId: hid, system: SYSTEM, entity: "person", localId: p.id, remoteId: link.remoteId, field: c.field, ours: c.ours, theirs: c.theirs, oursAt: p.updatedAt, theirsAt: remote.updated_at ?? null });
      r.conflicts++;
    }
    for (const c of m.keptOurs) this.store.addConflict({ householdId: hid, system: SYSTEM, entity: "person", localId: p.id, remoteId: link.remoteId, field: c.field, ours: c.ours, theirs: c.theirs, oursAt: p.updatedAt, theirsAt: remote.updated_at ?? null, status: "kept_ours" });
    const take = { ...m.takeTheirs };
    if (take.dob && !isDate(take.dob)) delete take.dob;
    if (!Object.keys(take).length) return p;
    const hadBase = Object.keys(base).length > 0;
    for (const [field, val] of Object.entries(take))
      if (hadBase) this.store.addConflict({ householdId: hid, system: SYSTEM, entity: "person", localId: p.id, remoteId: link.remoteId, field, ours: (ours as any)[field], theirs: val, oursAt: p.updatedAt, theirsAt: remote.updated_at ?? null, status: "took_theirs" });
    const updated = this.est.update(hid, "people", p.id, valsToPersonPatch(take), sysActor);
    r.pulled += Object.keys(take).length;
    this.store.log(SYSTEM, hid, "pull", true, `Took ${Object.keys(take).map((f) => FIELD_LABELS[f]?.toLowerCase() ?? f).join(", ")} for ${fullName(updated)} from Clio`, { field: Object.keys(take), before: Object.fromEntries(Object.keys(take).map((f) => [f, (ours as any)[f]])), after: take });
    // What we now hold for these fields came from Clio, so it doesn't need sending back.
    this.store.setBase(link.id, { ...base, ...take });
    this.store.saveLink(SYSTEM, "person", p.id, "contact", link.remoteId, { hash: hashOf(clioContactPayload(updated, null)) });
    return updated;
  }

  // ---------------------------------------------------------------- matters

  async practiceAreaId(name: string): Promise<string | null> {
    if (!this.cache.practiceAreas) {
      const list = await this.http.all("/practice_areas.json", { fields: "id,name" });
      this.cache.practiceAreas = new Map(list.map((a: any) => [String(a.name).toLowerCase(), String(a.id)]));
    }
    const hit = this.cache.practiceAreas.get(name.toLowerCase());
    if (hit) return hit;
    try {
      const res = await this.http.request("POST", "/practice_areas.json", { body: { data: { name } } });
      this.cache.practiceAreas.set(name.toLowerCase(), String(res.data.id));
      return String(res.data.id);
    } catch {
      return null; // the matter is created without one
    }
  }

  async pushMatter(entity: "household" | "administration", localId: number, m: { description: string; practiceArea: string; clientId: string; facts: Record<string, any>; closed?: boolean }, r: PushResult): Promise<string> {
    const link = this.store.link(SYSTEM, entity, localId, "matter");
    const mapping = this.settings().customFields;
    const want = { d: m.description, c: m.clientId, p: m.practiceArea, f: m.facts, map: mapping, closed: !!m.closed };
    const hash = hashOf(want);
    const fields = "id,etag,display_number,description,status,updated_at,custom_field_values{id,value,custom_field}";
    if (!link) {
      const pa = await this.practiceAreaId(m.practiceArea);
      const data: any = { client: { id: Number(m.clientId) || m.clientId }, description: m.description.slice(0, 255), status: m.closed ? "Closed" : "Open" };
      if (pa) data.practice_area = { id: Number(pa) || pa };
      const cfv = customFieldValues(mapping, m.facts, []);
      if (cfv.length) data.custom_field_values = cfv;
      const res = await this.http.request("POST", "/matters.json", { query: { fields }, body: { data } });
      this.store.saveLink(SYSTEM, entity, localId, "matter", String(res.data.id), { etag: res.data.etag ?? res.etag, hash, remoteUpdatedAt: res.data.updated_at ?? null });
      r.created++;
      return String(res.data.id);
    }
    if (link.localHash === hash) {
      r.unchanged++;
      return link.remoteId;
    }
    for (let attempt = 0; attempt < 2; attempt++) {
      const cur = await this.http.get(`/matters/${link.remoteId}.json`, { fields });
      const data: any = {};
      const cfv = customFieldValues(mapping, m.facts, cur.data?.custom_field_values ?? []);
      if (cfv.length) data.custom_field_values = cfv;
      if (m.closed && cur.data?.status !== "Closed") data.status = "Closed";
      if (!Object.keys(data).length) {
        this.store.saveLink(SYSTEM, entity, localId, "matter", link.remoteId, { etag: cur.data?.etag ?? cur.etag, hash });
        r.unchanged++;
        return link.remoteId;
      }
      try {
        const res = await this.http.request("PATCH", `/matters/${link.remoteId}.json`, { query: { fields }, body: { data }, ifMatch: cur.data?.etag ?? cur.etag });
        this.store.saveLink(SYSTEM, entity, localId, "matter", link.remoteId, { etag: res.data?.etag ?? res.etag, hash, remoteUpdatedAt: res.data?.updated_at ?? null });
        r.updated++;
        return link.remoteId;
      } catch (e: any) {
        if (e.status === 412 && attempt === 0) continue;
        throw e;
      }
    }
    return link.remoteId;
  }

  async pushRelationship(p: any, scope: string, matterId: string, contactId: string, description: string, r: PushResult) {
    const kind = `relationship@${scope}`;
    const link = this.store.link(SYSTEM, "person", p.id, kind);
    const hash = hashOf({ description, matterId, contactId });
    if (link && link.localHash === hash) return void r.unchanged++;
    if (link) {
      await this.http.request("PATCH", `/relationships/${link.remoteId}.json`, { body: { data: { description } } });
      this.store.saveLink(SYSTEM, "person", p.id, kind, link.remoteId, { hash });
      return void r.updated++;
    }
    const res = await this.http.request("POST", "/relationships.json", { body: { data: { description, contact: { id: Number(contactId) || contactId }, matter: { id: Number(matterId) || matterId } } } });
    this.store.saveLink(SYSTEM, "person", p.id, kind, String(res.data.id), { hash });
    r.created++;
  }

  async pushNote(entity: "note" | "inventory", hid: number, matterId: string, subject: string, detail: string, r: PushResult) {
    const link = this.store.link(SYSTEM, entity, hid, "note");
    const hash = hashOf({ subject, detail, matterId });
    if (link && link.localHash === hash) return void r.unchanged++;
    if (link) {
      await this.http.request("PATCH", `/notes/${link.remoteId}.json`, { body: { data: { subject, detail } } });
      this.store.saveLink(SYSTEM, entity, hid, "note", link.remoteId, { hash });
      return void r.updated++;
    }
    const res = await this.http.request("POST", "/notes.json", { body: { data: { type: "Matter", matter: { id: Number(matterId) || matterId }, subject, detail } } });
    this.store.saveLink(SYSTEM, entity, hid, "note", String(res.data.id), { hash });
    r.created++;
  }

  /** Clio's three-step upload: create the document, PUT the bytes to put_url, mark it fully uploaded. */
  async pushDocument(entity: string, hid: number, matterId: string, name: string, body: string, r: PushResult) {
    const link = this.store.link(SYSTEM, entity, hid, "document");
    const hash = hashOf({ body: hashOf(body), matterId });
    if (link && link.localHash === hash) return void r.unchanged++;
    // A changed file goes up as a new version of the same Clio document.
    const parent = link ? { id: Number(link.remoteId) || link.remoteId, type: "Document" } : { id: Number(matterId) || matterId, type: "Matter" };
    const created = await this.http.request("POST", "/documents.json", { query: { fields: "id,latest_document_version{uuid,put_url,put_headers}" }, body: { data: { name, parent } } });
    const v = created.data?.latest_document_version ?? {};
    if (!v.put_url || !v.uuid) throw new SyncHttpError("Clio didn't give an upload address for the document", 502);
    const headers: Record<string, string> = {};
    for (const hd of v.put_headers ?? []) if (hd?.name) headers[hd.name] = String(hd.value ?? "");
    await this.http.putFile(v.put_url, headers, body);
    await this.http.request("PATCH", `/documents/${created.data.id}.json`, { body: { data: { uuid: v.uuid, fully_uploaded: true } } });
    this.store.saveLink(SYSTEM, entity, hid, "document", link?.remoteId ?? String(created.data.id), { hash });
    if (link) r.updated++;
    else r.created++;
  }

  // ---------------------------------------------------------------- deadlines

  async whoAmI() {
    if (!this.cache.user) {
      const res = await this.http.get("/users/who_am_i.json", { fields: "id,name" });
      this.cache.user = { id: res.data.id, name: res.data.name };
    }
    return this.cache.user;
  }

  async pushTask(t: any, matterId: string, r: PushResult) {
    const link = this.store.link(SYSTEM, "timeline", t.id, "task");
    const done = t.status === "done" || t.status === "not_applicable" || t.status === "waived";
    const description = [t.basis, t.citation, t.who ? `Who: ${t.who}` : null, `From the Lawdesk timeline (item ${t.id}).`].filter(Boolean).join("\n");
    const want = { name: t.title.slice(0, 255), description, due_at: t.due_on, status: done ? "complete" : "pending", matter: matterId };
    const hash = hashOf(want);
    if (link && link.localHash === hash) return void r.unchanged++;
    const data: any = { name: want.name, description, due_at: t.due_on, status: want.status, priority: "Normal", matter: { id: Number(matterId) || matterId } };
    if (link) {
      const base = this.store.base(link.id) as any;
      const cur = await this.http.get(`/tasks/${link.remoteId}.json`, { fields: "id,etag,status,completed_at,updated_at" });
      // Reopened or completed in Clio since the last sync, and not changed here: Clio wins.
      if (cur.data?.status && base.status && cur.data.status !== base.status && (base.status === "complete") === done) {
        this.applyTaskStatus(t, cur.data, link);
        return void r.pulled++;
      }
      const res = await this.http.request("PATCH", `/tasks/${link.remoteId}.json`, { body: { data }, ifMatch: cur.data?.etag ?? cur.etag });
      this.store.saveLink(SYSTEM, "timeline", t.id, "task", link.remoteId, { hash, etag: res.data?.etag ?? res.etag });
      this.store.setBase(link.id, { status: want.status });
      return void r.updated++;
    }
    const me = await this.whoAmI();
    data.assignee = { id: me.id, type: "User" };
    const res = await this.http.request("POST", "/tasks.json", { query: { fields: "id,etag,status" }, body: { data } });
    const l = this.store.saveLink(SYSTEM, "timeline", t.id, "task", String(res.data.id), { hash, etag: res.data?.etag ?? res.etag });
    this.store.setBase(l.id, { status: want.status });
    r.created++;
  }

  async calendarId(): Promise<string> {
    if (!this.cache.calendarId) {
      const cals = await this.http.all("/calendars.json", { fields: "id,name,type" });
      const mine = cals.find((c: any) => c.type === "UserCalendar") ?? cals[0];
      if (!mine) throw new SyncHttpError("Clio has no calendar to put deadlines on", 400);
      this.cache.calendarId = String(mine.id);
    }
    return this.cache.calendarId;
  }

  async pushCalendar(t: any, matterId: string, r: PushResult) {
    const link = this.store.link(SYSTEM, "timeline", t.id, "calendar_entry");
    const done = t.status !== "open";
    const data: any = {
      summary: `${done ? "Done: " : "Due: "}${t.title}`.slice(0, 255),
      description: [t.basis, t.citation, `From the Lawdesk timeline (item ${t.id}).`].filter(Boolean).join("\n"),
      start_at: t.due_on,
      end_at: t.due_on,
      all_day: true,
      matter: { id: Number(matterId) || matterId },
    };
    const hash = hashOf(data);
    if (link && link.localHash === hash) return void r.unchanged++;
    if (link) {
      await this.http.request("PATCH", `/calendar_entries/${link.remoteId}.json`, { body: { data } });
      this.store.saveLink(SYSTEM, "timeline", t.id, "calendar_entry", link.remoteId, { hash });
      return void r.updated++;
    }
    data.calendar_owner = { id: Number(await this.calendarId()) || this.cache.calendarId };
    const res = await this.http.request("POST", "/calendar_entries.json", { body: { data } });
    this.store.saveLink(SYSTEM, "timeline", t.id, "calendar_entry", String(res.data.id), { hash });
    r.created++;
  }

  /** A Clio task's status → our timeline item. */
  applyTaskStatus(t: any, task: any, link: Link): boolean {
    const clioDone = task.status === "complete";
    const oursDone = t.status !== "open";
    this.store.setBase(link.id, { status: task.status });
    this.store.markDirty(link.id);
    if (clioDone === oursDone) return false;
    const on = clioDone ? String(task.completed_at ?? nowIso()).slice(0, 10) : null;
    this.db.prepare("UPDATE estate_timeline SET status = ?, done_on = ?, updated_at = ? WHERE id = ?").run(clioDone ? "done" : "open", on, nowIso(), t.id);
    this.store.log(SYSTEM, t.household_id, "pull", true, `"${t.title}" was ${clioDone ? "completed" : "reopened"} in Clio, so it is ${clioDone ? "done" : "open again"} here`);
    return true;
  }

  // ================================================================== pull

  /** Read every linked record of one client file from Clio and take its changes. */
  async pullHousehold(hid: number) {
    if (!this.http.connected()) throw new EngineError("Lawdesk isn't connected to Clio", 400);
    const policy = this.settings().conflictPolicy;
    const r = { pulled: 0, conflicts: 0, checked: 0, problems: [] as string[] };
    for (const l of this.store.householdLinks(hid, SYSTEM)) {
      try {
        if (l.entity === "person" && l.remoteType === "contact") {
          const res = await this.http.get(`/contacts/${l.remoteId}.json`, { fields: CLIO_CONTACT_FIELDS });
          this.pullContactInto(l, res.data, policy, r);
          r.checked++;
        } else if (l.entity === "timeline" && l.remoteType === "task") {
          const res = await this.http.get(`/tasks/${l.remoteId}.json`, { fields: "id,etag,status,completed_at,updated_at" });
          const t = this.db.prepare("SELECT * FROM estate_timeline WHERE id = ?").get(l.localId);
          if (t && this.applyTaskStatus(t, res.data, l)) r.pulled++;
          r.checked++;
        } else if (l.remoteType === "matter") {
          const res = await this.http.get(`/matters/${l.remoteId}.json`, { fields: "id,etag,status,updated_at" });
          this.matterSeen(l, res.data, hid);
          r.checked++;
        }
      } catch (e: any) {
        if (e.status === 404) r.problems.push(`A linked Clio ${l.remoteType} (${l.remoteId}) no longer exists`);
        else r.problems.push(e.message);
      }
    }
    this.store.log(SYSTEM, hid, "pull", !r.problems.length, `Checked ${r.checked} Clio records: ${r.pulled} changes taken${r.conflicts ? `, ${r.conflicts} to review` : ""}${r.problems.length ? `, ${r.problems.length} problems` : ""}`, r.problems.length ? r.problems : null);
    return r;
  }

  private matterSeen(l: Link, m: any, hid: number) {
    if (!m) return;
    if (m.status && m.status === "Closed" && l.remoteEtag !== m.etag) this.store.log(SYSTEM, hid, "pull", true, `The Clio matter ${m.display_number ?? m.id} is closed in Clio`);
    this.store.saveLink(SYSTEM, l.entity, l.localId, "matter", l.remoteId, { etag: m.etag ?? null, remoteUpdatedAt: m.updated_at ?? null });
  }

  pullContactInto(l: Link, contact: any, policy: "review" | "newest", r: { pulled: number; conflicts: number }) {
    const p = this.db.prepare("SELECT household_id FROM estate_people WHERE id = ?").get(l.localId) as any;
    if (!p || !contact) return;
    const person = this.est.get(p.household_id, "people", l.localId);
    this.applyRemote(p.household_id, person, l, contact, policy, r);
    this.store.saveLink(SYSTEM, "person", l.localId, "contact", l.remoteId, { etag: contact.etag ?? null, remoteUpdatedAt: contact.updated_at ?? null });
  }

  /** Backstop for missed webhooks: everything changed in Clio since the last poll. */
  async poll(): Promise<{ contacts: number; tasks: number; matters: number }> {
    const s = this.store.settings(SYSTEM);
    const startedAt = new Date(this.http.now()).toISOString();
    const since = s.config.lastPollAt ?? new Date(this.http.now() - DAY).toISOString();
    const policy = this.settings().conflictPolicy;
    const out = { contacts: 0, tasks: 0, matters: 0 };
    for (const c of await this.http.all("/contacts.json", { updated_since: since, fields: CLIO_CONTACT_FIELDS })) {
      for (const l of this.store.linksByRemote(SYSTEM, "contact", String(c.id))) {
        if (l.remoteEtag && c.etag && l.remoteEtag === c.etag) continue; // our own write coming back
        this.pullContactInto(l, c, policy, { pulled: 0, conflicts: 0 });
        out.contacts++;
      }
    }
    for (const t of await this.http.all("/tasks.json", { updated_since: since, fields: "id,etag,status,completed_at,updated_at" })) {
      for (const l of this.store.linksByRemote(SYSTEM, "task", String(t.id))) {
        const row = this.db.prepare("SELECT * FROM estate_timeline WHERE id = ?").get(l.localId);
        if (row && this.applyTaskStatus(row, t, l)) out.tasks++;
      }
    }
    for (const m of await this.http.all("/matters.json", { updated_since: since, fields: "id,etag,status,display_number,updated_at" })) {
      for (const l of this.store.linksByRemote(SYSTEM, "matter", String(m.id))) {
        const hid = l.entity === "household" ? l.localId : (this.db.prepare("SELECT household_id FROM estate_administrations WHERE id = ?").get(l.localId) as any)?.household_id;
        if (hid) this.matterSeen(l, m, hid);
        out.matters++;
      }
    }
    this.store.saveSettings(SYSTEM, { config: { lastPollAt: startedAt } });
    return out;
  }

  // ================================================================== conflicts

  /** A person chose: keep our value (sent at the next push) or take the other system's. */
  async resolve(conflictId: number, choice: "ours" | "theirs", userId: number | null) {
    return resolveConflict(this.db, this.store, conflictId, choice, userId);
  }

  // ================================================================== webhooks

  webhookUrl(token: string) {
    return `${this.publicUrl}/api/estate/sync/clio/webhook/${token}`;
  }

  webhooks() {
    return (this.db.prepare("SELECT id, model, remote_id, status, expires_at, created_at, renewed_at, last_event_at, last_error FROM estate_sync_webhooks WHERE system = 'clio' AND status != 'deleted' ORDER BY model").all() as any[]).map((w) => ({
      id: w.id,
      model: w.model,
      remoteId: w.remote_id,
      status: w.status,
      expiresAt: w.expires_at,
      createdAt: w.created_at,
      renewedAt: w.renewed_at,
      lastEventAt: w.last_event_at,
      lastError: w.last_error,
    }));
  }

  /** Subscribe to contact, matter and task changes (once), and renew subscriptions close to expiry. */
  async ensureWebhooks() {
    if (!this.publicUrl) return { ok: false, reason: "Webhooks need Lawdesk on a public https address (LAWDESK_PUBLIC_URL). Until then changes are fetched every few minutes." };
    if (!this.store.canStoreSecrets()) return { ok: false, reason: "Webhooks need ESTATE_DATA_KEY set, to store Clio's webhook secret." };
    const now = this.http.now();
    const iso = (ms: number) => new Date(ms).toISOString();
    const out = { ok: true, created: 0, renewed: 0, failed: [] as string[] };
    for (const model of WEBHOOK_MODELS) {
      const w = this.db.prepare("SELECT * FROM estate_sync_webhooks WHERE system = 'clio' AND model = ? AND status IN ('pending','active') ORDER BY id DESC LIMIT 1").get(model) as any;
      if (w && w.status === "pending" && now - Date.parse(w.created_at) > 3600_000) {
        // Clio never completed the handshake: drop it and start over.
        this.db.prepare("UPDATE estate_sync_webhooks SET status = 'failed', last_error = ? WHERE id = ?").run("Clio didn't complete the handshake", w.id);
        if (w.remote_id) await this.http.request("DELETE", `/webhooks/${w.remote_id}.json`).catch(() => {});
      } else if (w && w.status === "active") {
        if (w.expires_at && Date.parse(w.expires_at) - now > RENEW_WITHIN_DAYS * DAY) continue;
        try {
          const exp = iso(now + WEBHOOK_DAYS * DAY);
          await this.http.request("PATCH", `/webhooks/${w.remote_id}.json`, { body: { data: { expires_at: exp } } });
          this.db.prepare("UPDATE estate_sync_webhooks SET expires_at = ?, renewed_at = ?, last_error = NULL WHERE id = ?").run(exp, iso(now), w.id);
          out.renewed++;
          continue;
        } catch (e: any) {
          this.db.prepare("UPDATE estate_sync_webhooks SET status = 'failed', last_error = ? WHERE id = ?").run(e.message, w.id);
          if (e.status !== 404) {
            out.failed.push(`${model}: ${e.message}`);
            continue;
          }
        }
      } else if (w) continue;
      const token = randomBytes(24).toString("base64url");
      const exp = iso(now + WEBHOOK_DAYS * DAY);
      const row = this.db.prepare("INSERT INTO estate_sync_webhooks (system, model, url_token, status, expires_at, created_at) VALUES ('clio', ?, ?, 'pending', ?, ?)").run(model, token, exp, iso(now));
      try {
        const res = await this.http.request("POST", "/webhooks.json", {
          query: { fields: "id,status,expires_at" },
          body: { data: { url: this.webhookUrl(token), model, events: ["created", "updated", "deleted"], fields: WEBHOOK_FIELDS[model], expires_at: exp } },
        });
        this.db.prepare("UPDATE estate_sync_webhooks SET remote_id = ? WHERE id = ?").run(String(res.data.id), row.lastInsertRowid);
        out.created++;
      } catch (e: any) {
        this.db.prepare("UPDATE estate_sync_webhooks SET status = 'failed', last_error = ? WHERE id = ?").run(e.message, row.lastInsertRowid);
        out.failed.push(`${model}: ${e.message}`);
      }
    }
    return out;
  }

  async removeWebhooks() {
    for (const w of this.db.prepare("SELECT * FROM estate_sync_webhooks WHERE system = 'clio' AND status IN ('pending','active','failed')").all() as any[]) {
      if (w.remote_id) await this.http.request("DELETE", `/webhooks/${w.remote_id}.json`).catch(() => {});
      this.db.prepare("UPDATE estate_sync_webhooks SET status = 'deleted' WHERE id = ?").run(w.id);
    }
  }

  /**
   * A request from Clio to /api/estate/sync/clio/webhook/:token. The first one is the handshake
   * (X-Hook-Secret, echoed back); after that every delivery must carry X-Hook-Signature, an
   * HMAC-SHA256 of the raw body keyed with that secret.
   */
  handleWebhook(token: string, headers: Record<string, string | string[] | undefined>, rawBody: string): { status: number; headers?: Record<string, string>; body: string } {
    const w = this.db.prepare("SELECT * FROM estate_sync_webhooks WHERE url_token = ?").get(String(token)) as any;
    if (!w || w.status === "deleted" || w.status === "failed") return { status: 410, body: "Gone" }; // 410 tells Clio to stop
    const hv = (n: string) => {
      const v = headers[n.toLowerCase()];
      return Array.isArray(v) ? v[0] : v ?? null;
    };
    const hookSecret = hv("X-Hook-Secret");
    if (hookSecret) {
      if (w.status !== "pending" || this.http.now() - Date.parse(w.created_at) > 3600_000) return { status: 403, body: "Handshake not expected" };
      this.db.prepare("UPDATE estate_sync_webhooks SET secret_enc = ?, status = 'active', last_error = NULL WHERE id = ?").run(this.store.sealSecret(hookSecret), w.id);
      return { status: 200, headers: { "X-Hook-Secret": hookSecret }, body: "" };
    }
    const secret = this.store.openSecret(w.secret_enc);
    if (!secret || w.status !== "active") return { status: 403, body: "Not active" };
    if (!verifySignature(secret, rawBody, hv("X-Hook-Signature"))) return { status: 401, body: "Bad signature" };
    let payload: any;
    try {
      payload = JSON.parse(rawBody);
    } catch {
      return { status: 400, body: "Not JSON" };
    }
    this.db.prepare("UPDATE estate_sync_webhooks SET last_event_at = ? WHERE id = ?").run(new Date(this.http.now()).toISOString(), w.id);
    const job = this.onEvent(w.model, payload).catch((e) => this.store.log(SYSTEM, null, "webhook", false, `A Clio ${w.model} change couldn't be applied: ${e.message}`));
    this.pending.push(job);
    return { status: 200, body: "ok" };
  }

  private async onEvent(model: string, payload: any) {
    const items = Array.isArray(payload?.data) ? payload.data : [payload?.data ?? payload];
    const policy = this.settings().conflictPolicy;
    for (const d of items) {
      if (!d?.id) continue;
      const type = model === "calendar_entry" ? "calendar_entry" : model;
      const links = this.store.linksByRemote(SYSTEM, type, String(d.id));
      if (!links.length) continue;
      if (payload?.meta?.event === "deleted" || d.deleted_at) {
        for (const l of links) this.store.log(SYSTEM, this.householdOf(l), "webhook", true, `A linked Clio ${model} (${d.id}) was deleted in Clio; it will be created again at the next push`), this.store.removeLink(l.id);
        continue;
      }
      for (const l of links) {
        if (l.remoteEtag && d.etag && l.remoteEtag === d.etag) continue; // our own change coming back
        if (model === "contact") {
          const res = await this.http.get(`/contacts/${d.id}.json`, { fields: CLIO_CONTACT_FIELDS });
          this.pullContactInto(l, res.data, policy, { pulled: 0, conflicts: 0 });
        } else if (model === "task") {
          const res = await this.http.get(`/tasks/${d.id}.json`, { fields: "id,etag,status,completed_at,updated_at" });
          const row = this.db.prepare("SELECT * FROM estate_timeline WHERE id = ?").get(l.localId);
          if (row) this.applyTaskStatus(row, res.data, l);
        } else if (model === "matter") {
          const hid = this.householdOf(l);
          if (hid) this.matterSeen(l, d.status ? d : (await this.http.get(`/matters/${d.id}.json`, { fields: "id,etag,status,display_number,updated_at" })).data, hid);
        }
      }
    }
  }

  householdOf(l: Link): number | null {
    const q = (sql: string) => (this.db.prepare(sql).get(l.localId) as any)?.household_id ?? null;
    if (["household", "note", "inventory"].includes(l.entity)) return l.localId;
    if (l.entity === "person") return q("SELECT household_id FROM estate_people WHERE id = ?");
    if (l.entity === "administration") return q("SELECT household_id FROM estate_administrations WHERE id = ?");
    if (l.entity === "timeline") return q("SELECT household_id FROM estate_timeline WHERE id = ?");
    return null;
  }

  // ================================================================== custom fields

  async listCustomFields() {
    const list = await this.http.all("/custom_fields.json", { parent_type: "Matter", fields: "id,name,field_type,parent_type,deleted" });
    return list.filter((f: any) => !f.deleted).map((f: any) => ({ id: String(f.id), name: f.name, type: f.field_type }));
  }

  // ================================================================== import a client file from Clio

  async searchMatters(q: string) {
    const res = await this.http.get("/matters.json", { query: q || undefined, fields: "id,display_number,description,status,client{id,name},practice_area{id,name}", limit: 25, order: "id(desc)" });
    return (res.data ?? []).map((m: any) => ({
      id: String(m.id),
      number: m.display_number ?? "",
      description: m.description ?? "",
      status: m.status ?? "",
      client: m.client?.name ?? "",
      practiceArea: m.practice_area?.name ?? "",
      linkedTo: this.store.linksByRemote(SYSTEM, "matter", String(m.id)).map((l) => this.householdOf(l)).find(Boolean) ?? null,
    }));
  }

  async importMatter(matterId: string, actor: Actor) {
    const already = this.store.linksByRemote(SYSTEM, "matter", String(matterId))[0];
    if (already) throw new EngineError(`That Clio matter is already linked to client file ${this.householdOf(already)}`, 409);
    const m = (await this.http.get(`/matters/${matterId}.json`, { fields: "id,etag,display_number,description,status,updated_at,client{id,name},practice_area{name}" })).data;
    if (!m?.client?.id) throw new EngineError("That Clio matter has no client", 400);
    const rels = await this.http.all("/relationships.json", { matter_id: matterId, fields: "id,description,contact{id,name}" });
    const fetchContact = async (id: string) => (await this.http.get(`/contacts/${id}.json`, { fields: CLIO_CONTACT_FIELDS })).data;
    const toPerson = (c: any) => {
      const v = clioContactVals(c);
      if (c.type === "Company" || (!v.firstName && !v.lastName)) return { organization: c.name };
      return { ...valsToPersonPatch(Object.fromEntries(Object.entries(v).filter(([, x]) => x)) as any), dob: isDate(v.dob) ? v.dob : null };
    };
    // A Lawdesk matter made by the Clio import is reused.
    const imported = this.db.prepare("SELECT lawdesk_id FROM clio_import_map WHERE kind = 'matter' AND clio_key = ?").get(`id:${matterId}`) as any;
    const pa = String(m.practice_area?.name ?? "").toLowerCase();
    const isAdmin = /probate|administration|estate admin/.test(pa);
    const clientContact = await fetchContact(String(m.client.id));
    const spouseRel = rels.find((x: any) => roleFromDescription(x.description).role === "spouse" && x.contact?.id);
    const spouseContact = spouseRel ? await fetchContact(String(spouseRel.contact.id)) : null;
    const name = String(m.description || m.client.name || "Client file from Clio").slice(0, 200);
    let hid = 0;
    const work: { personId: number; contact: any; relId?: string; desc?: string }[] = [];
    const h = this.est.createHousehold({ name, status: isAdmin ? "administration" : "in_review", matterId: imported?.lawdesk_id ?? null, notes: `Imported from Clio matter ${m.display_number ?? m.id}.` }, actor);
    hid = h.id;
    const c1 = this.est.create(hid, "people", { ...toPerson(clientContact), role: "client", position: 0, relatedTo: "none" }, actor);
    work.push({ personId: c1.id, contact: clientContact });
    if (spouseContact) {
      const c2 = this.est.create(hid, "people", { ...toPerson(spouseContact), role: "spouse", position: 1, relatedTo: "none" }, actor);
      work.push({ personId: c2.id, contact: spouseContact, relId: String(spouseRel.id), desc: spouseRel.description });
    }
    const ranks = new Map<string, number>();
    for (const rel of rels) {
      if (!rel.contact?.id || rel === spouseRel || String(rel.contact.id) === String(m.client.id)) continue;
      const c = await fetchContact(String(rel.contact.id));
      const { role, fiduciaryRoles } = roleFromDescription(rel.description);
      const p = this.est.create(hid, "people", { ...toPerson(c), role, relationship: String(rel.description ?? "").slice(0, 200) }, actor);
      work.push({ personId: p.id, contact: c, relId: String(rel.id), desc: rel.description });
      for (const fr of fiduciaryRoles) {
        const rank = (ranks.get(fr) ?? 0) + 1;
        ranks.set(fr, rank);
        this.est.create(hid, "fiduciaries", { forPersonId: c1.id, role: fr, personId: p.id, rank }, actor);
      }
    }
    for (const w of work) {
      const l = this.store.saveLink(SYSTEM, "person", w.personId, "contact", String(w.contact.id), { etag: w.contact.etag ?? null, remoteUpdatedAt: w.contact.updated_at ?? null });
      this.store.setBase(l.id, clioContactVals(w.contact));
      if (w.relId) this.store.saveLink(SYSTEM, "person", w.personId, `relationship@household-${hid}`, w.relId, {});
    }
    this.store.saveLink(SYSTEM, "household", hid, "matter", String(m.id), { etag: m.etag ?? null, remoteUpdatedAt: m.updated_at ?? null });
    this.store.log(SYSTEM, hid, "pull", true, `Client file made from Clio matter ${m.display_number ?? m.id} with ${work.length} people`);
    return this.est.household(hid);
  }
}

function pickFilled(v: PersonVals): Partial<PersonVals> {
  return Object.fromEntries(Object.entries(v).filter(([, x]) => x)) as Partial<PersonVals>;
}

function inventoryText(bundle: any) {
  const lines = [`Inventory for ${bundle.household.name} (from Lawdesk; account numbers show the last four digits only)`, ""];
  for (const a of bundle.assets) lines.push(`- ${a.description}${a.institution ? `, ${a.institution}` : ""}${a.accountLast4 ? ` ending ${a.accountLast4}` : ""}: ${a.valueCents != null ? "$" + (a.valueCents / 100).toLocaleString("en-US") : "value unknown"} (${String(a.ownership).replace(/_/g, " ")})`);
  if (bundle.debts.length) lines.push("", "Debts:", ...bundle.debts.map((d: any) => `- ${d.creditor}: ${d.balanceCents != null ? "$" + (d.balanceCents / 100).toLocaleString("en-US") : "unknown"}`));
  return lines.join("\n");
}

/** Constant-time check of Clio's X-Hook-Signature (hex HMAC-SHA256 of the raw body; base64 accepted too). */
export function verifySignature(secret: string, rawBody: string, signature: string | null): boolean {
  if (!signature) return false;
  const mac = createHmac("sha256", secret).update(rawBody, "utf8").digest();
  const sig = signature.trim().replace(/^sha256=/i, "");
  for (const cand of [Buffer.from(sig, "hex"), Buffer.from(sig, "base64")]) {
    if (cand.length === mac.length && timingSafeEqual(cand, mac)) return true;
  }
  return false;
}

/** Settle one "needs review" field. Bookkeeping only, so it works while disconnected too. */
export function resolveConflict(db: DB, store: SyncStore, conflictId: number, choice: "ours" | "theirs", userId: number | null) {
  const c = store.conflict(conflictId);
  if (!c || c.status !== "open") throw new EngineError("That difference has already been dealt with", 404);
  const link = store.link(c.system, "person", c.local_id, "contact");
  const other = c.system === "clio" ? "Clio" : "WealthCounsel";
  if (choice === "theirs") {
    new Estate(db).update(c.household_id, "people", c.local_id, valsToPersonPatch({ [c.field]: c.theirs }), { userId });
    if (link) store.setBase(link.id, { ...store.base(link.id), [c.field]: c.theirs });
    store.resolveConflict(conflictId, "took_theirs", userId);
  } else {
    if (link) {
      // Their value becomes the agreed base, so ours counts as the newer change and is sent.
      store.setBase(link.id, { ...store.base(link.id), [c.field]: c.theirs });
      store.markDirty(link.id);
    }
    store.resolveConflict(conflictId, "kept_ours", userId);
  }
  const who = fullName(new Estate(db).get(c.household_id, "people", c.local_id));
  store.log(c.system, c.household_id, "pull", true, `${who}, ${(FIELD_LABELS[c.field] ?? c.field).toLowerCase()}: ${choice === "ours" ? `kept Lawdesk's value (it goes to ${other} at the next push)` : `took ${other}'s value`}`);
  return { ok: true };
}
