// The drafting service: generate drafts from a client file, detect stale drafts, attorney
// approval, the status flow (draft -> attorney_approved -> sent_for_signing -> signed, and
// superseded), the execution checklist, and saving an approved draft into the documents store.
//
// Kansas UPL: nothing here is reachable from the client portal, and nothing can be saved to the
// matter's documents or marked for signing until an attorney (role attorney or admin) approves it.

import { createHash } from "node:crypto";
import type { DB } from "../../db.ts";
import { EngineError } from "../../engine.ts";
import { roleOf } from "../../auth/access.ts";
import { Estate, nowIso, type Actor } from "../store.ts";
import { DRAFT_TYPES } from "../schema.ts";
import { expand, type Out } from "./engine.ts";
import { buildModel, DEFAULT_OPTIONS, type Options } from "./model.ts";
import { EXECUTION } from "./rules.ts";
import { TEMPLATES, docLabel } from "./templates/index.ts";
import { validate, warningsFor, witnessProblems, type Warning } from "./validators.ts";
import { toHtml, standaloneHtml, type RenderOpts } from "./html.ts";
import { toDocx } from "./docx.ts";

const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const STATUSES = ["draft", "attorney_approved", "sent_for_signing", "signed", "superseded"];

/** Keys that change on every save and say nothing about the plan. */
const VOLATILE = new Set(["createdAt", "updatedAt", "deletedAt", "submittedAt", "nextReviewOn", "status", "ownerName", "matterName", "matterId", "hasPortalLink", "portalTokenExpires", "reviewFrequency", "questionnaireId", "adminStatus", "dodValueSource", "source", "sourceRef"]);
function canonical(v: any): any {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === "object") {
    const o: any = {};
    for (const k of Object.keys(v).sort()) if (!VOLATILE.has(k)) o[k] = canonical(v[k]);
    return o;
  }
  return v;
}

/** Hash of everything a draft is built from: the plan data, the template version and the options. */
export function dataHash(bundle: any, type: string, personId: number, assetId: number | null, options: Options): string {
  const t = TEMPLATES[type];
  const subset = { household: { name: bundle.household?.name, county: bundle.household?.county }, people: bundle.people, fiduciaries: bundle.fiduciaries, gifts: bundle.gifts, assets: bundle.assets, debts: bundle.debts, digital: bundle.digital, answers: bundle.answers };
  return createHash("sha256")
    .update(JSON.stringify(canonical({ subset, type, version: t?.version, personId, assetId, options: { ...DEFAULT_OPTIONS, ...options } })))
    .digest("hex");
}

export interface ExecutionState {
  items: Record<string, { done: boolean; by: number | null; at: string }>;
  witnesses: string[];
  notary: string;
  method: "witnesses" | "notary" | "";
  signedOn: string | null;
  recordedOn: string | null;
  recording: string;
  meetingOn: string | null;
}
const emptyExecution = (): ExecutionState => ({ items: {}, witnesses: ["", ""], notary: "", method: "", signedOn: null, recordedOn: null, recording: "", meetingOn: null });

export interface GenerateInput {
  personId: number;
  types: string[];
  options?: Options;
  /** For tod_deed: which real-estate assets (default: every Kansas parcel the client owns). */
  assetIds?: number[];
}

export class Drafting {
  db: DB;
  est: Estate;
  today: () => string;
  constructor(db: DB, opts: { today?: () => string } = {}) {
    this.db = db;
    this.est = new Estate(db);
    this.today = opts.today ?? (() => new Date().toISOString().slice(0, 10));
  }

  // ---------------------------------------------------------------- catalogue and checks
  catalog() {
    return DRAFT_TYPES.map((t) => {
      const tpl = TEMPLATES[t];
      const e = EXECUTION[t];
      return { type: t, label: docLabel(t), version: tpl.version, perAsset: !!tpl.perAsset, sources: tpl.sources, execution: e };
    });
  }

  check(hid: number, personId: number, options: Options = {}) {
    const bundle = this.est.bundle(hid);
    const m = buildModel(bundle, personId, this.today(), options);
    // The small-estate checks matter only after a death, or when that worksheet is drafted.
    const warnings = validate(m).filter((w) => m.deceasedOn || !(w.docs.length === 1 && w.docs[0] === "small_estate_affidavit"));
    return { warnings, realEstate: m.kansasRealEstate.map((a) => ({ id: a.id, description: a.description, county: a.kansasCounty ?? a.county, hasLegalDescription: !!a.legalDescription })), outOfState: m.realEstate.filter((a) => a.state && a.state !== "KS").map((a) => ({ id: a.id, description: a.description, state: a.state })) };
  }

  // ---------------------------------------------------------------- building
  private build(bundle: any, type: string, personId: number, assetId: number | null, options: Options, draftTypes: string[]) {
    const tpl = TEMPLATES[type];
    if (!tpl) throw new EngineError(`Unknown document type ${type}`);
    const m: any = buildModel(bundle, personId, this.today(), options);
    m.draftTypes = draftTypes;
    if (tpl.perAsset) {
      m.asset = m.realEstate.find((a: any) => a.id === assetId);
      if (!m.asset) throw new EngineError("Choose a real-estate asset owned by this client for the transfer-on-death deed");
      if (m.asset.state && m.asset.state !== "KS") throw new EngineError(`"${m.asset.description}" is outside Kansas; a Kansas transfer-on-death deed can't be used for it`);
    }
    const { blocks, missing } = expand(tpl.blocks(m), m);
    let warnings: Warning[] = warningsFor(validate(m), type);
    if (tpl.perAsset) {
      const others = m.realEstate.filter((a: any) => a.id !== assetId).map((a: any) => `"${a.description}"`);
      warnings = warnings.filter((w) => !others.some((o: string) => w.message.includes(o)));
    }
    if (missing.length) warnings.unshift({ level: "error", code: "missing_fields", message: `Missing from the client file, shown as blanks in the draft: ${[...new Set(missing)].join(", ")}.`, docs: [type] });
    const placeholders = blocks.filter((b) => b.t === "placeholder").length;
    if (placeholders)
      warnings.unshift({ level: "warning", code: "statutory_placeholders", message: `${placeholders} passage${placeholders === 1 ? "" : "s"} must be filled with the official statutory or Judicial Council text before use (highlighted in the draft). The tool does not paraphrase statutory forms.`, docs: [type] });
    const title = tpl.title(m);
    return { tpl, blocks, warnings, placeholders, title, hash: dataHash(bundle, type, personId, assetId, options) };
  }

  private render(blocks: Out[], approved: boolean, title: string, version: string, generatedAt: string): string {
    return toHtml(blocks, { approved, title, version, generatedAt });
  }

  private event(draftId: number, userId: number | null, action: string, detail = "") {
    this.db.prepare("INSERT INTO estate_draft_events (draft_id, at, user_id, action, detail) VALUES (?, ?, ?, ?, ?)").run(draftId, nowIso(), userId, action, detail);
  }

  generate(hid: number, input: GenerateInput, actor: Actor) {
    const bundle = this.est.bundle(hid);
    const personId = Number(input.personId);
    const types = [...new Set((input.types ?? []).map(String))];
    if (!types.length) throw new EngineError("Choose at least one document");
    for (const t of types) if (!TEMPLATES[t]) throw new EngineError(`Unknown document type ${t}`);
    const options = sanitizeOptions(input.options);
    const existing = this.listRaw(hid).filter((d) => d.for_person_id === personId && d.status !== "superseded").map((d) => d.doc_type);
    const draftTypes = [...new Set([...existing, ...types])];
    const created: any[] = [];
    for (const type of types) {
      const tpl = TEMPLATES[type];
      let assetIds: (number | null)[] = [null];
      if (tpl.perAsset) {
        const m = buildModel(bundle, personId, this.today(), options);
        const allowed = m.kansasRealEstate.map((a) => a.id);
        assetIds = input.assetIds?.length ? input.assetIds.map(Number).filter((id) => m.realEstate.some((a) => a.id === id)) : allowed;
        if (!assetIds.length) throw new EngineError("This client owns no Kansas real estate for a transfer-on-death deed");
      }
      for (const assetId of assetIds) created.push(this.create(hid, bundle, type, personId, assetId, options, draftTypes, actor));
    }
    this.est.touch(hid);
    return created;
  }

  private create(hid: number, bundle: any, type: string, personId: number, assetId: number | null, options: Options, draftTypes: string[], actor: Actor, replacing?: number) {
    const b = this.build(bundle, type, personId, assetId, options, draftTypes);
    const now = nowIso();
    const execution = emptyExecution();
    const r = this.db
      .prepare(
        "INSERT INTO estate_drafts (household_id, for_person_id, doc_type, template_version, status, body, warnings, execution, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)",
      )
      .run(hid, personId, type, b.tpl.version, this.render(b.blocks, false, b.title, b.tpl.version, now), JSON.stringify(b.warnings), JSON.stringify(execution), actor.userId, now, now);
    const id = Number(r.lastInsertRowid);
    this.db
      .prepare("INSERT INTO estate_draft_meta (draft_id, title, asset_id, options, data_hash, blocks, placeholders, sources) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, b.title, assetId, JSON.stringify(options), b.hash, JSON.stringify(b.blocks), b.placeholders, JSON.stringify(b.tpl.sources));
    this.event(id, actor.userId, "generated", replacing ? `Regenerated from draft #${replacing}` : `Template ${b.tpl.version}`);
    return this.get(hid, id);
  }

  // ---------------------------------------------------------------- reading
  private listRaw(hid: number): any[] {
    return this.db
      .prepare("SELECT d.*, m.title, m.asset_id, m.options, m.data_hash, m.placeholders, m.sources FROM estate_drafts d JOIN estate_draft_meta m ON m.draft_id = d.id WHERE d.household_id = ? ORDER BY d.id DESC")
      .all(hid) as any[];
  }

  private out(r: any, bundle: any, full: boolean) {
    const options = JSON.parse(r.options || "{}");
    let currentHash: string | null = null;
    try {
      currentHash = dataHash(bundle, r.doc_type, r.for_person_id, r.asset_id ?? null, options);
    } catch {
      currentHash = null;
    }
    const warnings: Warning[] = JSON.parse(r.warnings || "[]");
    const o: any = {
      id: r.id,
      householdId: r.household_id,
      forPersonId: r.for_person_id,
      docType: r.doc_type,
      label: docLabel(r.doc_type),
      title: r.title,
      assetId: r.asset_id ?? null,
      templateVersion: r.template_version,
      status: r.status,
      stale: ["draft", "attorney_approved", "sent_for_signing"].includes(r.status) && currentHash !== r.data_hash,
      warningCounts: { error: warnings.filter((w) => w.level === "error").length, warning: warnings.filter((w) => w.level === "warning").length, info: warnings.filter((w) => w.level === "info").length },
      placeholders: r.placeholders,
      documentId: r.document_id ?? null,
      approvedBy: r.approved_by ?? null,
      approvedAt: r.approved_at ?? null,
      createdAt: r.created_at,
      updatedAt: r.updated_at,
      options,
    };
    if (full) {
      const users = (id: number | null) => (id ? ((this.db.prepare("SELECT name FROM users WHERE id = ?").get(id) as any)?.name ?? null) : null);
      o.body = r.body;
      o.warnings = warnings;
      o.execution = { ...emptyExecution(), ...JSON.parse(r.execution || "{}") };
      o.requirements = EXECUTION[r.doc_type];
      o.sources = JSON.parse(r.sources || "[]");
      o.approvedByName = users(r.approved_by);
      o.events = (this.db.prepare("SELECT e.*, u.name AS user_name FROM estate_draft_events e LEFT JOIN users u ON u.id = e.user_id WHERE draft_id = ? ORDER BY e.id DESC").all(r.id) as any[]).map((e) =>
        Object.fromEntries(Object.entries(e).map(([k, v]) => [camel(k), v])),
      );
    }
    return o;
  }

  list(hid: number) {
    const bundle = this.est.bundle(hid);
    return this.listRaw(hid).map((r) => this.out(r, bundle, false));
  }

  private row(hid: number, id: number) {
    const r = this.listRaw(hid).find((d) => d.id === id);
    if (!r) throw new EngineError("No such draft", 404);
    return r;
  }

  get(hid: number, id: number) {
    return this.out(this.row(hid, id), this.est.bundle(hid), true);
  }

  // ---------------------------------------------------------------- changes
  regenerate(hid: number, id: number, actor: Actor) {
    const r = this.row(hid, id);
    if (r.status === "superseded") throw new EngineError("This draft was superseded; generate a new one");
    const bundle = this.est.bundle(hid);
    const options = JSON.parse(r.options || "{}");
    const draftTypes = this.listRaw(hid).filter((d) => d.for_person_id === r.for_person_id && d.status !== "superseded").map((d) => d.doc_type);
    if (r.status !== "draft") {
      // An approved or signed document is kept as it was; the new version starts as a draft.
      return this.create(hid, bundle, r.doc_type, r.for_person_id, r.asset_id ?? null, options, draftTypes, actor, id);
    }
    const b = this.build(bundle, r.doc_type, r.for_person_id, r.asset_id ?? null, options, draftTypes);
    const now = nowIso();
    this.db.prepare("UPDATE estate_drafts SET template_version = ?, body = ?, warnings = ?, updated_at = ? WHERE id = ?").run(b.tpl.version, this.render(b.blocks, false, b.title, b.tpl.version, now), JSON.stringify(b.warnings), now, id);
    this.db.prepare("UPDATE estate_draft_meta SET title = ?, data_hash = ?, blocks = ?, placeholders = ?, sources = ? WHERE draft_id = ?").run(b.title, b.hash, JSON.stringify(b.blocks), b.placeholders, JSON.stringify(b.tpl.sources), id);
    this.event(id, actor.userId, "regenerated", `Template ${b.tpl.version}`);
    return this.get(hid, id);
  }

  /** Attorney approval. Only role attorney or admin. Removes the DRAFT header and attorney notes. */
  approve(hid: number, id: number, actor: Actor, input: { acknowledgeWarnings?: boolean; acknowledgePlaceholders?: boolean } = {}) {
    const role = roleOf(this.db, actor.userId);
    if (role !== "attorney" && role !== "admin") throw new EngineError("Only an attorney can approve a draft", 403);
    const r = this.row(hid, id);
    if (r.status !== "draft") throw new EngineError("Only a draft can be approved");
    const d = this.get(hid, id);
    if (d.stale) throw new EngineError("The client file changed after this draft was generated. Regenerate it and review it again before approving.", 409);
    if ((d.warningCounts.error || d.warningCounts.warning) && !input.acknowledgeWarnings) throw new EngineError("Review the warnings and confirm you have dealt with them before approving.", 409);
    if (r.placeholders && !input.acknowledgePlaceholders) throw new EngineError("Confirm that the official statutory text will be inserted in place of each highlighted placeholder before signing.", 409);
    const now = nowIso();
    const meta = this.db.prepare("SELECT blocks FROM estate_draft_meta WHERE draft_id = ?").get(id) as any;
    const body = this.render(JSON.parse(meta.blocks), true, r.title, r.template_version, r.created_at);
    this.db.prepare("UPDATE estate_drafts SET status = 'attorney_approved', approved_by = ?, approved_at = ?, body = ?, updated_at = ? WHERE id = ?").run(actor.userId, now, body, now, id);
    this.event(id, actor.userId, "approved", [input.acknowledgeWarnings ? "warnings acknowledged" : "", r.placeholders ? `${r.placeholders} placeholder(s) to be replaced with official text` : ""].filter(Boolean).join("; "));
    this.supersedeOlder(r, ["attorney_approved", "sent_for_signing", "draft"], actor);
    return this.get(hid, id);
  }

  private supersedeOlder(r: any, statuses: string[], actor: Actor) {
    const older = this.listRaw(r.household_id).filter((d) => d.id !== r.id && d.id < r.id && d.for_person_id === r.for_person_id && d.doc_type === r.doc_type && (d.asset_id ?? null) === (r.asset_id ?? null) && statuses.includes(d.status));
    for (const o of older) {
      this.db.prepare("UPDATE estate_drafts SET status = 'superseded', updated_at = ? WHERE id = ?").run(nowIso(), o.id);
      this.event(o.id, actor.userId, "superseded", `Replaced by draft #${r.id}`);
    }
  }

  setStatus(hid: number, id: number, status: string, actor: Actor) {
    if (!STATUSES.includes(status)) throw new EngineError("Unknown status");
    const r = this.row(hid, id);
    const role = roleOf(this.db, actor.userId);
    const isAttorney = role === "attorney" || role === "admin";
    const from = r.status;
    const allowed: Record<string, string[]> = {
      draft: ["superseded"],
      attorney_approved: ["sent_for_signing", "draft", "superseded"],
      sent_for_signing: ["signed", "attorney_approved", "superseded"],
      signed: ["superseded"],
      superseded: [],
    };
    if (status === "attorney_approved" && from === "draft") return this.approve(hid, id, actor, { acknowledgeWarnings: true, acknowledgePlaceholders: true });
    if (!allowed[from].includes(status)) throw new EngineError(`A draft that is ${from.replace(/_/g, " ")} can't be marked ${status.replace(/_/g, " ")}`);
    if (status === "draft" && !isAttorney) throw new EngineError("Only an attorney can return an approved draft to draft", 403);
    if (status === "signed") this.assertReadyToSign(hid, r);
    const now = nowIso();
    if (status === "draft") {
      const meta = this.db.prepare("SELECT blocks FROM estate_draft_meta WHERE draft_id = ?").get(id) as any;
      const body = this.render(JSON.parse(meta.blocks), false, r.title, r.template_version, r.created_at);
      this.db.prepare("UPDATE estate_drafts SET status = 'draft', approved_by = NULL, approved_at = NULL, body = ?, updated_at = ? WHERE id = ?").run(body, now, id);
    } else this.db.prepare("UPDATE estate_drafts SET status = ?, updated_at = ? WHERE id = ?").run(status, now, id);
    this.event(id, actor.userId, `status_${status}`, `${from} -> ${status}`);
    if (status === "signed") this.supersedeOlder(r, ["signed", "attorney_approved", "sent_for_signing", "draft"], actor);
    return this.get(hid, id);
  }

  private assertReadyToSign(hid: number, r: any) {
    const e: ExecutionState = { ...emptyExecution(), ...JSON.parse(r.execution || "{}") };
    const req = EXECUTION[r.doc_type];
    const missing = req.items.filter((i) => i.required && !e.items[i.key]?.done).map((i) => i.label);
    if (missing.length) throw new EngineError(`Finish the execution checklist first: ${missing.join("; ")}`);
    if (!e.signedOn) throw new EngineError("Enter the signing date");
    const ws = e.witnesses.filter((w) => w.trim());
    if (["will", "pour_over_will"].includes(r.doc_type) && ws.length < 2) throw new EngineError("A will needs the names of at least two witnesses (K.S.A. 59-606)");
    if (["healthcare_poa", "living_will"].includes(r.doc_type)) {
      if (e.method === "witnesses" && ws.length < 2) throw new EngineError("Enter both witnesses' names, or choose notary");
      if (e.method === "notary" && !e.notary.trim()) throw new EngineError("Enter the notary's name");
      if (!e.method) throw new EngineError("Say whether two witnesses signed or a notary took the acknowledgment");
    }
    if (req.notary === "required" && !e.notary.trim()) throw new EngineError("Enter the notary's name");
    const m = buildModel(this.est.bundle(hid), r.for_person_id, this.today(), JSON.parse(r.options || "{}"));
    const problems = witnessProblems(m, r.doc_type, ws);
    if (problems.length) throw new EngineError(problems.join(" "));
  }

  updateExecution(hid: number, id: number, patch: any, actor: Actor) {
    const r = this.row(hid, id);
    if (r.status === "superseded") throw new EngineError("This draft was superseded");
    const e: ExecutionState = { ...emptyExecution(), ...JSON.parse(r.execution || "{}") };
    const req = EXECUTION[r.doc_type];
    const now = nowIso();
    if (patch.items && typeof patch.items === "object") {
      for (const [k, v] of Object.entries(patch.items)) {
        if (!req.items.some((i) => i.key === k)) throw new EngineError(`Unknown checklist item ${k}`);
        if (r.status === "draft" && v) throw new EngineError("Tick the checklist only after the attorney approves the draft");
        e.items[k] = { done: !!v, by: actor.userId, at: now };
      }
    }
    const date = (v: any, what: string) => {
      if (v === null || v === "") return null;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v))) throw new EngineError(`${what} must be a date (yyyy-mm-dd)`);
      return String(v);
    };
    if (Array.isArray(patch.witnesses)) e.witnesses = patch.witnesses.slice(0, 4).map((w: any) => String(w ?? "").slice(0, 200));
    if (patch.notary !== undefined) e.notary = String(patch.notary ?? "").slice(0, 200);
    if (patch.method !== undefined) {
      if (!["witnesses", "notary", ""].includes(patch.method)) throw new EngineError("Method must be witnesses or notary");
      e.method = patch.method;
    }
    if (patch.signedOn !== undefined) e.signedOn = date(patch.signedOn, "Signing date");
    if (patch.recordedOn !== undefined) e.recordedOn = date(patch.recordedOn, "Recording date");
    if (patch.meetingOn !== undefined) e.meetingOn = date(patch.meetingOn, "Signing meeting date");
    if (patch.recording !== undefined) e.recording = String(patch.recording ?? "").slice(0, 300);
    this.db.prepare("UPDATE estate_drafts SET execution = ?, updated_at = ? WHERE id = ?").run(JSON.stringify(e), now, id);
    this.event(id, actor.userId, "execution_updated", Object.keys(patch ?? {}).join(", "));
    const m = buildModel(this.est.bundle(hid), r.for_person_id, this.today(), JSON.parse(r.options || "{}"));
    return { ...this.get(hid, id), witnessProblems: witnessProblems(m, r.doc_type, e.witnesses) };
  }

  remove(hid: number, id: number, actor: Actor) {
    const r = this.row(hid, id);
    if (r.status !== "draft") throw new EngineError("Only an unapproved draft can be deleted; mark it superseded instead");
    this.db.prepare("DELETE FROM estate_drafts WHERE id = ?").run(id);
    void actor;
    return { ok: true };
  }

  // ---------------------------------------------------------------- files
  private renderOpts(r: any): RenderOpts {
    return { approved: r.status !== "draft", title: r.title, version: r.template_version, generatedAt: r.created_at };
  }
  private blocksOf(id: number): Out[] {
    return JSON.parse((this.db.prepare("SELECT blocks FROM estate_draft_meta WHERE draft_id = ?").get(id) as any).blocks);
  }
  fileName(r: any, ext: string) {
    const base = String(r.title).replace(/[\/\\:*?"<>|\x00-\x1f]/g, "-").replace(/\s+/g, " ").trim().slice(0, 150);
    return `${base}${r.status === "draft" ? " (DRAFT)" : ""}.${ext}`;
  }
  docx(hid: number, id: number) {
    const r = this.row(hid, id);
    return { filename: this.fileName(r, "docx"), mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", data: toDocx(this.blocksOf(id), this.renderOpts(r)) };
  }
  html(hid: number, id: number) {
    const r = this.row(hid, id);
    return { filename: this.fileName(r, "html"), mime: "text/html", data: Buffer.from(standaloneHtml(this.blocksOf(id), this.renderOpts(r)), "utf8") };
  }

  /**
   * Save an approved draft into the documents store, on the household's matter. If the client file
   * has no matter yet, one is opened ("<file name> estate plan", Estate planning practice area if any)
   * and linked, because the documents module keeps every document on a matter.
   */
  saveToDocuments(hid: number, id: number, actor: Actor, deps: { docs: any; engine: any }, opts: { html?: boolean } = {}) {
    const r = this.row(hid, id);
    if (r.status === "draft" || r.status === "superseded") throw new EngineError("Only an attorney-approved draft can be saved to the matter's documents", 409);
    const hh = this.est.household(hid);
    let matterId = hh.matterId;
    let createdMatter = false;
    if (!matterId) {
      const pa = this.db.prepare("SELECT id FROM practice_areas WHERE lower(name) = 'estate planning'").get() as any;
      matterId = deps.engine.createMatter({ name: `${hh.name} estate plan`, practiceAreaId: pa?.id ?? null, description: "Opened by the estate drafting screen to hold approved documents." }, actor.userId);
      this.est.updateHousehold(hid, { matterId }, actor);
      createdMatter = true;
    }
    const f = this.docx(hid, id);
    const doc = deps.docs.upload({ matterId, filename: f.filename, data: f.data, folder: "Estate plan", category: "Estate planning", tags: ["estate-draft"], onConflict: "version", userId: actor.userId, note: `Approved draft #${id}, template ${r.template_version}` });
    let htmlDoc = null;
    if (opts.html) {
      const hf = this.html(hid, id);
      htmlDoc = deps.docs.upload({ matterId, filename: hf.filename, data: hf.data, folder: "Estate plan", category: "Estate planning", tags: ["estate-draft"], onConflict: "version", userId: actor.userId });
    }
    this.db.prepare("UPDATE estate_drafts SET document_id = ?, updated_at = ? WHERE id = ?").run(doc.id, nowIso(), id);
    this.event(id, actor.userId, "saved_to_documents", `Document #${doc.id} on matter #${matterId}${createdMatter ? " (matter opened for this file)" : ""}`);
    return { document: doc, htmlDocument: htmlDoc, matterId, createdMatter };
  }
}

function sanitizeOptions(o: any): Options {
  const out: Options = {};
  if (!o || typeof o !== "object") return out;
  if (o.poaEffective === "immediate" || o.poaEffective === "springing") out.poaEffective = o.poaEffective;
  if (o.trustAge != null) {
    const n = Number(o.trustAge);
    if (!Number.isInteger(n) || n < 18 || n > 40) throw new EngineError("Trust age must be a whole number from 18 to 40");
    out.trustAge = n;
  }
  if (o.survivalDays != null) {
    const n = Number(o.survivalDays);
    if (!Number.isInteger(n) || n < 0 || n > 180) throw new EngineError("Survival period must be 0 to 180 days");
    out.survivalDays = n;
  }
  if (o.requestNoBond != null) out.requestNoBond = !!o.requestNoBond;
  if (o.requestSimplified != null) out.requestSimplified = !!o.requestSimplified;
  return out;
}
