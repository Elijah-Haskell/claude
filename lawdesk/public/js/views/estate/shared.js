// Shared pieces for the estate-planning screens: labels, money, names, and recordEditor(),
// a table + add/edit dialog driven by a list of field definitions. Every estate tab uses it.

import { h, modal, select, toast } from "../../dom.js";
import { api, post, patch, del } from "../../api.js";
import { button, iconButton, field, emptyState, useStyles } from "../../ui/components.js";
import { dataTable } from "../../ui/table.js";

export function estateStyles() {
  useStyles("estate");
}

const LABELS = {
  // statuses
  invited: "Invited",
  in_progress: "Client filling in",
  submitted: "Submitted",
  in_review: "In review",
  drafting: "Drafting",
  signed: "Plan signed",
  maintenance: "Keeping current",
  administration: "Administration",
  closed: "Closed",
  // roles
  client: "Client",
  spouse: "Spouse / co-client",
  child: "Child",
  grandchild: "Grandchild",
  parent: "Parent",
  sibling: "Sibling",
  beneficiary: "Beneficiary",
  fiduciary: "Fiduciary",
  charity: "Charity",
  advisor: "Advisor",
  other: "Other",
  executor: "Executor (personal representative)",
  trustee: "Trustee",
  guardian_minor: "Guardian of minor children",
  conservator_minor: "Conservator for minor children",
  financial_agent: "Financial power of attorney agent",
  healthcare_agent: "Health care agent",
  digital_executor: "Digital executor",
  pet_caretaker: "Pet caretaker",
  // assets
  bank: "Bank account",
  investment: "Investment account",
  retirement: "Retirement account",
  real_estate: "Real estate",
  business: "Business interest",
  life_insurance: "Life insurance",
  annuity: "Annuity",
  vehicle: "Vehicle",
  crypto: "Cryptocurrency",
  intellectual_property: "Intellectual property",
  receivable: "Money owed to them",
  personal_property: "Personal property",
  individual: "Individually owned",
  joint_survivorship: "Joint with right of survivorship",
  tenants_in_common: "Tenants in common",
  trust: "Owned by trust",
  pod_tod: "Payable/transfer on death",
  beneficiary_designation: "Beneficiary designation",
  // debts
  mortgage: "Mortgage",
  heloc: "Home equity line",
  auto_loan: "Auto loan",
  credit_card: "Credit card",
  student_loan: "Student loan",
  personal_loan: "Personal loan",
  medical: "Medical",
  tax: "Taxes owed",
  // digital
  email: "Email",
  social_media: "Social media",
  cloud_storage: "Cloud storage",
  photos: "Photos",
  financial: "Online financial",
  crypto_wallet: "Crypto wallet or exchange",
  shopping: "Shopping",
  subscriptions: "Subscriptions",
  domains_websites: "Domains and websites",
  gaming: "Gaming",
  loyalty_rewards: "Loyalty and rewards",
  devices: "Devices",
  password_manager: "Password manager",
  business_accounts: "Business accounts",
  health: "Health portals",
  csv: "CSV import",
  document_extraction: "Read from a document",
  plaid: "Bank link (Plaid)",
  county_records: "County records",
  password_manager: "Password manager import",
  close: "Close the account",
  memorialize: "Memorialize",
  transfer: "Transfer to someone",
  archive_then_close: "Download a copy, then close",
  keep_active: "Keep active",
  fiduciary_decides: "Fiduciary decides",
};
export const label = (k) => (k == null || k === "" ? "" : LABELS[k] ?? String(k).replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()));
export const options = (keys) => keys.map((k) => ({ value: k, label: label(k) }));

export const money = (cents) =>
  cents == null || cents === "" ? "" : (Number(cents) / 100).toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: Math.abs(cents) % 100 ? 2 : 0 });
export const toCents = (s) => {
  if (s == null || String(s).trim() === "") return null;
  const n = Number(String(s).replace(/[$,\s]/g, ""));
  if (!Number.isFinite(n)) throw new Error(`"${s}" isn't an amount`);
  return Math.round(n * 100);
};
export const fullName = (p) => (p ? [p.firstName, p.middleName, p.lastName, p.suffix].filter(Boolean).join(" ") || p.organization || "Unnamed" : "");
export const personOptions = (people, blank = "—") => [{ value: "", label: blank }, ...people.map((p) => ({ value: p.id, label: fullName(p) }))];
export const fmtDay = (iso) => (iso ? new Date(iso + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" }) : "");

/**
 * A control for one field definition. def: { key, label, type, options?, hint?, required?, wide? }
 * type: text | textarea | date | money | number | select | bool | person | email | phone | secret
 */
export function control(def, value, ctx) {
  const id = "f-" + def.key;
  switch (def.type) {
    case "textarea":
      return h("textarea", { id, name: def.key, rows: 3, value: value ?? "" });
    case "date":
      return h("input", { id, name: def.key, type: "date", value: value ?? "" });
    case "money":
      return h("input", { id, name: def.key, inputmode: "decimal", placeholder: "$0", value: value == null ? "" : (value / 100).toFixed(2).replace(/\.00$/, "") });
    case "number":
      return h("input", { id, name: def.key, type: "number", step: "any", value: value ?? "" });
    case "select":
      return select([{ value: "", label: def.blank ?? "Choose…" }, ...def.options], value ?? "", { id, name: def.key });
    case "person":
      return select(personOptions(ctx.people || [], def.blank ?? "—"), value ?? "", { id, name: def.key });
    case "bool":
      return h("input", { id, name: def.key, type: "checkbox", checked: !!value });
    case "secret":
      return h("input", { id, name: def.key, type: "password", autocomplete: "off", placeholder: ctx.record?.[def.hasKey] ? "Stored. Type to replace" : "", value: "" });
    default:
      return h("input", { id, name: def.key, type: def.type === "email" ? "email" : def.type === "phone" ? "tel" : "text", value: value ?? "" });
  }
}

export function readControl(def, el) {
  switch (def.type) {
    case "bool":
      return el.checked;
    case "money":
      return toCents(el.value);
    case "number":
      return el.value === "" ? null : Number(el.value);
    case "person":
      return el.value ? Number(el.value) : null;
    case "secret":
      return el.value === "" ? undefined : el.value;
    default:
      return el.value;
  }
}

/** Opens an add/edit dialog. onSave(values) must return a promise. */
export function recordDialog({ title, defs, record = {}, ctx = {}, onSave, onDelete = null }) {
  const err = h("p.error-text", { role: "alert" });
  const controls = defs.map((d) => [d, control(d, record[d.key], { ...ctx, record })]);
  const form = h(
    "form.estate-form.modal-body",
    h(
      "div.estate-grid",
      controls.map(([d, c]) => (d.type === "bool" ? h("label.estate-check" + (d.wide ? ".wide" : ""), c, h("span", d.label)) : field(d.label, c, { hint: d.hint, required: d.required, className: d.wide || d.type === "textarea" ? "wide" : "" }))),
    ),
    err,
    h(
      "div.form-actions",
      onDelete ? button("Delete", { variant: "danger", icon: "trash-2", onclick: async () => (await onDelete(), dlg.close()) }) : null,
      h("span.spacer"),
      button("Cancel", { onclick: () => dlg.close() }),
      button("Save", { variant: "primary", type: "submit" }),
    ),
  );
  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    err.textContent = "";
    try {
      const values = {};
      for (const [d, c] of controls) {
        const v = readControl(d, c);
        if (v !== undefined) values[d.key] = v;
      }
      await onSave(values);
      dlg.close();
    } catch (x) {
      err.textContent = x.message;
    }
  });
  const dlg = modal(title, form, { wide: defs.length > 6 });
  controls[0]?.[1]?.focus?.();
  return dlg;
}

/**
 * recordEditor({ hid, entity, noun, defs, columns, rows, ctx, onChange, filter?, defaults? })
 * A table of one kind of record with Add / click-to-edit / delete, saved through
 * /estate/households/:hid/:entity.
 */
export function recordEditor({ hid, entity, noun, defs, columns, rows, ctx = {}, onChange, defaults = {}, emptyBody = null, actions = [] }) {
  const base = `/estate/households/${hid}/${entity}`;
  const open = (rec = null) =>
    recordDialog({
      title: rec ? `Edit ${noun[0]}` : `Add ${noun[0]}`,
      defs,
      record: rec ?? defaults,
      ctx,
      onSave: async (v) => {
        if (rec) await patch(`${base}/${rec.id}`, v);
        else await post(base, { ...defaults, ...v });
        toast(rec ? "Saved" : `${noun[0][0].toUpperCase()}${noun[0].slice(1)} added`);
        await onChange();
      },
      onDelete: rec
        ? async () => {
            await del(`${base}/${rec.id}`);
            toast("Deleted");
            await onChange();
          }
        : null,
    });
  const add = button(`Add ${noun[0]}`, { icon: "plus", size: "sm", variant: "primary", onclick: () => open() });
  if (!rows.length)
    return h(
      "div.estate-editor",
      emptyState({ icon: "inbox", title: `No ${noun[1]} yet`, body: emptyBody, action: h("div.row-actions", add, ...actions), compact: true }),
    );
  const table = dataTable({
    rows,
    label: noun[1],
    noun,
    columns: [...columns, { key: "_edit", label: "", render: (r) => iconButton("pencil", `Edit ${noun[0]}`, { size: "sm", onclick: () => open(r) }) }],
    filters: [add, ...actions],
  });
  table.addEventListener("dblclick", (e) => {
    const tr = e.target.closest("tr[data-key]");
    if (tr) open(rows.find((r) => String(r.id) === tr.dataset.key));
  });
  return h("div.estate-editor", table);
}

export { api };
