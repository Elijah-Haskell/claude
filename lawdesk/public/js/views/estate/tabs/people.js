// "Family & fiduciaries" tab: everyone in the plan, who serves in which role, and who gets what.

import { h } from "../../../dom.js";
import { card, pill } from "../../../ui/components.js";
import { registerTab } from "../registry.js";
import { recordEditor, label, options, fullName, money, fmtDay } from "../shared.js";

export const PERSON_DEFS = (o) => [
  { key: "role", label: "Role", type: "select", options: options(o.personRoles), required: true },
  { key: "relationship", label: "Relationship", hint: "In words: son, Linda's daughter, family friend" },
  { key: "firstName", label: "First name" },
  { key: "middleName", label: "Middle name" },
  { key: "lastName", label: "Last name" },
  { key: "suffix", label: "Suffix" },
  { key: "organization", label: "Organization", hint: "For a charity, bank or trust company" },
  { key: "dob", label: "Date of birth", type: "date" },
  { key: "email", label: "Email", type: "email" },
  { key: "phone", label: "Phone", type: "phone" },
  { key: "relatedTo", label: "Related to", type: "select", options: options(["client1", "client2", "both", "none"]).map((x) => ({ ...x, label: { client1: "Client 1", client2: "Client 2", both: "Both clients", none: "Neither" }[x.value] })) },
  { key: "ssn", label: "Social Security number", type: "secret", hasKey: "hasSsn", hint: "Stored encrypted. Only the last four digits are shown." },
  { key: "maritalStatus", label: "Marital status", type: "select", options: options(["single", "married", "divorced", "widowed", "separated"]) },
  { key: "marriageDate", label: "Date of current marriage", type: "date", hint: "Sets the Kansas elective share percentage" },
  { key: "citizenship", label: "Citizenship" },
  { key: "specialNeeds", label: "Has special needs (may need a supplemental needs trust)", type: "bool", wide: true },
  { key: "hasPrenup", label: "Has a prenuptial or postnuptial agreement", type: "bool", wide: true },
  { key: "veteran", label: "Veteran", type: "bool" },
  { key: "deceasedOn", label: "Date of death", type: "date" },
  { key: "incapacitatedOn", label: "Incapacitated since", type: "date" },
  { key: "notes", label: "Notes", type: "textarea" },
];

const age = (dob, today = new Date()) => (dob ? Math.floor((today - new Date(dob + "T12:00:00Z")) / 31557600000) : null);

registerTab({
  id: "people",
  label: "Family & fiduciaries",
  icon: "users",
  order: 20,
  count: (b) => b.people.length,
  render: async (ctx) => {
    const { hid, bundle: b, options: o } = ctx;
    const people = b.people;
    const name = (id) => fullName(people.find((p) => p.id === id));
    const clients = people.filter((p) => p.role === "client" || p.role === "spouse");
    const ectx = { people };
    const peopleEd = recordEditor({
      hid,
      entity: "people",
      noun: ["person", "people"],
      defs: PERSON_DEFS(o),
      rows: people,
      ctx: ectx,
      onChange: ctx.reload,
      defaults: { role: "child" },
      columns: [
        { key: "name", label: "Name", render: (p) => h("span", fullName(p), p.deceasedOn ? pill("Deceased", "danger") : null, p.specialNeeds ? pill("Special needs", "warning") : null), sort: (p) => p.lastName + p.firstName },
        { key: "role", label: "Role", render: (p) => label(p.role), sort: (p) => p.position },
        { key: "rel", label: "Relationship", render: (p) => p.relationship || "" },
        { key: "age", label: "Age", align: "right", render: (p) => { const a = age(p.dob); return a == null ? "" : a < 18 ? h("span", String(a), " ", pill("Minor", "info")) : String(a); }, sort: (p) => p.dob || "" },
        { key: "ssn", label: "SSN", render: (p) => (p.ssnLast4 ? `•••-••-${p.ssnLast4}` : "") },
      ],
    });
    const fidEd = recordEditor({
      hid,
      entity: "fiduciaries",
      noun: ["appointment", "appointments"],
      rows: b.fiduciaries,
      ctx: { people },
      onChange: ctx.reload,
      emptyBody: "Executors, trustees, guardians for minor children, and agents under powers of attorney.",
      defs: [
        { key: "forPersonId", label: "In whose plan", type: "person", required: true, blank: "Choose…" },
        { key: "role", label: "Role", type: "select", options: options(o.fiduciaryRoles), required: true },
        { key: "personId", label: "Who serves", type: "person", required: true, blank: "Choose…" },
        { key: "rank", label: "Order (1 = first choice, 2 = first alternate)", type: "number" },
        { key: "servesJointly", label: "Serves jointly with others at the same rank", type: "bool", wide: true },
        { key: "notes", label: "Notes", type: "textarea" },
      ],
      defaults: { rank: 1, forPersonId: clients[0]?.id },
      columns: [
        { key: "for", label: "Plan of", render: (f) => name(f.forPersonId), sort: (f) => name(f.forPersonId) },
        { key: "role", label: "Role", render: (f) => label(f.role), sort: (f) => f.role },
        { key: "who", label: "Serves", render: (f) => name(f.personId) },
        { key: "rank", label: "Order", align: "right", render: (f) => (f.rank === 1 ? "First choice" : `Alternate ${f.rank - 1}`), sort: (f) => f.rank },
      ],
    });
    const giftEd = recordEditor({
      hid,
      entity: "gifts",
      noun: ["gift", "gifts"],
      rows: b.gifts,
      ctx: { people },
      onChange: ctx.reload,
      emptyBody: "Specific gifts, cash gifts and how the rest (the residue) is divided.",
      defs: [
        { key: "forPersonId", label: "In whose plan", type: "person", required: true, blank: "Choose…" },
        { key: "kind", label: "Kind of gift", type: "select", options: [{ value: "specific", label: "Specific item" }, { value: "cash", label: "Cash amount" }, { value: "residuary", label: "Share of the residue" }, { value: "contingent_residuary", label: "Contingent share of the residue" }], required: true },
        { key: "beneficiaryPersonId", label: "To", type: "person", blank: "Choose…" },
        { key: "description", label: "What", hint: "For a specific gift" },
        { key: "amountCents", label: "Amount", type: "money" },
        { key: "sharePct", label: "Share (%)", type: "number" },
        { key: "perStirpes", label: "If they die first, their share goes to their descendants (per stirpes)", type: "bool", wide: true },
        { key: "conditions", label: "Conditions", hint: "e.g. held in trust until age 25" },
      ],
      defaults: { forPersonId: clients[0]?.id, kind: "residuary", perStirpes: true },
      columns: [
        { key: "for", label: "Plan of", render: (g) => name(g.forPersonId) },
        { key: "kind", label: "Kind", render: (g) => label(g.kind) },
        { key: "to", label: "To", render: (g) => name(g.beneficiaryPersonId) },
        { key: "what", label: "What", render: (g) => g.description || (g.amountCents != null ? money(g.amountCents) : g.sharePct != null ? `${g.sharePct}%` : "") },
        { key: "cond", label: "Conditions", render: (g) => g.conditions || "" },
      ],
    });
    return h(
      "div.estate-stack",
      card({ title: "People", subtitle: "Clients, family, beneficiaries and fiduciaries", icon: "users", flush: true, body: peopleEd }),
      card({ title: "Fiduciary appointments", icon: "shield-check", flush: true, body: fidEd }),
      card({ title: "Gifts and shares", icon: "gift", flush: true, body: giftEd }),
    );
  },
});
