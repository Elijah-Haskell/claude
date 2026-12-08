// Sync with WealthCounsel (Wealth Docx / Wealth Tracx).
//
// WealthCounsel's public API (https://api.wealthcounsel.com/v1, spec version 0.1.0) covers only
// contacts and matters, has no webhooks and no "changed since" filter. So:
//
//   API route   (needs WC_CLIENT_ID / WC_CLIENT_SECRET from WealthCounsel's partner program, or a
//               member's own integration credentials): push clients (spouseId linking the two),
//               family and fiduciaries as contacts with externalId = our id, and a matter
//               (estate-planning, or administration-death); pull contact changes by reading the
//               linked contacts back. Tokens last an hour; refresh tokens rotate on every refresh.
//   Zapier      (no approval needed): we POST a signed JSON payload to the firm's Zapier catch hook,
//               and Zapier posts WealthCounsel contact/matter changes to our inbound webhook with a
//               shared secret.
//   Entry sheet everything the API can't take (children, fiduciaries, assets, gifts) printed in
//               the order a drafter keys it in (mapping.ts entrySheet()).
//
// Tested only against a mocked WealthCounsel; never against the real service.

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { DB } from "../../db.ts";
import { EngineError } from "../../engine.ts";
import type { FetchFn } from "../../clio_import/api.ts";
import { Estate, fullName, type Actor } from "../store.ts";
import {
  FIELD_LABELS,
  isCompany,
  localVals,
  personIdFromExternal,
  threeWay,
  valsToPersonPatch,
  wcContactPayload,
  wcContactVals,
  wcExternalId,
  wcMatterPayload,
  type PersonVals,
} from "./mapping.ts";
import { SyncStore, hashOf, type Link } from "./store.ts";

const SYSTEM = "wealthcounsel" as const;
export const WC_API = "https://api.wealthcounsel.com/v1";
export const WC_TOKEN_URL = "https://api.wealthcounsel.com/oauth2/token";
export const WC_AUTHORIZE_URL = "https://member.wealthcounsel.com/oauth";
export const WC_SCOPES = "contacts:read contacts:write matters:read matters:write";

export interface WcConfig {
  clientId: string | null;
  clientSecret: string | null;
  apiUrl: string;
  tokenUrl: string;
  authorizeUrl: string;
  redirectUri: string;
}

export function wcConfigFromEnv(env: Record<string, string | undefined> = process.env): WcConfig {
  const port = env.PORT ?? "3000";
  const base = (env.LAWDESK_PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, "");
  return {
    clientId: env.WC_CLIENT_ID?.trim() || null,
    clientSecret: env.WC_CLIENT_SECRET?.trim() || null,
    apiUrl: (env.WC_API_URL?.trim() || WC_API).replace(/\/+$/, ""),
    tokenUrl: env.WC_TOKEN_URL?.trim() || WC_TOKEN_URL,
    authorizeUrl: env.WC_AUTHORIZE_URL?.trim() || WC_AUTHORIZE_URL,
    redirectUri: env.WC_REDIRECT_URI?.trim() || `${base}/api/estate/sync/wealthcounsel/oauth/callback`,
  };
}

export interface WcDeps {
  fetch?: FetchFn;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const sys: Actor = { userId: null };

/** Sign a Zapier payload: HMAC-SHA256 over "<timestamp>.<body>", hex. */
export function signPayload(secret: string, timestamp: string, body: string) {
  return createHmac("sha256", secret).update(`${timestamp}.${body}`, "utf8").digest("hex");
}

export function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export class WcSync {
  db: DB;
  cfg: WcConfig;
  store: SyncStore;
  est: Estate;
  private fetch: FetchFn;
  private sleep: (ms: number) => Promise<void>;
  now: () => number;
  requests = 0;

  constructor(db: DB, cfg: WcConfig, deps: WcDeps = {}, store?: SyncStore) {
    this.db = db;
    this.cfg = cfg;
    this.store = store ?? new SyncStore(db);
    this.est = new Estate(db);
    this.fetch = deps.fetch ?? ((url, init) => fetch(url, init as RequestInit) as any);
    this.sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.now = deps.now ?? (() => Date.now());
  }

  settings() {
    const s = this.store.settings(SYSTEM);
    return { ...s, mode: (s.config.mode ?? "off") as "off" | "api" | "zapier", conflictPolicy: (s.config.conflictPolicy ?? "review") as "review" | "newest" };
  }

  status() {
    const s = this.settings();
    const t = this.tokens();
    return {
      mode: s.mode,
      enabled: s.enabled,
      autoPush: s.autoPush,
      conflictPolicy: s.conflictPolicy,
      apiConfigured: !!(this.cfg.clientId && this.cfg.clientSecret),
      apiConnected: !!t,
      apiConnectedAt: s.config.connectedAt ?? null,
      redirectUri: this.cfg.redirectUri,
      zapierHookUrl: s.config.zapierHookUrl ?? "",
      hasZapierSecret: !!s.config.zapierSecret,
      hasInboundSecret: !!s.config.inboundSecret,
      lastPollAt: s.config.lastPollAt ?? null,
      canStoreSecrets: this.store.canStoreSecrets(),
    };
  }

  // ================================================================== tokens

  tokens(): { access: string; refresh: string | null; expiresAt: number | null } | null {
    const raw = this.store.openSecret(this.settings().config.tokens);
    return raw ? JSON.parse(raw) : null;
  }
  private saveTokens(t: { access: string; refresh: string | null; expiresAt: number | null } | null) {
    this.store.saveSettings(SYSTEM, { config: { tokens: t ? this.store.sealSecret(JSON.stringify(t)) : undefined, connectedAt: t ? this.settings().config.connectedAt ?? new Date(this.now()).toISOString() : undefined } });
  }

  private needApp() {
    if (!this.cfg.clientId || !this.cfg.clientSecret) throw new EngineError("WealthCounsel API access isn't set up on this server (WC_CLIENT_ID and WC_CLIENT_SECRET). Use the Zapier route instead, or ask WealthCounsel for API credentials.", 400);
    if (!this.store.canStoreSecrets()) throw new EngineError("Set ESTATE_DATA_KEY on the server first: the WealthCounsel tokens are stored encrypted with it.", 400);
  }

  authorizeUrl(): string {
    this.needApp();
    const state = randomBytes(18).toString("base64url");
    this.store.saveSettings(SYSTEM, { config: { oauthState: state, oauthStateAt: new Date(this.now()).toISOString() } });
    const q = new URLSearchParams({ response_type: "code", client_id: this.cfg.clientId!, redirect_uri: this.cfg.redirectUri, scope: WC_SCOPES, state });
    return `${this.cfg.authorizeUrl}?${q}`;
  }

  async completeAuthorization(p: { code?: string | null; state?: string | null; error?: string | null }) {
    this.needApp();
    if (p.error) throw new EngineError(`WealthCounsel said: ${p.error}`, 400);
    const c = this.settings().config;
    if (!p.state || !c.oauthState || !safeEqual(String(p.state), String(c.oauthState)) || this.now() - Date.parse(c.oauthStateAt) > 15 * 60_000)
      throw new EngineError("This WealthCounsel sign-in has expired or was not started here. Start again from Settings.", 400);
    this.store.saveSettings(SYSTEM, { config: { oauthState: undefined, oauthStateAt: undefined } });
    await this.tokenRequest({ grant_type: "authorization_code", code: String(p.code ?? ""), redirect_uri: this.cfg.redirectUri });
    this.store.saveSettings(SYSTEM, { config: { mode: "api" } });
  }

  /** The member's own integration: their WealthCounsel password is used once and never stored. */
  async connectWithPassword(username: string, password: string) {
    this.needApp();
    if (!username || !password) throw new EngineError("Enter the WealthCounsel username and password", 400);
    await this.tokenRequest({ grant_type: "password", username, password, scope: WC_SCOPES });
    this.store.saveSettings(SYSTEM, { config: { mode: "api" } });
  }

  disconnect() {
    this.saveTokens(null);
  }

  private async tokenRequest(fields: Record<string, string>) {
    const res = await this.fetch(this.cfg.tokenUrl, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", Authorization: `Basic ${Buffer.from(`${this.cfg.clientId}:${this.cfg.clientSecret}`).toString("base64")}` },
      body: new URLSearchParams(fields).toString(),
    });
    let j: any = null;
    try {
      j = JSON.parse(await res.text());
    } catch {
      /* not JSON */
    }
    if (res.status !== 200 || !j?.access_token) throw new EngineError(`WealthCounsel refused the sign-in (${j?.error_description ?? j?.error ?? `HTTP ${res.status}`})`, 400);
    const prev = this.tokens();
    // Refresh tokens rotate: always keep the newest one.
    this.saveTokens({ access: j.access_token, refresh: j.refresh_token ?? prev?.refresh ?? null, expiresAt: Number.isFinite(Number(j.expires_in)) ? this.now() + Number(j.expires_in) * 1000 : null });
  }

  private async refresh() {
    const t = this.tokens();
    if (!t?.refresh) throw new EngineError("WealthCounsel needs to be connected again (the sign-in has expired)", 400);
    await this.tokenRequest({ grant_type: "refresh_token", refresh_token: t.refresh });
  }

  // ================================================================== API requests

  async request(method: string, path: string, body?: any): Promise<{ status: number; json: any; headers: { get(n: string): string | null } }> {
    let refreshed = false;
    let tries = 0;
    for (;;) {
      let t = this.tokens();
      if (!t) throw new EngineError("Lawdesk isn't connected to WealthCounsel", 400);
      if (t.expiresAt && t.expiresAt - this.now() < 60_000 && !refreshed) {
        await this.refresh();
        refreshed = true;
        t = this.tokens()!;
      }
      this.requests++;
      const res = await this.fetch(`${this.cfg.apiUrl}${path}`, {
        method,
        headers: { Authorization: `Bearer ${t.access}`, Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      if (res.status === 401 && !refreshed) {
        await this.refresh();
        refreshed = true;
        continue;
      }
      if (res.status === 429 && ++tries <= 5) {
        const ra = Number(res.headers.get("Retry-After"));
        await this.sleep((Number.isFinite(ra) && ra > 0 ? ra : 30) * 1000);
        continue;
      }
      const text = await res.text();
      let json: any = null;
      try {
        json = text ? JSON.parse(text) : null;
      } catch {
        /* empty or not JSON */
      }
      // The spec documents validation errors under status 300, so anything outside 2xx is an error.
      if (res.status < 200 || res.status >= 300) {
        const msg = json?.message ?? json?.error ?? (Array.isArray(json?.errors) ? json.errors.map((e: any) => e.message ?? e).join("; ") : null) ?? `HTTP ${res.status}`;
        throw Object.assign(new EngineError(`WealthCounsel refused the request: ${msg}`, res.status === 404 ? 404 : 502), { remoteStatus: res.status });
      }
      return { status: res.status, json, headers: res.headers };
    }
  }

  private idOf(r: { json: any; headers: { get(n: string): string | null } }): string {
    const id = r.json?.id ?? r.json?.data?.id ?? r.headers.get("Location")?.split("/").pop();
    if (!id) throw new EngineError("WealthCounsel didn't say which record it created", 502);
    return String(id);
  }

  private list(r: { json: any }): any[] {
    const j = r.json;
    return Array.isArray(j) ? j : Array.isArray(j?.data) ? j.data : Array.isArray(j?.contacts) ? j.contacts : Array.isArray(j?.matters) ? j.matters : Array.isArray(j?.items) ? j.items : [];
  }

  async test() {
    const s = this.settings();
    if (s.mode === "zapier") {
      await this.sendZapier({ event: "test", sentAt: new Date(this.now()).toISOString(), message: "Test from Lawdesk" });
      return { ok: true, message: "Zapier received the test." };
    }
    await this.request("GET", "/contacts?limit=1");
    return { ok: true, message: "WealthCounsel answered." };
  }

  // ================================================================== push

  async pushHousehold(hid: number, opts: { reason?: string } = {}) {
    const s = this.settings();
    try {
      if (s.mode === "zapier") return await this.pushZapier(hid, opts.reason);
      if (s.mode !== "api") throw new EngineError("Choose how to reach WealthCounsel in Settings > Clio and WealthCounsel sync", 400);
      return await this.pushApi(hid, opts.reason);
    } catch (e: any) {
      this.store.log(SYSTEM, hid, "push", false, `Couldn't send to WealthCounsel: ${e.message}`);
      throw e;
    }
  }

  async matchContact(p: any): Promise<any | null> {
    const ext = await this.request("GET", `/contacts?externalId=${encodeURIComponent(wcExternalId(p.id))}&limit=5`);
    const byExt = this.list(ext).find((c) => c.externalId === wcExternalId(p.id));
    if (byExt) return byExt;
    if (isCompany(p)) return null;
    const first = String(p.firstName ?? "").trim().toLowerCase();
    const last = String(p.lastName ?? "").trim().toLowerCase();
    if (!first || !last) return null;
    const res = await this.request("GET", `/contacts?name=${encodeURIComponent(`${p.firstName} ${p.lastName}`)}&limit=25`);
    const same = this.list(res).filter((c) => String(c.firstName ?? "").trim().toLowerCase() === first && String(c.lastName ?? "").trim().toLowerCase() === last && (!c.externalId || personIdFromExternal(c.externalId) == null));
    if (p.dob) return same.find((c) => String(c.dob ?? "").slice(0, 10) === p.dob) ?? (same.length === 1 && !same[0].dob ? same[0] : null);
    return same.length === 1 ? same[0] : null;
  }

  private async pushApi(hid: number, reason?: string) {
    const r = { created: 0, updated: 0, unchanged: 0, pulled: 0, conflicts: 0, problems: [] as string[] };
    let bundle = this.est.bundle(hid);
    const clients = (bundle.people as any[]).filter((p) => p.role === "client" || p.role === "spouse").sort((a, b) => a.position - b.position);
    const idOf = new Map<number, string>();
    // Clients first, so the spouse link can be set; then everyone else as unattached contacts.
    const order = [...clients, ...(bundle.people as any[]).filter((p) => !clients.includes(p))];
    for (const p of order) {
      if (!fullName(p).trim()) continue;
      try {
        idOf.set(p.id, await this.pushContact(hid, p, null, clients.includes(p), r));
      } catch (e: any) {
        r.problems.push(`${fullName(p)}: ${e.message}`);
      }
    }
    // Second pass: spouseId both ways.
    if (clients.length === 2 && idOf.get(clients[0].id) && idOf.get(clients[1].id)) {
      bundle = this.est.bundle(hid);
      for (const [me, other] of [
        [clients[0], clients[1]],
        [clients[1], clients[0]],
      ]) {
        const fresh = (bundle.people as any[]).find((x) => x.id === me.id);
        await this.pushContact(hid, fresh, idOf.get(other.id)!, true, r).catch((e) => r.problems.push(`${fullName(me)}: ${e.message}`));
      }
    }
    const clientIds = clients.map((c) => idOf.get(c.id)).filter(Boolean) as string[];
    const admins = this.db.prepare("SELECT * FROM estate_administrations WHERE household_id = ?").all(hid) as any[];
    if (clientIds.length && (bundle.household.status !== "administration" || !admins.length || this.store.link(SYSTEM, "household", hid, "matter")))
      await this.pushMatter("household", hid, wcMatterPayload({ kind: "household", id: hid, name: bundle.household.name, clients: clientIds, desc: "Estate plan (from Lawdesk)", openDate: String(bundle.household.createdAt ?? "").slice(0, 10) || null }), r).catch((e) => r.problems.push(`Matter: ${e.message}`));
    for (const ad of admins) {
      const dec = idOf.get(ad.subject_person_id);
      if (!dec) continue;
      const decedent = (bundle.people as any[]).find((p) => p.id === ad.subject_person_id);
      await this.pushMatter("administration", ad.id, wcMatterPayload({ kind: "administration", id: ad.id, name: `Estate of ${fullName(decedent)}`, clients: [dec], desc: [ad.court_county ? `${ad.court_county} County` : null, ad.case_number ? `Case ${ad.case_number}` : null].filter(Boolean).join(", ") || undefined, openDate: ad.opened_on }), r).catch((e) => r.problems.push(`Administration matter: ${e.message}`));
    }
    const summary = `Sent to WealthCounsel${reason ? ` (${reason})` : ""}: ${r.created} added, ${r.updated} updated, ${r.unchanged} unchanged${r.pulled ? `, ${r.pulled} changes taken from WealthCounsel` : ""}${r.conflicts ? `, ${r.conflicts} to review` : ""}${r.problems.length ? `, ${r.problems.length} problems` : ""}`;
    this.store.log(SYSTEM, hid, "push", !r.problems.length, summary, r.problems.length ? r.problems : null);
    return r;
  }

  private async pushContact(hid: number, p: any, spouseId: string | null, isClient: boolean, r: any): Promise<string> {
    let link = this.store.link(SYSTEM, "person", p.id, "contact");
    const spouse = spouseId ?? (link ? (this.store.base(link.id) as any).spouseId ?? null : null);
    const payload = wcContactPayload(p, { spouseId: spouse, isClient });
    const hash = hashOf(payload);
    if (link && link.localHash === hash) {
      r.unchanged++;
      return link.remoteId;
    }
    if (!link) {
      const found = await this.matchContact(p);
      if (!found) {
        const res = await this.request("POST", "/contacts", payload);
        const id = this.idOf(res);
        link = this.store.saveLink(SYSTEM, "person", p.id, "contact", id, { hash, remoteUpdatedAt: res.json?.modified ?? null });
        this.store.setBase(link.id, { ...localVals(p), spouseId: spouse });
        r.created++;
        return id;
      }
      link = this.store.saveLink(SYSTEM, "person", p.id, "contact", String(found.id), { remoteUpdatedAt: found.modified ?? null });
    }
    const cur = (await this.request("GET", `/contacts/${link.remoteId}`)).json;
    const person = this.applyRemote(hid, p, link, cur ?? {}, r);
    const out = wcContactPayload(person, { spouseId: spouse, isClient });
    // A PUT replaces the record, so keep fields of theirs we don't manage, and theirs where review is pending.
    const open = this.store.openConflictFields(SYSTEM, "person", p.id);
    const merged = { ...(cur ?? {}), ...out };
    for (const f of open) {
      const key = f === "email" ? "emails" : f === "phone" ? "phones" : f === "address" ? "addresses" : f;
      if (cur && key in cur) merged[key] = cur[key];
    }
    delete merged.id;
    delete merged.created;
    delete merged.modified;
    delete merged.matters;
    await this.request("PUT", `/contacts/${link.remoteId}`, merged);
    const back = (await this.request("GET", `/contacts/${link.remoteId}`)).json; // PUT answers 204: read it back
    this.store.saveLink(SYSTEM, "person", p.id, "contact", link.remoteId, { hash: hashOf(wcContactPayload(person, { spouseId: spouse, isClient })), remoteUpdatedAt: back?.modified ?? null });
    this.store.setBase(link.id, { ...wcContactVals(back ?? merged), spouseId: spouse });
    r.updated++;
    return link.remoteId;
  }

  private async pushMatter(entity: "household" | "administration", localId: number, payload: any, r: any) {
    const link = this.store.link(SYSTEM, entity, localId, "matter");
    const hash = hashOf(payload);
    if (link && link.localHash === hash) return void r.unchanged++;
    if (link) {
      const cur = (await this.request("GET", `/matters/${link.remoteId}`)).json ?? {};
      const body = { ...cur, ...payload };
      for (const k of ["id", "created", "modified"]) delete body[k];
      await this.request("PUT", `/matters/${link.remoteId}`, body);
      this.store.saveLink(SYSTEM, entity, localId, "matter", link.remoteId, { hash });
      return void r.updated++;
    }
    const res = await this.request("POST", "/matters", payload);
    this.store.saveLink(SYSTEM, entity, localId, "matter", this.idOf(res), { hash, remoteUpdatedAt: res.json?.modified ?? null });
    r.created++;
  }

  // ================================================================== pull

  applyRemote(hid: number, p: any, link: Link, remote: any, r: { pulled: number; conflicts: number }) {
    const policy = this.settings().conflictPolicy;
    const base = this.store.base(link.id) as Partial<PersonVals> & { spouseId?: string | null };
    const { spouseId, ...baseVals } = base;
    const ours = localVals(p);
    const theirs = wcContactVals(remote);
    const m = threeWay(ours, theirs, baseVals, { policy, oursAt: p.updatedAt, theirsAt: remote.modified ?? null, skip: this.store.openConflictFields(SYSTEM, "person", p.id) });
    for (const c of m.conflicts) {
      this.store.addConflict({ householdId: hid, system: SYSTEM, entity: "person", localId: p.id, remoteId: link.remoteId, field: c.field, ours: c.ours, theirs: c.theirs, oursAt: p.updatedAt, theirsAt: remote.modified ?? null });
      r.conflicts++;
    }
    const take = { ...m.takeTheirs };
    if (take.dob && !/^\d{4}-\d{2}-\d{2}$/.test(take.dob)) delete take.dob;
    if (!Object.keys(take).length) return p;
    if (Object.keys(baseVals).length)
      for (const [f, v] of Object.entries(take)) this.store.addConflict({ householdId: hid, system: SYSTEM, entity: "person", localId: p.id, remoteId: link.remoteId, field: f, ours: (ours as any)[f], theirs: v, oursAt: p.updatedAt, theirsAt: remote.modified ?? null, status: "took_theirs" });
    const updated = this.est.update(hid, "people", p.id, valsToPersonPatch(take), sys);
    this.store.setBase(link.id, { ...base, ...take });
    r.pulled += Object.keys(take).length;
    this.store.log(SYSTEM, hid, "pull", true, `Took ${Object.keys(take).map((f) => FIELD_LABELS[f]?.toLowerCase() ?? f).join(", ")} for ${fullName(updated)} from WealthCounsel`);
    return updated;
  }

  async pullHousehold(hid: number) {
    const s = this.settings();
    if (s.mode !== "api") throw new EngineError(s.mode === "zapier" ? "With the Zapier route, WealthCounsel changes arrive by themselves when the Zap runs" : "WealthCounsel isn't connected", 400);
    const r = { pulled: 0, conflicts: 0, checked: 0, problems: [] as string[] };
    for (const l of this.store.householdLinks(hid, SYSTEM)) {
      if (l.entity !== "person" || l.remoteType !== "contact") continue;
      try {
        const c = (await this.request("GET", `/contacts/${l.remoteId}`)).json;
        const p = this.est.get(hid, "people", l.localId);
        this.applyRemote(hid, p, l, c ?? {}, r);
        r.checked++;
      } catch (e: any) {
        r.problems.push(e.message);
      }
    }
    this.store.log(SYSTEM, hid, "pull", !r.problems.length, `Checked ${r.checked} WealthCounsel contacts: ${r.pulled} changes taken${r.conflicts ? `, ${r.conflicts} to review` : ""}`, r.problems.length ? r.problems : null);
    return r;
  }

  /** No webhooks or "changed since" in the API: read the most recently modified contacts and act on linked ones. */
  async poll() {
    if (this.settings().mode !== "api" || !this.tokens()) return { contacts: 0 };
    const since = this.settings().config.lastPollAt ?? "";
    const started = new Date(this.now()).toISOString();
    const res = await this.request("GET", "/contacts?sort=modified&limit=200");
    let n = 0;
    for (const c of this.list(res)) {
      if (since && c.modified && String(c.modified) <= since) continue;
      for (const l of this.store.linksByRemote(SYSTEM, "contact", String(c.id))) {
        const row = this.db.prepare("SELECT household_id FROM estate_people WHERE id = ?").get(l.localId) as any;
        if (!row) continue;
        this.applyRemote(row.household_id, this.est.get(row.household_id, "people", l.localId), l, c, { pulled: 0, conflicts: 0 });
        n++;
      }
    }
    this.store.saveSettings(SYSTEM, { config: { lastPollAt: started } });
    return { contacts: n };
  }

  // ================================================================== Zapier

  zapierPayload(hid: number) {
    const b = this.est.bundle(hid);
    const clients = (b.people as any[]).filter((p) => p.role === "client" || p.role === "spouse").sort((x, y) => x.position - y.position);
    const contacts = (b.people as any[]).map((p) => {
      const spouse = clients.includes(p) ? clients.find((c) => c !== p) : null;
      return { ...wcContactPayload(p, { isClient: clients.includes(p) }), role: p.role, spouseExternalId: spouse ? wcExternalId(spouse.id) : null };
    });
    const admins = this.db.prepare("SELECT * FROM estate_administrations WHERE household_id = ?").all(hid) as any[];
    const matters = [
      wcMatterPayload({ kind: "household", id: hid, name: b.household.name, clients: clients.map((c) => wcExternalId(c.id)), desc: "Estate plan (from Lawdesk)" }),
      ...admins.map((ad) => wcMatterPayload({ kind: "administration", id: ad.id, name: `Estate of ${fullName((b.people as any[]).find((p) => p.id === ad.subject_person_id))}`, clients: [wcExternalId(ad.subject_person_id)], openDate: ad.opened_on })),
    ];
    return { event: "household.push", sentAt: new Date(this.now()).toISOString(), household: { id: hid, name: b.household.name, county: b.household.county ?? null }, contacts, matters, note: "clients in matters are externalIds; find or create each contact by externalId first" };
  }

  async sendZapier(payload: any) {
    const c = this.settings().config;
    const url = String(c.zapierHookUrl ?? "");
    if (!isZapierHook(url)) throw new EngineError("Set the Zapier catch-hook URL (it starts with https://hooks.zapier.com/) in Settings first", 400);
    const secret = this.store.openSecret(c.zapierSecret);
    if (!secret) throw new EngineError("The Zapier signing secret is missing; save the Zapier settings again", 400);
    const body = JSON.stringify(payload);
    const ts = String(Math.floor(this.now() / 1000));
    const res = await this.fetch(url, { method: "POST", headers: { "Content-Type": "application/json", "X-Lawdesk-Timestamp": ts, "X-Lawdesk-Signature": `sha256=${signPayload(secret, ts, body)}` }, body });
    if (res.status < 200 || res.status >= 300) throw new EngineError(`Zapier refused the data (HTTP ${res.status})`, 502);
  }

  private async pushZapier(hid: number, reason?: string) {
    const payload = this.zapierPayload(hid);
    await this.sendZapier(payload);
    this.store.log(SYSTEM, hid, "push", true, `Sent ${payload.contacts.length} contacts and ${payload.matters.length} matter${payload.matters.length === 1 ? "" : "s"} to Zapier for WealthCounsel${reason ? ` (${reason})` : ""}`);
    return { created: 0, updated: 0, unchanged: 0, pulled: 0, conflicts: 0, problems: [], sent: payload.contacts.length };
  }

  /** Make new Zapier secrets (outbound signing and inbound check). Returned once, to paste into Zapier. */
  newSecrets() {
    if (!this.store.canStoreSecrets()) throw new EngineError("Set ESTATE_DATA_KEY on the server first: the Zapier secrets are stored encrypted with it.", 400);
    const outbound = randomBytes(24).toString("base64url");
    const inbound = randomBytes(24).toString("base64url");
    this.store.saveSettings(SYSTEM, { config: { zapierSecret: this.store.sealSecret(outbound), inboundSecret: this.store.sealSecret(inbound) } });
    return { signingSecret: outbound, inboundSecret: inbound };
  }

  /**
   * Zapier → us: a WealthCounsel contact or matter that is new or changed. Zapier must send the
   * inbound secret in X-Lawdesk-Secret. Body: { type: "contact"|"matter", data: {...WealthCounsel fields} }.
   */
  handleZapierInbound(headers: Record<string, string | string[] | undefined>, body: any): { status: number; body: any } {
    const secret = this.store.openSecret(this.settings().config.inboundSecret);
    const given = headers["x-lawdesk-secret"];
    const g = Array.isArray(given) ? given[0] : given;
    if (!secret || !g || !safeEqual(String(g), secret)) return { status: 401, body: { error: "Wrong or missing X-Lawdesk-Secret" } };
    const type = String(body?.type ?? "").toLowerCase();
    const d = body?.data ?? {};
    if (type === "contact") {
      let link = d.id ? this.store.linksByRemote(SYSTEM, "contact", String(d.id))[0] : undefined;
      const pid = personIdFromExternal(d.externalId);
      if (!link && pid) {
        const row = this.db.prepare("SELECT id FROM estate_people WHERE id = ?").get(pid) as any;
        if (row && d.id) link = this.store.saveLink(SYSTEM, "person", pid, "contact", String(d.id), {});
      }
      if (!link) return { status: 200, body: { ok: true, matched: false } };
      const row = this.db.prepare("SELECT household_id FROM estate_people WHERE id = ?").get(link.localId) as any;
      if (!row) return { status: 200, body: { ok: true, matched: false } };
      const r = { pulled: 0, conflicts: 0 };
      this.applyRemote(row.household_id, this.est.get(row.household_id, "people", link.localId), link, d, r);
      this.store.log(SYSTEM, row.household_id, "webhook", true, `WealthCounsel contact change from Zapier: ${r.pulled} taken${r.conflicts ? `, ${r.conflicts} to review` : ""}`);
      return { status: 200, body: { ok: true, matched: true, ...r } };
    }
    if (type === "matter") {
      const m = /^lawdesk-(household|administration)-(\d+)$/.exec(String(d.refnum ?? ""));
      let link = d.id ? this.store.linksByRemote(SYSTEM, "matter", String(d.id))[0] : undefined;
      if (!link && m && d.id) link = this.store.saveLink(SYSTEM, m[1], Number(m[2]), "matter", String(d.id), {});
      if (!link) return { status: 200, body: { ok: true, matched: false } };
      const hid = link.entity === "household" ? link.localId : (this.db.prepare("SELECT household_id FROM estate_administrations WHERE id = ?").get(link.localId) as any)?.household_id;
      if (hid) this.store.log(SYSTEM, hid, "webhook", true, `WealthCounsel matter "${String(d.name ?? d.id).slice(0, 100)}" changed${d.status ? ` (status ${String(d.status).slice(0, 20)})` : ""}`);
      return { status: 200, body: { ok: true, matched: true } };
    }
    return { status: 400, body: { error: 'type must be "contact" or "matter"' } };
  }
}

export function isZapierHook(url: string) {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && (u.hostname === "hooks.zapier.com" || u.hostname.endsWith(".hooks.zapier.com"));
  } catch {
    return false;
  }
}
