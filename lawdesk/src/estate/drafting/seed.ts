// DEMO DATA ONLY: drafts for Robert Hayes (will, financial and health care powers of attorney,
// living will, and a transfer-on-death deed for the Harvey County farmland). All stay "draft":
// nothing is approved in the demo, so an attorney can try the review flow.
import type { DB } from "../../db.ts";
import { Drafting } from "./service.ts";

export function seedDrafting(db: DB, opts: { householdId: number; personId: number; userId: number; today: string }) {
  const d = new Drafting(db, { today: () => opts.today });
  const farm = d.check(opts.householdId, opts.personId).realEstate.find((a) => /farm/i.test(a.description));
  const actor = { userId: opts.userId };
  d.generate(opts.householdId, { personId: opts.personId, types: ["will", "financial_poa", "healthcare_poa", "living_will"] }, actor);
  if (farm) d.generate(opts.householdId, { personId: opts.personId, types: ["tod_deed"], assetIds: [farm.id] }, actor);
}
