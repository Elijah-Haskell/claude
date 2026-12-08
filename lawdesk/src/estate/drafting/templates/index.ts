// Every drafting template, by document type (the estate_drafts.doc_type values).
import type { Template } from "./common.ts";
import { makeWill } from "./will.ts";
import { trust } from "./trust.ts";
import { financialPoa } from "./financial_poa.ts";
import { healthcarePoa, livingWill } from "./advance_directives.ts";
import { todDeed } from "./tod_deed.ts";
import { digitalAuth, executionInstructions, fundingLetter, smallEstate } from "./other.ts";

export const TEMPLATES: Record<string, Template> = Object.fromEntries(
  [makeWill(false), makeWill(true), trust, financialPoa, healthcarePoa, livingWill, todDeed, smallEstate, digitalAuth, fundingLetter, executionInstructions].map((t) => [t.type, t]),
);
export type { Template, Source } from "./common.ts";
export { docLabel } from "./other.ts";
