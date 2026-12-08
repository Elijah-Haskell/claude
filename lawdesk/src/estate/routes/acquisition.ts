// Routes for the vault, the Emergency Card, the Inventory export and data acquisition (CSV,
// password-manager, document extraction, optional AI, Plaid, county records). Staff only, except
// the public page a card's QR code opens. Every route that names a client file checks the
// caller may see it (hid() in common.ts).

import { type Ctx, type Route, intParam } from "../../http.ts";
import { EngineError } from "../../engine.ts";
import { ADMIN } from "../../auth/access.ts";
import { documentsFor } from "../../documents/routes.ts";
import { fileResponse, readUpload } from "../../documents/transfer.ts";
import { MIME } from "../../documents/files.ts";
import { publicBaseUrl } from "../../payments/routes.ts";
import { canStoreSecrets, open, seal } from "../crypto.ts";
import { actorOf, estateFor, hid } from "./common.ts";
import { Vault, VAULT_KINDS, getSetting, setSetting, quotaBytes } from "../vault.ts";
import { Acquisitions, type Proposal } from "../acquisition/proposals.ts";
import { CSV_FIELDS, PRESETS, csvToProposals } from "../acquisition/csv-import.ts";
import { PW_FORMAT_LABELS, passwordExportToProposals } from "../acquisition/passwords.ts";
import { DOC_KIND_LABELS, deedFacts, extractFromText, type DocKind } from "../acquisition/extract.ts";
import { pdfText } from "../acquisition/pdf-text.ts";
import { AI_MODEL, AI_WARNING, aiExtract } from "../acquisition/ai.ts";
import { Plaid, plaidConfig, plaidToProposals } from "../acquisition/plaid.ts";
import { countyLinks } from "../acquisition/county.ts";
import { cardHtml, csvResponse, htmlResponse, inventoryCsv, inventoryHtml, publicCardHtml } from "../acquisition/render.ts";

/** Test hooks: replace fetch for the AI and Plaid adapters. */
export const acquisitionHooks: { fetch: typeof fetch | null; env: Record<string, string | undefined> | null } = { fetch: null, env: null };
const env = () => acquisitionHooks.env ?? process.env;
const fetchFn = () => acquisitionHooks.fetch ?? fetch;

const vaultFor = (ctx: Ctx) => new Vault(ctx.db, ctx.engine, documentsFor(ctx), estateFor(ctx));
const acqFor = (ctx: Ctx) => new Acquisitions(ctx.db, estateFor(ctx));
const today = (ctx: Ctx) => ctx.engine.today();

function source(ctx: Ctx) {
  if (!ctx.req) throw new EngineError("This route needs the request body", 500);
  return ctx.req;
}

/** Vault metadata from upload form fields (strings). */
function metaFromFields(f: Record<string, string>) {
  const out: any = {};
  for (const k of ["kind", "title", "originalLocation", "releaseOn", "notes"]) if (f[k] !== undefined) out[k] = f[k];
  if (f.ownerPersonId) out.ownerPersonId = Number(f.ownerPersonId);
  if (f.releaseTo !== undefined) out.releaseTo = f.releaseTo.trim().startsWith("[") ? JSON.parse(f.releaseTo) : f.releaseTo.split(",").map((s) => s.trim()).filter(Boolean).map(Number);
  return out;
}

/** Text of a stored document's current version: PDFs with pdf-text.ts, others from the documents index. */
function documentText(ctx: Ctx, documentId: number): { text: string; mime: string; name: string } {
  const docs = documentsFor(ctx);
  const d = ctx.db.prepare("SELECT d.name, v.sha256, v.mime FROM doc_documents d JOIN doc_versions v ON v.id = d.current_version_id WHERE d.id = ? AND d.deleted_at IS NULL").get(documentId) as any;
  if (!d) throw new EngineError("That file is no longer stored", 404);
  if (d.mime === MIME.pdf) return { text: pdfText(docs.store.get(d.sha256)), mime: d.mime, name: d.name };
  return { text: docs.text(documentId).text ?? "", mime: d.mime, name: d.name };
}

function aiEnabled(ctx: Ctx) {
  return !!getSetting(ctx.db, "ai_enabled", false);
}

function plaid(ctx: Ctx) {
  const cfg = plaidConfig(env());
  if (!cfg) throw new EngineError("Bank linking isn't set up: the server needs PLAID_CLIENT_ID and PLAID_SECRET", 400);
  return new Plaid(cfg, fetchFn());
}

/** Read a document with the rules (or AI) and open a review run. */
async function readDocument(ctx: Ctx, householdId: number, documentId: number, method: string, kind: DocKind | undefined, vaultItemId: number | null) {
  const est = estateFor(ctx);
  const { text, name } = documentText(ctx, documentId);
  const label = `${method === "ai" ? "AI reading" : "Reading"} of ${name}`;
  if (!text.trim()) {
    return acqFor(ctx).create(householdId, { source: "document_extraction", label, documentId, proposals: [], error: "No text could be read from this file. Scanned pages (pictures of text) need OCR, which this app doesn't do; enter the details by hand." }, actorOf(ctx));
  }
  if (method === "ai") {
    if (!aiEnabled(ctx)) throw new EngineError("AI reading is turned off. An administrator can turn it on in Estate settings.", 403);
    const r = await aiExtract(text, { fetch: fetchFn(), apiKey: env().ANTHROPIC_API_KEY ?? null });
    est.log(householdId, actorOf(ctx), "sent_to_ai", `document:${documentId}`);
    return acqFor(ctx).create(householdId, { source: "document_extraction", label: `${label} (${AI_MODEL})`, documentId, proposals: r.proposals }, actorOf(ctx));
  }
  const b = est.bundle(householdId);
  const r = extractFromText(text, { people: b.people, assets: b.assets }, kind && DOC_KIND_LABELS[kind] ? kind : undefined);
  const run = acqFor(ctx).create(
    householdId,
    {
      source: "document_extraction",
      label: `${label} (${r.kindLabel.toLowerCase()})`,
      documentId,
      proposals: r.proposals,
      error: r.proposals.length ? null : r.kind === "unknown" ? "This didn't look like a statement, policy, deed or will, so nothing was proposed. Choose the document type and try again, or use AI reading if the firm has turned it on." : "Nothing was found next to the labels the rules look for.",
    },
    actorOf(ctx),
  );
  return { ...run, facts: r.facts, documentKind: r.kind, vaultItemId };
}

export const acquisitionRoutes: Route[] = [
  // ------------------------------------------------------------------ options & settings
  {
    method: "GET",
    path: "/estate/acquisition/options",
    handler: (ctx) => {
      const pc = plaidConfig(env());
      return {
        presets: Object.entries(PRESETS).map(([id, p]) => ({ id, label: p.label, hint: p.hint })),
        csvFields: CSV_FIELDS,
        passwordFormats: Object.values(PW_FORMAT_LABELS).filter((x) => x !== "Password list"),
        documentKinds: Object.entries(DOC_KIND_LABELS).filter(([k]) => k !== "unknown").map(([id, label]) => ({ id, label })),
        vaultKinds: VAULT_KINDS,
        canStoreSecrets: canStoreSecrets(),
        ai: { enabled: aiEnabled(ctx), keySet: !!env().ANTHROPIC_API_KEY, model: AI_MODEL, warning: AI_WARNING, enabledBy: getSetting(ctx.db, "ai_enabled_by", null) },
        plaid: { configured: !!pc, env: pc?.env ?? null },
        vaultQuotaMb: Math.round(quotaBytes(ctx.db) / 1024 / 1024),
      };
    },
  },
  {
    method: "PUT",
    path: "/estate/acquisition/settings",
    roles: ADMIN,
    handler: (ctx) => {
      const b = ctx.body ?? {};
      if (b.aiEnabled !== undefined) {
        if (b.aiEnabled && b.acknowledged !== true) throw new EngineError("Confirm you have read the warning about sending client data to Anthropic");
        setSetting(ctx.db, "ai_enabled", !!b.aiEnabled, ctx.userId);
        setSetting(ctx.db, "ai_enabled_by", b.aiEnabled ? { userId: ctx.userId, at: new Date().toISOString() } : null, ctx.userId);
        ctx.db.prepare("INSERT INTO activity (at, user_id, matter_id, task_id, kind, detail) VALUES (?,?,NULL,NULL,?,?)").run(new Date().toISOString(), ctx.userId, "estate_ai_setting", b.aiEnabled ? "Turned on AI reading of estate documents (client text is sent to Anthropic)" : "Turned off AI reading of estate documents");
      }
      if (b.vaultQuotaMb !== undefined) {
        const n = Number(b.vaultQuotaMb);
        if (!Number.isInteger(n) || n < 10 || n > 1024 * 1024) throw new EngineError("The vault limit must be a whole number of megabytes, at least 10");
        setSetting(ctx.db, "vault_quota_mb", n, ctx.userId);
      }
      return { ok: true };
    },
  },

  // ------------------------------------------------------------------ vault
  { method: "GET", path: "/estate/households/:hid/vault", handler: (ctx) => vaultFor(ctx).items(hid(ctx)) },
  { method: "POST", path: "/estate/households/:hid/vault", handler: (ctx) => vaultFor(ctx).add(hid(ctx), ctx.body ?? {}, null, actorOf(ctx)) },
  {
    method: "POST",
    path: "/estate/households/:hid/vault/upload",
    raw: true,
    handler: async (ctx) => {
      const h = hid(ctx);
      const v = vaultFor(ctx);
      const { fields, file } = await readUpload(source(ctx), ctx.query, v.docs.maxBytes);
      return v.add(h, metaFromFields(fields), { filename: file.filename, data: file.data }, actorOf(ctx));
    },
  },
  { method: "GET", path: "/estate/households/:hid/vault-usage", handler: (ctx) => vaultFor(ctx).usage(hid(ctx)) },
  { method: "GET", path: "/estate/households/:hid/vault-release", handler: (ctx) => vaultFor(ctx).release(hid(ctx), ctx.query.getAll("assume")) },
  {
    method: "POST",
    path: "/estate/households/:hid/vault/:id/upload",
    raw: true,
    handler: async (ctx) => {
      const h = hid(ctx);
      const v = vaultFor(ctx);
      const { file } = await readUpload(source(ctx), ctx.query, v.docs.maxBytes);
      return v.replaceFile(h, intParam(ctx, "id"), { filename: file.filename, data: file.data }, actorOf(ctx));
    },
  },
  { method: "PATCH", path: "/estate/households/:hid/vault/:id", handler: (ctx) => vaultFor(ctx).update(hid(ctx), intParam(ctx, "id"), ctx.body ?? {}, actorOf(ctx)) },
  {
    method: "DELETE",
    path: "/estate/households/:hid/vault/:id",
    handler: (ctx) => {
      const h = hid(ctx);
      const r = estateFor(ctx).remove(h, "vault", intParam(ctx, "id"));
      estateFor(ctx).log(h, actorOf(ctx), "vault_item_removed", `vault:${ctx.params.id}`);
      return r;
    },
  },
  {
    method: "GET",
    path: "/estate/households/:hid/vault/:id/file",
    handler: (ctx) => {
      const inline = ctx.query.get("inline") === "1";
      const v = ctx.query.get("version");
      const f = vaultFor(ctx).download(hid(ctx), intParam(ctx, "id"), actorOf(ctx), { inline, version: v ? Number(v) : null });
      return fileResponse(f, inline);
    },
  },
  { method: "POST", path: "/estate/households/:hid/vault/:id/release", handler: (ctx) => vaultFor(ctx).recordRelease(hid(ctx), intParam(ctx, "id"), ctx.body ?? {}, actorOf(ctx)) },
  {
    method: "POST",
    path: "/estate/households/:hid/vault/:id/read",
    handler: async (ctx) => {
      const h = hid(ctx);
      const it = estateFor(ctx).get(h, "vault", intParam(ctx, "id"));
      if (!it.documentId) throw new EngineError("This item has no file to read");
      return readDocument(ctx, h, it.documentId, String(ctx.body?.method ?? "rules"), ctx.body?.kind, it.id);
    },
  },

  // ------------------------------------------------------------------ emergency card
  { method: "GET", path: "/estate/households/:hid/emergency-cards", handler: (ctx) => vaultFor(ctx).cards(hid(ctx)) },
  { method: "POST", path: "/estate/households/:hid/emergency-cards", handler: (ctx) => vaultFor(ctx).newCard(hid(ctx), Number(ctx.body?.personId), ctx.body ?? {}, actorOf(ctx)) },
  { method: "DELETE", path: "/estate/households/:hid/emergency-cards/:cardId", handler: (ctx) => vaultFor(ctx).revokeCard(hid(ctx), intParam(ctx, "cardId"), actorOf(ctx)) },
  {
    method: "GET",
    path: "/estate/households/:hid/emergency-cards/:cardId/print",
    handler: (ctx) => {
      const h = hid(ctx);
      const v = vaultFor(ctx);
      const c = v.cardRow(h, intParam(ctx, "cardId"));
      if (c.revoked_at) throw new EngineError("This card was replaced or stopped; issue a new one", 410);
      const url = `${publicBaseUrl(ctx, env())}/api/estate/emergency/${c.token}`;
      v.est.log(h, actorOf(ctx), "emergency_card_printed", `card:${c.id}`);
      return htmlResponse(cardHtml({ ...v.cardFacts(h, c.person_id, c.medical_notes), issuedOn: String(c.created_at).slice(0, 10) }, url));
    },
  },
  {
    method: "GET",
    path: "/estate/emergency/:token",
    public: true,
    handler: (ctx) => {
      const token = String(ctx.params.token ?? "");
      const facts = /^[A-Za-z0-9_-]{20,40}$/.test(token) ? vaultFor(ctx).publicCard(token, ctx.client?.ip ?? ctx.ip ?? null) : null;
      return { ...htmlResponse(publicCardHtml(facts)), status: facts ? 200 : 404 };
    },
  },

  // ------------------------------------------------------------------ inventory export
  {
    method: "GET",
    path: "/estate/households/:hid/inventory.csv",
    handler: (ctx) => {
      const h = hid(ctx);
      const est = estateFor(ctx);
      const b = est.bundle(h);
      est.log(h, actorOf(ctx), "export_csv", "inventory");
      return csvResponse(inventoryCsv(b), `Inventory - ${b.household.name} - ${today(ctx)}.csv`);
    },
  },
  {
    method: "GET",
    path: "/estate/households/:hid/inventory.html",
    handler: (ctx) => {
      const h = hid(ctx);
      const est = estateFor(ctx);
      const b = est.bundle(h);
      est.log(h, actorOf(ctx), "export_print", "inventory");
      const who = ctx.userId ? (ctx.db.prepare("SELECT name FROM users WHERE id = ?").get(ctx.userId) as any)?.name : null;
      return htmlResponse(inventoryHtml(b, { firm: vaultFor(ctx).firm(), today: today(ctx), preparedBy: who }));
    },
  },

  // ------------------------------------------------------------------ acquisition runs
  { method: "GET", path: "/estate/households/:hid/acquisitions", handler: (ctx) => acqFor(ctx).list(hid(ctx)) },
  { method: "GET", path: "/estate/households/:hid/acquisitions/:aid", handler: (ctx) => acqFor(ctx).get(hid(ctx), intParam(ctx, "aid")) },
  { method: "DELETE", path: "/estate/households/:hid/acquisitions/:aid", handler: (ctx) => acqFor(ctx).remove(hid(ctx), intParam(ctx, "aid"), actorOf(ctx)) },
  {
    method: "POST",
    path: "/estate/households/:hid/acquisitions/:aid/decide",
    handler: (ctx) => acqFor(ctx).decide(hid(ctx), intParam(ctx, "aid"), Array.isArray(ctx.body?.decisions) ? ctx.body.decisions : [], actorOf(ctx)),
  },

  // CSV: preview (nothing saved) and import (opens a review run).
  {
    method: "POST",
    path: "/estate/households/:hid/import/csv-preview",
    handler: (ctx) => {
      const h = hid(ctx);
      const b = ctx.body ?? {};
      if (typeof b.text !== "string" || !b.text.trim()) throw new EngineError("Choose a CSV file");
      const r = csvToProposals(b.text, { preset: b.preset, mapping: b.mapping, people: estateFor(ctx).list(h, "people"), defaultInstitution: b.institution || null, asOf: b.asOf || null });
      return { ...r, proposals: r.proposals.slice(0, 200), total: r.proposals.length };
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/import/csv",
    handler: (ctx) => {
      const h = hid(ctx);
      const b = ctx.body ?? {};
      if (typeof b.text !== "string" || !b.text.trim()) throw new EngineError("Choose a CSV file");
      const r = csvToProposals(b.text, { preset: b.preset, mapping: b.mapping, people: estateFor(ctx).list(h, "people"), defaultInstitution: b.institution || null, asOf: b.asOf || null });
      if (!r.proposals.length) throw new EngineError("No accounts were found in this file. Check the column choices.");
      return acqFor(ctx).create(h, { source: "csv", label: `CSV import${b.filename ? ` of ${String(b.filename).slice(0, 120)}` : ""} (${PRESETS[r.preset].label.toLowerCase()})`, proposals: r.proposals }, actorOf(ctx));
    },
  },

  // Password-manager export.
  {
    method: "POST",
    path: "/estate/households/:hid/import/passwords",
    handler: (ctx) => {
      const h = hid(ctx);
      const b = ctx.body ?? {};
      if (typeof b.text !== "string" || !b.text.trim()) throw new EngineError("Choose the exported file");
      const keep = b.keepPasswords === true;
      if (keep && !canStoreSecrets()) throw new EngineError("Passwords can't be kept: ESTATE_DATA_KEY isn't set on the server. Import without passwords instead.");
      const owner = b.ownerPersonId ? Number(b.ownerPersonId) : null;
      if (owner) estateFor(ctx).get(h, "people", owner);
      const r = passwordExportToProposals(b.text, { keepPasswords: keep, ownerPersonId: owner });
      const run = acqFor(ctx).create(h, { source: "password_manager", label: `${r.formatLabel} export${b.filename ? ` (${String(b.filename).slice(0, 120)})` : ""}: ${r.proposals.length} accounts${keep ? `, ${r.passwordsKept} passwords kept encrypted` : ", passwords dropped"}`, proposals: r.proposals }, actorOf(ctx));
      return { ...run, summary: { format: r.formatLabel, skipped: r.skipped, duplicatesMerged: r.duplicatesMerged, passwordsKept: r.passwordsKept, passwordsDropped: r.passwordsDropped } };
    },
  },

  // A document to read: stored in the vault, then read by the rules.
  {
    method: "POST",
    path: "/estate/households/:hid/import/document",
    raw: true,
    handler: async (ctx) => {
      const h = hid(ctx);
      const v = vaultFor(ctx);
      const { fields, file } = await readUpload(source(ctx), ctx.query, v.docs.maxBytes);
      const kind = (fields.documentKind as DocKind) || undefined;
      const vaultKind = kind === "will" ? "will" : kind === "deed" ? "deed" : kind === "life_insurance" ? "insurance_policy" : "statement";
      const item = v.add(h, { kind: fields.vaultKind || vaultKind, title: file.filename.replace(/\.[^.]+$/, ""), releaseOn: "never", notes: "Uploaded to read its data" }, { filename: file.filename, data: file.data }, actorOf(ctx));
      return readDocument(ctx, h, item.documentId, fields.method === "ai" ? "ai" : "rules", kind, item.id);
    },
  },

  // County records: links for each real-estate asset, and paste-back.
  {
    method: "GET",
    path: "/estate/households/:hid/county-records",
    handler: (ctx) => {
      const h = hid(ctx);
      const est = estateFor(ctx);
      const hh = est.household(h);
      const props = est.list(h, "assets").filter((a: any) => a.category === "real_estate");
      return {
        householdCounty: hh.county,
        properties: props.map((a: any) => ({ id: a.id, description: a.description, county: a.county ?? null, parcelId: a.parcelId ?? null, hasLegalDescription: !!a.legalDescription, ...countyLinks(a.county || hh.county) })),
        general: countyLinks(hh.county),
      };
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/county-records",
    handler: (ctx) => {
      const h = hid(ctx);
      const b = ctx.body ?? {};
      const est = estateFor(ctx);
      const asset = est.get(h, "assets", Number(b.assetId));
      if (asset.category !== "real_estate") throw new EngineError("Choose a real-estate asset");
      const pasted = String(b.text ?? "").slice(0, 20000);
      const found = pasted ? deedFacts(pasted) : null;
      const data: any = {};
      const legal = String(b.legalDescription ?? "").trim() || found?.legalDescription || "";
      const parcel = String(b.parcelId ?? "").trim() || found?.parcelId || "";
      if (legal) data.legalDescription = legal;
      if (parcel) data.parcelId = parcel;
      if (!asset.county && found?.county) data.county = found.county;
      const valueCents = b.appraisedValue != null && b.appraisedValue !== "" ? Math.round(Number(String(b.appraisedValue).replace(/[$,]/g, "")) * 100) : null;
      if (valueCents != null && Number.isFinite(valueCents)) (data.valueCents = valueCents), (data.valueAsOf = today(ctx));
      const src = String(b.sourceUrl ?? "").trim();
      if (src && !/^https:\/\//i.test(src)) throw new EngineError("The source address must start with https://");
      data.notes = [asset.notes, `County records${src ? ` (${src})` : ""}, ${today(ctx)}: ${[parcel ? `parcel ${parcel}` : null, legal ? "legal description" : null, valueCents != null ? "appraised value" : null].filter(Boolean).join(", ")}`].filter(Boolean).join("\n");
      if (!legal && !parcel && valueCents == null) throw new EngineError("Paste the legal description or parcel ID (or the county page's text) first");
      const p: Proposal = { id: "", kind: "asset", action: "update", targetId: asset.id, data, confidence: b.legalDescription || b.parcelId ? 0.95 : 0.7, evidence: (found?.legalEvidence ?? legal).slice(0, 300) || null, note: `Fills in "${asset.description}". Compare against the recorded deed before using it in a document.` };
      return acqFor(ctx).create(h, { source: "county_records", label: `County records for ${asset.description}`, proposals: [p] }, actorOf(ctx));
    },
  },

  // Plaid (Hosted Link).
  {
    method: "GET",
    path: "/estate/households/:hid/plaid",
    handler: (ctx) => {
      const h = hid(ctx);
      const items = (ctx.db.prepare("SELECT id, institution, created_at, last_pulled_at FROM estate_plaid_items WHERE household_id = ? AND removed_at IS NULL ORDER BY id").all(h) as any[]).map((r) => ({ id: r.id, institution: r.institution, createdAt: r.created_at, lastPulledAt: r.last_pulled_at }));
      const pending = getSetting<any>(ctx.db, `plaid_link:${h}`, null);
      return { configured: !!plaidConfig(env()), items, pending: pending && Date.parse(pending.expiration) > Date.now() ? { hostedLinkUrl: pending.hostedLinkUrl, expiration: pending.expiration } : null };
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/plaid/link",
    handler: async (ctx) => {
      const h = hid(ctx);
      if (!canStoreSecrets()) throw new EngineError("Bank linking needs ESTATE_DATA_KEY on the server, to keep the bank's access token encrypted");
      const p = plaid(ctx);
      const r = await p.linkToken(h, vaultFor(ctx).firm().name);
      setSetting(ctx.db, `plaid_link:${h}`, { linkTokenEnc: seal(r.linkToken), hostedLinkUrl: r.hostedLinkUrl, expiration: r.expiration }, ctx.userId);
      estateFor(ctx).log(h, actorOf(ctx), "plaid_link_started", "plaid");
      return { hostedLinkUrl: r.hostedLinkUrl, expiration: r.expiration };
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/plaid/collect",
    handler: async (ctx) => {
      const h = hid(ctx);
      const pending = getSetting<any>(ctx.db, `plaid_link:${h}`, null);
      if (!pending) throw new EngineError("Start a bank link first");
      const p = plaid(ctx);
      const found = await p.finishedPublicTokens(open(pending.linkTokenEnc));
      if (!found.length) throw new EngineError("No finished bank link yet. Once the client completes the Plaid page, try again.", 409);
      const proposals: Proposal[] = [];
      const institutions: string[] = [];
      for (const f of found) {
        const ex = await p.exchange(f.publicToken);
        const data = await p.pull(ex.accessToken);
        const inst = data.institution ?? f.institution;
        ctx.db
          .prepare("INSERT INTO estate_plaid_items (household_id, item_id, access_token_enc, institution, created_by, created_at, last_pulled_at) VALUES (?,?,?,?,?,?,?) ON CONFLICT (household_id, item_id) DO UPDATE SET access_token_enc = excluded.access_token_enc, last_pulled_at = excluded.last_pulled_at, removed_at = NULL")
          .run(h, ex.itemId, seal(ex.accessToken), inst, ctx.userId, new Date().toISOString(), new Date().toISOString());
        proposals.push(...plaidToProposals({ ...data, institution: inst }, today(ctx)));
        if (inst) institutions.push(inst);
      }
      setSetting(ctx.db, `plaid_link:${h}`, null, ctx.userId);
      return acqFor(ctx).create(h, { source: "plaid", label: `Bank link: ${institutions.join(", ") || "accounts"}`, proposals }, actorOf(ctx));
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/plaid/refresh",
    handler: async (ctx) => {
      const h = hid(ctx);
      const p = plaid(ctx);
      const rows = ctx.db.prepare("SELECT * FROM estate_plaid_items WHERE household_id = ? AND removed_at IS NULL").all(h) as any[];
      if (!rows.length) throw new EngineError("No linked banks yet");
      const proposals: Proposal[] = [];
      for (const r of rows) {
        const data = await p.pull(open(r.access_token_enc));
        ctx.db.prepare("UPDATE estate_plaid_items SET last_pulled_at = ? WHERE id = ?").run(new Date().toISOString(), r.id);
        // Balances for accounts already in the file come back as updates of those records.
        const assets = estateFor(ctx).list(h, "assets");
        for (const pr of plaidToProposals({ ...data, institution: data.institution ?? r.institution, item: { item_id: r.item_id } }, today(ctx))) {
          const hit = pr.kind === "asset" ? assets.find((a: any) => a.sourceRef === pr.data.sourceRef) : null;
          if (hit) proposals.push({ ...pr, action: "update", targetId: hit.id, data: { valueCents: pr.data.valueCents, valueAsOf: pr.data.valueAsOf }, note: `New balance for "${hit.description}" (was ${hit.valueCents == null ? "blank" : "$" + (hit.valueCents / 100).toLocaleString("en-US")}).` });
          else proposals.push(pr);
        }
      }
      return acqFor(ctx).create(h, { source: "plaid", label: `Bank link refresh (${rows.length} institution${rows.length === 1 ? "" : "s"})`, proposals }, actorOf(ctx));
    },
  },
  {
    method: "DELETE",
    path: "/estate/households/:hid/plaid/:itemId",
    handler: async (ctx) => {
      const h = hid(ctx);
      const r = ctx.db.prepare("SELECT * FROM estate_plaid_items WHERE id = ? AND household_id = ? AND removed_at IS NULL").get(intParam(ctx, "itemId"), h) as any;
      if (!r) throw new EngineError("No such bank link", 404);
      try {
        await plaid(ctx).call("/item/remove", { access_token: open(r.access_token_enc) });
      } catch {
        /* unlinking here still stops us using it */
      }
      ctx.db.prepare("UPDATE estate_plaid_items SET removed_at = ?, access_token_enc = '' WHERE id = ?").run(new Date().toISOString(), r.id);
      estateFor(ctx).log(h, actorOf(ctx), "plaid_unlinked", `plaid:${r.id}`);
      return { ok: true };
    },
  },
];

