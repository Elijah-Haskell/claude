// The client questionnaire: definitions (the built-in Kansas one in questionnaire/builtin.ts,
// plus firm copies in estate_questionnaires), conditional logic, progress, and saving answers.
//
// Answers go to three places, decided by the question:
//   - `field`:          the client's own record (estate_people), e.g. date of birth, marital status, SSN;
//   - `householdField`: the client file itself (review reminder frequency);
//   - otherwise:        estate_answers, keyed `key` (household-wide) or `key@personId` (perClient).
// Group questions ("add a child", "add an account") create, change and remove rows in the
// structured tables through the Estate store, limited to the fields the group lists, so a client
// can never touch a column (or a row) the question doesn't cover.

import type { DB } from "../db.ts";
import { EngineError } from "../engine.ts";
import { type Actor, type EntityName, Estate, nowIso, fullName } from "./store.ts";
import { BUILT_IN_SECTIONS } from "./questionnaire/builtin.ts";

export type QType = "text" | "longtext" | "date" | "yesno" | "choice" | "multi" | "money" | "number" | "email" | "phone" | "ssn" | "address" | "group" | "upload" | "info";
export type FieldType = "text" | "longtext" | "date" | "yesno" | "choice" | "money" | "number" | "email" | "phone" | "address" | "person" | "client" | "relatedTo";
export interface Opt {
  value: string;
  label: string;
}
/** A condition. Exactly one of: fact, key (with equals / oneOf / isTrue / answered), all, any, not. */
export interface Cond {
  fact?: string;
  key?: string;
  equals?: unknown;
  oneOf?: unknown[];
  isTrue?: boolean;
  answered?: boolean;
  all?: Cond[];
  any?: Cond[];
  not?: Cond;
}
export interface GroupField {
  key: string;
  label: string;
  type: FieldType;
  options?: Opt[];
  required?: boolean;
  help?: string;
}
export interface Question {
  key: string;
  label: string;
  type: QType;
  help?: string;
  options?: Opt[];
  required?: boolean;
  perClient?: boolean;
  showIf?: Cond;
  field?: string;
  householdField?: "reviewFrequency";
  /** Can't be removed from a firm's copy (the client's legal name). */
  core?: boolean;
  // group questions
  entity?: GroupEntity;
  preset?: Record<string, unknown>;
  match?: Record<string, unknown[]>;
  fields?: GroupField[];
  itemNoun?: string;
  newPersonRole?: string;
}
export interface Section {
  id: string;
  title: string;
  intro?: string;
  showIf?: Cond;
  questions: Question[];
}
export interface Questionnaire {
  id: number | null;
  name: string;
  builtIn: boolean;
  isDefault: boolean;
  sections: Section[];
  updatedAt?: string | null;
}

export const GROUP_ENTITIES = ["people", "fiduciaries", "gifts", "assets", "debts", "digital", "vault"] as const;
export type GroupEntity = (typeof GROUP_ENTITIES)[number];
export const QTYPES: QType[] = ["text", "longtext", "date", "yesno", "choice", "multi", "money", "number", "email", "phone", "ssn", "address", "group", "upload", "info"];
const FIELD_TYPES: FieldType[] = ["text", "longtext", "date", "yesno", "choice", "money", "number", "email", "phone", "address", "person", "client", "relatedTo"];

/** Client-record fields a question may store to (estate_people, camelCase). */
export const PERSON_FIELDS = ["firstName", "middleName", "lastName", "suffix", "preferredName", "dob", "email", "phone", "address", "ssn", "citizenship", "maritalStatus", "marriageDate", "priorMarriages", "hasPrenup", "occupation", "employer", "veteran"];
/** Columns each group may write, per table (anything else in the input is ignored). */
const GROUP_COLUMNS: Record<GroupEntity, string[]> = {
  people: ["role", "firstName", "middleName", "lastName", "suffix", "organization", "relationship", "relatedTo", "dob", "email", "phone", "address", "specialNeeds", "deceasedOn", "notes", "citizenship"],
  fiduciaries: ["personId", "rank", "servesJointly", "notes"],
  gifts: ["kind", "beneficiaryPersonId", "description", "amountCents", "sharePct", "perStirpes", "conditions"],
  assets: ["category", "description", "institution", "accountLast4", "ownerPersonId", "ownership", "titleNotes", "valueCents", "address", "legalDescription", "county", "isHomestead", "policyType", "faceAmountCents", "insuredPersonId", "notes"],
  debts: ["kind", "creditor", "accountLast4", "ownerPersonId", "joint", "balanceCents", "notes"],
  digital: ["category", "service", "url", "username", "ownerPersonId", "instruction", "allowContentDisclosure", "onlineToolUsed", "recipientPersonId", "notes"],
  vault: ["kind", "title", "ownerPersonId", "originalLocation", "notes"],
};
/** The client the row belongs to, for perClient groups. */
const FOR_COLUMN: Partial<Record<GroupEntity, string>> = { fiduciaries: "forPersonId", gifts: "forPersonId" };

export const FACTS: Record<string, string> = {
  couple: "Planning as a couple",
  married: "A client is married",
  has_children: "Has children",
  has_minor_children: "Has minor children",
  divorced_or_widowed: "A client is divorced or widowed, or was married before",
  special_needs: "Someone in the plan has special needs",
  has_real_estate: "Owns real estate",
  has_pets: "Has pets",
};

export const BUILT_IN: Questionnaire = { id: null, name: "Kansas estate planning (built in)", builtIn: true, isDefault: false, sections: BUILT_IN_SECTIONS };

// ------------------------------------------------------------------ definitions

const bad = (m: string): never => {
  throw new EngineError(m);
};

function checkCond(c: any, keys: Set<string>, where: string): Cond | undefined {
  if (c == null) return undefined;
  if (typeof c !== "object" || Array.isArray(c)) bad(`${where}: a condition must be an object`);
  const out: Cond = {};
  if (c.fact !== undefined) {
    if (!FACTS[c.fact]) bad(`${where}: unknown condition "${c.fact}"`);
    out.fact = c.fact;
  } else if (c.key !== undefined) {
    if (!keys.has(c.key)) bad(`${where}: the condition refers to a question that isn't in this questionnaire (${c.key})`);
    out.key = c.key;
    if (c.equals !== undefined) out.equals = c.equals;
    else if (Array.isArray(c.oneOf)) out.oneOf = c.oneOf.slice(0, 50);
    else if (c.isTrue !== undefined) out.isTrue = !!c.isTrue;
    else if (c.answered !== undefined) out.answered = !!c.answered;
    else bad(`${where}: say what the answer must be`);
  } else if (Array.isArray(c.all)) out.all = c.all.map((x: any) => checkCond(x, keys, where)!);
  else if (Array.isArray(c.any)) out.any = c.any.map((x: any) => checkCond(x, keys, where)!);
  else if (c.not) out.not = checkCond(c.not, keys, where);
  else bad(`${where}: empty condition`);
  return out;
}

function checkOptions(opts: any, where: string): Opt[] {
  if (!Array.isArray(opts) || !opts.length) bad(`${where}: add at least one choice`);
  const seen = new Set<string>();
  return opts.slice(0, 100).map((x: any) => {
    const value = String(x?.value ?? x?.label ?? "").trim().slice(0, 100);
    const label = String(x?.label ?? x?.value ?? "").trim().slice(0, 300);
    if (!value || !label) bad(`${where}: a choice is blank`);
    if (seen.has(value)) bad(`${where}: the choice "${label}" is listed twice`);
    seen.add(value);
    return { value, label };
  });
}

const str = (v: any, max: number) => (v == null ? undefined : String(v).trim().slice(0, max) || undefined);

/** Check a firm's edited sections and return a clean copy. Throws a plain-English error. */
export function validateSections(input: unknown): Section[] {
  if (!Array.isArray(input) || !input.length) bad("A questionnaire needs at least one section");
  const sections = input as any[];
  if (sections.length > 60) bad("Too many sections (60 at most)");
  const keys = new Set<string>();
  const ids = new Set<string>();
  for (const s of sections) for (const q of s?.questions ?? []) if (q?.key) keys.add(String(q.key));
  const seen = new Set<string>();
  const out = sections.map((s, si) => {
    const title = str(s?.title, 200) ?? bad(`Section ${si + 1} needs a title`);
    const id = str(s?.id, 60) ?? `s${si + 1}`;
    if (!/^[a-z0-9_-]+$/i.test(id) || ids.has(id)) bad(`Section "${title}" has a bad or repeated id`);
    ids.add(id);
    const qs = Array.isArray(s.questions) ? s.questions : [];
    if (qs.length > 200) bad(`Section "${title}" has too many questions`);
    const sec: Section = { id, title, questions: [] };
    const intro = str(s.intro, 3000);
    if (intro) sec.intro = intro;
    const sc = checkCond(s.showIf, keys, `Section "${title}"`);
    if (sc) sec.showIf = sc;
    sec.questions = qs.map((q: any, qi: number) => {
      const label = str(q?.label, 500) ?? bad(`Question ${qi + 1} in "${title}" needs wording`);
      const where = `"${label.slice(0, 60)}"`;
      const key = String(q.key ?? "");
      if (!/^[a-z0-9_.]{1,100}$/i.test(key)) bad(`${where}: bad question key`);
      if (seen.has(key)) bad(`${where}: the key ${key} is used twice`);
      seen.add(key);
      const type = q.type as QType;
      if (!QTYPES.includes(type)) bad(`${where}: unknown question type`);
      const out: Question = { key, label, type };
      const help = str(q.help, 2000);
      if (help) out.help = help;
      if (q.required) out.required = true;
      if (q.perClient) out.perClient = true;
      if (q.core) out.core = true;
      const c = checkCond(q.showIf, keys, where);
      if (c) out.showIf = c;
      if (type === "choice" || type === "multi") out.options = checkOptions(q.options, where);
      if (q.field != null) {
        if (!PERSON_FIELDS.includes(q.field)) bad(`${where}: can't store to "${q.field}"`);
        if (!out.perClient) bad(`${where}: a question stored on the client's record must be asked of each client`);
        out.field = q.field;
      }
      if (q.householdField != null) {
        if (q.householdField !== "reviewFrequency") bad(`${where}: can't store to "${q.householdField}"`);
        out.householdField = "reviewFrequency";
      }
      if (type === "group") {
        if (!GROUP_ENTITIES.includes(q.entity)) bad(`${where}: a list question must say what it lists`);
        out.entity = q.entity;
        const allowed = GROUP_COLUMNS[q.entity as GroupEntity];
        out.preset = {};
        for (const [k, v] of Object.entries(q.preset ?? {})) {
          if (!allowed.includes(k) && !["role", "category", "kind"].includes(k)) bad(`${where}: can't preset "${k}"`);
          out.preset[k] = v;
        }
        if (q.match) {
          out.match = {};
          for (const [k, v] of Object.entries(q.match)) {
            if (!Array.isArray(v)) bad(`${where}: bad match`);
            out.match[k] = v as unknown[];
          }
        }
        if (FOR_COLUMN[q.entity as GroupEntity] && !out.perClient) bad(`${where}: this list must be asked of each client`);
        const fields = Array.isArray(q.fields) ? q.fields : [];
        if (!fields.length) bad(`${where}: a list question needs fields`);
        const fseen = new Set<string>();
        out.fields = fields.map((f: any) => {
          if (!allowed.includes(f?.key) || fseen.has(f.key)) bad(`${where}: bad field ${f?.key}`);
          fseen.add(f.key);
          if (!FIELD_TYPES.includes(f.type)) bad(`${where}: bad field type ${f.type}`);
          const gf: GroupField = { key: f.key, label: str(f.label, 300) ?? bad(`${where}: a field needs a label`), type: f.type };
          if (f.required) gf.required = true;
          const fh = str(f.help, 1000);
          if (fh) gf.help = fh;
          if (f.type === "choice") gf.options = checkOptions(f.options, where);
          return gf;
        });
        const noun = str(q.itemNoun, 60);
        if (noun) out.itemNoun = noun;
        if (q.newPersonRole) out.newPersonRole = String(q.newPersonRole).slice(0, 30);
      }
      return out;
    });
    return sec;
  });
  for (const k of ["about.first_name", "about.last_name"]) if (!seen.has(k)) bad("The clients' first and last name questions can't be removed");
  return out;
}

const qRow = (r: any): Questionnaire => ({ id: r.id, name: r.name, builtIn: false, isDefault: !!r.is_default, sections: JSON.parse(r.sections), updatedAt: r.updated_at });

export function listQuestionnaires(db: DB) {
  const rows = (db.prepare("SELECT * FROM estate_questionnaires WHERE deleted_at IS NULL ORDER BY name").all() as any[]).map(qRow);
  const anyDefault = rows.some((r) => r.isDefault);
  const count = (s: Section[]) => s.reduce((n, x) => n + x.questions.length, 0);
  return [{ ...BUILT_IN, isDefault: !anyDefault }, ...rows].map(({ sections, ...q }) => ({ ...q, sectionCount: sections.length, questionCount: count(sections) }));
}

export function getQuestionnaire(db: DB, id: number | null): Questionnaire {
  if (id == null) {
    const anyDefault = db.prepare("SELECT 1 FROM estate_questionnaires WHERE is_default = 1 AND deleted_at IS NULL").get();
    return { ...BUILT_IN, isDefault: !anyDefault };
  }
  const r = db.prepare("SELECT * FROM estate_questionnaires WHERE id = ? AND deleted_at IS NULL").get(id);
  if (!r) throw new EngineError("No such questionnaire", 404);
  return qRow(r);
}

/** A new firm questionnaire, copied from the built-in one or another firm questionnaire. */
export function createQuestionnaire(db: DB, input: { name?: string; copyOf?: number | null }) {
  const src = getQuestionnaire(db, input.copyOf ?? null);
  const name = String(input.name ?? "").trim().slice(0, 200) || `Copy of ${src.name.replace(/ \(built in\)$/, "")}`;
  const now = nowIso();
  const r = db.prepare("INSERT INTO estate_questionnaires (name, sections, is_default, created_at, updated_at) VALUES (?, ?, 0, ?, ?)").run(name, JSON.stringify(src.sections), now, now);
  return getQuestionnaire(db, Number(r.lastInsertRowid));
}

export function updateQuestionnaire(db: DB, id: number, input: { name?: string; sections?: unknown; isDefault?: boolean }) {
  getQuestionnaire(db, id);
  if (input.name !== undefined) {
    const n = String(input.name).trim().slice(0, 200);
    if (!n) bad("Give the questionnaire a name");
    db.prepare("UPDATE estate_questionnaires SET name = ? WHERE id = ?").run(n, id);
  }
  if (input.sections !== undefined) db.prepare("UPDATE estate_questionnaires SET sections = ? WHERE id = ?").run(JSON.stringify(validateSections(input.sections)), id);
  if (input.isDefault !== undefined) {
    if (input.isDefault) db.prepare("UPDATE estate_questionnaires SET is_default = 0").run();
    db.prepare("UPDATE estate_questionnaires SET is_default = ? WHERE id = ?").run(input.isDefault ? 1 : 0, id);
  }
  db.prepare("UPDATE estate_questionnaires SET updated_at = ? WHERE id = ?").run(nowIso(), id);
  return getQuestionnaire(db, id);
}

export function deleteQuestionnaire(db: DB, id: number) {
  getQuestionnaire(db, id);
  db.prepare("UPDATE estate_questionnaires SET deleted_at = ?, is_default = 0 WHERE id = ?").run(nowIso(), id);
  db.prepare("UPDATE estate_households SET questionnaire_id = NULL WHERE questionnaire_id = ?").run(id);
  return { ok: true };
}

/** The questionnaire a client file uses: its own choice, else the firm default, else the built-in one. */
export function questionnaireFor(db: DB, household: { questionnaireId?: number | null }): Questionnaire {
  if (household.questionnaireId) {
    try {
      return getQuestionnaire(db, household.questionnaireId);
    } catch {
      /* deleted: fall back */
    }
  }
  const d = db.prepare("SELECT * FROM estate_questionnaires WHERE is_default = 1 AND deleted_at IS NULL").get();
  return d ? qRow(d) : getQuestionnaire(db, null);
}

// ------------------------------------------------------------------ logic

export const ageOn = (dob: string | null | undefined, today: string) => {
  if (!dob) return null;
  const [y, m, d] = dob.split("-").map(Number);
  const [ty, tm, td] = today.split("-").map(Number);
  return ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
};

const isClient = (p: any) => p.role === "client" || p.role === "spouse";
const empty = (v: unknown) => v == null || v === "" || (Array.isArray(v) && !v.length) || (typeof v === "object" && !Array.isArray(v) && !Object.values(v as object).some((x) => x != null && x !== ""));

/** What a questionnaire reads: the store's bundle, the date, and an index of questions by key. */
export interface Context {
  q: Questionnaire;
  b: any;
  today: string;
  clients: any[];
  byKey: Map<string, Question>;
}

export function context(q: Questionnaire, bundle: any, today: string): Context {
  const byKey = new Map<string, Question>();
  for (const s of q.sections) for (const x of s.questions) byKey.set(x.key, x);
  return { q, b: bundle, today, clients: bundle.people.filter(isClient).sort((a: any, b: any) => a.position - b.position), byKey };
}

/** One answer: for perClient questions, the client's own (falling back to a household-wide answer). */
export function valueOf(cx: Context, key: string, personId?: number | null): unknown {
  const q = cx.byKey.get(key);
  if (q?.field && personId != null) {
    const p = cx.b.people.find((x: any) => x.id === personId);
    if (q.field === "ssn") return p?.ssnLast4 ? `•••-••-${p.ssnLast4}` : undefined;
    const a = cx.b.answers[`${key}@${personId}`];
    const v = p?.[q.field];
    if (typeof v === "boolean") return a !== undefined ? a : v ? true : undefined;
    if (q.field === "address") return v && !empty(v) ? v : undefined;
    return v ?? a;
  }
  if (q?.householdField === "reviewFrequency") return cx.b.answers[key] !== undefined ? cx.b.household.reviewFrequency : undefined;
  if (personId != null && cx.b.answers[`${key}@${personId}`] !== undefined) return cx.b.answers[`${key}@${personId}`];
  return cx.b.answers[key];
}

/** Rows that belong to a group question (for perClient groups, one client's). */
export function groupItems(cx: Context, q: Question, personId?: number | null): any[] {
  const rows: any[] = cx.b[q.entity as string] ?? [];
  const match = q.match ?? Object.fromEntries(Object.entries(q.preset ?? {}).map(([k, v]) => [k, [v]]));
  const forCol = FOR_COLUMN[q.entity as GroupEntity];
  return rows.filter((r) => {
    if (q.entity === "people" && isClient(r)) return false;
    for (const [k, vs] of Object.entries(match)) if (!vs.includes(r[k])) return false;
    if (forCol && personId != null && r[forCol] !== personId) return false;
    return true;
  });
}

export function facts(cx: Context): Record<string, boolean> {
  const { b, clients, today } = cx;
  const statusOf = (c: any) => c.maritalStatus || (cx.b.answers[`about.marital_status@${c.id}`] as string) || "";
  const yes = (k: string) => clients.some((c) => valueOf(cx, k, c.id) === true) || b.answers[k] === true;
  const children = b.people.filter((p: any) => p.role === "child");
  return {
    couple: clients.length > 1,
    married: clients.some((c) => statusOf(c) === "married"),
    has_children: children.length > 0 || b.answers["family.has_children"] === true,
    has_minor_children: children.some((p: any) => !p.deceasedOn && (ageOn(p.dob, today) ?? 99) < 18),
    divorced_or_widowed: clients.some((c) => ["divorced", "widowed"].includes(statusOf(c))) || yes("marriage.prior"),
    special_needs: b.people.some((p: any) => p.specialNeeds) || b.answers["family.special_needs"] === true,
    has_real_estate: b.assets.some((a: any) => a.category === "real_estate") || b.answers["assets.has_real_estate"] === true,
    has_pets: b.answers["pets.has_pets"] === true,
  };
}

/** Does the condition hold? With a personId, perClient answers are that client's; otherwise any client's. */
export function evalCond(cx: Context, c: Cond | undefined, personId: number | null = null, f = facts(cx)): boolean {
  if (!c) return true;
  if (c.fact) return !!f[c.fact];
  if (c.all) return c.all.every((x) => evalCond(cx, x, personId, f));
  if (c.any) return c.any.some((x) => evalCond(cx, x, personId, f));
  if (c.not) return !evalCond(cx, c.not, personId, f);
  if (c.key) {
    const q = cx.byKey.get(c.key);
    const ids = q?.perClient ? (personId != null ? [personId] : cx.clients.map((x) => x.id)) : [null];
    return ids.some((id) => {
      const v = valueOf(cx, c.key!, id);
      if (c.isTrue !== undefined) return (v === true) === c.isTrue;
      if (c.answered !== undefined) return !empty(v) === c.answered;
      if (c.oneOf) return c.oneOf.includes(v as any);
      if (Array.isArray(v)) return v.includes(c.equals as any);
      return v === c.equals;
    });
  }
  return true;
}

function answered(cx: Context, q: Question, personId: number | null): boolean {
  if (q.type === "group") return groupItems(cx, q, personId).length > 0 || cx.b.answers[`${q.key}.none${personId != null ? "@" + personId : ""}`] === true;
  if (q.type === "upload") return cx.b.vault.some((v: any) => v.uploadedByClient) || cx.b.answers[`${q.key}.none`] === true;
  return !empty(valueOf(cx, q.key, personId));
}

/**
 * Which sections and questions show, for whom, and how far along each section is.
 * A question asked of each client counts once per client.
 */
export function evaluate(cx: Context) {
  const f = facts(cx);
  let done = 0;
  let total = 0;
  let missingRequired = 0;
  const sections = cx.q.sections.map((s) => {
    const visible = evalCond(cx, s.showIf, null, f);
    let sd = 0;
    let st = 0;
    let missing = 0;
    const questions = s.questions.map((q) => {
      const who = q.perClient ? cx.clients.map((c) => c.id) : [null];
      const showFor = who.filter((id) => evalCond(cx, q.showIf, id, f));
      const state = showFor.map((id) => ({ personId: id, answered: answered(cx, q, id) }));
      if (visible && q.type !== "info") {
        for (const x of state) {
          st++;
          if (x.answered) sd++;
          else if (q.required) missing++;
        }
      }
      return { key: q.key, visibleFor: showFor, answered: state };
    });
    if (visible) {
      done += sd;
      total += st;
      missingRequired += missing;
    }
    return { id: s.id, title: s.title, visible, done: sd, total: st, missingRequired: missing, complete: visible && st > 0 && sd === st, questions };
  });
  return { facts: f, sections, done, total, missingRequired, percent: total ? Math.round((done / total) * 100) : 0 };
}

// ------------------------------------------------------------------ checking answers

const MAX = { text: 1000, longtext: 10000 };

/** Clean one answer for a question (or group field) of the given type. Returns null for blank. */
export function cleanValue(type: string, raw: unknown, label: string, options?: Opt[]): unknown {
  if (raw === undefined || raw === null || raw === "" || (Array.isArray(raw) && !raw.length)) return null;
  switch (type) {
    case "text":
    case "email":
    case "phone":
    case "longtext": {
      const s = String(raw).trim();
      const max = type === "longtext" ? MAX.longtext : MAX.text;
      if (s.length > max) bad(`${label}: please keep it under ${max.toLocaleString("en-US")} characters`);
      if (type === "email" && s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) bad(`${label}: that doesn't look like an email address`);
      return s || null;
    }
    case "date": {
      const s = String(raw).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(s) || Number.isNaN(Date.parse(s + "T00:00:00Z"))) bad(`${label}: enter a date`);
      return s;
    }
    case "yesno":
      if (raw === true || raw === "yes" || raw === "true" || raw === 1) return true;
      if (raw === false || raw === "no" || raw === "false" || raw === 0) return false;
      return bad(`${label}: answer yes or no`);
    case "choice":
    case "relatedTo": {
      const s = String(raw);
      const opts = type === "relatedTo" ? ["client1", "client2", "both", "none"] : (options ?? []).map((o) => o.value);
      if (!opts.includes(s)) bad(`${label}: choose one of the options`);
      return s;
    }
    case "multi": {
      if (!Array.isArray(raw)) bad(`${label}: choose from the list`);
      const opts = (options ?? []).map((o) => o.value);
      const vals = [...new Set((raw as unknown[]).map(String))];
      if (vals.some((v) => !opts.includes(v))) bad(`${label}: choose from the list`);
      return vals;
    }
    case "money": {
      const n = typeof raw === "number" ? raw : Math.round(Number(String(raw).replace(/[$,\s]/g, "")) * 100);
      if (!Number.isInteger(n) || n < 0 || n > 1e15) bad(`${label}: enter an amount in dollars`);
      return n;
    }
    case "number": {
      const n = Number(String(raw).replace(/,/g, ""));
      if (!Number.isFinite(n) || Math.abs(n) > 1e12) bad(`${label}: enter a number`);
      return n;
    }
    case "address": {
      if (typeof raw !== "object" || Array.isArray(raw)) bad(`${label}: enter an address`);
      const a: any = {};
      for (const k of ["line1", "line2", "city", "state", "zip", "county"]) {
        const v = (raw as any)[k];
        if (v != null && String(v).trim()) a[k] = String(v).trim().slice(0, 200);
      }
      return Object.keys(a).length ? a : null;
    }
    case "ssn": {
      const s = String(raw).trim();
      if (!/^\d{3}-?\d{2}-?\d{4}$/.test(s)) bad(`${label}: a Social Security number has 9 digits`);
      return s;
    }
    case "person":
    case "client": {
      const n = Number(raw);
      if (!Number.isInteger(n) || n <= 0) bad(`${label}: choose a person`);
      return n;
    }
  }
  return bad(`${label}: can't be saved`);
}

const REVIEW_MONTHS: Record<string, number> = { quarterly: 3, semiannual: 6, annual: 12 };
/** The next review date for a reminder frequency, counted from `from` (an ISO date). */
export function nextReview(freq: string, from: string): string | null {
  const m = REVIEW_MONTHS[freq];
  if (!m) return null;
  const [y, mo, d] = from.split("-").map(Number);
  const t = new Date(Date.UTC(y, mo - 1 + m, 1));
  const last = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).getUTCDate();
  t.setUTCDate(Math.min(d, last));
  return t.toISOString().slice(0, 10);
}

/** Set the review reminder frequency; the next review is counted from today. */
export function setReview(est: Estate, hid: number, freq: string, today: string, nextOn?: string | null) {
  if (!["off", ...Object.keys(REVIEW_MONTHS)].includes(freq)) bad("Choose how often to review the plan");
  if (nextOn != null && nextOn !== "" && !/^\d{4}-\d{2}-\d{2}$/.test(nextOn)) bad("Next review must be a date");
  return est.updateHousehold(hid, { reviewFrequency: freq, nextReviewOn: freq === "off" ? "" : nextOn || nextReview(freq, today) }, { userId: null });
}

/** Client files whose plan review is due within `days` days (or overdue). */
export function reviewsDue(db: DB, today: string, days = 30) {
  const until = new Date(Date.parse(today + "T00:00:00Z") + days * 86400000).toISOString().slice(0, 10);
  return (
    db
      .prepare(
        `SELECT h.id, h.name, h.status, h.review_frequency, h.next_review_on, h.matter_id, u.name AS owner_name FROM estate_households h LEFT JOIN users u ON u.id = h.owner_id
          WHERE h.deleted_at IS NULL AND h.review_frequency != 'off' AND h.next_review_on IS NOT NULL AND h.next_review_on <= ? ORDER BY h.next_review_on`,
      )
      .all(until) as any[]
  ).map((r) => ({ id: r.id, name: r.name, status: r.status, reviewFrequency: r.review_frequency, nextReviewOn: r.next_review_on, matterId: r.matter_id, ownerName: r.owner_name, overdue: r.next_review_on < today }));
}

// ------------------------------------------------------------------ saving

export interface SaveOpts {
  actor: Actor;
  today: string;
  /** From the client portal: only questions that are in the questionnaire, nothing else. */
  portal?: boolean;
}

/**
 * Save answers: { "about.dob@12": "1960-01-01", "plan.goals": "...", "family.children.none": true }.
 * Each key must be a question of this questionnaire (or a group's ".none" marker).
 */
export function saveAnswers(est: Estate, hid: number, q: Questionnaire, values: Record<string, unknown>, opts: SaveOpts) {
  if (!values || typeof values !== "object" || Array.isArray(values)) bad("Expected answers");
  const entries = Object.entries(values);
  if (entries.length > 300) bad("Too many answers at once");
  const bundle = est.bundle(hid);
  const cx = context(q, bundle, opts.today);
  const clientIds = new Set(cx.clients.map((c) => c.id));
  const free: Record<string, unknown> = {};
  const personPatches = new Map<number, Record<string, unknown>>();
  for (const [raw, v] of entries) {
    const [k, pidStr] = raw.split("@");
    const pid = pidStr === undefined ? null : Number(pidStr);
    const noneOf = k.endsWith(".none") ? cx.byKey.get(k.slice(0, -5)) : undefined;
    const question = noneOf && (noneOf.type === "group" || noneOf.type === "upload") ? noneOf : cx.byKey.get(k);
    if (!question || (question.type === "group" && !noneOf) || question.type === "info" || question.type === "upload" && !noneOf) bad(`Unknown question ${k}`);
    if (question!.perClient) {
      if (pid == null || !clientIds.has(pid)) bad(`${question!.label}: say which client this answer is for`);
    } else if (pid != null) bad(`${question!.label} is answered once for the whole family`);
    if (noneOf) {
      free[raw] = v === true || v === "true" ? true : null;
      continue;
    }
    const qq = question!;
    const val = cleanValue(qq.type, v, qq.label, qq.options);
    if (qq.field) {
      const patch = personPatches.get(pid!) ?? {};
      if (qq.field === "ssn") {
        if (val == null) continue; // a blank SSN box never erases a stored number
        patch.ssn = val;
        free[raw] = "provided";
        personPatches.set(pid!, patch);
        continue;
      }
      patch[qq.field] = qq.type === "yesno" ? val === true : qq.type === "address" ? (val ?? {}) : val;
      personPatches.set(pid!, patch);
      if (qq.type === "yesno") free[raw] = val; // a "no" is still an answer
      continue;
    }
    if (qq.householdField === "reviewFrequency") {
      if (val) setReview(est, hid, String(val), opts.today);
      free[raw] = val;
      continue;
    }
    free[raw] = val;
  }
  for (const [pid, patch] of personPatches) est.update(hid, "people", pid, patch, opts.actor);
  // A blank answer is stored as null (keeps "answered" honest) rather than deleted.
  if (Object.keys(free).length) est.setAnswers(hid, free, opts.actor);
  return { ok: true };
}

function groupOf(cx: Context, key: string): Question {
  const q = cx.byKey.get(key);
  if (!q || q.type !== "group") throw new EngineError("No such list in this questionnaire", 404);
  return q;
}

/** Turn a group item from the form into store input, creating a new person when one is named. */
function itemInput(est: Estate, hid: number, cx: Context, q: Question, item: any, creating: boolean, opts: SaveOpts) {
  if (!item || typeof item !== "object") bad("Expected the item's details");
  const input: Record<string, unknown> = {};
  const clientIds = cx.clients.map((c) => c.id);
  for (const f of q.fields ?? []) {
    let v = item[f.key];
    if (v === undefined) {
      if (creating && f.required) bad(`${f.label}: please fill this in`);
      continue;
    }
    if (f.type === "person" && v && typeof v === "object" && v.newPerson) {
      const np = v.newPerson;
      const first = String(np.firstName ?? "").trim();
      const last = String(np.lastName ?? "").trim();
      const org = String(np.organization ?? "").trim();
      if (!first && !org) bad(`${f.label}: give the person's name`);
      const p = est.create(hid, "people", { role: org && !first ? "charity" : q.newPersonRole || "other", firstName: first, lastName: last, organization: org || null, relationship: String(np.relationship ?? "").trim() || null, phone: np.phone || null, email: np.email || null, relatedTo: "none" }, opts.actor);
      cx.b.people.push(p);
      v = p.id;
    }
    let c = cleanValue(f.type, v, f.label, f.options);
    if (c == null && f.required) bad(`${f.label}: please fill this in`);
    if (f.type === "client" && c != null && !clientIds.includes(c as number)) bad(`${f.label}: choose one of the clients`);
    if (f.type === "person" && c != null && !cx.b.people.some((p: any) => p.id === c)) bad(`${f.label}: that person isn't in your file`);
    if (f.key === "rank" && c != null) c = Number(c);
    if (f.key === "accountLast4" && c != null) {
      const digits = String(c).replace(/\D/g, "");
      if (digits.length > 4 || (String(c).length > 4 && digits.length !== String(c).length)) bad("Give only the last four digits of the account number");
      c = digits.slice(-4);
    }
    if (f.type === "address") c = c ?? {};
    input[f.key] = c;
  }
  return input;
}

/** Add a row to a group question's table (for perClient groups, for that client). */
export function addGroupItem(est: Estate, hid: number, q: Questionnaire, key: string, clientId: number | null, item: any, opts: SaveOpts) {
  const cx = context(q, est.bundle(hid), opts.today);
  const g = groupOf(cx, key);
  const input = { ...(g.preset ?? {}), ...itemInput(est, hid, cx, g, item, true, opts) };
  const forCol = FOR_COLUMN[g.entity!];
  if (forCol) {
    if (!cx.clients.some((c) => c.id === clientId)) bad("Say which client this is for");
    input[forCol] = clientId;
  }
  // The row must still belong to this list (e.g. "role" chosen from the list's own options).
  if (g.match) for (const [k, vs] of Object.entries(g.match)) if (input[k] !== undefined && !vs.includes(input[k])) bad("That choice doesn't belong in this list");
  if (g.entity === "people") {
    input.relatedTo ??= "both";
    if (input.role === "charity" && !input.organization && input.firstName) input.organization = null;
  }
  if (g.entity === "assets") {
    input.source = opts.portal ? "client" : "manual";
    jointOwner(cx, input);
  }
  if (g.entity === "debts" || g.entity === "digital") input.source = opts.portal ? "client" : "manual";
  if (g.entity === "vault") input.uploadedByClient = !!opts.portal;
  if (g.entity === "fiduciaries") input.rank ??= 1;
  const row = est.create(hid, g.entity as EntityName, input, opts.actor);
  if (cx.b.answers[`${key}.none${clientId ? "@" + clientId : ""}`] === true) est.setAnswers(hid, { [`${key}.none${clientId ? "@" + clientId : ""}`]: null }, opts.actor);
  return row;
}

function jointOwner(cx: Context, input: Record<string, unknown>) {
  if (["joint_survivorship", "tenants_in_common"].includes(input.ownership as string) && cx.clients.length === 2 && input.ownerPersonId) {
    input.jointOwnerPersonId = cx.clients.find((c) => c.id !== input.ownerPersonId)?.id ?? null;
  }
}

function ownItem(cx: Context, g: Question, id: number) {
  const row = groupItems(cx, g).find((r) => r.id === id);
  if (!row) throw new EngineError("Not found", 404);
  return row;
}

export function updateGroupItem(est: Estate, hid: number, q: Questionnaire, key: string, id: number, item: any, opts: SaveOpts) {
  const cx = context(q, est.bundle(hid), opts.today);
  const g = groupOf(cx, key);
  ownItem(cx, g, id);
  const input = itemInput(est, hid, cx, g, item, false, opts);
  if (g.match) for (const [k, vs] of Object.entries(g.match)) if (input[k] !== undefined && !vs.includes(input[k])) bad("That choice doesn't belong in this list");
  if (g.entity === "assets") jointOwner(cx, input);
  return est.update(hid, g.entity as EntityName, id, input, opts.actor);
}

export function removeGroupItem(est: Estate, hid: number, q: Questionnaire, key: string, id: number, opts: SaveOpts) {
  const cx = context(q, est.bundle(hid), opts.today);
  const g = groupOf(cx, key);
  ownItem(cx, g, id);
  return est.remove(hid, g.entity as EntityName, id);
}

// ------------------------------------------------------------------ what the screens get

/** Only the columns a group shows, so nothing else on the row reaches the client portal. */
function itemOut(g: Question, r: any) {
  const o: any = { id: r.id };
  const forCol = FOR_COLUMN[g.entity!];
  if (forCol) o[forCol] = r[forCol];
  for (const f of g.fields ?? []) o[f.key] = r[f.key];
  if (g.entity === "people") o.name = fullName(r);
  if (g.entity === "vault") o.hasFile = !!r.documentId;
  return o;
}

/**
 * Everything a questionnaire screen needs: the definition, who the clients are, the answers,
 * each list's items, people to choose from, and visibility/progress.
 * `portal` limits the answers to this questionnaire's own questions and the people to names.
 */
export function questionnaireView(est: Estate, hid: number, q: Questionnaire, today: string, opts: { portal?: boolean } = {}) {
  const bundle = est.bundle(hid);
  const cx = context(q, bundle, today);
  const values: Record<string, unknown> = {};
  const groups: Record<string, any> = {};
  for (const s of q.sections)
    for (const x of s.questions) {
      const who = x.perClient ? cx.clients.map((c) => c.id) : [null];
      for (const id of who) {
        const k = id == null ? x.key : `${x.key}@${id}`;
        if (x.type === "group") {
          groups[k] = groupItems(cx, x, id).map((r) => itemOut(x, r));
          if (bundle.answers[`${x.key}.none${id == null ? "" : "@" + id}`] === true) values[`${x.key}.none${id == null ? "" : "@" + id}`] = true;
        } else if (x.type === "upload") {
          groups[k] = bundle.vault.filter((v: any) => v.uploadedByClient && v.documentId).map((v: any) => ({ id: v.id, title: v.title, kind: v.kind, createdAt: v.createdAt }));
          if (bundle.answers[`${x.key}.none`] === true) values[`${x.key}.none`] = true;
        } else if (x.type !== "info") {
          const v = valueOf(cx, x.key, id);
          if (v !== undefined && v !== null) values[k] = v;
        }
      }
    }
  const people = bundle.people.map((p: any) => ({ id: p.id, name: fullName(p), role: p.role, relationship: p.relationship || null, isClient: isClient(p) }));
  const h = bundle.household;
  return {
    questionnaire: { id: q.id, name: q.name, builtIn: q.builtIn, sections: q.sections },
    household: opts.portal
      ? { name: h.name, status: h.status, submittedAt: h.submittedAt, reviewFrequency: h.reviewFrequency }
      : { id: h.id, name: h.name, status: h.status, submittedAt: h.submittedAt, reviewFrequency: h.reviewFrequency, nextReviewOn: h.nextReviewOn, questionnaireId: h.questionnaireId, hasPortalLink: h.hasPortalLink, portalTokenExpires: h.portalTokenExpires, matterId: h.matterId },
    clients: cx.clients.map((c) => ({ id: c.id, firstName: c.firstName, name: fullName(c), email: c.email })),
    people,
    values,
    groups,
    state: evaluate(cx),
  };
}
