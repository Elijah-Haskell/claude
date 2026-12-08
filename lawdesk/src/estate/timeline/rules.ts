// The adaptive timeline's rules, as data. Every rule here comes from the verified list in
// research/kansas-admin-deadlines.md (checked against the source on 2026-12-08). Rules the research
// could not verify are in NOTES at the bottom and are only ever shown as "check with counsel" notes,
// never as deadlines, tasks or calendar entries.
//
// THIS IS NOT LEGAL ADVICE. A Kansas probate attorney must review these rules before the firm relies
// on them, and must check every date the timeline produces.
//
// A rule says: when TRIGGER happens (an event recorded on the file, or a date worked out from them),
// something is due MONTHS/DAYS later (kind "deadline"), may not happen before then ("earliest"), or
// should happen as soon as possible ("asap"). `when` decides whether the rule applies to this
// administration: false = no, true = yes, a string = yes, with that caveat shown beside it.

export type Scope = "death" | "incapacity";
export type Category = "court" | "tax" | "fiduciary" | "others" | "planning";
export type Kind = "deadline" | "earliest" | "asap" | "check" | "note";
/** Whose job it is. "pr" means the administration's fiduciary (executor, administrator, trustee, agent...). */
export type Party = "pr" | "petitioner" | "court" | "spouse" | "creditor" | "beneficiary" | "contestant" | "trustee" | "guardian" | "conservator" | "agent" | "irs" | "family" | "custodian" | "interested";

export interface Facts {
  kind: Scope;
  path: string;
  hasWill: boolean | null;
  survivingSpouse: boolean;
  /** Form 706 required: true / false / null = not assessed yet. */
  estateTaxReturn: boolean | null;
  trustExists: boolean;
  financialAgent: boolean;
  /** The decedent had been incapacitated (an incapacity was recorded). */
  wasIncapacitated: boolean;
  /** A guardian or conservator was appointed during the incapacity. */
  hadGuardianOrConservator: boolean;
  /** Guardianship petition filed on/after 2026-01-01 (new act): true / false / null = not filed yet. */
  newGuardianshipAct: boolean | null;
  spouseOrChildren: boolean;
  minorBeneficiaries: boolean;
  /** Form 4768 extension recorded. */
  estateTaxExtension: boolean;
}

export type When = (f: Facts) => boolean | string;

export interface Rule {
  id: string;
  scope: Scope | "both";
  category: Category;
  kind: Kind;
  title: string;
  what: string;
  who: string;
  party: Party;
  citation: string;
  url: string;
  trigger: string;
  months?: number;
  days?: number;
  /** Date maths that isn't a plain offset (see engine.ts). */
  calc?: "april15_next_year" | "dec31_death_year" | "dec31_next_year" | "dec31_10th_anniversary" | "dec31_5th_anniversary" | "fifteenth_4th_month";
  /** IRC 7503 roll-forward to the next business day (IRS due dates only). */
  roll?: "irs";
  /** A filing in a Kansas court: warn when the date falls on a weekend or legal holiday. */
  court?: boolean;
  recurring?: "annual";
  /** One item per triggering event (e.g. each creditor notice) instead of one for the first. */
  perEvent?: boolean;
  /** One item per asset of this sort. */
  perAsset?: "retirement" | "tod_real_estate";
  /** Recording one of these events marks the item done automatically. */
  doneBy?: string[];
  /** Combined with another rule's date into one item (see engine.ts). */
  combine?: "elective_share" | "trust_contest" | "creditor_bar" | "simplified_close";
  when: When;
  verified: true;
  /** Research ids this item covers (when it merges more than one). */
  covers?: string[];
}

// ------------------------------------------------------------------ applicability helpers

const PROBATE = ["simplified", "supervised"];
export const isProbatePath = (p: string) => PROBATE.includes(p);
const ifProbate: When = (f) => (isProbatePath(f.path) ? true : f.path === "undecided" ? "Only if the estate is probated (simplified or supervised administration)." : false);
const always: When = () => true;
/** Every condition must hold; caveats are joined. */
const all =
  (...ws: When[]): When =>
  (f) => {
    const notes: string[] = [];
    for (const w of ws) {
      const r = w(f);
      if (r === false) return false;
      if (typeof r === "string") notes.push(r);
    }
    return notes.length ? notes.join(" ") : true;
  };
const hasWill: When = (f) => (f.hasWill === true ? true : f.hasWill === null ? "If there is a will." : false);
const noProbateYet: When = (f) => (isProbatePath(f.path) ? false : true);
const spouse: When = (f) => f.survivingSpouse;
const trust: When = (f) => f.trustExists;
const estateTax: When = (f) => (f.estateTaxReturn === true ? true : f.estateTaxReturn === null ? "If a Form 706 is required (for 2026 deaths: gross estate plus adjusted taxable gifts over $15,000,000). Mark whether it is required on the Administration tab." : false);
const noEstateTax: When = (f) => f.estateTaxReturn !== true;
const guardianship: When = (f) => {
  if (f.path !== "guardianship_conservatorship") return false;
  if (f.newGuardianshipAct === false) return false; // old act: see NOTES
  return f.newGuardianshipAct === null ? "Assumes the guardianship/conservatorship petition is filed on or after Jan 1, 2026 (new Kansas Uniform Guardianship, Conservatorship and Other Protective Arrangements Act)." : true;
};

const KSA = (chapter: string, file: string) => `https://www.ksrevisor.gov/statutes/chapters/ch${chapter}/${file}.html`;
const U = {
  s59617: KSA("59", "059_006_0017"),
  s59618: KSA("59", "059_006_0018"),
  s59618a: KSA("59", "059_006_0018a"),
  s592239: KSA("59", "059_022_0039"),
  s59709: KSA("59", "059_007_0009"),
  s592209: "https://ksrevisor.gov/statutes/chapters/ch59/059_022_0009.html",
  s591201: KSA("59", "059_012_0001"),
  s592233: KSA("59", "059_022_0033"),
  s596a211: "https://ksrevisor.gov/statutes/chapters/ch59/059_006a_0211.html",
  s593205: "https://ksrevisor.gov/statutes/chapters/ch59/059_032_0005.html",
  s592247: KSA("59", "059_022_0047"),
  s592250: KSA("59", "059_022_0050"),
  s592292: "https://ksrevisor.gov/statutes/chapters/ch59/059_022_0092.html",
  s593502: "https://ksrevisor.gov/statutes/chapters/ch59/059_035_0002.html",
  s58a813: KSA("58a", "058a_008_0013"),
  s58a604: "https://ksrevisor.gov/statutes/chapters/ch58a/058a_006_0004.html",
  s58652: KSA("58", "058_006_0052"),
  s58662: KSA("58", "058_006_0062"),
  g150: KSA("59", "059_030_0150"),
  g151: KSA("59", "059_030_0151"),
  g152: KSA("59", "059_030_0152"),
  g156: KSA("59", "059_030_0156"),
  g157: KSA("59", "059_030_0157"),
  c170: KSA("59", "059_030_0170"),
  c180: KSA("59", "059_030_0180"),
  c181: KSA("59", "059_030_0181"),
  c182: KSA("59", "059_030_0182"),
  sb412: "https://kssos.org/publications/sessionlaws/2026/Chapter-110-SB-412.html",
  irc6075: "https://www.law.cornell.edu/uscode/text/26/6075",
  i706: "https://www.irs.gov/instructions/i706",
  estateFaq: "https://www.irs.gov/businesses/small-businesses-self-employed/frequently-asked-questions-on-estate-taxes",
  irc2032: "https://www.law.cornell.edu/uscode/text/26/2032",
  irc2518: "https://www.law.cornell.edu/uscode/text/26/2518",
  p559: "https://www.irs.gov/publications/p559",
  i1041: "https://www.irs.gov/instructions/i1041",
  rmd5: "https://www.law.cornell.edu/cfr/text/26/1.401(a)(9)-5",
  rmd3: "https://www.law.cornell.edu/cfr/text/26/1.401(a)(9)-3",
  x4974: "https://www.law.cornell.edu/cfr/text/26/54.4974-1",
  ssaReport: "https://usa.gov/social-security-report-a-death",
  ssaLump: "https://www.ssa.gov/personal-record/when-someone-dies/lump-sum-death-payment",
};

// ------------------------------------------------------------------ the rules

export const RULES: Rule[] = [
  // ---------------------------------------------------------------- wills
  {
    id: "ks-will-probate-6mo", scope: "death", category: "court", kind: "deadline", court: true, verified: true,
    title: "Petition to probate the will",
    what: "A Kansas resident's will cannot pass property unless a petition to probate it is filed within six months of death (exceptions in K.S.A. 59-618 and 59-618a).",
    who: "Will proponent or custodian", party: "petitioner", citation: "K.S.A. 59-617", url: U.s59617,
    trigger: "date_of_death", months: 6, doneBy: ["petition_filed"], when: all(hasWill, ifProbate),
  },
  {
    id: "ks-will-file-preserve-6mo", scope: "death", category: "court", kind: "deadline", court: true, verified: true,
    title: "File the will with an affidavit to preserve it (59-618a)",
    what: "If the will won't be probated now, file it (or a copy) with the affidavit under K.S.A. 59-618a within six months of death so it can still be admitted to probate later. Mail a copy to the named heirs, legatees and devisees.",
    who: "Person holding the will", party: "custodian", citation: "K.S.A. 59-618a", url: U.s59618a,
    trigger: "date_of_death", months: 6, doneBy: ["will_filed_59_618a", "petition_filed"], when: all(hasWill, noProbateYet),
  },
  {
    id: "ks-will-withholding-6mo", scope: "death", category: "fiduciary", kind: "deadline", verified: true,
    title: "Don't withhold the will past six months",
    what: "Anyone who knowingly withholds a will for more than six months after death is liable for fees, costs and damages.",
    who: "Custodian of the will", party: "custodian", citation: "K.S.A. 59-618", url: U.s59618,
    trigger: "date_of_death", months: 6, doneBy: ["petition_filed", "will_filed_59_618a"], when: hasWill,
  },
  {
    id: "ks-will-innocent-beneficiary-90d", scope: "death", category: "others", kind: "deadline", court: true, verified: true, perEvent: true,
    title: "Innocent beneficiary's late petition to probate a withheld will",
    what: "A beneficiary who didn't know about a withheld will may petition to probate it within 90 days of learning of it. Good-faith purchasers are protected.",
    who: "Beneficiary", party: "beneficiary", citation: "K.S.A. 59-618", url: U.s59618,
    trigger: "will_knowledge", days: 90, when: always,
  },

  // ---------------------------------------------------------------- opening the estate and notice
  {
    id: "ks-creditor-lien-only-6mo", scope: "death", category: "others", kind: "deadline", verified: true,
    title: "Creditors' six months to open probate",
    what: "If no petition for probate or administration is filed within six months of death, creditors are left with only the liens that existed at death.",
    who: "Creditors and interested persons", party: "creditor", citation: "K.S.A. 59-2239(1)", url: U.s592239,
    trigger: "date_of_death", months: 6, when: always,
  },
  {
    id: "ks-notice-creditors-publish-30d", scope: "death", category: "court", kind: "deadline", court: true, verified: true,
    title: "Publish notice to creditors",
    what: "Publish the notice to creditors once a week for three consecutive weeks, starting within 30 days after the petition is filed (it was 10 days before L. 2024, ch. 35). Usually combined with the hearing notice.",
    who: "Petitioner", party: "petitioner", citation: "K.S.A. 59-709(a)", url: U.s59709,
    trigger: "petition_filed", days: 30, doneBy: ["first_publication"], when: ifProbate,
  },
  {
    id: "ks-hearing-notice-first-pub-30d", scope: "death", category: "court", kind: "deadline", court: true, verified: true,
    title: "First publication of the hearing notice",
    what: "The first publication must be made within 30 days after the order fixing the time and place of the hearing. Publish once a week for three consecutive weeks.",
    who: "Petitioner", party: "petitioner", citation: "K.S.A. 59-2209", url: U.s592209,
    trigger: "order_fixing_hearing", days: 30, doneBy: ["first_publication"], when: ifProbate,
  },
  {
    id: "ks-hearing-notice-mail-7d", scope: "death", category: "fiduciary", kind: "deadline", verified: true,
    title: "Mail the hearing notice to heirs, devisees and legatees",
    what: "Mail a copy of the notice to the heirs, devisees and legatees named in the petition within seven days after the first published notice.",
    who: "Petitioner", party: "petitioner", citation: "K.S.A. 59-2209", url: U.s592209,
    trigger: "first_publication", days: 7, doneBy: ["hearing_notice_mailed"], when: ifProbate,
  },
  {
    id: "ks-hearing-earliest-10d", scope: "death", category: "court", kind: "earliest", verified: true,
    title: "Earliest hearing date",
    what: "The hearing may not be held earlier than 10 days after the last publication.",
    who: "Court", party: "court", citation: "K.S.A. 59-2209", url: U.s592209,
    trigger: "last_publication", days: 10, doneBy: ["hearing_held", "letters_issued"], when: ifProbate,
  },
  {
    id: "ks-hearing-latest-30d", scope: "death", category: "court", kind: "deadline", verified: true,
    title: "Latest hearing date",
    what: "The hearing may not be held later than 30 days after the last publication.",
    who: "Court", party: "court", citation: "K.S.A. 59-2209", url: U.s592209,
    trigger: "last_publication", days: 30, doneBy: ["hearing_held", "letters_issued"], when: ifProbate,
  },

  // ---------------------------------------------------------------- creditors
  {
    id: "ks-creditor-claims-4mo", scope: "death", category: "others", kind: "deadline", verified: true, combine: "creditor_bar",
    title: "Creditors' claims barred (four months after first publication)",
    what: "Demands are barred unless presented within four months of the first published notice to creditors, or, for a creditor given actual notice, 30 days after that notice if later.",
    who: "Creditors", party: "creditor", citation: "K.S.A. 59-2239(1); 59-2236", url: U.s592239,
    trigger: "first_publication", months: 4, when: ifProbate,
  },
  {
    id: "ks-creditor-claims-actual-30d", scope: "death", category: "others", kind: "deadline", verified: true, perEvent: true, combine: "creditor_bar",
    title: "Claims bar for a creditor given actual notice",
    what: "A known or reasonably ascertainable creditor given actual notice has until 30 days after the notice, or four months after first publication if that is later.",
    who: "Known creditor", party: "creditor", citation: "K.S.A. 59-2239(1)", url: U.s592239,
    trigger: "creditor_actual_notice", days: 30, when: ifProbate,
  },
  {
    id: "ks-creditor-actual-notice", scope: "death", category: "fiduciary", kind: "deadline", verified: true,
    title: "Give actual notice to known creditors",
    what: "Give actual notice to every known or reasonably ascertainable creditor before the claims period runs out (four months after first publication). Mailing a copy of the published notice qualifies (K.S.A. 59-2236(b)).",
    who: "Personal representative", party: "pr", citation: "K.S.A. 59-709(b); 59-2236(b)", url: U.s59709,
    trigger: "first_publication", months: 4, when: ifProbate,
  },

  // ---------------------------------------------------------------- the personal representative
  {
    id: "ks-inventory-30d", scope: "death", category: "court", kind: "deadline", court: true, verified: true,
    title: "File the inventory and valuation",
    what: "File a verified inventory and valuation within 30 days after letters are issued, unless the court allows longer (or requires it sooner).",
    who: "Personal representative", party: "pr", citation: "K.S.A. 59-1201", url: U.s591201,
    trigger: "letters_issued", days: 30, doneBy: ["inventory_filed"], when: ifProbate,
  },
  {
    id: "ks-spouse-notice-10d", scope: "death", category: "fiduciary", kind: "deadline", verified: true,
    title: "Mail the elective-share notice to the surviving spouse",
    what: "Within 10 days of qualifying, mail the surviving spouse notice of the right to take an elective share, then file proof by affidavit. May be waived if the spouse is the petitioner or affiant and states awareness of the right.",
    who: "Executor, administrator, petitioner or affiant", party: "pr", citation: "K.S.A. 59-2233(a)", url: U.s592233,
    trigger: "pr_qualified", days: 10, doneBy: ["spousal_notice_59_2233"],
    when: all(spouse, (f) => (isProbatePath(f.path) || f.path === "refusal_of_letters" ? true : f.path === "undecided" ? "Only once an executor or administrator qualifies (or a petition refusing letters is filed)." : false)),
  },
  {
    id: "ks-elective-share-6mo", scope: "death", category: "others", kind: "deadline", court: true, verified: true, combine: "elective_share",
    covers: ["ks-elective-share-6mo", "ks-elective-share-after-notice-6mo"],
    title: "Surviving spouse's elective-share petition",
    what: "The surviving spouse must file the elective-share petition (and mail or deliver it to the personal representative) by the later of six months after death and six months after the 59-2233 notice. Filing more than six months after death leaves nonprobate transfers out of the augmented estate.",
    who: "Surviving spouse", party: "spouse", citation: "K.S.A. 59-6a211(a)", url: U.s596a211,
    trigger: "date_of_death", months: 6, when: spouse,
  },
  {
    id: "ks-elective-share-extension-6mo", scope: "death", category: "others", kind: "deadline", court: true, verified: true,
    title: "Spouse's petition to extend elective-share time",
    what: "A petition to extend the time for the election, with notice to people interested in nonprobate transfers, must be filed within six months of death.",
    who: "Surviving spouse", party: "spouse", citation: "K.S.A. 59-6a211", url: U.s596a211,
    trigger: "date_of_death", months: 6, when: spouse,
  },

  // ---------------------------------------------------------------- closing
  {
    id: "ks-simplified-close-earliest", scope: "death", category: "court", kind: "earliest", verified: true, combine: "simplified_close",
    title: "Earliest closing order (simplified estate)",
    what: "The court may close a simplified estate only after six months from death have passed, the time for filing claims has expired and the appeal time on the order admitting the will has expired.",
    who: "Executor or administrator; court", party: "pr", citation: "K.S.A. 59-3205", url: U.s593205,
    trigger: "date_of_death", months: 6, doneBy: ["estate_closed"], when: (f) => (f.path === "simplified" ? true : f.path === "undecided" ? "If the estate uses simplified administration." : false),
  },
  {
    id: "ks-descent-earliest-6mo", scope: "death", category: "court", kind: "earliest", court: true, verified: true,
    title: "Earliest petition for determination of descent",
    what: "A petition to determine descent may be filed once the decedent has been dead for more than six months, if no will was filed under 59-618a within six months and no probate or administration petition was filed.",
    who: "Any interested person", party: "interested", citation: "K.S.A. 59-2250", url: U.s592250,
    trigger: "date_of_death", months: 6, days: 1, doneBy: ["petition_filed"],
    when: (f) => (f.path === "determination_of_descent" ? true : f.path === "undecided" ? "If descent is determined instead of probating the estate." : false),
  },

  // ---------------------------------------------------------------- beneficiaries
  {
    id: "ks-disclaimer-9mo", scope: "death", category: "others", kind: "deadline", court: true, verified: true,
    title: "Kansas disclaimer: file, record and give notice",
    what: "A beneficiary who wants to disclaim must file and record the disclaimer in district court and deliver notice to the transferor, personal representative or title holder within nine months of the latest of: death, the date the taker or interest is fixed, and the taker's 21st birthday.",
    who: "Any beneficiary who disclaims", party: "beneficiary", citation: "K.S.A. 59-2292", url: U.s592292,
    trigger: "date_of_death", months: 9, when: (f) => (f.minorBeneficiaries ? "A beneficiary under 21 has until nine months after turning 21." : true),
  },
  {
    id: "fed-disclaimer-9mo", scope: "death", category: "tax", kind: "deadline", verified: true,
    title: "Qualified disclaimer (federal tax)",
    what: "For the disclaimer to be qualified for federal tax purposes it must be in writing and received within nine months of the later of the transfer and the disclaimant turning 21, before accepting the interest or any of its benefits. Coordinate with the Kansas filing under 59-2292.",
    who: "Any beneficiary who disclaims", party: "beneficiary", citation: "IRC 2518(b)", url: U.irc2518,
    trigger: "date_of_death", months: 9, when: always,
  },
  {
    id: "ks-tod-deed-record-before-death", scope: "death", category: "fiduciary", kind: "check", verified: true, perAsset: "tod_real_estate",
    title: "Confirm the transfer-on-death deed was recorded before death",
    what: "A TOD deed only works if it was recorded with the register of deeds before the owner died. Title then vests in the grantee beneficiary at death, subject to liens and Medicaid claims (K.S.A. 59-3504).",
    who: "Personal representative / attorney", party: "pr", citation: "K.S.A. 59-3502; 59-3504", url: U.s593502,
    trigger: "date_of_death", when: always,
  },

  // ---------------------------------------------------------------- trusts (death and incapacity)
  {
    id: "ks-trust-accept-notice-60d", scope: "both", category: "fiduciary", kind: "deadline", verified: true,
    title: "Notify beneficiaries that the trustee accepted",
    what: "Within 60 days after accepting the trusteeship (including a successor trustee on the settlor's death or incapacity), tell the qualified beneficiaries the trustee's name, address and phone number. Since L. 2026, ch. 98 the trust instrument may vary this duty.",
    who: "Trustee", party: "trustee", citation: "K.S.A. 58a-813(b)(2)", url: U.s58a813,
    trigger: "trusteeship_accepted", days: 60, when: trust,
  },
  {
    id: "ks-trust-irrevocable-notice-60d", scope: "death", category: "fiduciary", kind: "deadline", verified: true,
    title: "Notify beneficiaries that the trust is now irrevocable",
    what: "Within 60 days after learning the trust became irrevocable (for example on the settlor's death), tell the qualified beneficiaries the trust exists, who the settlor was, their right to a copy of the trust terms and their right to reports.",
    who: "Trustee", party: "trustee", citation: "K.S.A. 58a-813(b)(3)", url: U.s58a813,
    trigger: "trustee_knows_irrevocable", days: 60, when: trust,
  },
  {
    id: "ks-trust-annual-report", scope: "both", category: "fiduciary", kind: "deadline", verified: true, recurring: "annual",
    title: "Annual trust report",
    what: "Send a trust report for the most recent fiscal year at least once a year, and a final report when the trust ends.",
    who: "Trustee", party: "trustee", citation: "K.S.A. 58a-813(c)", url: U.s58a813,
    trigger: "trusteeship_accepted", months: 12, when: trust,
  },
  {
    id: "ks-trust-contest-1yr", scope: "death", category: "others", kind: "deadline", verified: true, combine: "trust_contest",
    covers: ["ks-trust-contest-1yr", "ks-trust-contest-after-notice-4mo"],
    title: "Deadline to contest the revocable trust",
    what: "A contest of a trust that was revocable at the settlor's death must be brought by the earlier of one year after death and four months after the trustee sent the person a copy of the trust and the 58a-604 notice.",
    who: "Potential contestant", party: "contestant", citation: "K.S.A. 58a-604(a)", url: U.s58a604,
    trigger: "date_of_death", months: 12, when: trust,
  },
  {
    id: "ks-trust-contest-suit-60d", scope: "death", category: "others", kind: "deadline", verified: true, perEvent: true,
    title: "Contestant must sue, or the trustee may distribute",
    what: "A potential contestant who notified the trustee of a possible contest must sue within 60 days after sending that notice, or the trustee may distribute.",
    who: "Potential contestant", party: "contestant", citation: "K.S.A. 58a-604(b)", url: U.s58a604,
    trigger: "contestant_notice_sent", days: 60, when: trust,
  },

  // ---------------------------------------------------------------- powers of attorney
  {
    id: "ks-poa-springing-effective", scope: "incapacity", category: "fiduciary", kind: "earliest", verified: true,
    title: "Springing power of attorney takes effect",
    what: "A springing power of attorney is effective only when the event or condition it names occurs. Third parties may rely on the attorney in fact's affidavit that it occurred. The statute does not define \"disabled\": read the document's own test.",
    who: "Attorney in fact", party: "agent", citation: "K.S.A. 58-652(e)", url: U.s58652,
    trigger: "springing_event", when: (f) => (f.financialAgent ? "If the financial power of attorney is springing (effective on incapacity)." : false),
  },
  {
    id: "ks-poa-breach-claim-2yr", scope: "both", category: "others", kind: "deadline", verified: true, perEvent: true,
    title: "Claims against the attorney in fact after a full account",
    what: "A claim against the attorney in fact is barred two years after the principal (or guardian or conservator) receives an account or statement with full disclosure. Fraud, misrepresentation and concealment are excepted.",
    who: "Principal, guardian or conservator", party: "interested", citation: "K.S.A. 58-662(i)", url: U.s58662,
    trigger: "poa_account_received", months: 24, when: always,
  },
  {
    id: "ks-poa-breach-claim-death-1yr", scope: "death", category: "others", kind: "deadline", verified: true,
    title: "Claims against the attorney in fact (disabled principal)",
    what: "If the principal was disabled with no guardian or conservator when the agent's account was presented, a claim is not barred until one year after the principal's death.",
    who: "Personal representative or successors", party: "pr", citation: "K.S.A. 58-662(i)", url: U.s58662,
    trigger: "date_of_death", months: 12,
    when: (f) => (f.financialAgent && f.wasIncapacitated && !f.hadGuardianOrConservator ? "If the agent presented an account while the principal was disabled." : false),
  },

  // ---------------------------------------------------------------- guardianship and conservatorship (new act, 2026+)
  {
    id: "ks-guardian-emergency-notice-48h", scope: "incapacity", category: "court", kind: "deadline", verified: true,
    title: "Notice of ex parte emergency appointment (48 hours)",
    what: "Notice of an ex parte emergency appointment must be given within 48 hours.",
    who: "Court", party: "court", citation: "K.S.A. 59-30,152(d)", url: U.g152,
    trigger: "emergency_guardian_appointed", days: 2, when: guardianship,
  },
  {
    id: "ks-guardian-emergency-hearing-5d", scope: "incapacity", category: "court", kind: "deadline", verified: true,
    title: "Hearing on ex parte emergency appointment",
    what: "The hearing on an ex parte emergency appointment must be held no later than five days after the appointment.",
    who: "Court", party: "court", citation: "K.S.A. 59-30,152(d)", url: U.g152,
    trigger: "emergency_guardian_appointed", days: 5, when: guardianship,
  },
  {
    id: "ks-guardian-emergency-30d", scope: "incapacity", category: "court", kind: "deadline", verified: true,
    title: "Emergency guardianship ends",
    what: "An emergency guardianship may not last more than 30 days; the court may extend it up to three times, 30 days each, for good cause.",
    who: "Court", party: "court", citation: "K.S.A. 59-30,152(b)", url: U.g152,
    trigger: "emergency_guardian_appointed", days: 30, doneBy: ["guardian_appointed"], when: guardianship,
  },
  {
    id: "ks-guardian-order-copy-14d", scope: "incapacity", category: "fiduciary", kind: "deadline", verified: true,
    title: "Give a copy of the appointment order",
    what: "Give the adult and the other persons who received notice a copy of the order of appointment no later than 14 days after appointment.",
    who: "Guardian", party: "guardian", citation: "K.S.A. 59-30,151", url: U.g151,
    trigger: "guardian_appointed", days: 14, when: guardianship,
  },
  {
    id: "ks-guardian-rights-statement-30d", scope: "incapacity", category: "court", kind: "deadline", verified: true,
    title: "Statement of rights to the adult",
    what: "Within 30 days after appointment the adult must receive a plain-language statement of rights (at least 16-point type).",
    who: "Court or its designee", party: "court", citation: "K.S.A. 59-30,151", url: U.g151,
    trigger: "guardian_appointed", days: 30, when: guardianship,
  },
  {
    id: "ks-guardian-plan-60d", scope: "incapacity", category: "court", kind: "deadline", court: true, verified: true,
    title: "File the guardian's plan",
    what: "File the guardian's plan no later than 60 days after appointment, and a new one on a significant change.",
    who: "Guardian", party: "guardian", citation: "K.S.A. 59-30,156", url: U.g156,
    trigger: "guardian_appointed", days: 60, doneBy: ["guardian_plan_filed"], when: guardianship,
  },
  {
    id: "ks-guardian-review-hearing-90d", scope: "incapacity", category: "court", kind: "deadline", verified: true,
    title: "Guardianship review hearing",
    what: "The order of appointment sets a review hearing 90 days after it is entered.",
    who: "Court", party: "court", citation: "K.S.A. 59-30,150(d)", url: U.g150,
    trigger: "guardian_appointed", days: 90, when: guardianship,
  },
  {
    id: "ks-guardian-plan-objection-21d", scope: "incapacity", category: "others", kind: "deadline", court: true, verified: true, perEvent: true,
    title: "Objections to the guardian's plan",
    what: "Interested persons may file written objections no later than 21 days after the plan is filed.",
    who: "Interested persons", party: "interested", citation: "K.S.A. 59-30,156", url: U.g156,
    trigger: "guardian_plan_filed", days: 21, when: guardianship,
  },
  {
    id: "ks-guardian-annual-report", scope: "incapacity", category: "court", kind: "deadline", court: true, verified: true, recurring: "annual",
    title: "Guardian's annual report",
    what: "Report at least annually; give notice or a copy within 14 days after filing. Special reports are due on a change of address or placement, or the adult's death.",
    who: "Guardian", party: "guardian", citation: "K.S.A. 59-30,157", url: U.g157,
    trigger: "guardian_appointed", months: 12, when: guardianship,
  },
  {
    id: "ks-conservator-plan-60d", scope: "incapacity", category: "court", kind: "deadline", court: true, verified: true,
    title: "File the conservator's plan",
    what: "File the conservator's plan no later than 60 days after appointment, with notice at the time of filing.",
    who: "Conservator", party: "conservator", citation: "K.S.A. 59-30,180", url: U.c180,
    trigger: "conservator_appointed", days: 60, doneBy: ["conservator_plan_filed"], when: guardianship,
  },
  {
    id: "ks-conservator-inventory-60d", scope: "incapacity", category: "court", kind: "deadline", court: true, verified: true,
    title: "File the conservator's inventory",
    what: "File a detailed inventory no later than 60 days after appointment.",
    who: "Conservator", party: "conservator", citation: "K.S.A. 59-30,181", url: U.c181,
    trigger: "conservator_appointed", days: 60, doneBy: ["inventory_filed"], when: guardianship,
  },
  {
    id: "ks-conservator-review-hearing-90d", scope: "incapacity", category: "court", kind: "deadline", verified: true,
    title: "Conservatorship review hearing",
    what: "The order sets a review hearing 90 days after appointment; the initial conservator's plan is reviewed there.",
    who: "Court", party: "court", citation: "K.S.A. 59-30,170", url: U.c170,
    trigger: "conservator_appointed", days: 90, when: guardianship,
  },
  {
    id: "ks-conservator-plan-objection-21d", scope: "incapacity", category: "others", kind: "deadline", court: true, verified: true, perEvent: true,
    title: "Objections to the conservator's plan",
    what: "Interested persons may object no later than 21 days after the conservator's plan is filed.",
    who: "Interested persons", party: "interested", citation: "K.S.A. 59-30,180", url: U.c180,
    trigger: "conservator_plan_filed", days: 21, when: guardianship,
  },
  {
    id: "ks-conservator-inventory-notice-14d", scope: "incapacity", category: "fiduciary", kind: "deadline", verified: true, perEvent: true,
    title: "Give notice of the conservator's inventory",
    what: "Give notice of the inventory filing no later than 14 days after filing it.",
    who: "Conservator", party: "conservator", citation: "K.S.A. 59-30,181", url: U.c181,
    trigger: "inventory_filed", days: 14, when: guardianship,
  },
  {
    id: "ks-conservator-annual-report", scope: "incapacity", category: "court", kind: "deadline", court: true, verified: true, recurring: "annual",
    title: "Conservator's annual report and accounting",
    what: "File a report and accounting each year unless the court directs otherwise (also on resignation, removal or termination). Notice of the filing is due within 14 days after filing.",
    who: "Conservator", party: "conservator", citation: "K.S.A. 59-30,182", url: U.c182,
    trigger: "conservator_appointed", months: 12, when: guardianship,
  },
  {
    id: "ks-conservator-asset-order-notice-15d", scope: "incapacity", category: "fiduciary", kind: "deadline", verified: true, perEvent: true,
    title: "Tell asset holders about the court order",
    what: "Notify the entities and persons named in a court order about the conservatee's assets no later than 15 calendar days after the order issues (added by L. 2026, ch. 110).",
    who: "Conservator", party: "conservator", citation: "K.S.A. 59-30,176(m) (L. 2026, ch. 110)", url: U.sb412,
    trigger: "court_order_on_assets", days: 15, when: guardianship,
  },

  // ---------------------------------------------------------------- federal estate tax
  {
    id: "fed-706-9mo", scope: "death", category: "tax", kind: "deadline", roll: "irs", verified: true,
    title: "Form 706 due and estate tax payable",
    what: "File Form 706 and pay the tax within nine months after death. Required for 2026 deaths when the gross estate plus adjusted taxable gifts is over $15,000,000. An extension to file does not extend the time to pay.",
    who: "Executor", party: "pr", citation: "IRC 6075(a); IRC 6151(a)", url: U.irc6075,
    trigger: "date_of_death", months: 9, doneBy: ["form_706_filed"], when: estateTax,
  },
  {
    id: "fed-706-ext-6mo", scope: "death", category: "tax", kind: "deadline", roll: "irs", verified: true,
    title: "Extended Form 706 due date (Form 4768)",
    what: "Form 4768, filed by the nine-month due date, gives an automatic six-month extension to file (not to pay).",
    who: "Executor", party: "pr", citation: "Instructions for Form 706; IRC 6151(a)", url: U.i706,
    trigger: "date_of_death", months: 15, doneBy: ["form_706_filed"], when: estateTax,
  },
  {
    id: "fed-portability-5yr", scope: "death", category: "tax", kind: "deadline", verified: true,
    title: "Late portability election (Rev. Proc. 2022-32)",
    what: "An estate not otherwise required to file may still elect portability of the unused exclusion for the surviving spouse by filing Form 706 on or before the fifth anniversary of death, headed \"FILED PURSUANT TO REV. PROC. 2022-32\".",
    who: "Executor", party: "pr", citation: "Rev. Proc. 2022-32; IRC 2010(c)(5)(A)", url: U.estateFaq,
    trigger: "date_of_death", months: 60, doneBy: ["form_706_filed"], when: all(noEstateTax, spouse),
  },
  {
    id: "fed-alt-valuation-6mo", scope: "death", category: "tax", kind: "earliest", verified: true,
    title: "Alternate valuation date",
    what: "If elected, assets are valued six months after death (or when sold or distributed, if earlier). The election must reduce both the gross estate and the tax, and is irrevocable.",
    who: "Executor", party: "pr", citation: "IRC 2032", url: U.irc2032,
    trigger: "date_of_death", months: 6, when: estateTax,
  },
  {
    id: "fed-alt-valuation-election-limit", scope: "death", category: "tax", kind: "deadline", verified: true,
    title: "Last day to elect alternate valuation",
    what: "Alternate valuation can't be elected on a Form 706 filed more than one year after its due date, including extensions: 21 months after death, or 27 months if the Form 4768 extension was obtained.",
    who: "Executor", party: "pr", citation: "IRC 2032(d)", url: U.irc2032,
    trigger: "date_of_death", months: 21, when: estateTax,
  },

  // ---------------------------------------------------------------- income tax
  {
    id: "fed-final-1040", scope: "death", category: "tax", kind: "deadline", roll: "irs", calc: "april15_next_year", verified: true,
    title: "Decedent's final Form 1040",
    what: "The decedent's final individual return is generally due April 15 of the year after death (calendar-year taxpayer). A surviving spouse may file jointly for the year of death.",
    who: "Personal representative or surviving spouse", party: "pr", citation: "IRS Pub. 559; IRC 6012(b)(1)", url: U.p559,
    trigger: "date_of_death", doneBy: ["final_1040_filed"], when: always,
  },
  {
    id: "fed-1041", scope: "death", category: "tax", kind: "deadline", roll: "irs", calc: "fifteenth_4th_month", verified: true,
    title: "Estate's first Form 1041",
    what: "The estate's income tax return is due the 15th day of the 4th month after its tax year ends, if the estate has gross income of $600 or more. Form 7004 gives 5.5 months more.",
    who: "Fiduciary", party: "pr", citation: "IRC 6012(a)(3); Instructions for Form 1041", url: U.i1041,
    trigger: "estate_tax_year_end", doneBy: ["form_1041_filed"],
    when: all(ifProbate, () => "If the estate's gross income is $600 or more. Assumes the tax year shown; choosing a fiscal year has not been verified."),
  },
  {
    id: "fed-645-election", scope: "death", category: "tax", kind: "deadline", roll: "irs", calc: "fifteenth_4th_month", verified: true,
    title: "Section 645 election (Form 8855)",
    what: "To treat the revocable trust as part of the estate for income tax, file Form 8855 by the due date (including extensions) of the estate's first Form 1041. The election is irrevocable.",
    who: "Executor and trustee", party: "pr", citation: "IRC 645; Instructions for Form 1041", url: U.i1041,
    trigger: "estate_tax_year_end", doneBy: ["form_8855_filed"], when: all(trust, () => "Shown without extensions; with Form 7004 the due date is 5.5 months later."),
  },
  {
    id: "fed-645-period-end", scope: "death", category: "tax", kind: "deadline", verified: true,
    title: "Section 645 election period ends",
    what: "The election period ends the day before the date two years after death if no Form 706 is required (or earlier if everything is distributed). If a 706 is required, it runs to the later of that and six months after the final estate tax determination.",
    who: "Fiduciary", party: "pr", citation: "IRC 645; Instructions for Form 1041", url: U.i1041,
    trigger: "date_of_death", months: 24, days: -1, when: all(trust, (f) => (f.estateTaxReturn === true ? "A Form 706 is required, so the period may run longer: six months after the final estate tax determination, if later." : true)),
  },
  {
    id: "fed-ein", scope: "death", category: "tax", kind: "asap", verified: true,
    title: "Get the estate's EIN",
    what: "Get an employer identification number for the estate as soon as possible; it's needed for the estate's returns and accounts. Online is immediate; by mail about four weeks.",
    who: "Personal representative", party: "pr", citation: "IRS Pub. 559", url: U.p559,
    trigger: "letters_issued", doneBy: ["ein_obtained"], when: ifProbate,
  },
  {
    id: "fed-form-56", scope: "death", category: "tax", kind: "asap", verified: true,
    title: "File Form 56 (notice of fiduciary relationship)",
    what: "File Form 56 as soon as all the needed information, including the EIN, is available.",
    who: "Fiduciary", party: "pr", citation: "IRS Pub. 559", url: U.p559,
    trigger: "letters_issued", doneBy: ["form_56_filed"], when: ifProbate,
  },
  {
    id: "fed-prompt-assessment-18mo", scope: "death", category: "tax", kind: "deadline", verified: true, perEvent: true,
    title: "IRS assessment period ends (after Form 4810)",
    what: "After a Form 4810 request for prompt assessment, the IRS has 18 months from receiving it to assess (instead of three years).",
    who: "IRS (the PR made the request)", party: "irs", citation: "IRC 6501(d); IRS Pub. 559", url: U.p559,
    trigger: "prompt_assessment_request", months: 18, when: always,
  },
  {
    id: "fed-discharge-9mo", scope: "death", category: "tax", kind: "deadline", verified: true, perEvent: true,
    title: "IRS answer to the Form 5495 discharge request",
    what: "If the IRS doesn't tell the executor the amount due within nine months of a Form 5495 request, the executor is discharged from personal liability.",
    who: "IRS (the executor made the request)", party: "irs", citation: "IRC 2204 / 6905; IRS Pub. 559", url: U.p559,
    trigger: "discharge_request", months: 9, when: always,
  },

  // ---------------------------------------------------------------- retirement accounts (one item per account)
  {
    id: "fed-rmd-year-of-death", scope: "death", category: "tax", kind: "deadline", calc: "dec31_death_year", verified: true, perAsset: "retirement",
    title: "Year-of-death required distribution",
    what: "If the owner had reached the required beginning date and hadn't taken this year's required minimum distribution, the rest must be paid to the beneficiary by December 31 of the year of death.",
    who: "Beneficiary / account custodian", party: "beneficiary", citation: "26 CFR 1.401(a)(9)-5(c)(1)", url: U.rmd5,
    trigger: "date_of_death", when: () => "Only if the owner had reached the required beginning date and hadn't taken the full year's distribution.",
  },
  {
    id: "fed-rmd-year-of-death-waiver", scope: "death", category: "tax", kind: "deadline", calc: "dec31_next_year", verified: true, perAsset: "retirement",
    title: "Last day for automatic waiver on a missed year-of-death distribution",
    what: "The excise tax on a missed year-of-death distribution is waived automatically if it is taken by the later of the beneficiary's tax filing deadline (with extensions) for that year and December 31 of the following year. For a calendar-year individual that is December 31 of the year after death.",
    who: "Beneficiary", party: "beneficiary", citation: "26 CFR 54.4974-1(g)(3)(iii)", url: U.x4974,
    trigger: "date_of_death", when: () => "Only if a year-of-death distribution was missed. Assumes a calendar-year individual beneficiary.",
  },
  {
    id: "fed-ira-10yr", scope: "death", category: "tax", kind: "deadline", calc: "dec31_10th_anniversary", verified: true, perAsset: "retirement",
    title: "Inherited account fully paid out (10-year rule)",
    what: "A designated beneficiary who isn't an eligible designated beneficiary must empty the account by December 31 of the year containing the 10th anniversary of death. If the owner died on or after the required beginning date, annual distributions are also due in years 1 to 9.",
    who: "Designated beneficiary", party: "beneficiary", citation: "IRC 401(a)(9)(H); 26 CFR 1.401(a)(9)-3(c)(3)", url: U.rmd3,
    trigger: "date_of_death", when: () => "For a named individual beneficiary who is not an eligible designated beneficiary (spouse, minor child, disabled or chronically ill, or not more than 10 years younger).",
  },
  {
    id: "fed-ira-5yr", scope: "death", category: "tax", kind: "deadline", calc: "dec31_5th_anniversary", verified: true, perAsset: "retirement",
    title: "Inherited account paid out (5-year rule)",
    what: "If the beneficiary isn't an individual (for example, the estate) and the owner died before the required beginning date, the account must be paid out by December 31 of the year containing the 5th anniversary of death.",
    who: "Beneficiary (e.g. the estate)", party: "beneficiary", citation: "26 CFR 1.401(a)(9)-3(c)(2)", url: U.rmd3,
    trigger: "date_of_death", when: () => "Only if no individual beneficiary is named and the owner died before the required beginning date.",
  },
  {
    id: "fed-ira-edb-start", scope: "death", category: "tax", kind: "deadline", calc: "dec31_next_year", verified: true, perAsset: "retirement",
    title: "Eligible beneficiary's life-expectancy payments begin",
    what: "An eligible designated beneficiary taking life-expectancy payments must start by December 31 of the year after death. A surviving spouse may wait until the year the owner would have reached the applicable age.",
    who: "Eligible designated beneficiary", party: "beneficiary", citation: "26 CFR 1.401(a)(9)-3(c)(4), (d)", url: U.rmd3,
    trigger: "date_of_death", when: () => "For an eligible designated beneficiary (for example the surviving spouse or a minor child).",
  },

  // ---------------------------------------------------------------- Social Security
  {
    id: "ssa-report-death", scope: "death", category: "fiduciary", kind: "asap", verified: true,
    title: "Report the death to Social Security",
    what: "Report the death by phone or in person (funeral homes usually do this). Social Security can't pay benefits for the month of death; a payment received the following month must be returned.",
    who: "Family or personal representative", party: "family", citation: "SSA; USA.gov", url: U.ssaReport,
    trigger: "date_of_death", doneBy: ["ssa_notified"], when: always,
  },
  {
    id: "ssa-lump-sum-2yr", scope: "death", category: "others", kind: "deadline", verified: true,
    title: "Apply for the $255 Social Security death payment",
    what: "An eligible surviving spouse or child must apply for the one-time $255 lump-sum death payment within two years of the death.",
    who: "Surviving spouse or eligible child", party: "family", citation: "Social Security Act 202(i); SSA", url: U.ssaLump,
    trigger: "date_of_death", months: 24, when: (f) => (f.spouseOrChildren ? "If a spouse or child is eligible." : false),
  },
];

/** The derived "claims period ends" milestone: the later of every claims bar. */
export const CLAIMS_PERIOD: Omit<Rule, "trigger"> & { trigger: string } = {
  id: "ks-claims-period-ends", scope: "death", category: "court", kind: "earliest", verified: true,
  title: "Creditors' claims period ends",
  what: "The later of four months after first publication and 30 days after each actual notice to a known creditor. After this, unpresented demands are barred and the estate can move toward closing.",
  who: "Personal representative", party: "pr", citation: "K.S.A. 59-2239(1)", url: U.s592239,
  trigger: "claims_period_expired", when: ifProbate, covers: [],
};

/**
 * Rules the research could NOT verify. Shown only as "check with counsel" notes: never a deadline,
 * a task or a calendar entry. `date` (optional) gives a practical date the note can point at.
 */
export interface Note {
  id: string;
  scope: Scope;
  title: string;
  text: string;
  citation: string;
  url?: string;
  when: When;
}

export const NOTES: Note[] = [
  {
    id: "note-supervised-close", scope: "death", title: "Earliest final settlement (supervised estate)",
    text: "K.S.A. 59-2247 and 59-2249 set no earliest date for final settlement. In practice the petition follows the end of the claims period; the date shown is that practical floor, not a statutory one. The final settlement petition must say whether the decedent or a predeceased spouse received medical assistance (Medicaid).",
    citation: "K.S.A. 59-2239; 59-2247; 59-2249", url: U.s592247, when: (f) => f.path === "supervised",
  },
  {
    id: "note-supervised-accountings", scope: "death", title: "Supervised estate accountings and appeal periods",
    text: "Annual accountings, any outer time limit for closing a supervised estate, and appeal periods (59-2401a) were not verified.",
    citation: "K.S.A. 59-2401a", when: (f) => f.path === "supervised" || f.path === "simplified",
  },
  {
    id: "note-creditor-one-year", scope: "death", title: "No one-year creditor bar in the statute",
    text: "The current text of 59-2239 has no one-year period; a due-process cutoff may come from case law (e.g. Tulsa Professional v. Pope). Not verified.",
    citation: "K.S.A. 59-2239", url: U.s592239, when: (f) => isProbatePath(f.path),
  },
  {
    id: "note-tod-affidavit", scope: "death", title: "Affidavit of death for a TOD deed",
    text: "No statute found requiring a post-death affidavit for a TOD deed or setting a deadline for one; recording an affidavit of death with the death certificate is county practice.",
    citation: "K.S.A. 59-3501 to 59-3507", when: () => true,
  },
  {
    id: "note-tod-securities", scope: "death", title: "TOD securities and vehicle titles",
    text: "Transfer-on-death securities (K.S.A. 17-49a01 et seq.) and TOD vehicle titles were not researched.",
    citation: "K.S.A. 17-49a01 et seq.", when: () => true,
  },
  {
    id: "note-ks-taxes", scope: "death", title: "Kansas estate and inheritance tax",
    text: "Kansas has no estate tax for deaths after Dec. 31, 2009 (KDOR Notice 10-07). Kansas is generally understood to have no inheritance tax, but no primary source confirming it was checked.",
    citation: "KDOR Notice 10-07", url: "https://www.ksrevenue.gov/taxnotices/notice10-07.pdf", when: () => true,
  },
  {
    id: "note-1041-fiscal-year", scope: "death", title: "Choosing the estate's tax year",
    text: "An estate may be able to choose a fiscal year for Form 1041; the rules for that choice were not verified. The timeline assumes the tax year end recorded on the administration (calendar year if none).",
    citation: "Instructions for Form 1041", url: U.i1041, when: (f) => isProbatePath(f.path) || f.path === "undecided",
  },
  {
    id: "note-appeal-will-order", scope: "death", title: "Appeal time on the order admitting the will",
    text: "Simplified estates can't close until the appeal time on the order admitting the will has run (K.S.A. 59-3205). The appeal period itself (59-2401a) was not verified, so it is not in the closing date.",
    citation: "K.S.A. 59-3205; 59-2401a", url: U.s593205, when: (f) => f.path === "simplified" && f.hasWill !== false,
  },
  {
    id: "note-court-days", scope: "death", title: "Court deadlines on weekends and holidays",
    text: "Probate deadlines here are not moved off weekends and holidays. Whether K.S.A. 60-206 time computation applies to them was not verified; plan for the earlier date.",
    citation: "K.S.A. 60-206", url: "https://ksrevisor.gov/statutes/chapters/ch60/060_002_0006.html", when: (f) => isProbatePath(f.path),
  },
  {
    id: "note-old-guardianship-act", scope: "incapacity", title: "Guardianship begun before 2026",
    text: "This proceeding began before Jan. 1, 2026, so the old Act for Obtaining a Guardian or Conservator (K.S.A. 59-3050 et seq., repealed by L. 2025, ch. 40) governs it. Its deadlines are not loaded.",
    citation: "L. 2025, ch. 40 (HB 2359)", url: "https://www.kslegislature.gov/li/b2025_26/measures/documents/summary_hb_2359_2025",
    when: (f) => f.path === "guardianship_conservatorship" && f.newGuardianshipAct === false,
  },
  {
    id: "note-poa-disability", scope: "incapacity", title: "Court determination of disability",
    text: "The principal, the attorney in fact, an adult family member or any interested person may petition the district court to decide whether the principal is disabled. The statute sets no time limit.",
    citation: "K.S.A. 58-662(d)", url: U.s58662, when: (f) => f.financialAgent,
  },
];

/** Every research id the timeline encodes as a rule (merged items count each id they cover). */
export function encodedResearchIds(): string[] {
  const ids = new Set<string>();
  for (const r of RULES) for (const id of r.covers ?? [r.id]) ids.add(id);
  return [...ids].sort();
}
