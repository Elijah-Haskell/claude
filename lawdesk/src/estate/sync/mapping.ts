// Pure translations between a client file and Clio / WealthCounsel records. No I/O here, so the
// rules are easy to read and test: who becomes which contact, what each relationship is called,
// the values for the firm's custom fields, the intake summary, the inventory and the
// WealthCounsel entry sheet.

import { fullName } from "../store.ts";

// ------------------------------------------------------------------ people

/** The fields of a person both sides keep, in a normal form we can compare. */
export interface PersonVals {
  firstName: string;
  middleName: string;
  lastName: string;
  dob: string;
  email: string;
  phone: string;
  address: string; // JSON of {line1, city, state, zip}, sorted keys, empty parts dropped
}
export const PERSON_FIELDS: (keyof PersonVals)[] = ["firstName", "middleName", "lastName", "dob", "email", "phone", "address"];
export const FIELD_LABELS: Record<string, string> = {
  firstName: "First name",
  middleName: "Middle name",
  lastName: "Last name",
  dob: "Date of birth",
  email: "Email",
  phone: "Phone",
  address: "Address",
};

const s = (v: unknown) => (v == null ? "" : String(v).trim());
export function normAddress(a: any): string {
  const o: Record<string, string> = {};
  for (const k of ["line1", "line2", "city", "state", "zip"]) if (s(a?.[k])) o[k] = s(a[k]);
  return Object.keys(o).length ? JSON.stringify(o) : "";
}
export const normPhone = (p: string) => s(p);
export const normEmail = (e: string) => s(e).toLowerCase();

/** Our person row (API shape) in the comparable form. */
export function localVals(p: any): PersonVals {
  return {
    firstName: s(p.firstName),
    middleName: s(p.middleName),
    lastName: s(p.lastName),
    dob: s(p.dob),
    email: normEmail(p.email),
    phone: normPhone(p.phone),
    address: normAddress(p.address),
  };
}

/** The columns to write to estate_people for some of PersonVals (for "take theirs" and pulls). */
export function valsToPersonPatch(v: Partial<PersonVals>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, val] of Object.entries(v)) {
    if (k === "address") out.address = val ? JSON.parse(val as string) : {};
    else out[k] = val === "" ? null : val;
  }
  return out;
}

export const isCompany = (p: any) => !s(p.firstName) && !s(p.lastName) && !!s(p.organization);

// ------------------------------------------------------------------ relationship descriptions

const ROLE_WORDS: Record<string, string> = {
  client: "Client",
  spouse: "Spouse",
  child: "Child",
  grandchild: "Grandchild",
  parent: "Parent",
  sibling: "Sibling",
  beneficiary: "Beneficiary",
  fiduciary: "Fiduciary",
  charity: "Charitable beneficiary",
  advisor: "Advisor",
  other: "Other",
};
export const FIDUCIARY_WORDS: Record<string, string> = {
  executor: "Executor",
  trustee: "Trustee",
  guardian_minor: "Guardian",
  conservator_minor: "Conservator",
  financial_agent: "Financial agent",
  healthcare_agent: "Health care agent",
  digital_executor: "Digital executor",
  pet_caretaker: "Pet caretaker",
};

/**
 * How a person relates to the household's Clio matter, as Clio's free-text relationship
 * description: "Child; Executor for Robert (alternate); Health care agent for Linda".
 */
export function relationshipDescription(person: any, bundle: any, extra: string[] = []): string {
  const parts: string[] = [];
  const base = ROLE_WORDS[person.role] ?? "Other";
  parts.push(person.role === "other" && person.relationship ? s(person.relationship) : base);
  const byId = new Map(bundle.people.map((p: any) => [p.id, p]));
  for (const f of bundle.fiduciaries.filter((x: any) => x.personId === person.id).sort((a: any, b: any) => a.role.localeCompare(b.role) || a.rank - b.rank)) {
    const forWhom: any = byId.get(f.forPersonId);
    parts.push(`${FIDUCIARY_WORDS[f.role] ?? f.role} for ${forWhom?.firstName || fullName(forWhom) || "client"}${f.rank > 1 ? " (alternate)" : ""}`);
  }
  parts.push(...extra);
  return [...new Set(parts)].join("; ").slice(0, 255);
}

/** The other way, for importing from a Clio matter: a relationship description → our role and fiduciary roles. */
export function roleFromDescription(desc: string): { role: string; fiduciaryRoles: string[] } {
  const d = s(desc).toLowerCase();
  const fid: string[] = [];
  if (/executor|personal representative|\bpr\b|executrix|administrator/.test(d)) fid.push("executor");
  if (/trustee/.test(d)) fid.push("trustee");
  if (/guardian/.test(d)) fid.push("guardian_minor");
  if (/conservator/.test(d)) fid.push("conservator_minor");
  if (/health ?care|medical/.test(d) && /agent|proxy|poa|power/.test(d)) fid.push("healthcare_agent");
  else if (/financial|attorney[- ]in[- ]fact|\bpoa\b|power of attorney/.test(d)) fid.push("financial_agent");
  let role = "other";
  if (/spouse|wife|husband|partner/.test(d)) role = "spouse";
  else if (/grand(child|son|daughter)/.test(d)) role = "grandchild";
  else if (/child|son|daughter|stepchild/.test(d)) role = "child";
  else if (/parent|mother|father/.test(d)) role = "parent";
  else if (/sibling|brother|sister/.test(d)) role = "sibling";
  else if (/charit|church|foundation/.test(d)) role = "charity";
  else if (/beneficiar|heir|devisee/.test(d)) role = "beneficiary";
  else if (/advis|accountant|cpa|planner/.test(d)) role = "advisor";
  else if (fid.length) role = "fiduciary";
  return { role, fiduciaryRoles: fid };
}

// ------------------------------------------------------------------ Clio contacts

export function clioContactPayload(p: any, existing: any | null): any {
  if (isCompany(p)) return { type: "Company", name: s(p.organization) };
  const d: any = { type: "Person", first_name: s(p.firstName), last_name: s(p.lastName) };
  if (s(p.middleName)) d.middle_name = s(p.middleName);
  if (s(p.suffix)) d.suffix = s(p.suffix);
  if (p.dob) d.date_of_birth = p.dob;
  const findDefault = (list: any[] | undefined, flag: string) => (list ?? []).find((x) => x[flag]) ?? (list ?? [])[0];
  if (s(p.email)) {
    const cur = findDefault(existing?.email_addresses, "default_email");
    d.email_addresses = [cur?.id ? { id: cur.id, address: s(p.email) } : { name: "Home", address: s(p.email), default_email: true }];
  }
  if (s(p.phone)) {
    const cur = findDefault(existing?.phone_numbers, "default_number");
    d.phone_numbers = [cur?.id ? { id: cur.id, number: s(p.phone) } : { name: "Home", number: s(p.phone), default_number: true }];
  }
  const a = p.address ?? {};
  if (normAddress(a)) {
    const cur = findDefault(existing?.addresses, "primary");
    const street = [s(a.line1), s(a.line2)].filter(Boolean).join("\n");
    const fields = { street, city: s(a.city), province: s(a.state), postal_code: s(a.zip), country: "United States" };
    d.addresses = [cur?.id ? { id: cur.id, ...fields } : { name: "Home", ...fields, primary: true }];
  }
  return d;
}

/** A Clio contact (with the sub-fields we ask for) in the comparable form. */
export function clioContactVals(c: any): PersonVals {
  const pick = (list: any[] | undefined, flag: string) => (list ?? []).find((x) => x?.[flag]) ?? (list ?? [])[0];
  const email = c.primary_email_address ?? pick(c.email_addresses, "default_email")?.address ?? "";
  const phone = c.primary_phone_number ?? pick(c.phone_numbers, "default_number")?.number ?? "";
  const a = pick(c.addresses, "primary");
  const [line1, ...rest] = s(a?.street).split(/\r?\n/);
  return {
    firstName: s(c.first_name),
    middleName: s(c.middle_name),
    lastName: s(c.last_name),
    dob: s(c.date_of_birth),
    email: normEmail(email),
    phone: normPhone(phone),
    address: a ? normAddress({ line1, line2: rest.join(" "), city: a.city, state: a.province, zip: a.postal_code }) : "",
  };
}

export const CLIO_CONTACT_FIELDS =
  "id,etag,type,name,first_name,middle_name,last_name,date_of_birth,updated_at,primary_email_address,primary_phone_number,email_addresses{id,address,default_email},phone_numbers{id,number,default_number},addresses{id,street,city,province,postal_code,primary}";

// ------------------------------------------------------------------ facts for custom fields

export const OUR_FIELDS = [
  { key: "estate_value", label: "Estate value (all assets)", kind: "money" },
  { key: "probate_value", label: "Probate estate value", kind: "money" },
  { key: "date_of_death", label: "Date of death", kind: "date" },
  { key: "case_number", label: "Court case number", kind: "text" },
  { key: "county", label: "County", kind: "text" },
  { key: "next_deadline", label: "Next deadline", kind: "date" },
] as const;
export type OurField = (typeof OUR_FIELDS)[number]["key"];

export const nonProbate = (a: any) => ["joint_survivorship", "pod_tod", "beneficiary_designation", "trust"].includes(a.ownership) || (a.designations || []).length > 0;

export function keyFacts(bundle: any, extra: { administration?: any; nextDeadline?: string | null } = {}): Record<OurField, string | number | null> {
  const total = bundle.assets.reduce((t: number, a: any) => t + (a.valueCents || 0), 0);
  const probate = bundle.assets.filter((a: any) => !nonProbate(a)).reduce((t: number, a: any) => t + (a.dodValueCents ?? a.valueCents ?? 0), 0);
  const ad = extra.administration;
  const decedent = ad ? bundle.people.find((p: any) => p.id === ad.subject_person_id) : bundle.people.find((p: any) => (p.role === "client" || p.role === "spouse") && p.deceasedOn);
  return {
    estate_value: total || null,
    probate_value: probate || null,
    date_of_death: decedent?.deceasedOn ?? null,
    case_number: ad?.case_number ?? null,
    county: ad?.court_county ?? bundle.household.county ?? null,
    next_deadline: extra.nextDeadline ?? null,
  };
}

/** A fact as the value Clio's custom field takes, by the field's type. */
export function customFieldValue(kind: string, fieldType: string, v: string | number | null): string | number | null {
  if (v == null || v === "") return null;
  if (kind === "money") {
    const dollars = Number(v) / 100;
    return fieldType === "currency" || fieldType === "numeric" ? dollars : `$${dollars.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  return String(v);
}

/**
 * custom_field_values for a matter PATCH/POST. existing: the matter's current values
 * [{id:"currency-55", custom_field:{id}, value}] so an existing value is updated, not added twice.
 */
export function customFieldValues(mapping: Record<string, { id: number | string; type: string } | null | undefined>, facts: Record<string, any>, existing: any[] = []): any[] {
  const out: any[] = [];
  for (const f of OUR_FIELDS) {
    const m = mapping?.[f.key];
    if (!m?.id) continue;
    const value = customFieldValue(f.kind, m.type, facts[f.key]);
    const cur = existing.find((e) => String(e?.custom_field?.id) === String(m.id));
    if (cur?.id) {
      if (value == null) out.push({ id: cur.id, _destroy: true });
      else if (String(cur.value) !== String(value)) out.push({ id: cur.id, value });
    } else if (value != null) out.push({ custom_field: { id: Number(m.id) || m.id }, value });
  }
  return out;
}

// ------------------------------------------------------------------ intake summary and inventory

const money = (c: number | null | undefined) => (c == null ? "" : `$${(c / 100).toLocaleString("en-US", { minimumFractionDigits: 0, maximumFractionDigits: 2 })}`);
const WORDS: Record<string, string> = {
  joint_survivorship: "Joint with right of survivorship",
  tenants_in_common: "Tenants in common",
  pod_tod: "Payable / transfer on death",
  beneficiary_designation: "Beneficiary designation",
  trust: "Owned by trust",
  individual: "Individually owned",
  contingent_residuary: "Contingent residuary",
};
const lbl = (k: string) => (k ? WORDS[k] ?? k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()) : "");

export function intakeSummary(bundle: any): string {
  const b = bundle;
  const byId = new Map(b.people.map((p: any) => [p.id, p]));
  const name = (id: number) => fullName(byId.get(id)) || "?";
  const L: string[] = [];
  L.push(`Intake summary for ${b.household.name} (from Lawdesk)`);
  if (b.household.submittedAt) L.push(`Questionnaire submitted ${String(b.household.submittedAt).slice(0, 10)}`);
  L.push("");
  L.push("CLIENTS");
  for (const p of b.people.filter((x: any) => x.role === "client" || x.role === "spouse"))
    L.push(`- ${fullName(p)}${p.dob ? `, born ${p.dob}` : ""}${p.maritalStatus ? `, ${p.maritalStatus}` : ""}${p.deceasedOn ? `, died ${p.deceasedOn}` : ""}`);
  const family = b.people.filter((x: any) => !["client", "spouse"].includes(x.role));
  if (family.length) {
    L.push("", "FAMILY AND OTHERS");
    for (const p of family) L.push(`- ${fullName(p)} (${p.relationship || lbl(p.role)})${p.dob ? `, born ${p.dob}` : ""}${p.specialNeeds ? ", special needs" : ""}`);
  }
  if (b.fiduciaries.length) {
    L.push("", "FIDUCIARIES");
    for (const f of b.fiduciaries) L.push(`- ${FIDUCIARY_WORDS[f.role] ?? f.role} for ${name(f.forPersonId)}: ${name(f.personId)}${f.rank > 1 ? ` (alternate ${f.rank - 1})` : ""}`);
  }
  const total = b.assets.reduce((t: number, a: any) => t + (a.valueCents || 0), 0);
  const debts = b.debts.reduce((t: number, d: any) => t + (d.balanceCents || 0), 0);
  L.push("", `ASSETS: ${b.assets.length}, total ${money(total) || "$0"}; probate estate ${money(b.assets.filter((a: any) => !nonProbate(a)).reduce((t: number, a: any) => t + (a.valueCents || 0), 0)) || "$0"}`);
  L.push(`DEBTS: ${b.debts.length}, total ${money(debts) || "$0"}`);
  L.push(`ONLINE ACCOUNTS: ${b.digital.length}`);
  const ans = b.answers ?? {};
  const goals = ans["plan.goals"];
  if (goals) L.push("", "GOALS", String(goals));
  const notes = Object.entries(ans).filter(([k]) => k !== "plan.goals" && !k.includes("@"));
  if (notes.length) {
    L.push("", "OTHER ANSWERS");
    for (const [k, v] of notes) L.push(`- ${k}: ${typeof v === "string" ? v : JSON.stringify(v)}`);
  }
  L.push("", "Full details are in Lawdesk. Social Security and account numbers are never sent.");
  return L.join("\n");
}

export const esc = (v: unknown) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The asset inventory as a stand-alone HTML file (uploaded to Clio as a document). */
export function inventoryHtml(bundle: any): string {
  const byId = new Map(bundle.people.map((p: any) => [p.id, p]));
  const owner = (a: any) => [a.ownerPersonId, a.jointOwnerPersonId].filter(Boolean).map((id: number) => fullName(byId.get(id))).join(" & ");
  const rows = bundle.assets
    .map(
      (a: any) =>
        `<tr><td>${esc(lbl(a.category))}</td><td>${esc(a.description)}${a.institution ? `<br><small>${esc(a.institution)}${a.accountLast4 ? ` ending ${esc(a.accountLast4)}` : ""}</small>` : ""}</td><td>${esc(owner(a))}</td><td>${esc(lbl(a.ownership))}${a.titleNotes ? `<br><small>${esc(a.titleNotes)}</small>` : ""}</td><td class="n">${esc(money(a.valueCents))}</td><td>${nonProbate(a) ? "Outside probate" : "Probate"}</td></tr>`,
    )
    .join("");
  const debts = bundle.debts.map((d: any) => `<tr><td>${esc(lbl(d.kind))}</td><td>${esc(d.creditor)}</td><td class="n">${esc(money(d.balanceCents))}</td></tr>`).join("");
  const total = bundle.assets.reduce((t: number, a: any) => t + (a.valueCents || 0), 0);
  return `<!doctype html><html><head><meta charset="utf-8"><title>Inventory - ${esc(bundle.household.name)}</title>
<style>body{font:13px/1.4 Arial,sans-serif;margin:24px}table{border-collapse:collapse;width:100%;margin-bottom:24px}td,th{border:1px solid #bbb;padding:4px 6px;text-align:left;vertical-align:top}.n{text-align:right}small{color:#555}</style></head><body>
<h1>Inventory: ${esc(bundle.household.name)}</h1><p>From Lawdesk. Account numbers show only the last four digits.</p>
<h2>Assets (${esc(money(total) || "$0")})</h2><table><tr><th>Kind</th><th>Description</th><th>Owner</th><th>Title</th><th>Value</th><th>Passes</th></tr>${rows}</table>
<h2>Debts</h2><table><tr><th>Kind</th><th>Creditor</th><th>Balance</th></tr>${debts}</table></body></html>`;
}

// ------------------------------------------------------------------ WealthCounsel

export const wcExternalId = (personId: number) => `lawdesk-person-${personId}`;
export const wcMatterExternal = (kind: "household" | "administration", id: number) => `lawdesk-${kind}-${id}`;
export function personIdFromExternal(ext: unknown): number | null {
  const m = /^lawdesk-person-(\d+)$/.exec(s(ext));
  return m ? Number(m[1]) : null;
}

/**
 * A WealthCounsel contact (fields from the public spec, version 0.1.0). spouseId is filled in a
 * second pass once both spouses have WealthCounsel ids.
 */
export function wcContactPayload(p: any, opts: { spouseId?: string | null; isClient?: boolean } = {}): any {
  if (isCompany(p)) return { type: p.role === "charity" ? "charity" : "entity", entityName: s(p.organization), externalId: wcExternalId(p.id), client: false };
  const a = p.address ?? {};
  const o: any = {
    type: "individual",
    externalId: wcExternalId(p.id),
    firstName: s(p.firstName),
    middleName: s(p.middleName) || undefined,
    lastName: s(p.lastName),
    suffix: s(p.suffix) || undefined,
    preferredName: s(p.preferredName) || undefined,
    dob: p.dob || undefined,
    client: !!opts.isClient,
    status: p.deceasedOn ? "Deceased" : p.incapacitatedOn ? "Incapacitated" : "Living",
    maritalStatus: p.maritalStatus ? lbl(p.maritalStatus) : undefined,
    marriageDate: p.marriageDate || undefined,
    spouseId: opts.spouseId ?? undefined,
    emails: s(p.email) ? [{ type: "home", email: s(p.email) }] : undefined,
    phones: s(p.phone) ? [{ type: "home", number: s(p.phone) }] : undefined,
    addresses: normAddress(a) ? [{ type: "home", line1: s(a.line1), line2: s(a.line2) || undefined, city: s(a.city), state: s(a.state), zip: s(a.zip), county: s(a.county) || undefined }] : undefined,
  };
  for (const k of Object.keys(o)) if (o[k] === undefined) delete o[k];
  return o;
}

/** A WealthCounsel contact (shape per spec; sub-field names read defensively) in the comparable form. */
export function wcContactVals(c: any): PersonVals {
  const first = (l: any) => (Array.isArray(l) ? l[0] : null);
  const e = first(c.emails);
  const ph = first(c.phones);
  const a = first(c.addresses);
  return {
    firstName: s(c.firstName),
    middleName: s(c.middleName),
    lastName: s(c.lastName),
    dob: s(c.dob).slice(0, 10),
    email: normEmail(e?.email ?? e?.address ?? e?.value ?? ""),
    phone: normPhone(ph?.number ?? ph?.phone ?? ph?.value ?? ""),
    address: a ? normAddress({ line1: a.line1 ?? a.street ?? a.address1, line2: a.line2 ?? a.address2, city: a.city, state: a.state, zip: a.zip ?? a.postalCode }) : "",
  };
}

export function wcMatterPayload(opts: { kind: "household" | "administration"; id: number; name: string; clients: string[]; desc?: string; openDate?: string | null }) {
  return {
    type: opts.kind === "administration" ? "administration-death" : "estate-planning",
    name: opts.name.slice(0, 200),
    desc: opts.desc ?? undefined,
    refnum: wcMatterExternal(opts.kind, opts.id),
    clients: opts.clients,
    openDate: opts.openDate ?? undefined,
    status: "Active",
  };
}

// ------------------------------------------------------------------ the WealthCounsel entry sheet

/**
 * Everything WealthCounsel's API can't take, in the order a drafter keys it into a Wealth Docx
 * interview: clients, then children and family, then fiduciary nominations per client, then
 * gifts, then assets with how each is titled. Returned as sections of rows so the page and
 * any export share one source.
 */
export function entrySheet(bundle: any) {
  const b = bundle;
  const byId = new Map(b.people.map((p: any) => [p.id, p]));
  const name = (id: number | null) => (id ? fullName(byId.get(id)) || "?" : "");
  const clients = b.people.filter((p: any) => p.role === "client" || p.role === "spouse").sort((x: any, y: any) => x.position - y.position);
  const addr = (a: any) => [a?.line1, a?.line2, a?.city, [a?.state, a?.zip].filter(Boolean).join(" ")].filter(Boolean).join(", ");
  const sections: { title: string; note?: string; columns: string[]; rows: string[][] }[] = [];
  sections.push({
    title: "1. Clients",
    note: "WealthCounsel receives these as contacts when the push runs. Check them against this sheet.",
    columns: ["Name", "Born", "Marital status", "Married on", "Citizenship", "Address", "Phone / email"],
    rows: clients.map((c: any) => [fullName(c), c.dob ?? "", lbl(c.maritalStatus ?? ""), c.marriageDate ?? "", c.citizenship ?? "", addr(c.address), [c.phone, c.email].filter(Boolean).join(" / ")]),
  });
  const kids = b.people.filter((p: any) => ["child", "grandchild"].includes(p.role));
  sections.push({
    title: "2. Children and descendants",
    note: "Not in WealthCounsel's API: key into the family section of the interview.",
    columns: ["Name", "Relationship", "Child of", "Born", "Special needs", "Address"],
    rows: kids.map((k: any) => [fullName(k), k.relationship || lbl(k.role), k.relatedTo === "client1" ? fullName(clients[0]) : k.relatedTo === "client2" ? fullName(clients[1]) : "Both", k.dob ?? "", k.specialNeeds ? "Yes" : "", addr(k.address)]),
  });
  const others = b.people.filter((p: any) => !["client", "spouse", "child", "grandchild"].includes(p.role));
  sections.push({
    title: "3. Other family, beneficiaries and advisors",
    columns: ["Name", "Role", "Relationship", "Phone / email"],
    rows: others.map((o: any) => [fullName(o), lbl(o.role), o.relationship ?? "", [o.phone, o.email].filter(Boolean).join(" / ")]),
  });
  for (const c of clients) {
    const fids = b.fiduciaries.filter((f: any) => f.forPersonId === c.id).sort((x: any, y: any) => x.role.localeCompare(y.role) || x.rank - y.rank);
    sections.push({
      title: `4. Fiduciary nominations: ${fullName(c)}`,
      note: "In order of choice. Not in WealthCounsel's API.",
      columns: ["Role", "Order", "Name", "Serves jointly", "Notes"],
      rows: fids.map((f: any) => [FIDUCIARY_WORDS[f.role] ?? f.role, f.rank === 1 ? "First choice" : `Alternate ${f.rank - 1}`, name(f.personId), f.servesJointly ? "Yes" : "", f.notes ?? ""]),
    });
  }
  for (const c of clients) {
    const gifts = b.gifts.filter((g: any) => g.forPersonId === c.id).sort((x: any, y: any) => x.position - y.position);
    sections.push({
      title: `5. Gifts: ${fullName(c)}`,
      columns: ["Kind", "To", "What", "Share / amount", "Per stirpes", "Conditions"],
      rows: gifts.map((g: any) => [lbl(g.kind), name(g.beneficiaryPersonId), g.description ?? "", g.sharePct != null ? `${g.sharePct}%` : money(g.amountCents), g.perStirpes ? "Yes" : "No", g.conditions ?? ""]),
    });
  }
  sections.push({
    title: "6. Assets and how each is titled",
    note: "Not in WealthCounsel's API. Account numbers show only the last four digits.",
    columns: ["Kind", "Description", "Owner", "Titled as", "Beneficiaries / POD / TOD", "Value", "County / parcel"],
    rows: b.assets.map((a: any) => [
      lbl(a.category),
      [a.description, a.institution, a.accountLast4 ? `ending ${a.accountLast4}` : ""].filter(Boolean).join(", "),
      [name(a.ownerPersonId), name(a.jointOwnerPersonId)].filter(Boolean).join(" & "),
      lbl(a.ownership) + (a.titleNotes ? ` (${a.titleNotes})` : ""),
      (a.designations ?? []).map((d: any) => `${d.kind === "contingent" ? "Contingent" : "Primary"}: ${d.personId ? name(d.personId) : d.name ?? ""} ${d.pct ?? ""}%`).join("; "),
      money(a.valueCents),
      [a.county, a.parcelId].filter(Boolean).join(" / "),
    ]),
  });
  sections.push({
    title: "7. Debts",
    columns: ["Kind", "Creditor", "Owner", "Balance", "Secured by"],
    rows: b.debts.map((d: any) => [lbl(d.kind), d.creditor, d.joint ? "Joint" : name(d.ownerPersonId), money(d.balanceCents), d.securedByAssetId ? b.assets.find((a: any) => a.id === d.securedByAssetId)?.description ?? "" : ""]),
  });
  return { title: `WealthCounsel entry sheet: ${b.household.name}`, sections };
}

export function entrySheetHtml(bundle: any, opts: { stylesheets?: string[] } = {}): string {
  const sheet = entrySheet(bundle);
  const links = (opts.stylesheets ?? []).map((h) => `<link rel="stylesheet" href="${esc(h)}">`).join("");
  const body = sheet.sections
    .map(
      (sec) =>
        `<section class="es-section"><h2>${esc(sec.title)}</h2>${sec.note ? `<p class="es-note">${esc(sec.note)}</p>` : ""}${
          sec.rows.length
            ? `<table class="es-table"><thead><tr>${sec.columns.map((c) => `<th>${esc(c)}</th>`).join("")}<th class="es-tick">Keyed</th></tr></thead><tbody>${sec.rows
                .map((r) => `<tr>${r.map((v) => `<td>${esc(v)}</td>`).join("")}<td class="es-tick"></td></tr>`)
                .join("")}</tbody></table>`
            : `<p class="es-none">None recorded.</p>`
        }</section>`,
    )
    .join("");
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(sheet.title)}</title>${links}</head><body class="es-page"><main class="es-main"><header class="es-head"><h1>${esc(sheet.title)}</h1><p>Printed from Lawdesk ${esc(new Date().toISOString().slice(0, 10))}. Tick the last column as each row is keyed into Wealth Docx. To print, press Ctrl+P (Cmd+P on a Mac).</p></header>${body}</main></body></html>`;
}

// ------------------------------------------------------------------ three-way comparison

export interface MergeResult {
  /** Fields to copy from the remote record into ours. */
  takeTheirs: Partial<PersonVals>;
  /** Both sides changed the field since the last sync and the firm wants to choose. */
  conflicts: { field: keyof PersonVals; ours: string; theirs: string }[];
  /** Both changed, and "newest wins" kept ours (it will be pushed). */
  keptOurs: { field: keyof PersonVals; ours: string; theirs: string }[];
}

/**
 * Compare our values, theirs and what both agreed on at the last sync (base, empty on the first
 * link). One side changed: that side wins (it was the last to write). Both changed to different
 * values: "review" leaves it for a person; "newest" picks the side with the later timestamp.
 * On the first link (no base) we only fill in blanks from theirs; our values are then pushed.
 */
export function threeWay(ours: PersonVals, theirs: PersonVals, base: Partial<PersonVals>, opts: { policy?: "review" | "newest"; oursAt?: string | null; theirsAt?: string | null; skip?: Set<string> } = {}): MergeResult {
  const r: MergeResult = { takeTheirs: {}, conflicts: [], keptOurs: [] };
  const hasBase = Object.keys(base ?? {}).length > 0;
  for (const f of PERSON_FIELDS) {
    if (opts.skip?.has(f)) continue;
    const o = ours[f] ?? "";
    const t = theirs[f] ?? "";
    if (o === t) continue;
    if (!hasBase) {
      if (!o && t) r.takeTheirs[f] = t;
      continue;
    }
    const b = base[f] ?? "";
    if (t === b) continue; // only we changed: our value goes out on the next push
    if (o === b) {
      r.takeTheirs[f] = t; // only they changed
      continue;
    }
    if (opts.policy === "newest" && opts.oursAt && opts.theirsAt) {
      if (opts.theirsAt > opts.oursAt) r.takeTheirs[f] = t;
      else r.keptOurs.push({ field: f, ours: o, theirs: t });
    } else r.conflicts.push({ field: f, ours: o, theirs: t });
  }
  return r;
}
