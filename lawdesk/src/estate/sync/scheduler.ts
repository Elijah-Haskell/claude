// Wiring and the background job for Clio / WealthCounsel sync.
//
// syncServices(db) builds the Clio and WealthCounsel sync objects from the environment (tests
// replace `syncSetup`). tick() runs every few minutes once startEstateSyncScheduler(db) is called:
//   - renews Clio webhooks a week before they expire (Clio allows 31 days at most)
//   - polls Clio (updated_since) and WealthCounsel (sort=modified) for changes a webhook missed
//   - pushes client files automatically when the firm turned that on: after the client submits
//     the questionnaire, and after an administration event or timeline change on a linked file.
// Other areas don't need to call anything: the job notices those changes from the tables.

import type { DB } from "../../db.ts";
import { configFromEnv, type ClioConfig } from "../../clio_import/api.ts";
import { ClioHttp, type HttpDeps } from "./http.ts";
import { ClioSync } from "./clio.ts";
import { SyncStore } from "./store.ts";
import { WcSync, wcConfigFromEnv, type WcConfig } from "./wealthcounsel.ts";

export const syncSetup: {
  clio: () => ClioConfig | null;
  wc: () => WcConfig;
  publicUrl: () => string | null;
  deps: HttpDeps;
} = {
  clio: () => {
    const c = configFromEnv();
    if (!c) return null;
    const port = process.env.PORT ?? "3000";
    const base = (process.env.LAWDESK_PUBLIC_URL || `http://localhost:${port}`).replace(/\/+$/, "");
    return { ...c, redirectUri: process.env.ESTATE_CLIO_REDIRECT_URI?.trim() || `${base}/api/estate/sync/clio/oauth/callback` };
  },
  wc: () => wcConfigFromEnv(),
  publicUrl: () => process.env.LAWDESK_PUBLIC_URL?.trim() || null,
  deps: {},
};

const cache = new WeakMap<DB, { key: string; clio: ClioSync | null; wc: WcSync; store: SyncStore }>();

export function syncServices(db: DB) {
  const cc = syncSetup.clio();
  const wcc = syncSetup.wc();
  const key = JSON.stringify([cc?.clientId, cc?.host, cc?.redirectUri, wcc.clientId, wcc.apiUrl, syncSetup.publicUrl()]);
  let s = cache.get(db);
  if (!s || s.key !== key) {
    const store = new SyncStore(db);
    s = {
      key,
      store,
      clio: cc ? new ClioSync(db, new ClioHttp(db, cc, syncSetup.deps), { publicUrl: syncSetup.publicUrl(), store }) : null,
      wc: new WcSync(db, wcc, syncSetup.deps, store),
    };
    cache.set(db, s);
  }
  return s;
}

/** Client files due an automatic push, per the firm's settings. */
export function autoPushCandidates(db: DB, store: SyncStore, system: "clio" | "wealthcounsel", opts: { adminChanges: boolean }): { hid: number; reason: string }[] {
  const out: { hid: number; reason: string }[] = [];
  const rows = db.prepare("SELECT id, submitted_at, status FROM estate_households WHERE deleted_at IS NULL").all() as any[];
  for (const h of rows) {
    const last = store.lastPushAt(h.id, system) ?? "";
    if (h.submitted_at && h.submitted_at > last && h.status !== "invited") {
      out.push({ hid: h.id, reason: "questionnaire submitted" });
      continue;
    }
    if (!opts.adminChanges || !last) continue; // only files already sent once
    const changed = db
      .prepare(
        `SELECT MAX(x) AS at FROM (
           SELECT MAX(updated_at) AS x FROM estate_timeline WHERE household_id = ?
           UNION ALL SELECT MAX(created_at) FROM estate_events WHERE household_id = ?)`,
      )
      .get(h.id, h.id) as any;
    if (changed?.at && changed.at > last) out.push({ hid: h.id, reason: "administration or timeline change" });
  }
  return out;
}

export async function tick(db: DB, log: (m: string) => void = () => {}) {
  const { clio, wc, store } = syncServices(db);
  const report: string[] = [];
  const cs = store.settings("clio");
  if (clio && cs.enabled && clio.http.connected()) {
    try {
      const w = await clio.ensureWebhooks();
      if (w.ok && ((w as any).created || (w as any).renewed)) report.push(`Clio webhooks: ${(w as any).created} created, ${(w as any).renewed} renewed`);
      await clio.idle();
      await clio.poll();
      if (cs.autoPush)
        for (const c of autoPushCandidates(db, store, "clio", { adminChanges: clio.settings().autoPushAdmin }).slice(0, 5))
          await clio.pushHousehold(c.hid, { reason: `automatic: ${c.reason}` }).catch((e) => report.push(`Clio push ${c.hid}: ${e.message}`));
    } catch (e: any) {
      report.push(`Clio: ${e.message}`);
    }
  }
  const ws = wc.settings();
  if (ws.enabled && ws.mode !== "off") {
    try {
      if (ws.mode === "api") await wc.poll();
      if (ws.autoPush)
        for (const c of autoPushCandidates(db, store, "wealthcounsel", { adminChanges: !!ws.config.autoPushAdmin }).slice(0, 5))
          await wc.pushHousehold(c.hid, { reason: `automatic: ${c.reason}` }).catch((e) => report.push(`WealthCounsel push ${c.hid}: ${e.message}`));
    } catch (e: any) {
      report.push(`WealthCounsel: ${e.message}`);
    }
  }
  for (const r of report) log(`[estate-sync] ${r}`);
  return report;
}

/** Start the background job (every 5 minutes by default). Returns { stop }. */
export function startEstateSyncScheduler(db: DB, opts: { everyMs?: number; log?: (m: string) => void } = {}) {
  let busy = false;
  const run = async () => {
    if (busy) return;
    busy = true;
    try {
      await tick(db, opts.log ?? ((m) => console.error(m)));
    } finally {
      busy = false;
    }
  };
  const first = setTimeout(run, 20_000);
  const t = setInterval(run, opts.everyMs ?? 5 * 60_000);
  first.unref?.();
  t.unref?.();
  return { stop: () => (clearTimeout(first), clearInterval(t)) };
}
