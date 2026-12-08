// Checks run before drafting. Each warning says which documents it affects, how serious it is
// and where the rule comes from. "error" means the draft would be wrong or unusable as is;
// "warning" means the attorney must decide; "info" is a reminder.

import { andList, money } from "./engine.ts";
import type { Model, PersonM } from "./model.ts";
import { CITES, type CiteKey, electiveSharePct, SMALL_ESTATE_LIMIT_CENTS, yearsBetween } from "./rules.ts";

export interface Warning {
  level: "error" | "warning" | "info";
  code: string;
  message: string;
  docs: string[]; // document types it applies to; "*" = all
  cite?: string;
  url?: string;
}

const WILLS = ["will", "pour_over_will"];
const DISPOSITIVE = ["will", "pour_over_will", "revocable_trust"];

const w = (level: Warning["level"], code: string, message: string, docs: string[], cite?: CiteKey): Warning => ({
  level,
  code,
  message,
  docs,
  ...(cite ? { cite: CITES[cite].cite, url: CITES[cite].url } : {}),
});

/** Sum of shares, rounded to avoid 33.33 + 33.33 + 33.34 noise. */
const total = (xs: { pct: number | null }[]) => Math.round(xs.reduce((s, g) => s + (g.pct ?? 0), 0) * 100) / 100;

/** People who take something under the will/trust plan (any gift, residue or contingent residue). */
export function planBeneficiaries(m: Model): PersonM[] {
  return [...new Map(m.gifts.filter((g) => g.to).map((g) => [g.to!.id, g.to!])).values()];
}

export function validate(m: Model): Warning[] {
  const out: Warning[] = [];
  const name = m.client.name;

  // ---------------------------------------------------------------- fiduciaries
  if (!m.executors.length) out.push(w("error", "no_executor", `No executor is named for ${name}. Add one under Family & fiduciaries.`, WILLS, "will_execution"));
  else if (m.executors.length === 1) out.push(w("info", "one_executor", `Only one executor is named for ${name}; consider an alternate.`, WILLS));
  if (!m.finAgents.length) out.push(w("error", "no_fin_agent", `No agent is named for ${name}'s financial power of attorney.`, ["financial_poa"], "fin_poa"));
  if (!m.hcAgents.length) out.push(w("error", "no_hc_agent", `No health care agent is named for ${name}.`, ["healthcare_poa"], "hc_poa_form"));
  if (m.minorChildren.length && !m.guardians.length)
    out.push(w("error", "no_guardian", `${andList(m.minorChildren.map((c) => c.name))} ${m.minorChildren.length === 1 ? "is a minor" : "are minors"}, but no guardian is nominated.`, [...WILLS, "revocable_trust"], "guardian_nomination"));
  if (m.minorChildren.length && !m.conservators.length)
    out.push(w("warning", "no_conservator", `No conservator is nominated for the minor ${m.minorChildren.length === 1 ? "child's" : "children's"} property.`, [...WILLS, "revocable_trust"], "guardian_nomination"));
  if (m.trusteesFallback) out.push(w("warning", "no_trustee", `No successor trustee is named; the draft trust uses the executors (${andList(m.executors.map((e) => e.name)) || "none named"}) as successor trustees.`, ["revocable_trust", "pour_over_will", "funding_letter"]));
  for (const a of m.hcAgents) {
    if (a.minor) out.push(w("error", "minor_agent", `${a.name} is under 18 and can't serve as health care agent.`, ["healthcare_poa"]));
  }
  out.push(
    w("info", "hc_agent_eligibility", "A treating health care provider, its employees, and employees or owners of a care facility can't be health care agent unless related to the principal (K.S.A. 58-629). Confirm the agents' employers.", ["healthcare_poa"], "hc_poa_execution"),
  );

  // ---------------------------------------------------------------- gifts and shares
  const res = total(m.residuary);
  if (!m.residuary.length) out.push(w("error", "no_residue", `${name}'s plan doesn't say who receives the residue (everything not given away specifically).`, DISPOSITIVE));
  else if (res !== 100) out.push(w("error", "residue_total", `Residuary shares for ${name} add up to ${res}%, not 100%.`, DISPOSITIVE));
  if (m.contingent.length && total(m.contingent) !== 100) out.push(w("error", "contingent_total", `Contingent residuary shares add up to ${total(m.contingent)}%, not 100%.`, DISPOSITIVE));
  if (m.residuary.length && !m.contingent.length && !m.residuary.some((g) => g.perStirpes))
    out.push(w("warning", "no_contingent", "There is no contingent beneficiary if the residuary beneficiaries die first; the residue could pass by intestacy.", DISPOSITIVE));
  for (const g of m.gifts) {
    if (!g.to) {
      out.push(w("error", "gift_no_beneficiary", `A ${g.kind.replace("_", " ")} gift has no beneficiary.`, DISPOSITIVE));
      continue;
    }
    if (g.to.minor && !g.conditions)
      out.push(w("warning", "minor_outright", `${g.to.name} is ${g.to.age} and would receive a gift outright. The draft holds it in trust until age ${g.trustAge}; confirm.`, DISPOSITIVE));
    if (g.to.specialNeeds)
      out.push(w("warning", "special_needs", `${g.to.name} is marked as having special needs. The draft holds that share in a supplemental needs trust so it does not count against means-tested benefits; review the trust terms.`, DISPOSITIVE));
    if (g.kind === "cash" && !g.amountCents) out.push(w("error", "cash_no_amount", `The cash gift to ${g.to.name} has no amount.`, DISPOSITIVE));
    if (g.kind === "specific" && !g.description && !g.assetId) out.push(w("error", "specific_no_item", `The specific gift to ${g.to.name} doesn't say what is given.`, DISPOSITIVE));
    if (g.kind === "specific" && g.assetId) {
      const a = m.assets.find((x) => x.id === g.assetId);
      if (a && ["joint_survivorship", "pod_tod", "beneficiary_designation", "trust"].includes(a.ownership))
        out.push(w("warning", "specific_nonprobate", `"${a.description}" is given to ${g.to.name} in the will, but it passes outside the will (${a.ownership.replace(/_/g, " ")}). The will gift will likely have no effect.`, DISPOSITIVE));
    }
  }

  // ---------------------------------------------------------------- spouse: elective share and homestead
  if (m.married && m.spouse) {
    const spouseTakes = m.gifts.some((g) => g.to?.id === m.spouse!.id && (g.kind !== "contingent_residuary" ? true : false));
    if (!spouseTakes) {
      const yrs = m.marriageDate ? yearsBetween(m.marriageDate, m.today) : null;
      const pct = yrs == null ? null : electiveSharePct(yrs);
      out.push(
        w(
          "warning",
          "elective_share",
          `${m.spouse.name} receives nothing under ${name}'s plan. A surviving spouse can elect against the will${pct != null ? `; after about ${yrs} years of marriage the elective share is ${pct}% of the augmented estate` : ""}${m.hasPrenup ? " (a prenuptial agreement is on file: check its terms)" : ""}. Consider the spouse's written consent (K.S.A. 59-6a213).`,
          DISPOSITIVE,
          "elective_share",
        ),
      );
    }
    for (const a of m.realEstate.filter((x) => x.isHomestead)) {
      out.push(
        w("info", "homestead", `"${a.description}" is marked as the homestead. Homestead rights of the surviving spouse and minor children are exempt from distribution (K.S.A. 59-401). Granting the homestead power in the financial POA needs the spouse's consent (Kan. Const. art. 15, § 9).`, [...DISPOSITIVE, "financial_poa", "tod_deed"], "homestead"),
      );
    }
  }

  // ---------------------------------------------------------------- non-probate assets
  const inPlan = new Set(planBeneficiaries(m).map((p) => p.id));
  if (m.spouse) inPlan.add(m.spouse.id);
  for (const a of m.myAssets) {
    if (a.designations.length) {
      for (const d of a.designations) {
        const p = d.personId ? m.personById(d.personId) : null;
        if (!p) out.push(w("info", "designation_unlinked", `"${a.description}" names ${d.name || "a beneficiary"} who isn't in the client file. Add them so the plan can be checked.`, [...DISPOSITIVE, "funding_letter"]));
        else if (!inPlan.has(p.id)) out.push(w("warning", "designation_outside_plan", `"${a.description}" names ${p.name} as ${d.kind || "a"} beneficiary, but ${p.name} takes nothing under the will or trust. Confirm this is intended.`, [...DISPOSITIVE, "funding_letter"]));
      }
      for (const kind of ["primary", "contingent"]) {
        const ds = a.designations.filter((d) => (d.kind || "primary") === kind);
        const t = ds.reduce((s, d) => s + Number(d.pct ?? 0), 0);
        if (ds.length && Math.round(t) !== 100) out.push(w("warning", "designation_total", `${kind[0].toUpperCase() + kind.slice(1)} beneficiaries on "${a.description}" add up to ${t}%, not 100%.`, ["funding_letter"]));
      }
    } else if (a.ownership === "pod_tod" || a.ownership === "beneficiary_designation") {
      out.push(w("warning", "designation_unknown", `"${a.description}" passes by ${a.ownership === "pod_tod" ? "POD/TOD" : "beneficiary designation"}, but the named beneficiaries aren't recorded${a.titleNotes ? ` (title notes: "${a.titleNotes}")` : ""}. Get the designation from the institution and compare it with the plan.`, [...DISPOSITIVE, "funding_letter"]));
    } else if (["retirement", "life_insurance", "annuity"].includes(a.category)) {
      out.push(w("warning", "designation_missing", `"${a.description}" usually passes by beneficiary designation, but none is recorded${a.notes ? ` (${a.notes})` : ""}. If there is none it falls into the probate estate.`, [...DISPOSITIVE, "funding_letter"]));
    }
  }

  // ---------------------------------------------------------------- real estate
  for (const a of m.realEstate) {
    const docs = ["tod_deed", "funding_letter", ...DISPOSITIVE];
    if (a.state && a.state !== "KS") {
      out.push(w("warning", "out_of_state", `"${a.description}" is outside Kansas (${a.state}). Real estate in another state may need ancillary probate there unless it is put in the trust or passes by that state's transfer-on-death rules. A Kansas TOD deed can't be used.`, docs));
      continue;
    }
    if (!a.legalDescription) out.push(w("error", "no_legal_description", `"${a.description}" has no legal description. A deed can't be recorded without one; get it from the vesting deed.`, ["tod_deed", "funding_letter"], "tod_deed"));
    if (!a.county) out.push(w("error", "no_county", `"${a.description}" has no county. Deeds are recorded in the county where the land is.`, ["tod_deed"], "tod_deed"));
    else if (!a.kansasCounty) out.push(w("warning", "unknown_county", `"${a.county}" isn't a Kansas county name. Check the county for "${a.description}".`, ["tod_deed"]));
    if (a.ownership === "joint_survivorship") out.push(w("info", "tod_joint", `"${a.description}" is held jointly with right of survivorship; a TOD deed for it takes effect only on the death of the last surviving owner and both owners should sign.`, ["tod_deed"], "tod_deed"));
  }

  // ---------------------------------------------------------------- digital assets
  if (m.onlineTools.length)
    out.push(w("info", "online_tool", `${andList(m.onlineTools.map((d: any) => d.service))} ${m.onlineTools.length === 1 ? "has" : "have"} the service's own legacy tool set up, which overrides a contrary direction in the will, trust or power of attorney (K.S.A. 58-4804(a)). Make sure they agree.`, [...WILLS, "revocable_trust", "financial_poa", "digital_assets_authorization"], "rufadaa"));
  if (!m.digital.length) out.push(w("info", "no_digital", "No online accounts are recorded; the digital-assets authorization will be general.", ["digital_assets_authorization"]));

  // ---------------------------------------------------------------- witnesses and execution
  out.push(w("info", "witness_beneficiary", `Use will witnesses who take nothing under the will. A gift to a subscribing witness is void unless two other disinterested witnesses also signed (K.S.A. 59-604). Enter witness names on the execution checklist to check them.`, WILLS, "interested_witness"));

  // ---------------------------------------------------------------- earlier documents
  const prior = String(m.answers["plan.existing_documents"] ?? "");
  if (prior) out.push(w("info", "prior_documents", `Earlier documents on file: "${prior}". The new will revokes earlier wills and codicils; earlier powers of attorney and TOD deeds are not revoked by a will (K.S.A. 59-3503) and need their own revocation.`, ["*"], "tod_revocation"));

  // ---------------------------------------------------------------- small estate
  const probate = probateAssets(m);
  const probateTotal = probate.reduce((s, a) => s + (a.dodValueCents ?? a.valueCents ?? 0), 0);
  if (probateTotal > SMALL_ESTATE_LIMIT_CENTS)
    out.push(w("error", "small_estate_over", `Probate assets are about ${money(probateTotal)}, over the ${money(SMALL_ESTATE_LIMIT_CENTS)} small-estate limit (K.S.A. 59-1507b). The affidavit can't be used.`, ["small_estate_affidavit"], "small_estate"));
  if (probate.some((a) => a.category === "real_estate"))
    out.push(w("warning", "small_estate_real_estate", "The probate estate includes real estate. The small estates affidavit transfers personal property only; real estate needs another proceeding.", ["small_estate_affidavit"], "small_estate"));
  if (!m.deceasedOn) out.push(w("info", "small_estate_living", `${name} is living, so the small estates worksheet is an estimate for planning only.`, ["small_estate_affidavit"]));

  return out;
}

/** Assets that would pass through probate when this client dies (individually owned, no designation). */
export function probateAssets(m: Model) {
  return m.assets.filter((a) => a.ownerId === m.client.id && !a.jointOwnerId && (a.ownership === "individual" || a.ownership === "tenants_in_common" || a.ownership === "other") && !a.designations.length);
}

export function warningsFor(all: Warning[], docType: string) {
  const t = docType === "pour_over_will" ? ["pour_over_will", "will"] : [docType];
  return all.filter((x) => x.docs.includes("*") || x.docs.some((d) => t.includes(d)));
}

/** Witness names entered on the checklist against people who take under the plan (59-604) or are related (58-629, 65-28,103). */
export function witnessProblems(m: Model, docType: string, witnesses: string[]): string[] {
  const norm = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");
  const ws = witnesses.map((x) => x.trim()).filter(Boolean);
  const out: string[] = [];
  const bens = planBeneficiaries(m);
  const related = m.people.filter((p) => ["spouse", "child", "grandchild", "parent", "sibling", "client"].includes(p.role) && p.id !== m.client.id);
  const match = (wName: string, p: PersonM) => norm(wName) === norm(p.name) || (norm(wName) === norm(`${p.first}${p.name.split(" ").slice(-1)[0]}`));
  for (const wn of ws) {
    if (["will", "pour_over_will"].includes(docType)) {
      const b = bens.find((p) => match(wn, p));
      if (b) out.push(`${wn} takes under the will. Under K.S.A. 59-604 that gift is void unless two other disinterested witnesses also sign.`);
    }
    if (["healthcare_poa", "living_will"].includes(docType)) {
      const r = related.find((p) => match(wn, p)) || bens.find((p) => match(wn, p));
      if (r) out.push(`${wn} is related to ${m.client.name} or takes from the estate and can't witness this document (${docType === "living_will" ? "K.S.A. 65-28,103" : "K.S.A. 58-629"}). Use other witnesses or a notary.`);
      if (docType === "healthcare_poa" && m.hcAgents.some((a) => match(wn, a))) out.push(`${wn} is a health care agent and can't witness the power of attorney (K.S.A. 58-629).`);
    }
  }
  if (["will", "pour_over_will"].includes(docType)) {
    const disinterested = ws.filter((wn) => !bens.some((p) => match(wn, p))).length;
    if (ws.length && ws.length > disinterested && disinterested >= 2) return []; // two other disinterested witnesses cure it
  }
  return out;
}
