// Routes for Clio and WealthCounsel sync: per client file (status, push, pull, conflicts, the
// WealthCounsel entry sheet), firm settings (admins), and the two public webhooks, which check
// their own signature or secret (csrf: false).

import { type Ctx, type Route, intParam } from "../../http.ts";
import { EngineError } from "../../engine.ts";
import { ADMIN } from "../../auth/access.ts";
import { REGIONS } from "../../clio_import/api.ts";
import { fullName } from "../store.ts";
import { OUR_FIELDS, entrySheetHtml } from "../sync/mapping.ts";
import { syncServices } from "../sync/scheduler.ts";
import { resolveConflict } from "../sync/clio.ts";
import { isZapierHook } from "../sync/wealthcounsel.ts";
import { estateFor, hid } from "./common.ts";

const body = (ctx: Ctx) => (ctx.body && typeof ctx.body === "object" ? ctx.body : {});

function clioOf(ctx: Ctx) {
  const c = syncServices(ctx.db).clio;
  if (!c) throw new EngineError("Clio isn't set up on this server (CLIO_CLIENT_ID and CLIO_CLIENT_SECRET). See docs/estate-sync.md.", 400);
  return c;
}

function clioHost(ctx: Ctx) {
  const c = syncServices(ctx.db).clio;
  return c?.http.cfg.host ?? REGIONS.us;
}

/** Where a linked record opens in Clio's web app. Demo ids (seed data) have no page. */
function clioUrl(host: string, type: string, id: string) {
  if (id.startsWith("demo-")) return null;
  if (type === "matter") return `${host}/nc/#/matters/${id}`;
  if (type === "contact") return `${host}/nc/#/contacts/${id}`;
  if (type === "task") return `${host}/nc/#/tasks`;
  if (type === "calendar_entry") return `${host}/nc/#/calendars`;
  if (type === "document") return `${host}/nc/#/documents/${id}/details`;
  return null;
}

function linkLabel(ctx: Ctx, l: { entity: string; localId: number; remoteType: string }) {
  const db = ctx.db;
  if (l.entity === "person") {
    const p = db.prepare("SELECT first_name AS firstName, last_name AS lastName, organization FROM estate_people WHERE id = ?").get(l.localId) as any;
    return fullName(p) || "Person";
  }
  if (l.entity === "household") return "Estate planning matter";
  if (l.entity === "administration") return "Administration matter";
  if (l.entity === "note") return "Intake summary";
  if (l.entity === "inventory") return "Inventory";
  if (l.entity === "timeline") return (db.prepare("SELECT title FROM estate_timeline WHERE id = ?").get(l.localId) as any)?.title ?? "Deadline";
  return l.entity;
}

function redirect(to: string) {
  return { __raw: true, status: 303, contentType: "text/plain; charset=utf-8", headers: { Location: to }, body: "Returning to Lawdesk" };
}

function householdStatus(ctx: Ctx, id: number) {
  const { clio, wc, store } = syncServices(ctx.db);
  const host = clioHost(ctx);
  const links = (system: "clio" | "wealthcounsel") =>
    store
      .householdLinks(id, system)
      .filter((l) => !l.remoteType.startsWith("relationship@"))
      .map((l) => ({
        id: l.id,
        entity: l.entity,
        label: linkLabel(ctx, l),
        remoteType: l.remoteType,
        remoteId: l.remoteId,
        demo: l.remoteId.startsWith("demo-"),
        url: system === "clio" ? clioUrl(host, l.remoteType, l.remoteId) : null,
        syncedAt: l.syncedAt,
      }));
  const cs = clio?.settings();
  const ws = wc.status();
  return {
    clio: {
      configured: !!clio,
      connected: !!clio?.http.connected(),
      enabled: !!cs?.enabled,
      autoPush: !!cs?.autoPush,
      links: links("clio"),
      last: store.lastSync(id, "clio"),
    },
    wealthcounsel: { mode: ws.mode, enabled: ws.enabled, connected: ws.mode === "zapier" ? !!ws.zapierHookUrl : ws.apiConnected, links: links("wealthcounsel"), last: store.lastSync(id, "wealthcounsel") },
    conflicts: store.conflicts(id, "open"),
    decisions: store.conflicts(id, "all").filter((c) => c.status !== "open").slice(0, 20),
    log: store.logFor(id, 60),
  };
}

function clioSettings(ctx: Ctx) {
  const { clio } = syncServices(ctx.db);
  if (!clio) return { configured: false, ourFields: OUR_FIELDS };
  const s = clio.settings();
  const tok = (() => {
    try {
      return clio.http.auth.tokens.get();
    } catch {
      return null;
    }
  })();
  return {
    configured: true,
    region: clio.http.cfg.region,
    redirectUri: clio.http.cfg.redirectUri,
    encrypted: !!clio.http.cfg.tokenKey,
    connected: !!tok,
    connectedAt: tok?.connectedAt ?? null,
    enabled: s.enabled,
    autoPush: s.autoPush,
    autoPushAdmin: s.autoPushAdmin,
    deadlinesAs: s.deadlinesAs,
    conflictPolicy: s.conflictPolicy,
    inventoryAs: s.inventoryAs,
    customFields: s.customFields,
    ourFields: OUR_FIELDS,
    lastPollAt: s.config.lastPollAt ?? null,
    publicUrl: clio.publicUrl,
    webhooks: clio.webhooks(),
    lastError: s.config.lastConnectError ?? null,
  };
}

const oneOf = <T extends string>(v: unknown, xs: readonly T[], name: string): T | undefined => {
  if (v === undefined) return undefined;
  if (!xs.includes(v as T)) throw new EngineError(`${name} must be one of ${xs.join(", ")}`);
  return v as T;
};

export const syncRoutes: Route[] = [
  // ---------------------------------------------------------------- a client file
  { method: "GET", path: "/estate/households/:hid/sync", handler: (ctx) => householdStatus(ctx, hid(ctx)) },
  {
    method: "POST",
    path: "/estate/households/:hid/sync/clio/push",
    handler: async (ctx) => {
      const id = hid(ctx);
      const r = await clioOf(ctx).pushHousehold(id, { reason: "on request" });
      return { result: r, status: householdStatus(ctx, id) };
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/sync/clio/pull",
    handler: async (ctx) => {
      const id = hid(ctx);
      const r = await clioOf(ctx).pullHousehold(id);
      return { result: r, status: householdStatus(ctx, id) };
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/sync/wealthcounsel/push",
    handler: async (ctx) => {
      const id = hid(ctx);
      const r = await syncServices(ctx.db).wc.pushHousehold(id, { reason: "on request" });
      return { result: r, status: householdStatus(ctx, id) };
    },
  },
  {
    method: "POST",
    path: "/estate/households/:hid/sync/wealthcounsel/pull",
    handler: async (ctx) => {
      const id = hid(ctx);
      const r = await syncServices(ctx.db).wc.pullHousehold(id);
      return { result: r, status: householdStatus(ctx, id) };
    },
  },
  {
    method: "GET",
    path: "/estate/households/:hid/sync/wealthcounsel/entry-sheet",
    handler: (ctx) => ({
      __raw: true,
      contentType: "text/html; charset=utf-8",
      body: entrySheetHtml(estateFor(ctx).bundle(hid(ctx)), { stylesheets: ["/app.css", "/css/estate-sync.css"] }),
    }),
  },
  {
    method: "POST",
    path: "/estate/households/:hid/sync/conflicts/:id/resolve",
    handler: async (ctx) => {
      const id = hid(ctx);
      const cid = intParam(ctx, "id");
      const { store } = syncServices(ctx.db);
      const c = store.conflict(cid);
      if (!c || c.household_id !== id) throw new EngineError("Not found", 404);
      const choice = oneOf(body(ctx).choice, ["ours", "theirs"] as const, "choice");
      if (!choice) throw new EngineError("Choose ours or theirs");
      resolveConflict(ctx.db, store, cid, choice, ctx.userId);
      return householdStatus(ctx, id);
    },
  },

  // ---------------------------------------------------------------- firm settings
  { method: "GET", path: "/estate/sync/settings", roles: ADMIN, handler: (ctx) => ({ clio: clioSettings(ctx), wealthcounsel: syncServices(ctx.db).wc.status() }) },
  {
    method: "PUT",
    path: "/estate/sync/settings/clio",
    roles: ADMIN,
    handler: (ctx) => {
      const b = body(ctx);
      const { store } = syncServices(ctx.db);
      const config: Record<string, any> = {};
      const d = oneOf(b.deadlinesAs, ["tasks", "calendar", "both", "off"] as const, "deadlinesAs");
      if (d) config.deadlinesAs = d;
      const p = oneOf(b.conflictPolicy, ["review", "newest"] as const, "conflictPolicy");
      if (p) config.conflictPolicy = p;
      const inv = oneOf(b.inventoryAs, ["note", "document", "off"] as const, "inventoryAs");
      if (inv) config.inventoryAs = inv;
      if (b.autoPushAdmin !== undefined) config.autoPushAdmin = !!b.autoPushAdmin;
      if (b.customFields !== undefined) {
        const m: Record<string, any> = {};
        for (const f of OUR_FIELDS) {
          const v = b.customFields?.[f.key];
          if (v && v.id) m[f.key] = { id: String(v.id).slice(0, 40), name: String(v.name ?? "").slice(0, 200), type: String(v.type ?? "text_line").slice(0, 40) };
        }
        config.customFields = m;
      }
      store.saveSettings("clio", { enabled: b.enabled === undefined ? undefined : !!b.enabled, autoPush: b.autoPush === undefined ? undefined : !!b.autoPush, config });
      ctx.engine.log("estate_sync_settings", "Changed the Clio sync settings", { userId: ctx.userId });
      return clioSettings(ctx);
    },
  },
  { method: "GET", path: "/estate/sync/clio/custom-fields", roles: ADMIN, handler: (ctx) => clioOf(ctx).listCustomFields() },
  { method: "POST", path: "/estate/sync/clio/connect", roles: ADMIN, handler: (ctx) => ({ url: clioOf(ctx).http.auth.authorizeUrl(ctx.userId) }) },
  {
    method: "GET",
    path: "/estate/sync/clio/oauth/callback",
    roles: ADMIN,
    handler: async (ctx) => {
      const c = clioOf(ctx);
      const { store } = syncServices(ctx.db);
      try {
        await c.http.auth.completeAuthorization({ code: ctx.query.get("code"), state: ctx.query.get("state"), error: ctx.query.get("error") }, ctx.userId);
        store.saveSettings("clio", { config: { lastConnectError: undefined } });
        ctx.engine.log("clio_connected", "Connected Lawdesk to Clio for estate-planning sync", { userId: ctx.userId });
      } catch (e: any) {
        store.saveSettings("clio", { config: { lastConnectError: String(e?.message ?? "Sign-in failed").slice(0, 300) } });
      }
      return redirect("/#/settings/estate-sync");
    },
  },
  {
    method: "POST",
    path: "/estate/sync/clio/disconnect",
    roles: ADMIN,
    handler: async (ctx) => {
      const c = clioOf(ctx);
      await c.removeWebhooks().catch(() => {});
      await c.http.auth.disconnect();
      ctx.engine.log("clio_disconnected", "Disconnected Lawdesk from Clio (sync and import)", { userId: ctx.userId });
      return clioSettings(ctx);
    },
  },
  {
    method: "POST",
    path: "/estate/sync/clio/webhooks",
    roles: ADMIN,
    handler: async (ctx) => {
      const r = await clioOf(ctx).ensureWebhooks();
      return { result: r, settings: clioSettings(ctx) };
    },
  },
  { method: "POST", path: "/estate/sync/clio/poll", roles: ADMIN, handler: async (ctx) => clioOf(ctx).poll() },
  { method: "GET", path: "/estate/sync/clio/matters", handler: async (ctx) => clioOf(ctx).searchMatters(String(ctx.query.get("q") ?? "").slice(0, 100)) },
  {
    method: "POST",
    path: "/estate/sync/clio/import",
    handler: async (ctx) => {
      const id = String(body(ctx).matterId ?? "");
      if (!/^\d{1,20}$/.test(id)) throw new EngineError("Choose a Clio matter");
      return clioOf(ctx).importMatter(id, { userId: ctx.userId });
    },
  },
  {
    method: "PUT",
    path: "/estate/sync/settings/wealthcounsel",
    roles: ADMIN,
    handler: (ctx) => {
      const b = body(ctx);
      const { store, wc } = syncServices(ctx.db);
      const config: Record<string, any> = {};
      const mode = oneOf(b.mode, ["off", "api", "zapier"] as const, "mode");
      if (mode) config.mode = mode;
      const p = oneOf(b.conflictPolicy, ["review", "newest"] as const, "conflictPolicy");
      if (p) config.conflictPolicy = p;
      if (b.autoPushAdmin !== undefined) config.autoPushAdmin = !!b.autoPushAdmin;
      if (b.zapierHookUrl !== undefined) {
        const u = String(b.zapierHookUrl ?? "").trim();
        if (u && !isZapierHook(u)) throw new EngineError("The Zapier catch-hook URL must start with https://hooks.zapier.com/");
        config.zapierHookUrl = u;
      }
      store.saveSettings("wealthcounsel", { enabled: b.enabled === undefined ? undefined : !!b.enabled, autoPush: b.autoPush === undefined ? undefined : !!b.autoPush, config });
      ctx.engine.log("estate_sync_settings", "Changed the WealthCounsel sync settings", { userId: ctx.userId });
      return wc.status();
    },
  },
  {
    method: "POST",
    path: "/estate/sync/wealthcounsel/secrets",
    roles: ADMIN,
    handler: (ctx) => {
      const r = syncServices(ctx.db).wc.newSecrets();
      ctx.engine.log("estate_sync_settings", "Made new Zapier secrets for WealthCounsel sync", { userId: ctx.userId });
      return r;
    },
  },
  { method: "POST", path: "/estate/sync/wealthcounsel/connect", roles: ADMIN, handler: (ctx) => ({ url: syncServices(ctx.db).wc.authorizeUrl() }) },
  {
    method: "POST",
    path: "/estate/sync/wealthcounsel/password",
    roles: ADMIN,
    handler: async (ctx) => {
      const b = body(ctx);
      const { wc } = syncServices(ctx.db);
      await wc.connectWithPassword(String(b.username ?? "").trim(), String(b.password ?? ""));
      ctx.engine.log("estate_sync_settings", "Connected Lawdesk to WealthCounsel", { userId: ctx.userId });
      return wc.status();
    },
  },
  {
    method: "GET",
    path: "/estate/sync/wealthcounsel/oauth/callback",
    roles: ADMIN,
    handler: async (ctx) => {
      const { wc, store } = syncServices(ctx.db);
      try {
        await wc.completeAuthorization({ code: ctx.query.get("code"), state: ctx.query.get("state"), error: ctx.query.get("error") });
        store.saveSettings("wealthcounsel", { config: { lastConnectError: undefined } });
        ctx.engine.log("estate_sync_settings", "Connected Lawdesk to WealthCounsel", { userId: ctx.userId });
      } catch (e: any) {
        store.saveSettings("wealthcounsel", { config: { lastConnectError: String(e?.message ?? "Sign-in failed").slice(0, 300) } });
      }
      return redirect("/#/settings/estate-sync");
    },
  },
  {
    method: "POST",
    path: "/estate/sync/wealthcounsel/disconnect",
    roles: ADMIN,
    handler: (ctx) => {
      const { wc } = syncServices(ctx.db);
      wc.disconnect();
      return wc.status();
    },
  },
  { method: "POST", path: "/estate/sync/wealthcounsel/test", roles: ADMIN, handler: (ctx) => syncServices(ctx.db).wc.test() },

  // ---------------------------------------------------------------- public webhooks (they check their own signature)
  {
    method: "POST",
    path: "/estate/sync/clio/webhook/:token",
    public: true,
    csrf: false,
    handler: (ctx) => {
      const c = syncServices(ctx.db).clio;
      if (!c) return { __raw: true, status: 410, contentType: "text/plain", body: "Gone" };
      const r = c.handleWebhook(ctx.params.token, (ctx.req?.headers ?? {}) as any, ctx.rawBody ?? "");
      return { __raw: true, status: r.status, contentType: "text/plain; charset=utf-8", headers: r.headers, body: r.body };
    },
  },
  {
    method: "POST",
    path: "/estate/sync/wealthcounsel/zapier",
    public: true,
    csrf: false,
    handler: (ctx) => {
      const r = syncServices(ctx.db).wc.handleZapierInbound((ctx.req?.headers ?? {}) as any, ctx.body);
      return { __raw: true, status: r.status, contentType: "application/json; charset=utf-8", body: JSON.stringify(r.body) };
    },
  },
];
