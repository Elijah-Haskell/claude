// The vault: a client file's important papers. Files live in the documents store (one copy per
// content hash, every version kept) and are linked through estate_vault_items.document_id. Each
// item records what it is, whose it is, where the signed original is kept, and who may have it
// when: never, now, on the owner's incapacity, or on the owner's death, to named people.
//
// Documents belong to a matter. A client file without a matter gets one ("Estate plan: <name>")
// the first time a file is put in its vault, and the client file is linked to it, so matter-level
// access restrictions cover vault files too.
//
// Every download, view and release is written to estate_access_log.

import { randomBytes } from "node:crypto";
import type { DB } from "../db.ts";
import type { Engine } from "../engine.ts";
import { EngineError } from "../engine.ts";
import type { Documents } from "../documents/documents.ts";
import { fmtBytes } from "../documents/documents.ts";
import { Estate, fullName, nowIso, type Actor } from "./store.ts";

export const VAULT_FOLDER = "Estate vault";
export const VAULT_KINDS = ["will", "trust", "financial_poa", "healthcare_poa", "living_will", "dnr", "deed", "insurance_policy", "statement", "beneficiary_form", "tax_return", "id_document", "funeral_wishes", "letter_of_instruction", "other"] as const;
export const RELEASE_ON = ["never", "now", "incapacity", "death"] as const;
const DEFAULT_QUOTA_MB = 5120;

/** Firm-wide settings kept in estate_acq_settings. */
export function getSetting<T>(db: DB, key: string, fallback: T): T {
  const r = db.prepare("SELECT value FROM estate_acq_settings WHERE key = ?").get(key) as any;
  return r ? (JSON.parse(r.value) as T) : fallback;
}
export function setSetting(db: DB, key: string, value: unknown, userId: number | null) {
  db.prepare("INSERT INTO estate_acq_settings (key, value, updated_by, updated_at) VALUES (?,?,?,?) ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at").run(
    key,
    JSON.stringify(value),
    userId,
    nowIso(),
  );
}
export const quotaBytes = (db: DB) => Math.max(1, Number(getSetting(db, "vault_quota_mb", DEFAULT_QUOTA_MB))) * 1024 * 1024;

export class Vault {
  db: DB;
  est: Estate;
  docs: Documents;
  engine: Engine;
  constructor(db: DB, engine: Engine, docs: Documents, est = new Estate(db)) {
    this.db = db;
    this.engine = engine;
    this.docs = docs;
    this.est = est;
  }

  /** The household's matter, creating and linking one if it has none. */
  ensureMatter(householdId: number, actor: Actor): number {
    const h = this.est.household(householdId);
    if (h.matterId) return h.matterId;
    const client = this.est.clients(householdId)[0];
    // File it under the firm's estate-planning practice area (so it gets a stage), with the person
    // uploading as responsible attorney when that is their usual role.
    const area = this.db.prepare("SELECT id FROM practice_areas WHERE name LIKE '%estate%' ORDER BY id LIMIT 1").get() as any;
    const me = actor.userId ? (this.db.prepare("SELECT default_role FROM users WHERE id = ?").get(actor.userId) as any) : null;
    const roles = me?.default_role ? { [me.default_role]: actor.userId } : undefined;
    const id = this.engine.createMatter({ name: `Estate plan: ${h.name}`, clientId: client?.contactId ?? null, practiceAreaId: area?.id ?? null, roles, description: "Opened automatically to hold this client file's vault documents." } as any, actor.userId);
    this.est.updateHousehold(householdId, { matterId: id }, actor);
    return id;
  }

  /** Bytes used by every version of every file in this household's vault. */
  usage(householdId: number) {
    const r = this.db
      .prepare(
        `SELECT COUNT(DISTINCT v.document_id) AS files, COUNT(v.id) AS versions, COALESCE(SUM(v.size), 0) AS bytes
           FROM estate_vault_items i JOIN doc_versions v ON v.document_id = i.document_id
          WHERE i.household_id = ? AND i.deleted_at IS NULL`,
      )
      .get(householdId) as any;
    const limit = quotaBytes(this.db);
    return { files: r.files, versions: r.versions, bytes: r.bytes, limitBytes: limit, used: fmtBytes(r.bytes), limit: fmtBytes(limit), pct: Math.min(100, Math.round((r.bytes / limit) * 1000) / 10) };
  }

  private checkQuota(householdId: number, adding: number) {
    const u = this.usage(householdId);
    if (u.bytes + adding > u.limitBytes) throw new EngineError(`This client's vault would go over its ${u.limit} limit (${u.used} used). An administrator can raise the limit in Estate settings.`, 413);
  }

  private checkRelease(householdId: number, input: any) {
    if (input.releaseOn !== undefined && !RELEASE_ON.includes(input.releaseOn)) throw new EngineError("Release must be never, now, incapacity or death");
    if (input.releaseTo !== undefined) {
      const ids = typeof input.releaseTo === "string" ? JSON.parse(input.releaseTo) : input.releaseTo;
      if (!Array.isArray(ids) || ids.some((x: any) => !Number.isInteger(Number(x)))) throw new EngineError("releaseTo must be a list of people");
      for (const pid of ids) if (!this.db.prepare("SELECT 1 FROM estate_people WHERE id = ? AND household_id = ?").get(Number(pid), householdId)) throw new EngineError("Release to: that person isn't in this client file");
      input.releaseTo = ids.map(Number);
    }
  }

  /** Vault items with their file details. */
  items(householdId: number) {
    const rows = this.est.list(householdId, "vault");
    return rows.map((it: any) => {
      if (!it.documentId) return { ...it, file: null };
      const d = this.db
        .prepare("SELECT d.name, d.deleted_at, v.size, v.mime, v.version, v.uploaded_at, v.sha256 FROM doc_documents d LEFT JOIN doc_versions v ON v.id = d.current_version_id WHERE d.id = ?")
        .get(it.documentId) as any;
      return { ...it, file: d && !d.deleted_at ? { name: d.name, size: d.size, mime: d.mime, version: d.version, uploadedAt: d.uploaded_at, sha256: d.sha256 } : null };
    });
  }

  /** Add an item, with or without a file. */
  add(householdId: number, input: any, file: { filename: string; data: Buffer } | null, actor: Actor) {
    this.checkRelease(householdId, input);
    let documentId: number | null = null;
    if (file) {
      this.checkQuota(householdId, file.data.length);
      const matterId = this.ensureMatter(householdId, actor);
      const doc = this.docs.upload({ matterId, filename: file.filename, data: file.data, folder: VAULT_FOLDER, category: "Estate vault", onConflict: "rename", userId: actor.userId });
      documentId = doc.id;
    }
    const title = String(input.title ?? "").trim() || (file ? file.filename.replace(/\.[^.]+$/, "") : "");
    const item = this.est.create(householdId, "vault", { ...input, title, kind: input.kind || "other", documentId }, actor);
    if (file) this.est.log(householdId, actor, "upload", `vault:${item.id}`);
    return this.items(householdId).find((x: any) => x.id === item.id);
  }

  /** A new version of an item's file (or its first file). */
  replaceFile(householdId: number, itemId: number, file: { filename: string; data: Buffer }, actor: Actor) {
    const it = this.est.get(householdId, "vault", itemId);
    this.checkQuota(householdId, file.data.length);
    if (it.documentId && this.db.prepare("SELECT 1 FROM doc_documents WHERE id = ? AND deleted_at IS NULL").get(it.documentId)) {
      this.docs.addVersion(it.documentId, { filename: file.filename, data: file.data, userId: actor.userId, note: "New version from the estate vault" });
    } else {
      const matterId = this.ensureMatter(householdId, actor);
      const doc = this.docs.upload({ matterId, filename: file.filename, data: file.data, folder: VAULT_FOLDER, category: "Estate vault", onConflict: "rename", userId: actor.userId });
      this.est.update(householdId, "vault", itemId, { documentId: doc.id }, actor);
    }
    this.est.log(householdId, actor, "upload", `vault:${itemId}`);
    return this.items(householdId).find((x: any) => x.id === itemId);
  }

  update(householdId: number, itemId: number, input: any, actor: Actor) {
    this.checkRelease(householdId, input);
    const { documentId: _ignored, ...rest } = input ?? {};
    this.est.update(householdId, "vault", itemId, rest, actor);
    return this.items(householdId).find((x: any) => x.id === itemId);
  }

  /** The file's bytes, with the look logged. */
  download(householdId: number, itemId: number, actor: Actor, opts: { inline?: boolean; version?: number | null } = {}) {
    const it = this.est.get(householdId, "vault", itemId);
    if (!it.documentId) throw new EngineError("No file is stored for this item", 404);
    const f = this.docs.download(it.documentId, { userId: actor.userId, action: opts.inline ? "view" : "download", version: opts.version ?? null });
    this.est.log(householdId, actor, opts.inline ? "view" : "download", `vault:${itemId}`);
    return f;
  }

  /** Record that an item was given to someone (by email, in person, by mail...). */
  recordRelease(householdId: number, itemId: number, input: { personId: number; method?: string; note?: string }, actor: Actor) {
    this.est.get(householdId, "vault", itemId);
    const p = this.est.get(householdId, "people", Number(input.personId));
    const method = ["email", "in_person", "mail", "portal", "other"].includes(String(input.method)) ? input.method : "other";
    this.est.log(householdId, actor, `release:${method}`, `vault:${itemId}>person:${p.id}`);
    if (input.note) this.db.prepare("UPDATE estate_vault_items SET notes = trim(COALESCE(notes,'') || char(10) || ?), updated_at = ? WHERE id = ?").run(`${nowIso().slice(0, 10)} released to ${fullName(p)} (${method}): ${String(input.note).slice(0, 500)}`, nowIso(), itemId);
    return { ok: true };
  }

  /**
   * Who would receive what. For each person named on any item or as a fiduciary: each item, and
   * whether it is released now, and if not, what has to happen first. assume: pretend these
   * events were recorded ("death:12", "incapacity:12") to preview.
   */
  release(householdId: number, assume: string[] = []) {
    const people = this.est.list(householdId, "people");
    const byId = new Map<number, any>(people.map((p: any) => [p.id, p]));
    const clients = people.filter((p: any) => p.role === "client" || p.role === "spouse");
    const state = new Map<number, { dead: string | null; incapacitated: string | null }>();
    for (const c of clients) state.set(c.id, { dead: c.deceasedOn ?? null, incapacitated: c.incapacitatedOn ?? null });
    const assumed: string[] = [];
    for (const a of assume) {
      const [ev, idStr] = String(a).split(":");
      const s = state.get(Number(idStr));
      if (!s || !["death", "incapacity"].includes(ev)) continue;
      if (ev === "death") s.dead ??= "assumed";
      else s.incapacitated ??= "assumed";
      assumed.push(`${ev === "death" ? "death" : "incapacity"} of ${fullName(byId.get(Number(idStr)))}`);
    }
    const items = this.items(householdId);
    const subjects = (it: any) => (it.ownerPersonId && state.has(it.ownerPersonId) ? [it.ownerPersonId] : clients.map((c: any) => c.id));
    const status = (it: any) => {
      if (it.releaseOn === "never") return { released: false, when: "Not released (the firm keeps it)" };
      if (it.releaseOn === "now") return { released: true, when: "Released now" };
      const ids = subjects(it);
      const names = ids.map((id: number) => byId.get(id)?.firstName).filter(Boolean).join(" or ");
      if (it.releaseOn === "death") {
        const hit = ids.find((id: number) => state.get(id)?.dead);
        const pv = hit != null && state.get(hit)!.dead === "assumed";
        return hit ? { released: true, preview: pv, when: `Released: ${byId.get(hit).firstName} has died${pv ? " (preview)" : ""}` } : { released: false, when: `On the death of ${names}` };
      }
      // Incapacity releases also apply after death (the person can no longer act for themselves).
      const hit = ids.find((id: number) => state.get(id)?.incapacitated || state.get(id)?.dead);
      if (hit) {
        const s = state.get(hit)!;
        const how = s.incapacitated ? "is incapacitated" : "has died";
        const pv = (s.incapacitated ?? s.dead) === "assumed";
        return { released: true, preview: pv, when: `Released: ${byId.get(hit).firstName} ${how}${pv ? " (preview)" : ""}` };
      }
      return { released: false, when: `On the incapacity of ${names}` };
    };
    const fidRows = this.est.list(householdId, "fiduciaries");
    const recipients = new Set<number>();
    for (const it of items) for (const pid of it.releaseTo ?? []) recipients.add(Number(pid));
    for (const f of fidRows) recipients.add(f.personId);
    const out = [...recipients]
      .map((pid) => byId.get(pid))
      .filter(Boolean)
      .map((p: any) => {
        const roles = fidRows.filter((f: any) => f.personId === p.id).map((f: any) => ({ role: f.role, forPersonId: f.forPersonId, forName: byId.get(f.forPersonId)?.firstName ?? "", rank: f.rank }));
        const theirs = items
          .filter((it: any) => (it.releaseTo ?? []).map(Number).includes(p.id))
          .map((it: any) => ({ id: it.id, title: it.title, kind: it.kind, hasFile: !!it.file, originalLocation: it.originalLocation, releaseOn: it.releaseOn, ...status(it) }));
        return { personId: p.id, name: fullName(p), relationship: p.relationship, email: p.email, phone: p.phone, roles, items: theirs, releasedCount: theirs.filter((x: any) => x.released).length };
      })
      .sort((a, b) => b.items.length - a.items.length || a.name.localeCompare(b.name));
    const events = clients.flatMap((c: any) => [c.deceasedOn ? `${c.firstName} died ${c.deceasedOn}` : null, c.incapacitatedOn ? `${c.firstName} incapacitated ${c.incapacitatedOn}` : null]).filter(Boolean);
    return { events, assumed, clients: clients.map((c: any) => ({ id: c.id, name: fullName(c), firstName: c.firstName, deceasedOn: c.deceasedOn, incapacitatedOn: c.incapacitatedOn })), recipients: out, unassigned: items.filter((it: any) => it.releaseOn !== "never" && !(it.releaseTo ?? []).length).map((it: any) => ({ id: it.id, title: it.title, releaseOn: it.releaseOn })) };
  }

  // ---------------------------------------------------------------- emergency card

  cards(householdId: number) {
    return (this.db.prepare("SELECT c.*, u.name AS created_by_name FROM estate_emergency_cards c LEFT JOIN users u ON u.id = c.created_by WHERE c.household_id = ? ORDER BY c.id DESC").all(householdId) as any[]).map((r) => ({
      id: r.id,
      personId: r.person_id,
      medicalNotes: r.medical_notes,
      createdAt: r.created_at,
      createdByName: r.created_by_name,
      revokedAt: r.revoked_at,
      active: !r.revoked_at,
    }));
  }

  /** A new card for a client. Any earlier card for the same person stops working. */
  newCard(householdId: number, personId: number, input: { medicalNotes?: string | null }, actor: Actor) {
    const p = this.est.get(householdId, "people", personId);
    if (p.role !== "client" && p.role !== "spouse") throw new EngineError("Emergency cards are for the clients themselves");
    const now = nowIso();
    this.db.prepare("UPDATE estate_emergency_cards SET revoked_at = ? WHERE person_id = ? AND revoked_at IS NULL").run(now, personId);
    const token = randomBytes(18).toString("base64url");
    const notes = input.medicalNotes ? String(input.medicalNotes).slice(0, 500) : null;
    const r = this.db.prepare("INSERT INTO estate_emergency_cards (household_id, person_id, token, medical_notes, created_by, created_at) VALUES (?,?,?,?,?,?)").run(householdId, personId, token, notes, actor.userId ?? null, now);
    this.est.log(householdId, actor, "emergency_card_issued", `person:${personId}`);
    return { id: Number(r.lastInsertRowid) };
  }

  revokeCard(householdId: number, cardId: number, actor: Actor) {
    const r = this.db.prepare("UPDATE estate_emergency_cards SET revoked_at = ? WHERE id = ? AND household_id = ? AND revoked_at IS NULL").run(nowIso(), cardId, householdId);
    if (!r.changes) throw new EngineError("No such active card", 404);
    this.est.log(householdId, actor, "emergency_card_revoked", `card:${cardId}`);
    return { ok: true };
  }

  cardRow(householdId: number, cardId: number) {
    const r = this.db.prepare("SELECT * FROM estate_emergency_cards WHERE id = ? AND household_id = ?").get(cardId, householdId) as any;
    if (!r) throw new EngineError("No such card", 404);
    return r;
  }

  /** What the card and its page show: health care agents, where the documents are, key contacts. */
  cardFacts(householdId: number, personId: number, medicalNotes: string | null) {
    const people = this.est.list(householdId, "people");
    const byId = new Map<number, any>(people.map((p: any) => [p.id, p]));
    const me = byId.get(personId);
    const fids = this.est.list(householdId, "fiduciaries").filter((f: any) => f.forPersonId === personId);
    const contact = (pid: number) => {
      const p = byId.get(pid);
      return { name: fullName(p), relationship: p?.relationship ?? null, phone: p?.phone ?? null, email: p?.email ?? null };
    };
    const agents = fids.filter((f: any) => f.role === "healthcare_agent").sort((a: any, b: any) => a.rank - b.rank).map((f: any) => ({ ...contact(f.personId), rank: f.rank }));
    const financial = fids.filter((f: any) => f.role === "financial_agent").sort((a: any, b: any) => a.rank - b.rank).map((f: any) => ({ ...contact(f.personId), rank: f.rank }));
    const items = this.est.list(householdId, "vault").filter((it: any) => !it.ownerPersonId || it.ownerPersonId === personId);
    const where = (kinds: string[]) => items.filter((it: any) => kinds.includes(it.kind)).map((it: any) => ({ title: it.title, location: it.originalLocation || "Ask the law firm" }));
    const answers = this.est.answers(householdId);
    const spouse = people.find((p: any) => (p.role === "client" || p.role === "spouse") && p.id !== personId);
    const firm = this.firm();
    return {
      name: fullName(me),
      dob: me?.dob ?? null,
      healthcareAgents: agents,
      financialAgents: financial,
      documents: [...where(["healthcare_poa"]), ...where(["living_will"]), ...where(["dnr"]), ...where(["financial_poa"])],
      contacts: [spouse ? { name: fullName(spouse), relationship: "Spouse", phone: spouse.phone ?? null, email: spouse.email ?? null } : null].filter(Boolean),
      organDonor: answers[`health.organ_donor@${personId}`] ?? answers["health.organ_donor"] ?? null,
      medicalNotes,
      firm,
    };
  }

  firm() {
    let r: any = null;
    try {
      r = this.db.prepare("SELECT firm_name, firm_address FROM billing_settings WHERE id = 1").get();
    } catch {
      /* billing tables not present */
    }
    return { name: r?.firm_name || "Your law firm", address: String(r?.firm_address || "").replace(/\s*\n\s*/g, ", ") };
  }

  /** The public page for a scanned card: the token is the secret. Each view is logged. */
  publicCard(token: string, ip: string | null) {
    const r = this.db.prepare("SELECT c.*, h.deleted_at AS h_deleted FROM estate_emergency_cards c JOIN estate_households h ON h.id = c.household_id WHERE c.token = ?").get(String(token)) as any;
    if (!r || r.revoked_at || r.h_deleted) return null;
    this.est.log(r.household_id, { userId: null, viaPortal: true, ip }, "emergency_card_viewed", `person:${r.person_id}`);
    return { ...this.cardFacts(r.household_id, r.person_id, r.medical_notes), issuedOn: String(r.created_at).slice(0, 10) };
  }
}
