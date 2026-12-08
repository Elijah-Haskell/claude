// Bookkeeping shared by the Clio and WealthCounsel sync: which of our records is linked to which
// remote record (estate_sync_links), what both sides agreed on at the last sync (estate_sync_base),
// the log, the settings, and fields waiting for a person to choose (estate_sync_conflicts).

import { createHash } from "node:crypto";
import type { DB } from "../../db.ts";
import { canStoreSecrets, open, seal } from "../crypto.ts";
import { nowIso } from "../store.ts";

export type System = "clio" | "wealthcounsel";

export interface Link {
  id: number;
  system: System;
  entity: string;
  localId: number;
  remoteType: string;
  remoteId: string;
  remoteEtag: string | null;
  localHash: string | null;
  remoteUpdatedAt: string | null;
  syncedAt: string;
}

const linkOut = (r: any): Link | null =>
  r
    ? {
        id: r.id,
        system: r.system,
        entity: r.entity,
        localId: r.local_id,
        remoteType: r.remote_type,
        remoteId: r.remote_id,
        remoteEtag: r.remote_etag,
        localHash: r.local_hash,
        remoteUpdatedAt: r.remote_updated_at,
        syncedAt: r.synced_at,
      }
    : null;

export const hashOf = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex").slice(0, 32);

export class SyncStore {
  db: DB;
  now: () => string;
  constructor(db: DB, now: () => string = nowIso) {
    this.db = db;
    this.now = now;
  }

  // ---------------------------------------------------------------- links
  link(system: System, entity: string, localId: number, remoteType: string): Link | null {
    return linkOut(this.db.prepare("SELECT * FROM estate_sync_links WHERE system = ? AND entity = ? AND local_id = ? AND remote_type = ?").get(system, entity, localId, remoteType));
  }
  linksByRemote(system: System, remoteType: string, remoteId: string): Link[] {
    return (this.db.prepare("SELECT * FROM estate_sync_links WHERE system = ? AND remote_type = ? AND remote_id = ?").all(system, remoteType, String(remoteId)) as any[]).map((r) => linkOut(r)!);
  }
  linkById(id: number): Link | null {
    return linkOut(this.db.prepare("SELECT * FROM estate_sync_links WHERE id = ?").get(id));
  }
  saveLink(system: System, entity: string, localId: number, remoteType: string, remoteId: string, extra: { etag?: string | null; hash?: string | null; remoteUpdatedAt?: string | null } = {}): Link {
    this.db
      .prepare(
        `INSERT INTO estate_sync_links (system, entity, local_id, remote_type, remote_id, remote_etag, local_hash, remote_updated_at, synced_at)
         VALUES (?,?,?,?,?,?,?,?,?)
         ON CONFLICT (system, entity, local_id, remote_type) DO UPDATE SET remote_id = excluded.remote_id,
           remote_etag = COALESCE(excluded.remote_etag, remote_etag), local_hash = COALESCE(excluded.local_hash, local_hash),
           remote_updated_at = COALESCE(excluded.remote_updated_at, remote_updated_at), synced_at = excluded.synced_at`,
      )
      .run(system, entity, localId, remoteType, String(remoteId), extra.etag ?? null, extra.hash ?? null, extra.remoteUpdatedAt ?? null, this.now());
    return this.link(system, entity, localId, remoteType)!;
  }
  /** Forget what we last sent, so the next push sends the record again. */
  markDirty(linkId: number) {
    this.db.prepare("UPDATE estate_sync_links SET local_hash = NULL WHERE id = ?").run(linkId);
  }
  removeLink(id: number) {
    this.db.prepare("DELETE FROM estate_sync_links WHERE id = ?").run(id);
  }

  /** Every link that belongs to one client file (its people, matter, administrations, timeline, notes). */
  householdLinks(householdId: number, system?: System): Link[] {
    const rows = this.db
      .prepare(
        `SELECT l.* FROM estate_sync_links l WHERE ${system ? "l.system = ? AND" : ""} (
            (l.entity IN ('household','note','inventory','entry_sheet') AND l.local_id = ?)
         OR (l.entity = 'person' AND l.local_id IN (SELECT id FROM estate_people WHERE household_id = ?))
         OR (l.entity = 'administration' AND l.local_id IN (SELECT id FROM estate_administrations WHERE household_id = ?))
         OR (l.entity = 'timeline' AND l.local_id IN (SELECT id FROM estate_timeline WHERE household_id = ?)))
         ORDER BY l.entity, l.local_id, l.remote_type`,
      )
      .all(...(system ? [system] : []), householdId, householdId, householdId, householdId) as any[];
    return rows.map((r) => linkOut(r)!);
  }

  base(linkId: number): Record<string, any> {
    const r = this.db.prepare("SELECT vals FROM estate_sync_base WHERE link_id = ?").get(linkId) as any;
    return r ? JSON.parse(r.vals) : {};
  }
  setBase(linkId: number, vals: Record<string, any>) {
    this.db.prepare("INSERT INTO estate_sync_base (link_id, vals) VALUES (?, ?) ON CONFLICT (link_id) DO UPDATE SET vals = excluded.vals").run(linkId, JSON.stringify(vals));
  }

  // ---------------------------------------------------------------- log
  log(system: System, householdId: number | null, direction: "push" | "pull" | "webhook", ok: boolean, summary: string, detail: unknown = null) {
    this.db
      .prepare("INSERT INTO estate_sync_log (system, household_id, at, direction, ok, summary, detail) VALUES (?,?,?,?,?,?,?)")
      .run(system, householdId, this.now(), direction, ok ? 1 : 0, summary.slice(0, 500), detail == null ? null : typeof detail === "string" ? detail.slice(0, 4000) : JSON.stringify(detail).slice(0, 4000));
  }
  logFor(householdId: number, limit = 100) {
    return (this.db.prepare("SELECT * FROM estate_sync_log WHERE household_id = ? ORDER BY id DESC LIMIT ?").all(householdId, limit) as any[]).map((r) => ({
      id: r.id,
      system: r.system,
      at: r.at,
      direction: r.direction,
      ok: !!r.ok,
      summary: r.summary,
      detail: r.detail,
    }));
  }
  lastSync(householdId: number, system: System): { at: string; ok: boolean; direction: string } | null {
    const r = this.db.prepare("SELECT at, ok, direction FROM estate_sync_log WHERE household_id = ? AND system = ? ORDER BY id DESC LIMIT 1").get(householdId, system) as any;
    return r ? { at: r.at, ok: !!r.ok, direction: r.direction } : null;
  }
  lastPushAt(householdId: number, system: System): string | null {
    const r = this.db.prepare("SELECT MAX(at) AS at FROM estate_sync_log WHERE household_id = ? AND system = ? AND direction = 'push'").get(householdId, system) as any;
    return r?.at ?? null;
  }

  // ---------------------------------------------------------------- settings
  settings(system: System): { enabled: boolean; autoPush: boolean; config: Record<string, any>; updatedAt: string | null } {
    const r = this.db.prepare("SELECT * FROM estate_sync_settings WHERE system = ?").get(system) as any;
    if (!r) return { enabled: false, autoPush: false, config: {}, updatedAt: null };
    return { enabled: !!r.enabled, autoPush: !!r.auto_push_on_submit, config: JSON.parse(r.config || "{}"), updatedAt: r.updated_at };
  }
  saveSettings(system: System, patch: { enabled?: boolean; autoPush?: boolean; config?: Record<string, any> }) {
    const cur = this.settings(system);
    const config = { ...cur.config, ...(patch.config ?? {}) };
    for (const k of Object.keys(config)) if (config[k] === undefined) delete config[k];
    this.db
      .prepare(
        `INSERT INTO estate_sync_settings (system, enabled, auto_push_on_submit, config, updated_at) VALUES (?,?,?,?,?)
         ON CONFLICT (system) DO UPDATE SET enabled = excluded.enabled, auto_push_on_submit = excluded.auto_push_on_submit, config = excluded.config, updated_at = excluded.updated_at`,
      )
      .run(system, (patch.enabled ?? cur.enabled) ? 1 : 0, (patch.autoPush ?? cur.autoPush) ? 1 : 0, JSON.stringify(config), this.now());
    return this.settings(system);
  }
  /** Secrets inside settings are sealed with ESTATE_DATA_KEY; without it they can't be stored. */
  sealSecret(v: string) {
    return seal(v);
  }
  openSecret(v: string | null | undefined): string | null {
    if (!v) return null;
    try {
      return open(v);
    } catch {
      return null;
    }
  }
  canStoreSecrets() {
    return canStoreSecrets();
  }

  // ---------------------------------------------------------------- conflicts
  addConflict(c: { householdId: number; system: System; entity: string; localId: number; remoteId: string; field: string; ours: unknown; theirs: unknown; oursAt?: string | null; theirsAt?: string | null; status?: "open" | "kept_ours" | "took_theirs" }) {
    // One open conflict per field: a newer remote value replaces the older one.
    this.db.prepare("DELETE FROM estate_sync_conflicts WHERE system = ? AND entity = ? AND local_id = ? AND field = ? AND status = 'open'").run(c.system, c.entity, c.localId, c.field);
    const status = c.status ?? "open";
    this.db
      .prepare(
        "INSERT INTO estate_sync_conflicts (household_id, system, entity, local_id, remote_id, field, ours, theirs, ours_at, theirs_at, status, created_at, resolved_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
      )
      .run(c.householdId, c.system, c.entity, c.localId, String(c.remoteId), c.field, JSON.stringify(c.ours ?? null), JSON.stringify(c.theirs ?? null), c.oursAt ?? null, c.theirsAt ?? null, status, this.now(), status === "open" ? null : this.now());
  }
  conflicts(householdId: number, status: "open" | "all" = "open") {
    return (this.db
      .prepare(
        `SELECT c.*, p.first_name, p.last_name, p.organization, u.name AS resolved_by_name FROM estate_sync_conflicts c
           LEFT JOIN estate_people p ON c.entity = 'person' AND p.id = c.local_id
           LEFT JOIN users u ON u.id = c.resolved_by
          WHERE c.household_id = ? ${status === "open" ? "AND c.status = 'open'" : ""} ORDER BY c.id DESC LIMIT 200`,
      )
      .all(householdId) as any[]).map((r) => ({
      id: r.id,
      system: r.system,
      entity: r.entity,
      localId: r.local_id,
      remoteId: r.remote_id,
      who: [r.first_name, r.last_name].filter(Boolean).join(" ") || r.organization || "",
      field: r.field,
      ours: JSON.parse(r.ours ?? "null"),
      theirs: JSON.parse(r.theirs ?? "null"),
      oursAt: r.ours_at,
      theirsAt: r.theirs_at,
      status: r.status,
      createdAt: r.created_at,
      resolvedAt: r.resolved_at,
      resolvedBy: r.resolved_by_name,
    }));
  }
  conflict(id: number) {
    const r = this.db.prepare("SELECT * FROM estate_sync_conflicts WHERE id = ?").get(id) as any;
    return r ? { ...r, ours: JSON.parse(r.ours ?? "null"), theirs: JSON.parse(r.theirs ?? "null") } : null;
  }
  resolveConflict(id: number, status: "kept_ours" | "took_theirs", userId: number | null) {
    this.db.prepare("UPDATE estate_sync_conflicts SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ?").run(status, this.now(), userId, id);
  }
  openConflictFields(system: System, entity: string, localId: number): Set<string> {
    return new Set((this.db.prepare("SELECT field FROM estate_sync_conflicts WHERE system = ? AND entity = ? AND local_id = ? AND status = 'open'").all(system, entity, localId) as any[]).map((r) => r.field));
  }
}
