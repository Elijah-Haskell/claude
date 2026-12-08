// Acquisition runs and their proposals. Every importer (CSV, password manager, document
// extraction, Plaid, county records) produces proposals; nothing reaches the client file until
// someone at the firm accepts a proposal. Accepting writes through the household store (so the
// usual checks apply) and stamps source + source_ref ("acq:<run>:<proposal>") on the record.

import type { DB } from "../../db.ts";
import { EngineError } from "../../engine.ts";
import { Estate, nowIso, type Actor, type EntityName } from "../store.ts";
import { open, seal, canStoreSecrets } from "../crypto.ts";
import { ACQUISITION_SOURCES } from "../schema.ts";

export type ProposalKind = "asset" | "debt" | "digital" | "person";
export interface Proposal {
  id: string; // "p1", "p2"... unique within a run
  kind: ProposalKind;
  /** create a new record, or fill in fields of an existing one (targetId) */
  action?: "create" | "update";
  targetId?: number | null;
  data: Record<string, any>; // camelCase fields as the store takes them
  /** A password from a password-manager import, already encrypted (seal). Never sent to the browser. */
  secretEnc?: string | null;
  confidence: number; // 0..1
  evidence?: string | null; // the snippet the value came from
  note?: string | null; // why we think so, or what to check
  decision?: "accepted" | "rejected" | null;
  resultId?: number | null;
  decidedBy?: number | null;
  decidedAt?: string | null;
  duplicateOf?: number | null; // an existing record that looks the same
}

const ENTITY: Record<ProposalKind, EntityName> = { asset: "assets", debt: "debts", digital: "digital", person: "people" };
const SOURCE_FOR_STORE: Record<string, string> = { csv: "csv", document_extraction: "document_extraction", plaid: "plaid", county_records: "county_records", password_manager: "password_manager", clio: "clio", manual: "manual" };

/** A one-line description of a proposal, for lists and the activity log. */
export function proposalTitle(p: Proposal): string {
  const d = p.data;
  switch (p.kind) {
    case "asset":
      return [d.description, d.institution, d.accountLast4 ? `••${d.accountLast4}` : null].filter(Boolean).join(" · ");
    case "debt":
      return [d.creditor, d.accountLast4 ? `••${d.accountLast4}` : null].filter(Boolean).join(" · ");
    case "digital":
      return [d.service, d.username].filter(Boolean).join(" · ");
    case "person":
      return [d.firstName, d.lastName].filter(Boolean).join(" ") || d.organization || "Person";
  }
}

function camelRow(r: any) {
  const o: any = {};
  for (const [k, v] of Object.entries(r)) o[k.replace(/_([a-z])/g, (_, c) => c.toUpperCase())] = v;
  return o;
}

export class Acquisitions {
  db: DB;
  est: Estate;
  constructor(db: DB, est = new Estate(db)) {
    this.db = db;
    this.est = est;
  }

  /** Start a run with its proposals. Duplicates of existing records are flagged, not dropped. */
  create(householdId: number, input: { source: string; label: string; documentId?: number | null; proposals: Proposal[]; error?: string | null }, actor: Actor) {
    this.est.household(householdId);
    if (!ACQUISITION_SOURCES.includes(input.source as any)) throw new EngineError("Unknown source");
    const proposals = input.proposals.map((p, i) => ({ action: "create" as const, decision: null, ...p, id: `p${i + 1}` }));
    for (const p of proposals) p.duplicateOf ??= this.findDuplicate(householdId, p);
    const now = nowIso();
    const status = input.error ? "failed" : proposals.length ? "review" : "accepted";
    const r = this.db
      .prepare("INSERT INTO estate_acquisitions (household_id, source, status, document_id, label, proposals, error, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)")
      .run(householdId, input.source, status, input.documentId ?? null, input.label.slice(0, 300), JSON.stringify(proposals), input.error ?? null, actor.userId ?? null, now, now);
    this.est.log(householdId, actor, "acquisition_run", `acquisition:${r.lastInsertRowid}`);
    return this.get(householdId, Number(r.lastInsertRowid));
  }

  private row(householdId: number, id: number) {
    const r = this.db.prepare("SELECT a.*, u.name AS created_by_name FROM estate_acquisitions a LEFT JOIN users u ON u.id = a.created_by WHERE a.id = ? AND a.household_id = ?").get(id, householdId) as any;
    if (!r) throw new EngineError("No such import", 404);
    return r;
  }

  /** For the browser: proposals without encrypted secrets, with a hasSecret flag. */
  private out(r: any) {
    const o = camelRow(r);
    const ps: Proposal[] = JSON.parse(r.proposals);
    o.proposals = ps.map(({ secretEnc, ...p }) => ({ ...p, title: proposalTitle(p as Proposal), hasSecret: !!secretEnc }));
    o.counts = {
      total: ps.length,
      pending: ps.filter((p) => !p.decision).length,
      accepted: ps.filter((p) => p.decision === "accepted").length,
      rejected: ps.filter((p) => p.decision === "rejected").length,
    };
    return o;
  }

  get(householdId: number, id: number) {
    return this.out(this.row(householdId, id));
  }

  list(householdId: number) {
    return (this.db.prepare("SELECT a.*, u.name AS created_by_name FROM estate_acquisitions a LEFT JOIN users u ON u.id = a.created_by WHERE a.household_id = ? ORDER BY a.id DESC").all(householdId) as any[]).map((r) => this.out(r));
  }

  remove(householdId: number, id: number, actor: Actor) {
    const r = this.row(householdId, id);
    const ps: Proposal[] = JSON.parse(r.proposals);
    if (ps.some((p) => p.decision === "accepted")) throw new EngineError("Some proposals from this import were accepted; it is kept as the record of where that data came from", 409);
    this.db.prepare("DELETE FROM estate_acquisitions WHERE id = ?").run(id);
    this.est.log(householdId, actor, "acquisition_deleted", `acquisition:${id}`);
    return { ok: true };
  }

  /** Something already in the file that the proposal seems to repeat. */
  findDuplicate(householdId: number, p: Proposal): number | null {
    if (p.action === "update") return null;
    const d = p.data;
    const norm = (s: any) => String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
    if (p.kind === "asset") {
      const rows = this.est.list(householdId, "assets");
      const hit = rows.find(
        (a: any) =>
          (d.accountLast4 && a.accountLast4 === d.accountLast4 && (!d.institution || !a.institution || norm(a.institution).slice(0, 5) === norm(d.institution).slice(0, 5))) ||
          (d.parcelId && a.parcelId && norm(a.parcelId) === norm(d.parcelId)) ||
          (!d.accountLast4 && norm(a.description) === norm(d.description) && norm(a.institution) === norm(d.institution)),
      );
      return hit?.id ?? null;
    }
    if (p.kind === "debt") {
      const hit = this.est.list(householdId, "debts").find((x: any) => norm(x.creditor) === norm(d.creditor) && (x.accountLast4 ?? "") === (d.accountLast4 ?? ""));
      return hit?.id ?? null;
    }
    if (p.kind === "digital") {
      const hit = this.est.list(householdId, "digital").find((x: any) => norm(x.service) === norm(d.service) && norm(x.username) === norm(d.username));
      return hit?.id ?? null;
    }
    const hit = this.est.list(householdId, "people").find((x: any) => norm(x.firstName) === norm(d.firstName) && norm(x.lastName) === norm(d.lastName) && (d.firstName || d.lastName));
    return hit?.id ?? null;
  }

  /**
   * Accept or reject proposals. decisions: [{id, decision: 'accepted'|'rejected', data?: edits}]
   * Accepting writes the record (create, or update of targetId). Each accepted proposal is
   * written on its own: one bad proposal is reported and left undecided, the rest still go in.
   */
  decide(householdId: number, id: number, decisions: { id: string; decision: "accepted" | "rejected"; data?: Record<string, any>; storeSecret?: boolean }[], actor: Actor) {
    const r = this.row(householdId, id);
    const ps: Proposal[] = JSON.parse(r.proposals);
    const errors: { id: string; error: string }[] = [];
    for (const dec of decisions ?? []) {
      const p = ps.find((x) => x.id === dec.id);
      if (!p) {
        errors.push({ id: dec.id, error: "No such proposal" });
        continue;
      }
      if (p.decision === "accepted") {
        errors.push({ id: p.id, error: "Already accepted" });
        continue;
      }
      if (dec.decision === "rejected") {
        p.decision = "rejected";
        p.decidedBy = actor.userId ?? null;
        p.decidedAt = nowIso();
        p.secretEnc = null; // a rejected password is not kept
        continue;
      }
      if (dec.decision !== "accepted") {
        errors.push({ id: p.id, error: "Decision must be accepted or rejected" });
        continue;
      }
      try {
        const data = { ...p.data, ...(dec.data ?? {}) };
        const entity = ENTITY[p.kind];
        const ref = `acq:${id}:${p.id}`;
        if (p.kind !== "person") data.source = SOURCE_FOR_STORE[r.source] ?? "manual";
        if (p.kind === "asset") data.sourceRef = data.sourceRef ?? ref;
        if (p.kind === "person" && !data.role) data.role = "other";
        if (p.kind === "digital" && p.secretEnc && dec.storeSecret !== false && canStoreSecrets()) data.secret = open(p.secretEnc);
        if (p.kind === "person") {
          const note = `Added from an import (${r.label})`;
          data.notes = data.notes ? `${data.notes}\n${note}` : note;
        }
        const saved =
          p.action === "update" && p.targetId
            ? this.est.update(householdId, entity, p.targetId, data, actor)
            : this.est.create(householdId, entity, data, actor);
        p.decision = "accepted";
        p.resultId = saved.id;
        p.decidedBy = actor.userId ?? null;
        p.decidedAt = nowIso();
        p.secretEnc = null; // now stored on the record (or dropped)
        if (dec.data) p.data = data;
      } catch (e: any) {
        errors.push({ id: p.id, error: e.message });
      }
    }
    const pending = ps.filter((p) => !p.decision).length;
    const accepted = ps.filter((p) => p.decision === "accepted").length;
    const status = pending ? "review" : accepted ? "accepted" : "rejected";
    this.db.prepare("UPDATE estate_acquisitions SET proposals = ?, status = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(ps), status, nowIso(), id);
    if (decisions?.length) this.est.log(householdId, actor, "acquisition_review", `acquisition:${id}`);
    return { ...this.get(householdId, id), errors };
  }
}

/** Encrypt a password for a proposal, or null when the firm hasn't opted in or there is no key. */
export function maybeSeal(secret: string | null | undefined, optIn: boolean): string | null {
  if (!optIn || !secret || !canStoreSecrets()) return null;
  return seal(secret);
}
