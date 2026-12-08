// The household store: create, read, update and delete households and everything in them
// (people, fiduciaries, gifts, assets, debts, digital assets, vault items, answers).
// Other estate files (questionnaire, acquisition, drafting, administration, timeline, sync)
// build on this. API objects are camelCase; columns are snake_case.

import { randomBytes } from "node:crypto";
import type { DB } from "../db.ts";
import { EngineError } from "../engine.ts";
import { last4, open, seal } from "./crypto.ts";
import {
  ASSET_CATEGORIES,
  DEBT_KINDS,
  DIGITAL_CATEGORIES,
  DIGITAL_INSTRUCTIONS,
  FIDUCIARY_ROLES,
  HOUSEHOLD_STATUSES,
  OWNERSHIP,
  PERSON_ROLES,
} from "./schema.ts";

export const nowIso = () => new Date().toISOString();
const camel = (s: string) => s.replace(/_([a-z0-9])/g, (_, c) => c.toUpperCase());
const snake = (s: string) => s.replace(/[A-Z]/g, (c) => "_" + c.toLowerCase());

type Kind = "text" | "int" | "bool" | "json" | "date" | "real";
interface FieldSpec {
  kind: Kind;
  oneOf?: readonly string[];
  max?: number;
  required?: boolean;
}
/** A secret: the API takes `ssn`, stores ssn_enc + ssn_last4, and returns only ssnLast4 (and hasSsn). */
interface SecretSpec {
  input: string;
  enc: string;
  last4?: string;
}
export interface EntitySpec {
  table: string;
  fields: Record<string, FieldSpec>; // keyed by column name
  secrets?: SecretSpec[];
  softDelete?: boolean;
  timestamps?: boolean;
  order: string;
}

const T = (max = 500): FieldSpec => ({ kind: "text", max });
const D: FieldSpec = { kind: "date" };
const I: FieldSpec = { kind: "int" };
const B: FieldSpec = { kind: "bool" };
const J: FieldSpec = { kind: "json" };
const one = (xs: readonly string[], required = false): FieldSpec => ({ kind: "text", oneOf: xs, required });
const personRef: FieldSpec = { kind: "int" };

export const SPECS = {
  people: {
    table: "estate_people",
    order: "position, id",
    timestamps: true,
    fields: {
      contact_id: I,
      role: one(PERSON_ROLES, true),
      position: I,
      first_name: T(100),
      middle_name: T(100),
      last_name: T(100),
      suffix: T(20),
      preferred_name: T(100),
      organization: T(200),
      relationship: T(200),
      related_to: one(["client1", "client2", "both", "none"]),
      dob: D,
      email: T(200),
      phone: T(50),
      address: J,
      citizenship: T(100),
      marital_status: one(["single", "married", "divorced", "widowed", "separated", "domestic_partner", ""]),
      marriage_date: D,
      prior_marriages: T(1000),
      has_prenup: B,
      special_needs: B,
      occupation: T(200),
      employer: T(200),
      veteran: B,
      deceased_on: D,
      incapacitated_on: D,
      notes: T(5000),
    },
    secrets: [{ input: "ssn", enc: "ssn_enc", last4: "ssn_last4" }],
  },
  fiduciaries: {
    table: "estate_fiduciaries",
    order: "for_person_id, role, rank, id",
    fields: { for_person_id: { ...personRef, required: true }, role: one(FIDUCIARY_ROLES, true), person_id: { ...personRef, required: true }, rank: I, serves_jointly: B, notes: T(2000) },
  },
  gifts: {
    table: "estate_gifts",
    order: "for_person_id, position, id",
    fields: {
      for_person_id: { ...personRef, required: true },
      kind: one(["specific", "cash", "residuary", "contingent_residuary"], true),
      beneficiary_person_id: personRef,
      asset_id: I,
      description: T(2000),
      amount_cents: I,
      share_pct: { kind: "real" },
      per_stirpes: B,
      conditions: T(2000),
      position: I,
    },
  },
  assets: {
    table: "estate_assets",
    order: "category, id",
    timestamps: true,
    softDelete: true,
    fields: {
      category: one(ASSET_CATEGORIES, true),
      description: { kind: "text", max: 500, required: true },
      institution: T(200),
      account_last4: T(4),
      owner_person_id: personRef,
      joint_owner_person_id: personRef,
      ownership: one(OWNERSHIP),
      title_notes: T(2000),
      value_cents: I,
      value_as_of: D,
      cost_basis_cents: I,
      designations: J,
      address: J,
      legal_description: T(5000),
      parcel_id: T(100),
      county: T(100),
      is_homestead: B,
      policy_type: T(100),
      face_amount_cents: I,
      insured_person_id: personRef,
      dod_value_cents: I,
      dod_value_source: T(500),
      admin_status: one(["held", "located", "collected", "retitled", "sold", "distributed", "abandoned"]),
      source: one(["csv", "document_extraction", "plaid", "county_records", "password_manager", "clio", "manual", "client"]),
      source_ref: T(200),
      notes: T(5000),
    },
    secrets: [{ input: "accountNumber", enc: "account_enc", last4: "account_last4" }],
  },
  debts: {
    table: "estate_debts",
    order: "kind, id",
    timestamps: true,
    softDelete: true,
    fields: {
      kind: one(DEBT_KINDS, true),
      creditor: { kind: "text", max: 200, required: true },
      account_last4: T(4),
      owner_person_id: personRef,
      joint: B,
      balance_cents: I,
      balance_as_of: D,
      secured_by_asset_id: I,
      source: T(50),
      notes: T(5000),
    },
  },
  digital: {
    table: "estate_digital_assets",
    order: "category, service, id",
    timestamps: true,
    softDelete: true,
    fields: {
      owner_person_id: personRef,
      category: one(DIGITAL_CATEGORIES, true),
      service: { kind: "text", max: 200, required: true },
      url: T(500),
      username: T(200),
      instruction: one(DIGITAL_INSTRUCTIONS),
      allow_content_disclosure: B,
      online_tool_used: B,
      recipient_person_id: personRef,
      notes: T(5000),
      source: T(50),
    },
    secrets: [{ input: "secret", enc: "secret_enc" }],
  },
  vault: {
    table: "estate_vault_items",
    order: "kind, id",
    timestamps: true,
    softDelete: true,
    fields: {
      owner_person_id: personRef,
      document_id: I,
      kind: { kind: "text", max: 50, required: true },
      title: { kind: "text", max: 300, required: true },
      original_location: T(500),
      release_on: one(["never", "now", "incapacity", "death"]),
      release_to: J,
      uploaded_by_client: B,
      notes: T(5000),
    },
  },
} satisfies Record<string, EntitySpec>;
export type EntityName = keyof typeof SPECS;
export const ENTITY_NAMES = Object.keys(SPECS) as EntityName[];

/** Columns that hold another person in the same household (checked on write). */
const PERSON_COLUMNS = ["for_person_id", "person_id", "beneficiary_person_id", "owner_person_id", "joint_owner_person_id", "insured_person_id", "recipient_person_id"];
const ASSET_COLUMNS = ["asset_id", "secured_by_asset_id"];

function coerce(col: string, spec: FieldSpec, v: unknown): unknown {
  if (v === undefined) return undefined;
  if (v === null || v === "") {
    if (spec.required) throw new EngineError(`${camel(col)} is required`);
    if (spec.kind === "json") return col === "address" ? "{}" : "[]";
    if (spec.kind === "bool") return 0;
    return null;
  }
  switch (spec.kind) {
    case "text": {
      const s = String(v).trim();
      if (spec.max && s.length > spec.max) throw new EngineError(`${camel(col)} is too long (${spec.max} characters at most)`);
      if (spec.oneOf && !spec.oneOf.includes(s)) throw new EngineError(`${camel(col)} must be one of: ${spec.oneOf.filter(Boolean).join(", ")}`);
      if (spec.required && !s) throw new EngineError(`${camel(col)} is required`);
      return s;
    }
    case "int": {
      const n = typeof v === "number" ? v : Number(String(v).replace(/[$,\s]/g, ""));
      if (!Number.isFinite(n) || !Number.isInteger(n)) throw new EngineError(`${camel(col)} must be a whole number`);
      return n;
    }
    case "real": {
      const n = Number(v);
      if (!Number.isFinite(n)) throw new EngineError(`${camel(col)} must be a number`);
      return n;
    }
    case "bool":
      return v === true || v === 1 || v === "1" || v === "true" || v === "yes" ? 1 : 0;
    case "date": {
      const s = String(v).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z"))) throw new EngineError(`${camel(col)} must be a date (yyyy-mm-dd)`);
      return s;
    }
    case "json":
      return JSON.stringify(typeof v === "string" ? JSON.parse(v) : v);
  }
}

export function rowOut(spec: EntitySpec, r: any): any {
  if (!r) return r;
  const o: any = {};
  for (const [k, v] of Object.entries(r)) {
    if (spec.secrets?.some((s) => s.enc === k)) {
      o["has" + camel("_" + k.replace(/_enc$/, ""))] = v != null;
      continue;
    }
    const f = spec.fields[k];
    if (f?.kind === "json") o[camel(k)] = v ? JSON.parse(String(v)) : null;
    else if (f?.kind === "bool") o[camel(k)] = !!v;
    else o[camel(k)] = v;
  }
  return o;
}

export interface Actor {
  userId: number | null;
  viaPortal?: boolean;
  ip?: string | null;
}

export class Estate {
  db: DB;
  constructor(db: DB) {
    this.db = db;
  }

  // ------------------------------------------------------------------ households
  listHouseholds(opts: { status?: string; q?: string; hiddenMatterIds?: Set<number> } = {}) {
    const rows = this.db
      .prepare(
        `SELECT h.*, u.name AS owner_name, m.name AS matter_name,
                (SELECT COUNT(*) FROM estate_people p WHERE p.household_id = h.id) AS people_count,
                (SELECT COALESCE(SUM(value_cents),0) FROM estate_assets a WHERE a.household_id = h.id AND a.deleted_at IS NULL) AS asset_total_cents,
                (SELECT COUNT(*) FROM estate_administrations ad WHERE ad.household_id = h.id AND ad.status = 'open') AS open_admins,
                (SELECT MIN(due_on) FROM estate_timeline t WHERE t.household_id = h.id AND t.status = 'open' AND t.stale = 0 AND t.due_on IS NOT NULL) AS next_due_on
           FROM estate_households h
           LEFT JOIN users u ON u.id = h.owner_id
           LEFT JOIN matters m ON m.id = h.matter_id
          WHERE h.deleted_at IS NULL ${opts.status ? "AND h.status = ?" : ""}
          ORDER BY h.updated_at DESC`,
      )
      .all(...(opts.status ? [opts.status] : [])) as any[];
    const q = opts.q?.trim().toLowerCase();
    return rows
      .filter((r) => !(r.matter_id && opts.hiddenMatterIds?.has(r.matter_id)))
      .filter((r) => !q || r.name.toLowerCase().includes(q))
      .map((r) => this.householdOut(r));
  }

  private householdOut(r: any) {
    const { portal_token, ...rest } = r;
    const o: any = {};
    for (const [k, v] of Object.entries(rest)) o[camel(k)] = v;
    o.hasPortalLink = !!portal_token;
    return o;
  }

  household(id: number) {
    const r = this.db.prepare("SELECT h.*, u.name AS owner_name, m.name AS matter_name FROM estate_households h LEFT JOIN users u ON u.id = h.owner_id LEFT JOIN matters m ON m.id = h.matter_id WHERE h.id = ? AND h.deleted_at IS NULL").get(id);
    if (!r) throw new EngineError("No such client file", 404);
    return this.householdOut(r);
  }

  /** The household with everything in it: what the household screen, drafting and sync read. */
  bundle(id: number) {
    const h = this.household(id);
    const out: any = { household: h };
    for (const name of ENTITY_NAMES) out[name] = this.list(id, name);
    out.answers = this.answers(id);
    return out;
  }

  createHousehold(input: any, actor: Actor) {
    const name = String(input.name ?? "").trim();
    if (!name) throw new EngineError("Give the client file a name");
    const now = nowIso();
    const status = input.status ?? "invited";
    if (!HOUSEHOLD_STATUSES.includes(status)) throw new EngineError("Unknown status");
    const r = this.db
      .prepare(
        `INSERT INTO estate_households (name, matter_id, status, owner_id, county, notes, review_frequency, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(name, input.matterId ?? null, status, input.ownerId ?? actor.userId ?? null, input.county ?? null, input.notes ?? null, input.reviewFrequency ?? "annual", now, now);
    const id = Number(r.lastInsertRowid);
    // The clients themselves, if given: [{firstName,lastName,email,...}]
    const clients: any[] = Array.isArray(input.clients) ? input.clients : [];
    clients.slice(0, 2).forEach((c, i) => this.create(id, "people", { ...c, role: i === 0 ? "client" : "spouse", position: i, relatedTo: "none" }, actor));
    return this.household(id);
  }

  updateHousehold(id: number, input: any, _actor: Actor) {
    this.household(id);
    const map: Record<string, string> = { name: "name", matterId: "matter_id", status: "status", ownerId: "owner_id", county: "county", notes: "notes", reviewFrequency: "review_frequency", nextReviewOn: "next_review_on", questionnaireId: "questionnaire_id" };
    const sets: string[] = [];
    const vals: any[] = [];
    for (const [k, col] of Object.entries(map)) {
      if (input[k] === undefined) continue;
      if (k === "status" && !HOUSEHOLD_STATUSES.includes(input[k])) throw new EngineError("Unknown status");
      if (k === "reviewFrequency" && !["off", "quarterly", "semiannual", "annual"].includes(input[k])) throw new EngineError("Unknown review frequency");
      sets.push(`${col} = ?`);
      vals.push(input[k] === "" ? null : input[k]);
    }
    if (sets.length) this.db.prepare(`UPDATE estate_households SET ${sets.join(", ")}, updated_at = ? WHERE id = ?`).run(...vals, nowIso(), id);
    return this.household(id);
  }

  deleteHousehold(id: number) {
    this.household(id);
    this.db.prepare("UPDATE estate_households SET deleted_at = ?, portal_token = NULL WHERE id = ?").run(nowIso(), id);
    return { ok: true };
  }

  touch(id: number) {
    this.db.prepare("UPDATE estate_households SET updated_at = ? WHERE id = ?").run(nowIso(), id);
  }

  /** A fresh client portal link (the old one stops working). Returns the token once. */
  newPortalToken(id: number, days = 30) {
    this.household(id);
    const token = randomBytes(24).toString("base64url");
    const exp = new Date(Date.now() + days * 86400000).toISOString();
    this.db.prepare("UPDATE estate_households SET portal_token = ?, portal_token_expires = ?, updated_at = ? WHERE id = ?").run(token, exp, nowIso(), id);
    return { token, expires: exp };
  }

  householdByToken(token: string): number {
    const r = this.db.prepare("SELECT id, portal_token_expires FROM estate_households WHERE portal_token = ? AND deleted_at IS NULL").get(String(token)) as any;
    if (!r || (r.portal_token_expires && Date.parse(r.portal_token_expires) < Date.now())) throw new EngineError("This link has expired or is not valid. Ask the firm for a new one.", 404);
    return r.id;
  }

  // ------------------------------------------------------------------ entities
  list(householdId: number, name: EntityName) {
    const spec: EntitySpec = SPECS[name];
    return (this.db.prepare(`SELECT * FROM ${spec.table} WHERE household_id = ? ${spec.softDelete ? "AND deleted_at IS NULL" : ""} ORDER BY ${spec.order}`).all(householdId) as any[]).map((r) => rowOut(spec, r));
  }

  get(householdId: number, name: EntityName, id: number) {
    const spec: EntitySpec = SPECS[name];
    const r = this.db.prepare(`SELECT * FROM ${spec.table} WHERE id = ? AND household_id = ? ${spec.softDelete ? "AND deleted_at IS NULL" : ""}`).get(id, householdId);
    if (!r) throw new EngineError("Not found", 404);
    return rowOut(spec, r);
  }

  private columns(householdId: number, spec: EntitySpec, input: any, creating: boolean) {
    const cols: string[] = [];
    const vals: any[] = [];
    for (const [col, f] of Object.entries(spec.fields)) {
      const key = camel(col);
      let v = input[key];
      if (v === undefined && input[col] !== undefined) v = input[col];
      if (v === undefined) {
        if (creating && f.required) throw new EngineError(`${key} is required`);
        continue;
      }
      const c = coerce(col, f, v);
      if (c !== null && PERSON_COLUMNS.includes(col) && !this.db.prepare("SELECT 1 FROM estate_people WHERE id = ? AND household_id = ?").get(c as number, householdId))
        throw new EngineError(`${key}: that person isn't in this client file`);
      if (c !== null && ASSET_COLUMNS.includes(col) && !this.db.prepare("SELECT 1 FROM estate_assets WHERE id = ? AND household_id = ?").get(c as number, householdId))
        throw new EngineError(`${key}: that asset isn't in this client file`);
      cols.push(col);
      vals.push(c);
    }
    for (const s of spec.secrets ?? []) {
      const v = input[s.input];
      if (v === undefined) continue;
      if (v === null || v === "") {
        cols.push(s.enc);
        vals.push(null);
        continue;
      }
      const str = String(v).trim();
      if (s.input === "ssn" && !/^\d{3}-?\d{2}-?\d{4}$/.test(str)) throw new EngineError("A Social Security number has 9 digits");
      cols.push(s.enc);
      vals.push(seal(str));
      if (s.last4) {
        const i = cols.indexOf(s.last4);
        if (i >= 0) vals[i] = last4(str);
        else (cols.push(s.last4), vals.push(last4(str)));
      }
    }
    return { cols, vals };
  }

  create(householdId: number, name: EntityName, input: any, _actor: Actor) {
    this.household(householdId);
    const spec: EntitySpec = SPECS[name];
    const { cols, vals } = this.columns(householdId, spec, input ?? {}, true);
    if (spec.timestamps) {
      const now = nowIso();
      cols.push("created_at", "updated_at");
      vals.push(now, now);
    }
    if (name === "people" && !cols.includes("position")) {
      const max = this.db.prepare("SELECT COALESCE(MAX(position), 1) AS m FROM estate_people WHERE household_id = ?").get(householdId) as any;
      cols.push("position");
      vals.push(Math.max(2, max.m + 1));
    }
    const r = this.db.prepare(`INSERT INTO ${spec.table} (household_id, ${cols.join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")})`).run(householdId, ...vals);
    this.touch(householdId);
    return this.get(householdId, name, Number(r.lastInsertRowid));
  }

  update(householdId: number, name: EntityName, id: number, input: any, _actor: Actor) {
    this.get(householdId, name, id);
    const spec: EntitySpec = SPECS[name];
    const { cols, vals } = this.columns(householdId, spec, input ?? {}, false);
    if (spec.timestamps) (cols.push("updated_at"), vals.push(nowIso()));
    if (cols.length) this.db.prepare(`UPDATE ${spec.table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...vals, id);
    this.touch(householdId);
    return this.get(householdId, name, id);
  }

  remove(householdId: number, name: EntityName, id: number) {
    this.get(householdId, name, id);
    const spec: EntitySpec = SPECS[name];
    if (spec.softDelete) this.db.prepare(`UPDATE ${spec.table} SET deleted_at = ? WHERE id = ?`).run(nowIso(), id);
    else this.db.prepare(`DELETE FROM ${spec.table} WHERE id = ?`).run(id);
    this.touch(householdId);
    return { ok: true };
  }

  /** Read one stored secret in full, and log that someone did. */
  reveal(householdId: number, name: EntityName, id: number, field: string, actor: Actor) {
    const spec: EntitySpec = SPECS[name];
    const s = spec.secrets?.find((x) => x.input === field);
    if (!s) throw new EngineError("Nothing secret by that name", 404);
    const r = this.db.prepare(`SELECT ${s.enc} AS v FROM ${spec.table} WHERE id = ? AND household_id = ?`).get(id, householdId) as any;
    if (!r) throw new EngineError("Not found", 404);
    this.log(householdId, actor, `view_${field}`, `${name}:${id}`);
    return { value: r.v ? open(r.v) : null };
  }

  log(householdId: number, actor: Actor, action: string, target: string) {
    this.db
      .prepare("INSERT INTO estate_access_log (household_id, at, user_id, via_portal, action, target, ip) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .run(householdId, nowIso(), actor.userId ?? null, actor.viaPortal ? 1 : 0, action, target, actor.ip ?? null);
  }

  accessLog(householdId: number) {
    return (this.db.prepare("SELECT l.*, u.name AS user_name FROM estate_access_log l LEFT JOIN users u ON u.id = l.user_id WHERE household_id = ? ORDER BY l.id DESC LIMIT 500").all(householdId) as any[]).map((r) =>
      Object.fromEntries(Object.entries(r).map(([k, v]) => [camel(k), v])),
    );
  }

  // ------------------------------------------------------------------ answers
  answers(householdId: number) {
    const out: Record<string, any> = {};
    for (const r of this.db.prepare("SELECT key, person_id, value FROM estate_answers WHERE household_id = ?").all(householdId) as any[]) {
      out[r.person_id ? `${r.key}@${r.person_id}` : r.key] = JSON.parse(r.value);
    }
    return out;
  }

  setAnswers(householdId: number, values: Record<string, unknown>, actor: Actor) {
    this.household(householdId);
    const up = this.db.prepare(
      `INSERT INTO estate_answers (household_id, person_id, key, value, updated_by, updated_by_client, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT (household_id, key, person_id) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by, updated_by_client = excluded.updated_by_client, updated_at = excluded.updated_at`,
    );
    // person_id is part of the primary key and SQLite treats NULLs as distinct, so household-wide answers are replaced by hand.
    const delWide = this.db.prepare("DELETE FROM estate_answers WHERE household_id = ? AND key = ? AND person_id IS NULL");
    for (const [rawKey, v] of Object.entries(values ?? {})) {
      const [key, pid] = rawKey.split("@");
      if (!/^[a-z0-9_.]{1,100}$/i.test(key)) throw new EngineError(`Bad answer key ${key}`);
      const personId = pid ? Number(pid) : null;
      if (personId != null && !this.db.prepare("SELECT 1 FROM estate_people WHERE id = ? AND household_id = ?").get(personId, householdId)) throw new EngineError("Answer for a person not in this file");
      const json = JSON.stringify(v ?? null);
      if (json.length > 20000) throw new EngineError("Answer too long");
      if (personId == null) delWide.run(householdId, key);
      up.run(householdId, personId, key, json, actor.viaPortal ? null : actor.userId, actor.viaPortal ? 1 : 0, nowIso());
    }
    this.touch(householdId);
    return this.answers(householdId);
  }

  /** The household's two clients (client 1 first). */
  clients(householdId: number) {
    return this.list(householdId, "people").filter((p: any) => p.role === "client" || p.role === "spouse").sort((a: any, b: any) => a.position - b.position);
  }
}

export const fullName = (p: any) => (p ? [p.firstName, p.middleName, p.lastName, p.suffix].filter(Boolean).join(" ") || p.organization || "" : "");
export { snake, camel };
