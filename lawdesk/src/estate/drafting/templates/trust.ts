// Revocable living trust (Kansas Uniform Trust Code, K.S.A. 58a-101 et seq.): a solid skeleton
// with express revocability and an exclusive amendment method (58a-602), trustee succession,
// incapacity, distribution from the plan's gifts, trusts for young and disabled beneficiaries,
// guardian nomination (59-3054 allows it in an inter vivos trust), and Schedule A.

import { andList, type Block, moneyWords, money } from "../engine.ts";
import { acknowledgment, NOTARY_NOTE, src, type Template } from "./common.ts";
import { digitalBlocks, residueBlocks, romanOf, youngAndSpecialBlocks } from "./will.ts";

export const fundable = (m: any) => m.myAssets.filter((a: any) => ["individual", "tenants_in_common", "other"].includes(a.ownership) && !a.designations.length && !["retirement"].includes(a.category));

export const trust: Template = {
  type: "revocable_trust",
  version: "KS-RLT 2026.12-1",
  title: (m) => `${m.trustName} (revocable trust agreement)`,
  sources: [
    src("trust_revocable", "rule", "States revocability expressly and makes a signed writing delivered to the trustee the exclusive method to amend or revoke."),
    src("guardian_nomination", "rule", "A guardian or conservator may be nominated in an inter vivos trust instrument."),
    src("trust_cert", "rule", "A certification of trust can be prepared from these terms."),
    src("acknowledgment", "verbatim", "RULONA short-form acknowledgment, K.A.R. 7-43-17(a)(1)."),
    src("rufadaa", "rule"),
  ],
  blocks: (m) => {
    const c = m.client;
    let art = 0;
    const A = (title: string): Block => ({ t: "h", text: () => `ARTICLE ${romanOf(++art)}\n${title}` });
    const succ = m.trustees.length ? m.trustees : m.executors;
    const b: Block[] = [
      { t: "title", text: () => m.trustName.toUpperCase(), sub: () => "Revocable Trust Agreement" },
      { t: "p", text: () => `This trust agreement is made on ________________ by ${c.name}, of ${m.clientCounty ? `${m.clientCounty} County, Kansas` : "[county], Kansas"}, as settlor, and ${c.name}, as the initial trustee.` },
      A("NAME, PURPOSE AND REVOCABILITY"),
      { t: "p", lead: "Name.", text: () => `This trust is the ${m.trustName}. Property may be titled in the name of "${c.name}, Trustee of the ${m.trustName} dated ________________" or any similar form.` },
      { t: "p", lead: "Revocable.", text: "This trust is revocable. During my lifetime I may revoke this trust in whole or in part, or amend any of its terms, only by a writing signed by me and delivered to the trustee. That is the exclusive method of revoking or amending this trust. This trust becomes irrevocable at my death." },
      { t: "note", text: "K.S.A. 58a-602: unless the terms expressly provide that the trust is irrevocable, the settlor may revoke or amend; the trust's own method controls if it is made exclusive (research notes)." },
      { t: "p", lead: "Family.", text: () => `${m.spouse ? `I am married to ${m.spouse.name}. ` : ""}${m.children.length ? `My children now living are ${andList(m.children.map((k) => k.name))}.` : "I have no children now living."}` },
      A("TRUST PROPERTY"),
      { t: "p", text: "I transfer to the trustee the property listed on Schedule A. The trustee accepts it and any property later added by me, by my will or by any other person, and shall hold all of it on the terms of this agreement." },
      A("DURING MY LIFETIME"),
      { t: "p", lead: "Distributions.", text: "While I am living, the trustee shall distribute to me or for my benefit as much of the income and principal as I direct, and if I give no direction, as much as the trustee considers advisable for my health, support and maintenance." },
      {
        t: "p",
        lead: "Incapacity.",
        text: () =>
          `I am incapacitated if two licensed physicians who have examined me state in writing that I cannot manage my financial affairs prudently, or if a court so finds. While I am incapacitated, the successor trustee shall serve and shall distribute income and principal for my health, support and maintenance${m.spouse ? ` and for the reasonable support of my spouse` : ""}${m.minorChildren.length ? " and my minor children" : ""}, in my accustomed manner of living. I resume serving as trustee when two licensed physicians state in writing that I am again able to manage my affairs.`,
      },
      A("TRUSTEES"),
      { t: "p", text: (s) => `I am the initial trustee. When I die, resign or am incapacitated, ${succ[0]?.name ?? s.$v(null, "successor trustee")} shall serve as successor trustee.${succ.length > 1 ? ` If ${succ[0].name} fails or ceases to serve, ${andList(succ.slice(1).map((p) => p.name), "then")} shall serve, in that order.` : ""}` },
      { t: "p", text: "A trustee may resign by signed notice to me, or after my death to the adult income beneficiaries. No trustee need give bond. A trustee is entitled to reasonable compensation and to reimbursement of expenses. A successor trustee is not liable for the acts of a prior trustee." },
      A("AT MY DEATH"),
      { t: "p", text: "After my death the trustee may pay my legally enforceable debts, funeral expenses, the expenses of administering my estate and any death taxes, to the extent my probate estate is insufficient or my executor so requests, and shall then distribute the trust property as follows." },
    ];
    let i = 0;
    for (const g of [...m.specific, ...m.cash]) {
      i++;
      const what = g.kind === "cash" ? (g.amountCents ? moneyWords(g.amountCents) : "[amount]") : g.description || "[item]";
      b.push({ t: "p", lead: `${i}.`, text: () => `The trustee shall distribute ${what} to ${g.to?.name ?? "[beneficiary]"}, if ${g.to?.isOrg ? "then in existence" : `${g.to?.name ?? "that beneficiary"} survives me`}; otherwise this gift lapses${g.perStirpes && g.to && !g.to.isOrg ? `, unless ${g.to.name} leaves descendants who survive me, who take it per stirpes` : ""}.` });
    }
    b.push(...residueBlocks(m, `${i + 1}.`, "trust"));
    b.push(A("TRUSTS FOR YOUNG OR DISABLED BENEFICIARIES"));
    b.push(...youngAndSpecialBlocks(m, "", "trustee"));
    if (m.minorChildren.length) {
      b.push(A("GUARDIAN AND CONSERVATOR"));
      b.push({ t: "p", text: (s) => `If a guardian of the person of any minor child of mine is needed after my death, I nominate ${andList(m.guardians.map((g) => g.name), "or, if unable to serve,") || s.$v(null, "guardian")}. If a conservator is needed, I nominate ${andList(m.conservators.map((g) => g.name), "or, if unable to serve,") || s.$v(null, "conservator")}.` });
      b.push({ t: "note", text: "K.S.A. 59-3054 allows this nomination in a trust instrument establishing an inter vivos trust. Keep it consistent with the will." });
    }
    b.push(A("TRUSTEE POWERS"));
    b.push({ t: "p", text: "The trustee has all powers given to trustees by the Kansas Uniform Trust Code, K.S.A. 58a-101 et seq., and may, without court order, buy, sell, lease, mortgage and manage any property, invest in any kind of property, hold property in nominee name, employ and pay advisers, make tax elections, and divide or distribute property in cash or in kind." });
    b.push(...digitalBlocks(m, "", "trustee"));
    b.push(A("GENERAL PROVISIONS"));
    b.push({ t: "p", lead: "Spendthrift.", text: "No beneficiary other than me may assign, anticipate or encumber any interest in this trust, and no such interest is subject to the claims of a beneficiary's creditors before actual distribution, to the extent the law allows." });
    b.push({ t: "note", text: "Spendthrift clause: confirm against the Kansas Uniform Trust Code's spendthrift provisions (not checked in this tool)." });
    b.push({ t: "p", lead: "Survival.", text: () => `A beneficiary who does not survive me by ${m.options.survivalDays} days is treated as having died before me.` });
    b.push({ t: "p", lead: "Governing law.", text: "This agreement is governed by the laws of the State of Kansas." });
    b.push({ t: "p", text: "I sign this agreement as settlor and as trustee on the date written above.", keep: true });
    b.push({ t: "sig", label: "Settlor", name: () => c.name });
    b.push({ t: "sig", label: "Trustee", name: () => c.name });
    b.push(...acknowledgment(c.name));
    b.push(NOTARY_NOTE);
    b.push({ t: "break" });
    b.push({ t: "h", text: "SCHEDULE A\nProperty transferred to the trust" });
    const fa = fundable(m);
    if (!fa.length) b.push({ t: "p", text: "Ten dollars ($10.00) cash, and the property later transferred to the trustee." });
    fa.forEach((a: any, k: number) =>
      b.push({ t: "p", lead: `${k + 1}.`, text: () => `${a.description}${a.institution ? `, ${a.institution}` : ""}${a.last4 ? ` (account ending ${a.last4})` : ""}${a.category === "real_estate" && a.county ? `, ${a.county} County` : ""}${a.valueCents ? ` (approximate value ${money(a.valueCents)})` : ""}` }),
    );
    b.push({ t: "note", text: "Schedule A lists assets owned by the client alone with no beneficiary designation. Listing an asset does not retitle it; see the funding letter." });
    return b;
  },
};
