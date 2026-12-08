// Transfer-on-death deed for one Kansas real-estate asset (K.S.A. 59-3501 et seq.).
// The operative sentence and the capitalised notice are the statutory form in K.S.A. 59-3502,
// assembled from short quotations read on ksrevisor.gov during this work:
//   "(Name of owner)" "as owner transfers on death to" "(name of beneficiary)" ", as grantee beneficiary,"
//   "the following described interest in real estate:" "(here insert description of the interest in real estate)"
//   "THIS TRANSFER ON DEATH DEED IS REVOCABLE. IT DOES NOT TRANSFER ANY OWNERSHIP UNTIL THE DEATH OF THE OWNER."
//   "IT REVOKES ALL PRIOR BENEFICIARY DESIGNATIONS BY THIS OWNER FOR THIS INTEREST IN REAL ESTATE."
// Recording layout: Letter size, a 3-inch blank top margin on page 1 (Johnson County's stated rule,
// used as the default for every county), typed names under signatures (K.S.A. 28-115).

import { andList, type Block } from "../engine.ts";
import type { Model, PersonM } from "../model.ts";
import { acknowledgment, NOTARY_NOTE, preparedBy, src, type DraftModel, type Template } from "./common.ts";

export const TOD_NOTICE_1 = "THIS TRANSFER ON DEATH DEED IS REVOCABLE. IT DOES NOT TRANSFER ANY OWNERSHIP UNTIL THE DEATH OF THE OWNER.";
export const TOD_NOTICE_2 = "IT REVOKES ALL PRIOR BENEFICIARY DESIGNATIONS BY THIS OWNER FOR THIS INTEREST IN REAL ESTATE.";

interface Bens {
  primary: { p: PersonM; pct: number | null }[];
  contingent: { p: PersonM; pct: number | null }[];
  source: string;
}

/** Who the deed names: a specific gift of this asset, else its recorded designation, else the residuary plan. */
export function todBeneficiaries(m: Model, assetId: number): Bens {
  const gift = m.specific.find((g) => g.assetId === assetId && g.to);
  if (gift) return { primary: [{ p: gift.to!, pct: null }], contingent: [], source: "the specific gift of this property in the plan" };
  const a = m.assets.find((x) => x.id === assetId);
  const des = (kind: string) =>
    (a?.designations ?? [])
      .filter((d) => (d.kind || "primary") === kind && d.personId)
      .map((d) => ({ p: m.personById(d.personId)!, pct: d.pct ?? null }))
      .filter((x) => x.p);
  if (a && des("primary").length) return { primary: des("primary"), contingent: des("contingent"), source: "the transfer-on-death designation recorded for this property" };
  return {
    primary: m.residuary.filter((g) => g.to).map((g) => ({ p: g.to!, pct: g.pct })),
    contingent: m.contingent.filter((g) => g.to).map((g) => ({ p: g.to!, pct: g.pct })),
    source: "the residuary beneficiaries in the will plan",
  };
}

const shareList = (xs: { p: PersonM; pct: number | null }[]) =>
  xs.length === 1 ? xs[0].p.name : andList(xs.map((x) => `${x.p.name}${x.pct != null && xs.some((y) => y.pct !== xs[0].pct) ? ` (${x.pct}%)` : ""}`)) + (xs.every((x) => x.pct === xs[0].pct) ? ", in equal shares" : "");

export const todDeed: Template = {
  type: "tod_deed",
  version: "KS-TOD (59-3502) 2026.12-1",
  perAsset: true,
  recordable: true,
  title: (m) => `Transfer-on-death deed: ${m.asset?.description ?? "real estate"} (${m.client.name})`,
  sources: [
    src("tod_deed", "verbatim", "Operative sentence and capitalised notice assembled from verified quotations of the statutory form."),
    src("tod_vesting", "rule", "Lapse and survivorship rules for the contingent sentence."),
    src("tod_revocation", "rule", "A recorded TOD deed may not be revoked by a will."),
    src("acknowledgment", "verbatim"),
    src("johnson_margins", "rule", "3-inch top margin on page 1, used for every county unless the register says otherwise."),
    src("recording_fees", "rule", "Typed names under signatures; first page no larger than 8.5 x 14."),
    src("svq", "rule", "Sales Validation Questionnaire or a stated exemption."),
    src("grantee_address", "rule"),
  ],
  blocks: (m: DraftModel) => {
    const a = m.asset!;
    const owners = [m.personById(a.ownerId), m.personById(a.jointOwnerId)].filter(Boolean) as PersonM[];
    const ownerNames = andList(owners.map((o) => o.name));
    const bens = todBeneficiaries(m, a.id);
    const primary = bens.primary.length ? shareList(bens.primary) : "";
    const b: Block[] = [
      { t: "space", inches: 2 },
      { t: "note", text: () => `Page 1 has a 3-inch blank top margin for the recording stamp (Johnson County's stated rule; ${a.kansasCounty ?? a.county ?? "this"} County's register of deeds may differ). Keep the first page within 8.5 x 14 inches.` },
      ...preparedBy(m),
      { t: "title", text: "TRANSFER ON DEATH DEED" },
      {
        t: "p",
        text: (s) => `${ownerNames || s.$v(null, "owner")} ${owners.length > 1 ? "as owners transfer" : "as owner transfers"} on death to ${s.$v(primary, "grantee beneficiary")}, as grantee beneficiary, the following described interest in real estate:`,
      },
      { t: "p", indent: 1, text: (s) => s.$v(a.legalDescription, "legal description") },
      { t: "p", indent: 1, text: (s) => `Located in ${a.kansasCounty ? `${a.kansasCounty} County, Kansas` : s.$v(a.county, "county")}.${a.parcelId ? ` Parcel ID: ${a.parcelId}.` : ""}${a.address ? ` Commonly known as ${a.address}.` : ""}` },
    ];
    if (bens.contingent.length) {
      b.push({ t: "p", text: () => `If ${andList(bens.primary.map((x) => x.p.name), "or")} ${bens.primary.length > 1 ? "do" : "does"} not survive the owner, the interest is transferred on death to ${shareList(bens.contingent)}, as contingent grantee beneficiary.` });
      b.push({ t: "note", text: "The contingent sentence is the firm's drafting, not the statutory form. K.S.A. 59-3504 (as amended for deeds filed on or after July 1, 2023) sets what happens when a beneficiary dies first; confirm this sentence matches the client's wishes and that statute." });
    }
    if (owners.length > 1) b.push({ t: "note", text: "Two owners: the statutory form is written for one owner; the plural wording is a substantial-compliance adaptation. Confirm." });
    b.push({ t: "note", text: () => `Grantee beneficiary taken from ${bens.source}.` });
    b.push({ t: "p", bold: true, text: TOD_NOTICE_1 });
    b.push({ t: "p", bold: true, text: TOD_NOTICE_2 });
    b.push({ t: "p", text: () => `Grantee beneficiary's mailing address: ${bens.primary[0]?.p.address || "______________________________"}` });
    b.push({ t: "p", text: "Exempt from the Sales Validation Questionnaire under K.S.A. 79-1437e(a)(____)." });
    b.push({ t: "note", text: "Fill in the exemption paragraph that applies (K.S.A. 79-1437e; the number was not checked in this tool) or attach the questionnaire." });
    b.push({ t: "p", text: "Dated ________________.", keep: true });
    for (const o of owners.length ? owners : [null]) b.push({ t: "sig", label: "Owner", name: () => o?.name ?? "" });
    b.push(...acknowledgment(ownerNames));
    b.push(NOTARY_NOTE);
    b.push({ t: "note", text: () => `Record with the ${a.kansasCounty ?? a.county ?? "[county]"} County register of deeds before the owner's death, or the deed is ineffective (K.S.A. 59-3502). A later will cannot revoke it (K.S.A. 59-3503).` });
    return b;
  },
};
