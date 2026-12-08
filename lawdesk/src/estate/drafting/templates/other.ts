// Small estates affidavit worksheet (59-1507b), digital assets authorization (RUFADAA),
// trust funding letter, and the execution instructions for the signing meeting.

import { andList, type Block, longDate, money } from "../engine.ts";
import { probateAssets } from "../validators.ts";
import { EXECUTION, SMALL_ESTATE_LIMIT_CENTS } from "../rules.ts";
import { acknowledgment, placeholder, src, type Template } from "./common.ts";
import { fundable } from "./trust.ts";

const LABEL: Record<string, string> = {
  will: "Last will and testament",
  pour_over_will: "Pour-over will",
  revocable_trust: "Revocable trust agreement",
  financial_poa: "General durable power of attorney",
  healthcare_poa: "Durable power of attorney for health care decisions",
  living_will: "Living will declaration",
  tod_deed: "Transfer-on-death deed",
  small_estate_affidavit: "Small estates affidavit",
  digital_assets_authorization: "Digital assets authorization",
  funding_letter: "Trust funding letter",
  execution_instructions: "Execution instructions",
};
export const docLabel = (t: string) => LABEL[t] ?? t;

export const smallEstate: Template = {
  type: "small_estate_affidavit",
  version: "KS-SEA worksheet (KJC 02/2024) 2026.12-1",
  title: (m) => `Small estates affidavit worksheet: ${m.client.name}`,
  sources: [src("small_estate", "rule", "$75,000 probate-asset limit; personal property; successor."), src("kjc_small_estate", "structure", "Six numbered statements, death certificate, jurat."), src("kjc_small_estate", "placeholder", "Use the Judicial Council form itself.")],
  blocks: (m) => {
    const probate = probateAssets(m).filter((a) => a.category !== "real_estate");
    const re = probateAssets(m).filter((a) => a.category === "real_estate");
    const val = (a: any) => a.dodValueCents ?? a.valueCents ?? 0;
    const totalAll = probateAssets(m).reduce((s, a) => s + val(a), 0);
    const heirs = [...new Map([...m.residuary, ...m.contingent, ...m.specific, ...m.cash].filter((g) => g.to).map((g) => [g.to!.id, g.to!])).values()];
    const ex = m.executors[0];
    const b: Block[] = [
      { t: "title", text: "SMALL ESTATES AFFIDAVIT WORKSHEET", sub: "Facts for the Judicial Council form under K.S.A. 59-1507b" },
      placeholder("kjc_small_estate", "this worksheet is not the affidavit. Transfer these facts to the Judicial Council Small Estates Affidavit (Rev. 02/2024), which the statute requires be followed in substance"),
      { t: "h", text: "1. Death and size of the probate estate" },
      { t: "p", text: (s) => `Decedent: ${m.client.name}. Date of death: ${m.deceasedOn ? longDate(m.deceasedOn) : s.$v(null, "date of death")}. County of residence: ${m.clientCounty ? `${m.clientCounty} County, Kansas` : s.$v(null, "county")}.` },
      { t: "p", text: () => `Probate assets (owned by the decedent alone with no beneficiary designation): about ${money(totalAll)}. Limit: ${money(SMALL_ESTATE_LIMIT_CENTS)}. ${totalAll <= SMALL_ESTATE_LIMIT_CENTS ? "Within the limit." : "OVER THE LIMIT: the affidavit can't be used."}` },
      { t: "h", text: "2. No probate petition" },
      { t: "p", text: "Confirm with the clerk that no petition for appointment of an executor or administrator is pending or has been granted." },
      { t: "h", text: "3. Debts, claims and taxes" },
    ];
    if (!m.debts.length) b.push({ t: "p", text: "No debts are recorded in the client file." });
    m.debts.forEach((d: any) => b.push({ t: "p", indent: 1, text: () => `${d.creditor}: ${d.balanceCents != null ? money(d.balanceCents) : "balance unknown"}${d.joint ? " (joint)" : ""}` }));
    b.push({ t: "h", text: "4. Heirs and devisees (name, age, relationship, address)" });
    heirs.forEach((p) => b.push({ t: "p", indent: 1, text: () => `${p.name}; ${p.age != null ? `age ${p.age}` : "age [__]"}; ${p.relationship || p.role}; ${p.address || "[address]"}` }));
    b.push({ t: "h", text: "5. Personal property and values" });
    if (!probate.length) b.push({ t: "p", text: "No probate personal property is recorded." });
    probate.forEach((a) => b.push({ t: "p", indent: 1, text: () => `${a.description}${a.institution ? `, ${a.institution}` : ""}${a.last4 ? ` (ending ${a.last4})` : ""}: ${money(val(a))}${a.category === "vehicle" ? " (vehicle: VIN and odometer needed for a title transfer)" : ""}` }));
    if (re.length) b.push({ t: "note", text: () => `Real estate in the probate estate (${andList(re.map((a) => a.description))}) can't pass by this affidavit.` });
    b.push({ t: "h", text: "6. Affiant" });
    b.push({ t: "p", text: (s) => `Successor signing the affidavit: ${ex ? `${ex.name} (nominated executor)` : s.$v(null, "successor")}. Attach a certified copy of the death certificate. The affidavit is sworn before a notarial officer.` });
    return b;
  },
};

export const digitalAuth: Template = {
  type: "digital_assets_authorization",
  version: "KS-RUFADAA auth 2026.12-1",
  title: (m) => `Digital assets authorization of ${m.client.name}`,
  sources: [src("rufadaa", "rule", "A user may allow or prohibit disclosure to a fiduciary in a will, trust, power of attorney or other record (58-4804(b)); an online tool overrides it (58-4804(a))."), src("acknowledgment", "verbatim")],
  blocks: (m) => {
    const c = m.client;
    const fids = [...new Map([...m.executors, ...m.trustees, ...m.finAgents, ...m.digitalFiduciaries].map((p) => [p.id, p])).values()];
    const label: Record<string, string> = { close: "close the account", memorialize: "memorialize the account", transfer: "transfer to the named recipient", archive_then_close: "download a copy, then close", keep_active: "keep active", fiduciary_decides: "my fiduciary decides" };
    const b: Block[] = [
      { t: "title", text: "AUTHORIZATION FOR DISCLOSURE OF DIGITAL ASSETS" },
      { t: "p", text: () => `I, ${c.name}, make this record under the Kansas Revised Uniform Fiduciary Access to Digital Assets Act, K.S.A. 58-4801 et seq., to direct the disclosure of my digital assets to my fiduciaries.` },
      { t: "p", lead: "1. Fiduciaries.", text: (s) => `This authorization applies to each person serving as my executor, trustee, or attorney in fact under a power of attorney, including ${fids.length ? andList(fids.map((p) => p.name)) : s.$v(null, "fiduciary")}.` },
      { t: "p", lead: "2. Catalogue.", text: "Each custodian may disclose to my fiduciary a catalogue of my electronic communications and my other digital assets." },
      { t: "p", lead: "3. Content.", text: () => (m.contentConsent ? "I consent to the disclosure to my fiduciary of the content of my electronic communications for the accounts marked \"content\" below." : "I do not consent to the disclosure of the content of my electronic communications, except as a later record signed by me allows.") },
      { t: "p", lead: "4. Accounts and instructions.", text: () => (m.digital.length ? "" : "No accounts are listed; this authorization applies to all of my digital assets.") },
    ];
    m.digital.forEach((d: any, i: number) =>
      b.push({ t: "p", indent: 1, lead: `(${i + 1})`, text: () => `${d.service}${d.username ? ` (${d.username})` : ""}: ${label[d.instruction] ?? d.instruction}${d.recipient ? `, to ${d.recipient.name}` : ""}; ${d.allowContentDisclosure ? "content may be disclosed" : "catalogue only"}.` }),
    );
    b.push({ t: "p", lead: "5. Online tools.", text: "Where I have used a custodian's online tool to direct disclosure, that direction controls for that account." });
    b.push({ t: "note", text: "K.S.A. 58-4804(a): an online tool that the user can change at any time overrides a contrary direction in a will, trust, power of attorney or other record. Passwords are not written into this document; they stay in the encrypted client file." });
    b.push({ t: "p", text: "Signed on ________________.", keep: true });
    b.push({ t: "sig", label: "Signature", name: () => c.name });
    b.push(...acknowledgment(c.name));
    return b;
  },
};

const RETITLE: Record<string, string> = {
  bank: "Ask the bank to change the account title to the trust (or to name the trustee as payable-on-death beneficiary). Bring the certification of trust.",
  investment: "Ask the broker for its trust account form; the account is re-registered in the trustee's name. Bring the certification of trust.",
  business: "Assign the interest to the trust in writing. Check the operating agreement or bylaws for consent or transfer restrictions first.",
  vehicle: "Usually left out of the trust. A Kansas title can be held in transfer-on-death form (K.S.A. 8-135(c)(10)); ask the county treasurer's tag office.",
  personal_property: "Passes by the assignment of tangible personal property we will prepare; nothing to retitle.",
  crypto: "Transfer to a trust-titled account or record the trustee's access in a written assignment; keep recovery details in the firm's encrypted file, not in the trust.",
  receivable: "Assign the note or receivable to the trustee in writing.",
  intellectual_property: "Assign to the trustee in writing and record the assignment where the right is registered.",
  other: "We will discuss how to transfer this asset.",
};

export const fundingLetter: Template = {
  type: "funding_letter",
  version: "KS-FUND letter 2026.12-1",
  title: (m) => `Trust funding letter for ${m.client.name}`,
  sources: [src("deeds", "rule", "Real estate goes to the trust by recorded deed."), src("svq", "rule"), src("tod_vehicle", "rule"), src("pod_bank", "rule")],
  blocks: (m) => {
    const c = m.client;
    const title = `${c.name}, Trustee of the ${m.trustName} dated ________________`;
    const b: Block[] = [
      { t: "p", text: () => longDate(m.today) },
      { t: "p", text: () => `${c.name}\n${c.address || "[address]"}` },
      { t: "p", text: () => `Re: Funding the ${m.trustName}` },
      { t: "p", text: () => `Dear ${c.first}:` },
      { t: "p", text: () => `Your trust controls only the property titled in its name. Property left in your own name when you die may have to go through probate, even with a trust. This letter lists each asset in your file and what to do with it. The title to use is: "${title}".` },
    ];
    const groups: [string, any[]][] = [
      ["Move into the trust", fundable(m)],
      ["Joint ownership: passes to the surviving owner", m.myAssets.filter((a: any) => a.ownership === "joint_survivorship")],
      ["Beneficiary designations, POD and TOD: review, do not retitle", m.myAssets.filter((a: any) => a.ownership === "pod_tod" || a.ownership === "beneficiary_designation" || a.designations.length || (a.category === "retirement" && a.ownership !== "joint_survivorship"))],
      ["Already in the trust", m.myAssets.filter((a: any) => a.ownership === "trust")],
    ];
    const seen = new Set<number>();
    for (const [head, list] of groups) {
      const xs = list.filter((a) => !seen.has(a.id));
      if (!xs.length) continue;
      b.push({ t: "h", text: head });
      xs.forEach((a) => {
        seen.add(a.id);
        let how: string;
        if (head.startsWith("Move")) {
          if (a.category === "real_estate")
            how = a.state && a.state !== "KS" ? `This property is outside Kansas. We will arrange a deed to the trust under ${a.state} law, which avoids a separate probate there.` : `We will prepare a deed from you to the trust and record it with the ${a.kansasCounty ?? a.county ?? "[county]"} County register of deeds, stating the Sales Validation Questionnaire exemption for a transfer to a trust.${a.isHomestead ? " This is your homestead; your spouse must sign the deed." : ""}`;
          else how = RETITLE[a.category] ?? RETITLE.other;
        } else if (head.startsWith("Joint")) {
          const other = m.personById(a.ownerId === c.id ? a.jointOwnerId : a.ownerId);
          how = `Held with ${other?.name ?? "the other owner"} with right of survivorship. It passes to the survivor outside the trust. We will discuss whether to leave it as is.`;
        } else if (head.startsWith("Beneficiary")) {
          const names = a.designations.map((d: any) => m.personById(d.personId)?.name ?? d.name).filter(Boolean);
          how =
            a.category === "retirement"
              ? `Do not retitle a retirement account; that would be treated as a withdrawal. The beneficiary designation controls${names.length ? ` (now: ${andList(names)})` : " and none is on file: please get a copy from the institution"}. Naming the trust as beneficiary has income-tax consequences we will review with you.`
              : `The named beneficiary takes it at your death outside the trust${names.length ? ` (now: ${andList(names)})` : a.titleNotes ? ` (${a.titleNotes})` : ": please get a copy of the designation"}. Confirm it matches your plan.`;
        } else how = "No action needed.";
        b.push({ t: "p", lead: `${a.description}${a.institution ? `, ${a.institution}` : ""}${a.last4 ? ` (ending ${a.last4})` : ""}.`, text: () => how });
      });
    }
    b.push({ t: "p", text: "Please send us a copy of each change once it is made, so we can confirm the trust is fully funded. Call me with any questions." });
    b.push({ t: "p", text: "Sincerely," });
    b.push({ t: "sig", label: "Attorney", name: () => m.household.ownerName || "" });
    return b;
  },
};

export const executionInstructions: Template = {
  type: "execution_instructions",
  version: "KS-EXEC 2026.12-1",
  title: (m) => `Execution instructions for ${m.client.name}`,
  sources: [src("will_execution", "rule"), src("interested_witness", "rule"), src("ueta_wills", "rule"), src("fin_poa", "rule"), src("hc_poa_execution", "rule"), src("living_will", "rule"), src("tod_deed", "rule")],
  blocks: (m) => {
    const types = m.draftTypes.length ? [...new Set(m.draftTypes)] : ["will", "financial_poa", "healthcare_poa", "living_will"];
    const b: Block[] = [
      { t: "title", text: "EXECUTION INSTRUCTIONS", sub: () => `Signing meeting for ${m.client.name}` },
      { t: "p", text: "Before the meeting: confirm the attorney has approved every document; print each on plain white paper, one side only; have two adult witnesses who take nothing under any document and are not related to the client; have a notary present with a seal." },
      { t: "p", text: "Wills are signed in wet ink with the witnesses in the room. Kansas UETA does not apply to wills (K.S.A. 16-1603(b)(1)). No document in this package is sent for electronic signature." },
    ];
    for (const t of types.filter((x) => EXECUTION[x] && x !== "execution_instructions")) {
      const e = EXECUTION[t];
      b.push({ t: "h", text: docLabel(t) });
      b.push({ t: "p", lead: "How:", text: e.summary });
      b.push({ t: "p", lead: "Signs:", text: e.signer });
      b.push({ t: "p", lead: "Witnesses:", text: e.witnessRule });
      b.push({ t: "p", lead: "Notary:", text: { required: "Required.", or_witnesses: "Either two qualified witnesses or a notary.", recommended: "Recommended.", no: "Not needed." }[e.notary] });
      if (e.record) b.push({ t: "p", lead: "Recording:", text: "Record with the register of deeds of the county where the land is, before the owner's death." });
      for (const it of e.items) b.push({ t: "p", indent: 1, text: `[  ] ${it.label}${it.required ? "" : " (if applicable)"}` });
    }
    return b;
  },
};
