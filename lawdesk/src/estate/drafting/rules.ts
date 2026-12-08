// Kansas rules the drafting area relies on: citations (with how each was checked), execution
// requirements per document, and the elective-share percentage table.
//
// "checked" says how the rule was confirmed when this file was written (2026-12-08):
//   read     the section was read at the URL during this work (only short quotes were available)
//   research from the firm's research notes (kansas-drafting-rules.md, 06-kansas-drafting-law.md),
//            which cite the primary source; not re-read here
// Not legal advice: the attorney confirms every rule before relying on it.

export interface Cite {
  cite: string;
  url: string;
  checked: "read" | "research";
  note?: string;
}

const R = "https://ksrevisor.gov/statutes/chapters";
export const CITES = {
  will_execution: { cite: "K.S.A. 59-606", url: `${R}/ch59/059_006_0006.html`, checked: "read", note: "Signed at the end; two or more competent witnesses; self-proving affidavit form." },
  interested_witness: { cite: "K.S.A. 59-604", url: `${R}/ch59/059_006_0004.html`, checked: "research", note: "A gift to a subscribing witness is void unless two other disinterested witnesses signed." },
  tpp_memo: { cite: "K.S.A. 59-623", url: `${R}/ch59/059_006_0023.html`, checked: "research" },
  revocation: { cite: "K.S.A. 59-610, 59-611", url: `${R}/ch59/059_006_0011.html`, checked: "research" },
  guardian_nomination: { cite: "K.S.A. 59-3054", url: "https://www.kslegislature.gov/li_2024/b2023_24/statute/059_000_0000_chapter/059_030_0000_article/059_030_0054_section/059_030_0054_k/", checked: "read", note: "A surviving natural guardian may nominate a guardian, a conservator, or both, by last will or by an inter vivos trust instrument." },
  bond: { cite: "K.S.A. 59-1101", url: `${R}/ch59/059_011_0001.html`, checked: "read", note: "Bond in the amount the court directs, except as otherwise provided in the act. The section that lets a will excuse bond was not located in this work." },
  simplified: { cite: "K.S.A. 59-3202", url: `${R}/ch59/059_032_0002.html`, checked: "read", note: "At the hearing the court decides between simplified and supervised administration; the wishes of heirs and devisees are one factor." },
  rufadaa: { cite: "K.S.A. 58-4801 et seq.; 58-4804", url: "https://kslegislature.gov/li/s/statute/058_000_0000_chapter/058_048_0000_article/058_048_0004_section/058_048_0004_k.pdf", checked: "read", note: "A custodian's online tool overrides a contrary direction in a will, trust or power of attorney; otherwise the user may allow or prohibit disclosure in a will, trust, power of attorney or other record." },
  trust_revocable: { cite: "K.S.A. 58a-602", url: `${R}/ch58a/058a_006_0002.html`, checked: "research" },
  trust_cert: { cite: "K.S.A. 58a-1013", url: `${R}/ch58a/058a_010_0013.html`, checked: "research" },
  fin_poa: { cite: "K.S.A. 58-652", url: `${R}/ch58/058_006_0052.html`, checked: "read", note: "Denominated a durable power of attorney; durability provision; signed, dated and acknowledged under RULONA; (f) substantial compliance with the Judicial Council form is sufficient." },
  kjc_poa: { cite: "Kansas Judicial Council General Durable Power of Attorney (Rev. KSJC 9/2023)", url: "https://kjc.ks.gov/home/showpublisheddocument/2062/638624775565630000", checked: "read", note: "Structure and headings read; the form text was not available verbatim." },
  hc_poa_form: { cite: "K.S.A. 58-632", url: `${R}/ch58/058_006_0032.html`, checked: "read", note: "Statutory form, 'in substantially the following form'." },
  hc_poa_execution: { cite: "K.S.A. 58-629", url: `${R}/ch58/058_006_0029.html`, checked: "research", note: "Two adult witnesses (not the agent, not related by blood, marriage or adoption, not entitled to the estate, not directly financially responsible for health care) or a notary." },
  living_will: { cite: "K.S.A. 65-28,103", url: `${R}/ch65/065_028_0103.html`, checked: "read", note: "Two witnesses at least 18 (not the person signing for the declarant, not related by blood or marriage, not entitled to the estate, not directly financially responsible for medical care) or a notary." },
  tod_deed: { cite: "K.S.A. 59-3501 et seq.; 59-3502", url: `${R}/ch59/059_035_0002.html`, checked: "read", note: "Executed, acknowledged and recorded with the register of deeds of the county where the real estate is located, before the owner's death." },
  tod_vesting: { cite: "K.S.A. 59-3504", url: `${R}/ch59/059_035_0004.html`, checked: "research" },
  tod_revocation: { cite: "K.S.A. 59-3503", url: "https://kslegislature.gov/li/s/statute/059_000_0000_chapter/059_035_0000_article/059_035_0003_section/059_035_0003_k.pdf", checked: "research", note: "A recorded TOD deed may not be revoked by a will." },
  acknowledgment: { cite: "K.S.A. 58-2211; K.A.R. 7-43-17 (RULONA short forms, K.S.A. 53-5a01 et seq.)", url: "https://www.law.cornell.edu/regulations/kansas/K-A-R-7-43-17", checked: "read" },
  recording_fees: { cite: "K.S.A. 28-115", url: `${R}/ch28/028_001_0015.html`, checked: "research" },
  svq: { cite: "K.S.A. 79-1437c, 79-1437e", url: `${R}/ch79/079_014_0037e.html`, checked: "research" },
  grantee_address: { cite: "K.S.A. 58-2221", url: `${R}/ch58/058_022_0021.html`, checked: "research" },
  johnson_margins: { cite: "Johnson County Register of Deeds filing requirements", url: "https://www.jocogov.org/department/treasury-taxation-and-vehicles/register-deeds/document-filing-requirements", checked: "research", note: "Page one: 3-inch top margin, 1 inch on the other sides; later pages 1 inch." },
  small_estate: { cite: "K.S.A. 59-1507b", url: `${R}/ch59/059_015_0007b.html`, checked: "read", note: "Probate assets not over $75,000; personal property; successor; substantial compliance with the Judicial Council form (L. 2024, ch. 35)." },
  kjc_small_estate: { cite: "Kansas Judicial Council Small Estates Affidavit (Rev. 02/2024)", url: "https://kjc.ks.gov/home/showpublisheddocument/2400/638624814827330000", checked: "read", note: "Six numbered statements; certified death certificate; sworn before a notarial officer." },
  elective_share: { cite: "K.S.A. 59-6a201 et seq.; 59-6a202", url: `${R}/ch59/059_006a_0202.html`, checked: "research" },
  spousal_consent: { cite: "K.S.A. 59-6a213", url: `${R}/ch59/059_006a_0213.html`, checked: "read", note: "Waiver by written contract, agreement, consent to any instrument, or waiver signed by the surviving spouse; fair and reasonable disclosure." },
  homestead: { cite: "K.S.A. 59-401; Kan. Const. art. 15, § 9", url: `${R}/ch59/059_004_0001.html`, checked: "read", note: "160 acres outside a city or 1 acre inside; wholly exempt from distribution." },
  ueta_wills: { cite: "K.S.A. 16-1603(b)(1)", url: `${R}/ch16/016_016_0003.html`, checked: "research", note: "Kansas UETA does not apply to the law on wills, codicils or testamentary trusts." },
  tod_vehicle: { cite: "K.S.A. 8-135(c)(10)", url: `${R}/ch08/008_001_0035.html`, checked: "research" },
  pod_bank: { cite: "K.S.A. 9-1215", url: `${R}/ch09/009_012_0015.html`, checked: "research" },
  deeds: { cite: "K.S.A. 58-2203, 58-2204", url: `${R}/ch58/058_022_0003.html`, checked: "research" },
} satisfies Record<string, Cite>;
export type CiteKey = keyof typeof CITES;

/**
 * The elective-share percentage of the augmented estate by length of marriage
 * (K.S.A. 59-6a202, from the research notes): under 1 year, the supplemental amount only;
 * 3% per year to 30% at 10 years; 34% at 11 years, then 4% more a year, 50% from 15 years.
 */
export function electiveSharePct(years: number): number {
  if (years < 1) return 0;
  if (years < 11) return 3 * Math.floor(years);
  if (years < 15) return 34 + 4 * (Math.floor(years) - 11);
  return 50;
}

export function yearsBetween(from: string, to: string): number {
  const [fy, fm, fd] = from.split("-").map(Number);
  const [ty, tm, td] = to.split("-").map(Number);
  return ty - fy - (tm < fm || (tm === fm && td < fd) ? 1 : 0);
}

export const SMALL_ESTATE_LIMIT_CENTS = 75_000_00;

// ------------------------------------------------------------------ execution

export interface ChecklistItem {
  key: string;
  label: string;
  required: boolean;
}
export interface Execution {
  summary: string;
  signer: string;
  witnesses: number; // how many witnesses the law asks for (0 = none)
  witnessRule: string;
  notary: "required" | "or_witnesses" | "recommended" | "no";
  wetInk: boolean;
  record: boolean;
  /** Lawdesk e-signature is never offered for these documents; why. */
  eSignBlocked: string;
  cites: CiteKey[];
  items: ChecklistItem[];
}

const NO_ESIGN_WITNESS = "Not offered: this document needs witnesses or a notary, and Lawdesk's e-signature does not provide either (see docs/esign.md).";
const NO_ESIGN_WILL = "Not offered: Kansas UETA does not apply to wills (K.S.A. 16-1603(b)(1)). Sign in wet ink with the witnesses present.";

export const EXECUTION: Record<string, Execution> = {
  will: {
    summary: "The testator signs at the end of the will in the presence of two witnesses, who sign in the testator's presence. Then all three sign the self-proving affidavit before a notary.",
    signer: "Testator",
    witnesses: 2,
    witnessRule: "Two or more competent adult witnesses who see the testator sign (or hear the testator acknowledge the signature) and sign in the testator's presence (K.S.A. 59-606). Use witnesses who take nothing under the will: a gift to a subscribing witness is void unless two other disinterested witnesses also signed (K.S.A. 59-604).",
    notary: "recommended",
    wetInk: true,
    record: false,
    eSignBlocked: NO_ESIGN_WILL,
    cites: ["will_execution", "interested_witness", "ueta_wills"],
    items: [
      { key: "id_checked", label: "Testator's identity confirmed and capacity observed", required: true },
      { key: "testator_signed", label: "Testator signed at the end of the will (wet ink)", required: true },
      { key: "witness_1", label: "Witness 1 signed in the testator's presence", required: true },
      { key: "witness_2", label: "Witness 2 signed in the testator's presence", required: true },
      { key: "witnesses_disinterested", label: "Neither witness is a beneficiary under the will", required: true },
      { key: "self_proved", label: "Self-proving affidavit signed and notarized", required: false },
      { key: "original_stored", label: "Original placed in the firm vault (or given to the client); location recorded", required: false },
    ],
  },
  revocable_trust: {
    summary: "The settlor signs the trust agreement; the initial trustee signs to accept. A notary acknowledgment is good practice so the trust can hold real estate and a certification of trust can be relied on.",
    signer: "Settlor (and trustee)",
    witnesses: 0,
    witnessRule: "No witnesses are required for a trust instrument. Notarize the signatures (practice point).",
    notary: "recommended",
    wetInk: false,
    record: false,
    eSignBlocked: "Not offered: the firm's practice is a notarized original so the trust can hold real estate; Lawdesk's e-signature does not notarize.",
    cites: ["trust_revocable", "trust_cert"],
    items: [
      { key: "settlor_signed", label: "Settlor signed", required: true },
      { key: "trustee_signed", label: "Initial trustee signed the acceptance", required: true },
      { key: "notarized", label: "Signatures acknowledged before a notary", required: false },
      { key: "certification", label: "Certification of trust prepared (K.S.A. 58a-1013)", required: false },
      { key: "funding_letter", label: "Funding letter given to the client", required: false },
    ],
  },
  financial_poa: {
    summary: "The principal signs and dates the power of attorney and acknowledges it before a notary. Spousal consent is signed only if the homestead power is granted. The agent's acceptance is optional.",
    signer: "Principal",
    witnesses: 0,
    witnessRule: "No witnesses. It must be acknowledged before a notary (K.S.A. 58-652(a)(3)).",
    notary: "required",
    wetInk: false,
    record: false,
    eSignBlocked: NO_ESIGN_WITNESS,
    cites: ["fin_poa", "kjc_poa", "acknowledgment"],
    items: [
      { key: "principal_signed", label: "Principal signed and dated", required: true },
      { key: "notarized", label: "Acknowledged before a notary", required: true },
      { key: "include_exclude", label: "Principal initialed Include or Exclude for each optional power", required: true },
      { key: "spouse_consent", label: "Spouse signed the consent (only if the homestead power is included)", required: false },
      { key: "agent_acceptance", label: "Agent signed the acceptance (optional)", required: false },
    ],
  },
  healthcare_poa: {
    summary: "The principal signs and dates the form, then either two qualified witnesses sign or a notary takes the acknowledgment.",
    signer: "Principal",
    witnesses: 2,
    witnessRule: "Two witnesses aged 18 or older who are not the agent, not related to the principal by blood, marriage or adoption, not entitled to any part of the estate, and not directly financially responsible for the principal's health care; or a notary instead (K.S.A. 58-629).",
    notary: "or_witnesses",
    wetInk: false,
    record: false,
    eSignBlocked: NO_ESIGN_WITNESS,
    cites: ["hc_poa_form", "hc_poa_execution"],
    items: [
      { key: "principal_signed", label: "Principal signed and dated", required: true },
      { key: "witnesses_or_notary", label: "Two qualified witnesses signed, or a notary took the acknowledgment", required: true },
      { key: "copies", label: "Copies given to the agent and the principal's physician", required: false },
    ],
  },
  living_will: {
    summary: "The declarant signs and dates the declaration, then either two qualified witnesses sign or a notary takes the acknowledgment.",
    signer: "Declarant",
    witnesses: 2,
    witnessRule: "Two witnesses at least 18 who are not the person who signed for the declarant, not related by blood or marriage, not entitled to any part of the estate, and not directly financially responsible for the declarant's medical care; or a notary instead (K.S.A. 65-28,103).",
    notary: "or_witnesses",
    wetInk: false,
    record: false,
    eSignBlocked: NO_ESIGN_WITNESS,
    cites: ["living_will"],
    items: [
      { key: "declarant_signed", label: "Declarant signed and dated", required: true },
      { key: "witnesses_or_notary", label: "Two qualified witnesses signed, or a notary took the acknowledgment", required: true },
      { key: "copies", label: "Copy given to the declarant's physician", required: false },
    ],
  },
  tod_deed: {
    summary: "The owner signs before a notary. The deed must be recorded with the register of deeds of the county where the land is, before the owner dies, or it does nothing.",
    signer: "Owner(s) of record",
    witnesses: 0,
    witnessRule: "No witnesses. Acknowledged before a notary (K.S.A. 59-3502, 58-2211).",
    notary: "required",
    wetInk: true,
    record: true,
    eSignBlocked: "Not offered: the deed must be acknowledged and recorded; Lawdesk's e-signature does not notarize.",
    cites: ["tod_deed", "acknowledgment", "recording_fees", "svq"],
    items: [
      { key: "owner_signed", label: "Owner signed (typed name under the signature)", required: true },
      { key: "notarized", label: "Acknowledged before a notary (seal on the certificate)", required: true },
      { key: "svq", label: "Sales Validation Questionnaire exemption stated, or questionnaire attached", required: true },
      { key: "recorded", label: "Recorded with the register of deeds (before the owner's death)", required: true },
    ],
  },
  small_estate_affidavit: {
    summary: "The successor signs the Judicial Council affidavit under oath before a notary, attaches a certified death certificate, and gives it to whoever holds the property.",
    signer: "Successor (affiant)",
    witnesses: 0,
    witnessRule: "Sworn before a notarial officer (Judicial Council form jurat).",
    notary: "required",
    wetInk: false,
    record: false,
    eSignBlocked: NO_ESIGN_WITNESS,
    cites: ["small_estate", "kjc_small_estate"],
    items: [
      { key: "kjc_form", label: "Facts transferred to the Judicial Council form (Rev. 02/2024)", required: true },
      { key: "sworn", label: "Affiant signed under oath before a notary", required: true },
      { key: "death_certificate", label: "Certified copy of the death certificate attached", required: true },
      { key: "delivered", label: "Delivered to each holder of property", required: false },
    ],
  },
  digital_assets_authorization: {
    summary: "The client signs. No witnesses are required for a record under K.S.A. 58-4804(b); a notary acknowledgment helps custodians accept it.",
    signer: "Client",
    witnesses: 0,
    witnessRule: "None required. Notary recommended.",
    notary: "recommended",
    wetInk: false,
    record: false,
    eSignBlocked: "Not offered: kept with the will and powers of attorney, which are signed on paper at the same meeting.",
    cites: ["rufadaa"],
    items: [
      { key: "client_signed", label: "Client signed and dated", required: true },
      { key: "notarized", label: "Acknowledged before a notary (recommended)", required: false },
      { key: "online_tools", label: "Client reminded that online tools (Google, Apple, Facebook) override this", required: false },
    ],
  },
  funding_letter: {
    summary: "A letter from the attorney to the client. No client signature.",
    signer: "Attorney",
    witnesses: 0,
    witnessRule: "None.",
    notary: "no",
    wetInk: false,
    record: false,
    eSignBlocked: "Not needed: no client signature.",
    cites: [],
    items: [
      { key: "sent", label: "Letter given to the client", required: true },
      { key: "followup", label: "Follow-up set to confirm each asset was retitled", required: false },
    ],
  },
  execution_instructions: {
    summary: "Internal instructions for the signing meeting.",
    signer: "None",
    witnesses: 0,
    witnessRule: "None.",
    notary: "no",
    wetInk: false,
    record: false,
    eSignBlocked: "Not needed: internal document.",
    cites: [],
    items: [{ key: "reviewed", label: "Reviewed with the signing team", required: true }],
  },
};
EXECUTION.pour_over_will = { ...EXECUTION.will };
