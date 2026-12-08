// "Overview" tab: the plan at a glance, what's missing, and the next deadlines.

import { h } from "../../../dom.js";
import { get } from "../../../api.js";
import { card, kv, stat, callout, pill } from "../../../ui/components.js";
import { registerTab } from "../registry.js";
import { label, fullName, money, fmtDay } from "../shared.js";
import { nonProbate } from "./assets.js";

const age = (dob) => (dob ? Math.floor((Date.now() - new Date(dob + "T12:00:00Z")) / 31557600000) : null);

/** Gaps a lawyer would want to know about before drafting. Plain checks on the stored facts. */
export function gaps(b) {
  const out = [];
  const clients = b.people.filter((p) => p.role === "client" || p.role === "spouse");
  const minors = b.people.filter((p) => p.role === "child" && age(p.dob) != null && age(p.dob) < 18);
  for (const c of clients) {
    const roles = new Set(b.fiduciaries.filter((f) => f.forPersonId === c.id).map((f) => f.role));
    if (!roles.has("executor")) out.push(`${c.firstName}: no executor named`);
    if (!roles.has("financial_agent")) out.push(`${c.firstName}: no agent for the financial power of attorney`);
    if (!roles.has("healthcare_agent")) out.push(`${c.firstName}: no health care agent`);
    if (minors.length && !roles.has("guardian_minor")) out.push(`${c.firstName}: no guardian named for ${minors.length === 1 ? minors[0].firstName : "the minor children"}`);
    if (!b.gifts.some((g) => g.forPersonId === c.id && g.kind === "residuary")) out.push(`${c.firstName}: nobody named for the residue`);
    if (!c.dob) out.push(`${c.firstName}: date of birth missing`);
  }
  for (const a of b.assets) {
    if (a.category === "real_estate" && !a.legalDescription) out.push(`${a.description}: legal description needed for a deed`);
    if (["retirement", "life_insurance", "annuity"].includes(a.category) && !(a.designations || []).length && !a.titleNotes) out.push(`${a.description}: beneficiary designation not recorded`);
  }
  if (b.people.some((p) => p.specialNeeds)) out.push("A beneficiary has special needs: consider a supplemental needs trust");
  return out;
}

registerTab({
  id: "overview",
  label: "Overview",
  icon: "home",
  order: 10,
  render: async (ctx) => {
    const b = ctx.bundle;
    const hh = b.household;
    const clients = b.people.filter((p) => p.role === "client" || p.role === "spouse");
    const total = b.assets.reduce((s, a) => s + (a.valueCents || 0), 0);
    const probate = b.assets.filter((a) => !nonProbate(a)).reduce((s, a) => s + (a.valueCents || 0), 0);
    const debts = b.debts.reduce((s, d) => s + (d.balanceCents || 0), 0);
    let timeline = [];
    try {
      timeline = (await get(`/estate/households/${ctx.hid}/timeline`)).items ?? [];
    } catch {
      /* the timeline area may not be installed */
    }
    const upcoming = timeline.filter((t) => t.status === "open" && !t.stale && t.dueOn).sort((a, b) => a.dueOn.localeCompare(b.dueOn)).slice(0, 5);
    const g = gaps(b);
    return h(
      "div.estate-stack",
      h(
        "div.stats-row",
        stat({ label: "People", value: b.people.length, icon: "users", onclick: () => ctx.go("people") }),
        stat({ label: "Assets", value: money(total) || "$0", icon: "wallet", hint: `${money(probate) || "$0"} through probate`, onclick: () => ctx.go("assets") }),
        stat({ label: "Debts", value: money(debts) || "$0", icon: "receipt", onclick: () => ctx.go("assets") }),
        stat({ label: "Online accounts", value: b.digital.length, icon: "globe", onclick: () => ctx.go("digital") }),
        stat({ label: "Vault items", value: b.vault.length, icon: "vault", onclick: () => ctx.go("vault") }),
      ),
      h(
        "div.estate-cols",
        card({
          title: "Clients",
          icon: "user",
          body: clients.map((c) =>
            h(
              "div.estate-client",
              h("h3", fullName(c), c.deceasedOn ? pill(`Died ${fmtDay(c.deceasedOn)}`, "danger") : c.incapacitatedOn ? pill("Incapacitated", "warning") : null),
              kv([
                ["Born", c.dob ? `${fmtDay(c.dob)} (age ${age(c.dob)})` : null],
                ["Marital status", label(c.maritalStatus)],
                ["Married on", c.marriageDate ? fmtDay(c.marriageDate) : null],
                ["Email", c.email],
                ["Phone", c.phone],
              ]),
            ),
          ),
        }),
        card({
          title: "Before drafting",
          subtitle: "Facts still missing or worth a second look",
          icon: "clipboard-check",
          body: g.length ? h("ul.estate-gaps", g.map((x) => h("li", x))) : callout({ tone: "success", title: "Nothing obvious missing" }),
        }),
      ),
      card({
        title: "Coming up",
        icon: "calendar-clock",
        actions: h("a.btn.small", { href: `#/estate/${ctx.hid}/timeline` }, "Full timeline"),
        body: upcoming.length
          ? h("ul.estate-upcoming", upcoming.map((t) => h("li", h("strong", fmtDay(t.dueOn)), " ", t.title, t.citation ? h("span.muted", ` · ${t.citation}`) : null)))
          : h("p.muted", hh.reviewFrequency !== "off" ? `Plan review: ${label(hh.reviewFrequency)}${hh.nextReviewOn ? `, next on ${fmtDay(hh.nextReviewOn)}` : ""}.` : "Nothing scheduled."),
      }),
    );
  },
});
