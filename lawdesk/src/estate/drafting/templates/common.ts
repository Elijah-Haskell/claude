// Pieces several templates share: the RULONA acknowledgment, signature blocks, statute placeholders.

import type { Block } from "../engine.ts";
import type { AssetM, Model } from "../model.ts";
import { CITES, type CiteKey } from "../rules.ts";

export interface Source {
  cite: string;
  url: string;
  /** verbatim: wording copied from the source (short verified quotations); structure: layout/headings only;
   *  placeholder: the statutory text must be inserted by the attorney; rule: a requirement the template follows. */
  use: "verbatim" | "structure" | "placeholder" | "rule";
  note?: string;
}

export type DraftModel = Model & { asset?: AssetM };

export interface Template {
  type: string;
  version: string;
  title: (m: DraftModel) => string;
  sources: Source[];
  /** One draft per Kansas real-estate asset (TOD deed). */
  perAsset?: boolean;
  /** Page-one layout for recording (inches of blank space at the top in addition to the 1-inch margin). */
  recordable?: boolean;
  blocks: (m: DraftModel) => Block[];
}

export const src = (key: CiteKey, use: Source["use"], note?: string): Source => ({ cite: CITES[key].cite, url: CITES[key].url, use, ...(note ? { note } : {}) });

export const placeholder = (key: CiteKey, what: string): Block => ({ t: "placeholder", cite: CITES[key].cite, url: CITES[key].url, what });

/**
 * Acknowledgment in an individual capacity: the short form in K.A.R. 7-43-17(a)(1) (RULONA),
 * read at law.cornell.edu during this work. Wording and blanks as published.
 */
export function acknowledgment(signerNames: string): Block[] {
  return [
    { t: "p", text: "State of Kansas", keep: true },
    { t: "p", text: "County of ______________________________", keep: true },
    { t: "p", text: () => `This record was acknowledged before me on ________________ by ${signerNames || "______________________________"}.`, keep: true },
    { t: "sig", label: "Signature of notarial officer" },
    { t: "p", text: "[official Stamp]", keep: true },
    { t: "sig", label: "Title of office" },
    { t: "p", text: "My commission expires: ________________" },
  ];
}

export const NOTARY_NOTE: Block = {
  t: "note",
  text: "Acknowledgment: the RULONA short form for an individual (K.A.R. 7-43-17(a)(1)). If the notarization is remote, the certificate must also say that the notarial act involved the use of communication technology (K.S.A. 53-5a15).",
};

export function witnessBlock(n: number, label = "Witness"): Block[] {
  const out: Block[] = [];
  for (let i = 1; i <= n; i++) out.push({ t: "sig", label: `${label} ${i}`, address: true, name: "Printed name: ______________________________" });
  return out;
}

export function preparedBy(m: Model): Block[] {
  return [{ t: "p", text: () => `Prepared by and return to: ${m.household.ownerName || "[attorney name]"}, attorney at law, [firm address]` }];
}
