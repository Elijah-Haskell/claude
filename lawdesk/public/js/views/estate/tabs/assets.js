// "Assets & debts" tab: everything owned and owed, how it's titled, and who it passes to.

import { h } from "../../../dom.js";
import { card, pill, stat } from "../../../ui/components.js";
import { registerTab } from "../registry.js";
import { recordEditor, label, options, fullName, money, fmtDay } from "../shared.js";

/** Passes outside probate? (joint with survivorship, POD/TOD, beneficiary designation, trust-owned) */
export const nonProbate = (a) => ["joint_survivorship", "pod_tod", "beneficiary_designation", "trust"].includes(a.ownership) || (a.designations || []).length > 0;

export const ASSET_DEFS = (o) => [
  { key: "category", label: "Kind", type: "select", options: options(o.assetCategories), required: true },
  { key: "description", label: "Description", required: true, hint: "e.g. Checking account, 1420 N Oak St, 2019 Ford F-150" },
  { key: "institution", label: "Bank, company or insurer" },
  { key: "accountLast4", label: "Last 4 of account / policy number" },
  { key: "ownerPersonId", label: "Owner", type: "person" },
  { key: "jointOwnerPersonId", label: "Joint owner", type: "person" },
  { key: "ownership", label: "How it's titled", type: "select", options: options(o.ownership) },
  { key: "valueCents", label: "Approximate value", type: "money" },
  { key: "valueAsOf", label: "Value as of", type: "date" },
  { key: "county", label: "County (real estate)" },
  { key: "parcelId", label: "Parcel ID (real estate)" },
  { key: "legalDescription", label: "Legal description (real estate)", type: "textarea" },
  { key: "isHomestead", label: "This is the family home (homestead)", type: "bool", wide: true },
  { key: "faceAmountCents", label: "Death benefit / face amount", type: "money" },
  { key: "insuredPersonId", label: "Insured person", type: "person" },
  { key: "titleNotes", label: "Beneficiaries / POD / TOD named", hint: "Who the institution will pay on death", wide: true },
  { key: "dodValueCents", label: "Value at date of death", type: "money", hint: "Filled in during administration" },
  { key: "adminStatus", label: "Administration status", type: "select", options: options(["held", "located", "collected", "retitled", "sold", "distributed", "abandoned"]) },
  { key: "notes", label: "Notes", type: "textarea" },
];

registerTab({
  id: "assets",
  label: "Assets & debts",
  icon: "wallet",
  order: 25,
  count: (b) => b.assets.length + b.debts.length,
  render: async (ctx) => {
    const { hid, bundle: b, options: o } = ctx;
    const people = b.people;
    const name = (id) => fullName(people.find((p) => p.id === id));
    const sum = (xs, k) => xs.reduce((s, x) => s + (x[k] || 0), 0);
    const total = sum(b.assets, "valueCents");
    const probate = sum(b.assets.filter((a) => !nonProbate(a)), "valueCents");
    const owed = sum(b.debts, "balanceCents");
    const assetEd = recordEditor({
      hid,
      entity: "assets",
      noun: ["asset", "assets"],
      defs: ASSET_DEFS(o),
      rows: b.assets,
      ctx: { people },
      onChange: ctx.reload,
      defaults: { category: "bank", ownership: "individual", ownerPersonId: people[0]?.id },
      columns: [
        { key: "cat", label: "Kind", render: (a) => label(a.category), sort: (a) => a.category },
        { key: "desc", label: "Description", render: (a) => h("span", a.description, a.institution ? h("span.muted", ` · ${a.institution}`) : null, a.accountLast4 ? h("span.muted", ` ••${a.accountLast4}`) : null), sort: (a) => a.description },
        { key: "owner", label: "Owner", render: (a) => [name(a.ownerPersonId), a.jointOwnerPersonId ? ` & ${name(a.jointOwnerPersonId)}` : ""].join("") },
        { key: "title", label: "Passes", render: (a) => (nonProbate(a) ? pill("Outside probate", "success") : pill("Through will / probate", "warning")) },
        { key: "value", label: "Value", align: "right", render: (a) => money(a.valueCents), sort: (a) => a.valueCents || 0 },
        { key: "src", label: "Source", render: (a) => (a.source && a.source !== "manual" ? pill(label(a.source), "info") : "") },
      ],
    });
    const debtEd = recordEditor({
      hid,
      entity: "debts",
      noun: ["debt", "debts"],
      rows: b.debts,
      ctx: { people },
      onChange: ctx.reload,
      defaults: { kind: "mortgage" },
      defs: [
        { key: "kind", label: "Kind", type: "select", options: options(o.debtKinds), required: true },
        { key: "creditor", label: "Owed to", required: true },
        { key: "accountLast4", label: "Last 4 of account" },
        { key: "ownerPersonId", label: "Whose debt", type: "person" },
        { key: "joint", label: "Joint debt", type: "bool" },
        { key: "balanceCents", label: "Balance", type: "money" },
        { key: "balanceAsOf", label: "Balance as of", type: "date" },
        { key: "notes", label: "Notes", type: "textarea" },
      ],
      columns: [
        { key: "kind", label: "Kind", render: (d) => label(d.kind) },
        { key: "cred", label: "Owed to", render: (d) => d.creditor },
        { key: "who", label: "Whose", render: (d) => (d.joint ? "Joint" : name(d.ownerPersonId)) },
        { key: "bal", label: "Balance", align: "right", render: (d) => money(d.balanceCents), sort: (d) => d.balanceCents || 0 },
      ],
    });
    return h(
      "div.estate-stack",
      h(
        "div.stats-row",
        stat({ label: "Total assets", value: money(total) || "$0", icon: "wallet" }),
        stat({ label: "Would pass through probate", value: money(probate) || "$0", icon: "landmark", tone: probate > 7500000 ? "warning" : null, hint: probate > 7500000 ? "Over the $75,000 small-estate limit (K.S.A. 59-1507b)" : "Within the $75,000 small-estate limit" }),
        stat({ label: "Debts", value: money(owed) || "$0", icon: "receipt" }),
        stat({ label: "Net estate", value: money(total - owed) || "$0", icon: "scale" }),
      ),
      card({ title: "Assets", icon: "wallet", flush: true, body: assetEd }),
      card({ title: "Debts", icon: "receipt", flush: true, body: debtEd }),
    );
  },
});
