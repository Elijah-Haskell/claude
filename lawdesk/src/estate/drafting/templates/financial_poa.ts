// General durable power of attorney, laid out like the Kansas Judicial Council form
// (Rev. KSJC 9/2023), which K.S.A. 58-652(f) says is sufficient when substantially followed.
// Verbatim text used here (read during this work, in short quotations):
//   - durability sample (A) and springing sample (B) from K.S.A. 58-652;
//   - "This durable power of attorney shall become effective immediately." (KJC paragraph 3);
//   - the KJC section headings;
//   - the RULONA acknowledgment short form (K.A.R. 7-43-17).
// The rest of the Judicial Council form text could not be fetched verbatim and is a placeholder.

import { andList, type Block } from "../engine.ts";
import { acknowledgment, NOTARY_NOTE, placeholder, src, type Template } from "./common.ts";

/** Short labels for KJC paragraph (6), as summarised when the form was read (letters to be checked against the printed form). */
export const KJC_OPTIONAL_POWERS: [string, string][] = [
  ["a", "Trust agreements: execute, amend or revoke"],
  ["b", "Fund trusts not created by the principal"],
  ["c", "Make or revoke gifts, in trust or otherwise"],
  ["d", "Disclaim a gift or devise"],
  ["e", "Create or change survivorship interests"],
  ["f", "Designate or change beneficiaries"],
  ["g", "Consent to an autopsy"],
  ["h", "Anatomical gifts"],
  ["i", "Nominate a guardian or conservator"],
  ["j", "Consent to alienation of the homestead (requires Consent of Spouse)"],
  ["k", "Designate substitute attorneys in fact"],
  ["l", "Delegate powers"],
  ["m", "Content of electronic communications (K.S.A. 58-4809)"],
  ["n", "Pay funeral and burial expenses"],
];

export const financialPoa: Template = {
  type: "financial_poa",
  version: "KS-DPOA (KJC 9/2023 layout) 2026.12-1",
  title: (m) => `General durable power of attorney of ${m.client.name}`,
  sources: [
    src("fin_poa", "verbatim", "Durability provision: K.S.A. 58-652 sample (A), or (B) for a springing power, joined from two verified quotations; confirm punctuation."),
    src("kjc_poa", "structure", "Headings and paragraph order; paragraph (3) sentence quoted. Paragraphs (1), (4)-(8), consent of spouse and acceptance are placeholders."),
    src("kjc_poa", "placeholder", "Insert the Judicial Council form text."),
    src("acknowledgment", "verbatim"),
    src("homestead", "rule", "Consent of spouse when the homestead power is granted."),
  ],
  blocks: (m) => {
    const c = m.client;
    const springing = m.options.poaEffective === "springing";
    const agents = m.finAgents;
    const homestead = m.married && m.myAssets.some((a) => a.isHomestead);
    const b: Block[] = [
      { t: "title", text: "GENERAL DURABLE POWER OF ATTORNEY" },
      { t: "p", lead: "(1)", text: "" },
      placeholder(
        "kjc_poa",
        `paragraph (1): ${c.name}${c.address ? ` of ${c.address}` : ""} appoints ${agents[0]?.name ?? "[attorney in fact]"}${agents[0]?.address ? ` of ${agents[0].address}` : ""} as attorney in fact${agents.length > 1 ? `, and ${andList(agents.slice(1).map((a) => a.name))} as alternate` : ""}`,
      ),
      {
        t: "p",
        lead: "(2)",
        text: springing
          ? "This is a durable power of attorney and the authority of my attorney in fact, when effective, shall not terminate or be void or voidable if I am or become disabled or in the event of later uncertainty as to whether I am dead or alive."
          : "This is a durable power of attorney and the authority of my attorney in fact shall not terminate if I become disabled or in the event of later uncertainty as to whether I am dead or alive.",
      },
      { t: "note", text: `Durability wording from K.S.A. 58-652 sample (${springing ? "B" : "A"}), read in two quoted fragments joined here; compare with the statute and the KJC form before approval.` },
    ];
    if (springing) {
      b.push({ t: "p", lead: "(3)", text: "" });
      b.push(placeholder("kjc_poa", "the drafting comment's alternative for a power that becomes effective on the principal's disability, with the method of determining disability"));
      b.push({ t: "note", text: "Springing power: third parties often ask for proof that it has become effective. Confirm the client wants this instead of an immediate power." });
    } else {
      b.push({ t: "p", lead: "(3)", text: "This durable power of attorney shall become effective immediately." });
    }
    b.push({ t: "h", text: "GENERAL GRANT OF AUTHORITY" });
    b.push({ t: "p", lead: "(4)-(5)", text: "" });
    b.push(placeholder("kjc_poa", "paragraphs (4) and (5): the general grant of authority and the listed acts (a) through (n)"));
    b.push({ t: "h", text: "OPTIONAL ADDITIONAL POWERS" });
    b.push({ t: "p", lead: "(6)", text: "" });
    b.push(placeholder("kjc_poa", "paragraph (6) introductory text and the full wording of each optional power; the short labels below are summaries for the review only"));
    for (const [letter, label] of KJC_OPTIONAL_POWERS) b.push({ t: "initial", text: `(${letter}) ${label}` });
    const suggest: string[] = [];
    if (m.contentConsent) suggest.push("(m) content of electronic communications: the client allowed content disclosure for at least one account");
    if (homestead) suggest.push("(j) homestead: include only with the spouse's consent below");
    if (m.realEstate.length || m.myAssets.some((a) => a.designations.length)) suggest.push("(a), (b) and (f) if the plan uses a revocable trust or beneficiary designations");
    if (suggest.length) b.push({ t: "note", text: () => `For discussion with the client (the client initials, not the firm): ${suggest.join("; ")}. Unmarked powers are excluded.` });
    b.push({ t: "h", text: "POWERS PROHIBITED" });
    b.push({ t: "p", lead: "(7)", text: "" });
    b.push(placeholder("kjc_poa", "paragraph (7), powers prohibited (the attorney in fact may not change the principal's will, living will, DNR or health care power of attorney)"));
    b.push({ t: "h", text: "ACCOUNTING" });
    b.push({ t: "p", lead: "(8)", text: "" });
    b.push(placeholder("kjc_poa", "paragraph (8), the optional accounting directives"));
    b.push({ t: "initial", text: "Accounting after my death" });
    b.push({ t: "initial", text: "Accounting after my disability" });
    b.push({ t: "initial", text: "Accounting waived" });
    b.push({ t: "p", text: "Signed on ________________.", keep: true });
    b.push({ t: "sig", label: "Principal", name: () => c.name });
    b.push(...acknowledgment(c.name));
    b.push(NOTARY_NOTE);
    if (homestead && m.spouse) {
      b.push({ t: "break" });
      b.push({ t: "h", text: "CONSENT OF SPOUSE" });
      b.push(placeholder("kjc_poa", `the Consent of Spouse (required only if optional power (j), homestead, is granted; Kan. Const. art. 15, § 9), signed by ${m.spouse.name}`));
      b.push({ t: "sig", label: "Spouse", name: () => m.spouse!.name });
      b.push(...acknowledgment(m.spouse.name));
    }
    b.push({ t: "break" });
    b.push({ t: "h", text: "ACCEPTANCE OF AUTHORITY AND AGREEMENT TO ACT (Optional)" });
    b.push(placeholder("kjc_poa", "the attorney in fact's acceptance of authority and agreement to act"));
    b.push({ t: "sig", label: "Attorney in fact", name: () => agents[0]?.name ?? "" });
    b.push(...acknowledgment(agents[0]?.name ?? ""));
    return b;
  },
};
