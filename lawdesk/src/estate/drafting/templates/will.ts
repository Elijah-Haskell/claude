// Last Will and Testament (Kansas), and the pour-over variant that leaves the residue to the
// client's revocable trust. Drafting language is the firm's own; no statute text is reproduced
// except where marked. Execution: K.S.A. 59-606 (signed at the end, two witnesses, self-proving
// affidavit), 59-604 (interested witnesses).

import { andList, type Block, moneyWords, numberWords } from "../engine.ts";
import type { GiftM, PersonM } from "../model.ts";
import { type DraftModel, placeholder, src, type Template, witnessBlock } from "./common.ts";

const VERSION = "KS-WILL 2026.12-1";

const survive = (p: PersonM) => (p.isOrg ? `if ${p.name} is in existence at my death` : `if ${p.name} survives me`);
const toWho = (p: PersonM) => (p.isOrg ? `${p.name}, or its successor organization` : p.name);
const pctText = (n: number | null) => (n == null ? "[__]%" : Number.isInteger(n) ? `${numberWords(n)} percent (${n}%)` : `${n}%`);

function lapse(g: GiftM, otherwise: string, noun = "this gift"): string {
  if (!g.to || g.to.isOrg) return otherwise;
  return g.perStirpes ? `If ${g.to.name} does not survive me, ${noun} passes to the descendants of ${g.to.name} who survive me, per stirpes, or if there are none, ${otherwise}` : `If ${g.to.name} does not survive me, ${otherwise}`;
}

/** Residue and contingent residue, shared by the will and the trust. */
export function residueBlocks(m: DraftModel, lead: string, holder: "will" | "trust"): Block[] {
  const out: Block[] = [];
  const thing = holder === "will" ? "my residuary estate" : "the remaining trust property";
  out.push({ t: "p", text: () => `${lead ? lead + " " : ""}I give ${thing} (everything not effectively given by the provisions above${holder === "will" ? ", including lapsed gifts, but not property over which I hold only a power of appointment" : ""}) as follows:` });
  if (!m.residuary.length) out.push({ t: "p", indent: 1, text: (s) => `To ${s.$v(null, "residuary beneficiary")}.` });
  m.residuary.forEach((g, i) => {
    const who = g.to ? toWho(g.to) : "[beneficiary]";
    const share = m.residuary.length === 1 && g.pct === 100 ? "All" : pctText(g.pct);
    out.push({
      t: "p",
      indent: 1,
      lead: `(${String.fromCharCode(97 + i)})`,
      text: () => `${share} to ${who}${g.to && !g.to.isOrg ? `, ${survive(g.to)}` : ""}. ${g.to ? lapse(g, m.contingent.length ? "that share passes under the contingent gift below." : "that share is added proportionately to the other shares of " + thing + " that do not lapse.", "that share") : ""}`,
    });
  });
  if (m.contingent.length) {
    const first = andList(m.residuary.map((g) => g.to?.name ?? "").filter(Boolean));
    out.push({ t: "p", text: () => `If ${first || "the beneficiaries named above"} ${m.residuary.length > 1 ? "do" : "does"} not survive me, or any share above otherwise fails, I give ${thing} (or the failed share) as follows:` });
    m.contingent.forEach((g, i) => {
      out.push({
        t: "p",
        indent: 1,
        lead: `(${String.fromCharCode(97 + i)})`,
        text: () => `${pctText(g.pct)} to ${g.to ? toWho(g.to) : "[beneficiary]"}${g.to && !g.to.isOrg ? `, ${survive(g.to)}` : ""}. ${g.to ? lapse(g, "that share is added proportionately to the other contingent shares that do not lapse.", "that share") : ""}`,
      });
    });
  }
  out.push({ t: "p", text: () => `If all of the gifts of ${thing} above fail, ${thing} passes to my heirs at law determined under the Kansas law of intestate succession in effect at my death, as if I had died then unmarried.` });
  return out;
}

/** Trusts for beneficiaries under the stated age and supplemental needs trusts. Shared with the trust. */
export function youngAndSpecialBlocks(m: DraftModel, lead: string, fiduciary: string): Block[] {
  const age = m.options.trustAge;
  const own = m.gifts.filter((g) => g.to && g.trustAgeFromConditions);
  const out: Block[] = [
    {
      t: "p",
      lead,
      text: () =>
        `Property for young beneficiaries. If any property becomes distributable to a person who has not reached age ${numberWords(age)} (${age})${own.length ? `, or, for ${andList(own.map((g) => `${g.to!.name} (age ${g.trustAge})`))}, the age stated for that gift` : ""}, the ${fiduciary} shall hold that property in a separate trust for that person. The trustee may distribute to or for the person as much of the income and principal as the trustee considers advisable for the person's health, education, maintenance and support, considering other resources known to the trustee. Undistributed income is added to principal. When the person reaches the stated age, the trustee shall distribute the remaining property to the person. If the person dies earlier, the trustee shall distribute it to the person's descendants then living, per stirpes, or if none, to my descendants then living, per stirpes. If a separate trust would be uneconomical, the trustee may instead distribute the property to a custodian for the person under the Kansas Uniform Transfers to Minors Act or to the person's conservator.`,
    },
    { t: "note", text: () => `Age ${age} is the default chosen on the drafting screen. Confirm the age with the client, and confirm the Kansas Uniform Transfers to Minors Act citation before relying on that sentence (not checked in this tool).` },
  ];
  for (const p of m.specialNeedsBeneficiaries) {
    out.push({
      t: "p",
      text: () =>
        `Supplemental needs trust for ${p.name}. Any property distributable to ${p.name} shall instead be held by the ${fiduciary} in a separate discretionary trust for ${p.name}'s lifetime. The trustee may distribute income or principal for ${p.name}'s supplemental needs only, meaning needs not provided by any public or private benefit program, so as to supplement and not replace those benefits. ${p.name} has no right to compel a distribution, and no part of this trust may be used to reimburse any government agency for benefits provided. At ${p.name}'s death the remaining property passes to ${p.name}'s descendants then living, per stirpes, or if none, to my descendants then living, per stirpes.`,
    });
    out.push({ t: "note", text: () => `${p.name} is marked as having special needs. Review this third-party supplemental needs trust against current Medicaid and SSI rules and the beneficiary's actual benefits before approval.` });
  }
  return out;
}

export function digitalBlocks(m: DraftModel, lead: string, who: string): Block[] {
  const df = m.digitalFiduciaries;
  return [
    {
      t: "p",
      lead,
      text: () =>
        `Digital assets. My ${who} may access, manage, copy, transfer, deactivate and delete my digital assets and electronic communications, including the catalogue of my electronic communications${m.contentConsent ? " and the content of my electronic communications" : ""}, to the fullest extent permitted by the Kansas Revised Uniform Fiduciary Access to Digital Assets Act, K.S.A. 58-4801 et seq. ${m.contentConsent ? "I consent to the disclosure of the content of my electronic communications to my " + who + ". " : ""}This is my direction under that act for any account for which I have not used an online tool.${df.length ? ` I ask my ${who} to act on my digital assets through ${andList(df.map((p) => p.name))}.` : ""}`,
    },
  ];
}

export function makeWill(pourOver: boolean): Template {
  return {
    type: pourOver ? "pour_over_will" : "will",
    version: VERSION + (pourOver ? "-PO" : ""),
    title: (m) => `${pourOver ? "Pour-over will" : "Last will and testament"} of ${m.client.name}`,
    sources: [
      src("will_execution", "rule", "Signature at the end; two or more competent witnesses; self-proving affidavit (form text left as a placeholder)."),
      src("will_execution", "placeholder", "The self-proving affidavit form in K.S.A. 59-606 could not be fetched in full."),
      src("interested_witness", "rule"),
      src("tpp_memo", "rule"),
      src("guardian_nomination", "rule"),
      src("simplified", "rule"),
      src("bond", "rule"),
      src("rufadaa", "rule"),
    ],
    blocks: (m) => {
      const c = m.client;
      let art = 0;
      const A = (title: string): Block => ({ t: "h", text: () => `ARTICLE ${romanOf(++art)}\n${title}` });
      const kids = m.children;
      const b: Block[] = [
        { t: "title", text: () => `${pourOver ? "POUR-OVER WILL" : "LAST WILL AND TESTAMENT"}\nOF\n${c.name.toUpperCase()}` },
        { t: "p", text: (s) => `I, ${c.name}, of ${m.clientCounty ? `${m.clientCounty} County, Kansas` : s.$v(null, "client county")}, being of sound mind, declare this to be my will.` },
        A("MY FAMILY"),
        { t: "p", text: () => (m.spouse ? `I am married to ${m.spouse.name}, referred to in this will as my spouse.` : "I am not married.") },
        {
          t: "p",
          text: () =>
            kids.length
              ? `I have ${numberWords(kids.length)} ${kids.length === 1 ? "child" : "children"} now living: ${andList(kids.map((k) => k.name))}. References in this will to my children include ${kids.length === 1 ? "that child" : "them"} and any child born to or adopted by me after I sign this will.`
              : "I have no children now living.",
        },
        A("REVOCATION OF EARLIER WILLS"),
        { t: "p", text: "I revoke all wills and codicils I have made before this will." },
        A("DEBTS, EXPENSES AND TAXES"),
        {
          t: "p",
          text: "My executor shall pay from my residuary estate my legally enforceable debts, the expenses of my last illness and funeral, the costs of administering my estate, and any estate, inheritance or similar taxes payable because of my death. My executor need not pay before maturity any debt secured by a mortgage or other lien on property.",
        },
        A("TANGIBLE PERSONAL PROPERTY"),
        {
          t: "p",
          text: "I may leave a written statement or list, in my handwriting or signed by me, that disposes of items of my tangible personal property not otherwise specifically disposed of by this will, other than money, evidences of indebtedness, documents of title, securities and property used in a trade or business. I give those items as the statement or list directs. Any such item not effectively disposed of by the list passes with my residuary estate.",
        },
        { t: "note", text: "Tangible personal property memorandum: K.S.A. 59-623 (from the research notes). The list must describe items with reasonable certainty." },
      ];
      if (m.specific.length || m.cash.length) {
        b.push(A("GIFTS"));
        let i = 0;
        for (const g of [...m.specific, ...m.cash]) {
          i++;
          const what = g.kind === "cash" ? (g.amountCents ? `the sum of ${moneyWords(g.amountCents)}` : "the sum of [amount]") : g.description || m.assets.find((a) => a.id === g.assetId)?.description || "[item]";
          b.push({
            t: "p",
            lead: `${i}.`,
            text: () => (g.to ? `I give ${what} to ${toWho(g.to)}, ${survive(g.to)}. ${lapse(g, "this gift lapses and passes as part of my residuary estate.")}` : `I give ${what} to [beneficiary].`),
          });
        }
      }
      b.push(A("RESIDUARY ESTATE"));
      if (pourOver) {
        b.push({
          t: "p",
          text: () =>
            `I give my residuary estate (everything not effectively given by the provisions above, including lapsed gifts) to the trustee then serving under the trust agreement known as the ${m.trustName}, signed by me as settlor before or on the same day as this will, as amended before my death, to be added to and administered as part of that trust. If for any reason that gift is not effective, I give my residuary estate to the trustee named in that trust agreement, to be held, administered and distributed on the terms of that agreement as in effect on the date of this will, which terms I incorporate into this will by reference.`,
        });
        b.push({ t: "note", text: "Pour-over: confirm the trust is signed first (or at the same meeting) and confirm Kansas law on gifts by will to an existing trust; that statute was not checked in this tool." });
      } else {
        b.push(...residueBlocks(m, "", "will"));
      }
      b.push(A("TRUSTS FOR YOUNG OR DISABLED BENEFICIARIES"));
      b.push(...youngAndSpecialBlocks(m, "", "trustee named in this article"));
      const tr = m.trustees.length ? m.trustees : m.executors;
      b.push({ t: "p", text: (s) => `I appoint ${tr[0]?.name ?? s.$v(null, "trustee")} as trustee of any trust under this article.${tr.length > 1 ? ` If ${tr[0].name} fails or ceases to serve, I appoint ${andList(tr.slice(1).map((p) => p.name), "then")}${tr.length > 2 ? ", in that order," : ""} as successor trustee.` : ""}` });

      b.push(A("EXECUTOR"));
      const ex = m.executors;
      b.push({ t: "p", text: (s) => `I appoint ${ex[0]?.name ?? s.$v(null, "executor")} as executor of this will.` });
      ex.slice(1).forEach((p, i) => b.push({ t: "p", text: () => `If ${ex[i].name} fails to qualify or ceases to serve, I appoint ${p.name} as executor.` }));
      if (m.options.requestNoBond) {
        b.push({ t: "p", text: "I request that no bond be required of any executor or trustee named in this will, or, if bond is required, that it be in the smallest amount the court allows." });
        b.push({ t: "note", text: "Bond: K.S.A. 59-1101 requires bond in the amount the court directs \"except as otherwise provided\" in the probate code. The section that lets a will excuse bond was not located in this tool; confirm before relying on this request." });
      }
      if (m.options.requestSimplified) {
        b.push({ t: "p", text: "I request that my estate be administered under the Kansas Simplified Estates Act, K.S.A. 59-3201 et seq., if the court finds that appropriate." });
        b.push({ t: "note", text: "Under K.S.A. 59-3202 the court decides at the hearing between simplified and supervised administration, considering among other things the wishes of the heirs and devisees. The request is not binding." });
      }
      b.push({
        t: "p",
        text: "In addition to the powers given by law, my executor may, without court order to the extent the law allows, sell (publicly or privately), lease, mortgage or exchange any real or personal property of my estate, settle claims, and distribute property in cash or in kind, including in non-pro-rata shares.",
      });
      if (m.minorChildren.length) {
        b.push(A("GUARDIAN AND CONSERVATOR FOR MINOR CHILDREN"));
        b.push({
          t: "p",
          text: (s) =>
            `If ${m.spouse ? `my spouse does not survive me or is unable to act, and ` : ""}a guardian of the person of any minor child of mine is needed, I nominate ${andList(m.guardians.map((g) => g.name), "or, if unable to serve,") || s.$v(null, "guardian")}, in that order, as guardian.`,
        });
        b.push({
          t: "p",
          text: (s) => `If a conservator of the estate of any minor child of mine is needed, I nominate ${andList(m.conservators.map((g) => g.name), "or, if unable to serve,") || s.$v(null, "conservator")}, in that order, as conservator.`,
        });
        b.push({ t: "note", text: "K.S.A. 59-3054: a surviving natural guardian may nominate a guardian, a conservator, or both, by last will; the nominee is appointed if a fit and proper person and the court finds an appointment is needed." });
      }
      b.push(A("DIGITAL ASSETS"));
      b.push(...digitalBlocks(m, "", "executor"));
      b.push(A("GENERAL PROVISIONS"));
      b.push({ t: "p", lead: "Survival.", text: () => `A beneficiary who does not survive me by ${numberWords(m.options.survivalDays)} (${m.options.survivalDays}) days is treated as having died before me.` });
      b.push({ t: "p", lead: "Descendants.", text: "A person's descendants include children and more remote descendants, including persons adopted before age eighteen. \"Per stirpes\" means the property is divided into equal shares at the generation nearest the named person that has a living member, with the share of a deceased member of that generation passing to that member's descendants in the same way." });
      b.push({ t: "p", lead: "Governing law.", text: "This will is governed by the laws of the State of Kansas." });

      // Signature at the end (K.S.A. 59-606).
      b.push({ t: "p", text: (s) => `I sign this will at the end, on ________________, at ______________________, Kansas.`, keep: true });
      b.push({ t: "sig", label: "Testator", name: () => c.name });
      b.push({
        t: "p",
        text: () =>
          `The foregoing instrument was signed at the end by ${c.name}, the testator, and declared to be the testator's will, in our presence. At the testator's request, in the testator's presence and in the presence of each other, we sign below as witnesses. Each of us is at least eighteen years old and takes nothing under this will.`,
        keep: true,
      });
      b.push(...witnessBlock(2));
      b.push({ t: "note", text: "Two or more competent witnesses must attest and subscribe in the testator's presence (K.S.A. 59-606). Use witnesses who take nothing under the will (K.S.A. 59-604)." });

      // Self-proving affidavit (K.S.A. 59-606): statutory form, not reproduced here.
      b.push({ t: "break" });
      b.push({ t: "h", text: "SELF-PROVING AFFIDAVIT" });
      b.push(placeholder("will_execution", "the self-proving affidavit form (venue, testator's declaration, witnesses' statements, and the officer's certificate), completed for this testator and the two witnesses"));
      b.push({ t: "sig", label: "Testator", name: () => c.name });
      b.push(...witnessBlock(2));
      b.push({ t: "sig", label: "Officer authorized to administer oaths (notary public), with seal and commission expiration" });
      b.push({ t: "note", text: "K.S.A. 59-606: if an affidavit substantially in the statutory form is signed when the will is executed, no other attestation clause is required, and a self-proved will, unless contested, is admitted without witness testimony." });
      return b;
    },
  };
}

function romanOf(n: number): string {
  const r: [number, string][] = [[10, "X"], [9, "IX"], [5, "V"], [4, "IV"], [1, "I"]];
  let s = "";
  for (const [v, l] of r) while (n >= v) (s += l, (n -= v));
  return s;
}
export { romanOf };
