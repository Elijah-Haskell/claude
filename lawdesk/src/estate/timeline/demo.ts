// DEMO DATA ONLY: the administration side of the made-up client files in src/estate/seed.ts.
// Makes the Olsen estate's record consistent and rich (each probate step on a date the law allows,
// creditor notices, claims, receipts and disbursements, date-of-death values) and gives the Hayes
// file a life event to follow up. Every name and amount is fictional.

import type { DB } from "../../db.ts";
import { Engine } from "../../engine.ts";
import { addDays, type ISODate } from "../../dates.ts";
import { Administration } from "../administration.ts";
import { nowIso } from "../store.ts";

export function seedAdministration(db: DB, opts: { today: ISODate; users: { jordan: number; riley?: number; sam?: number }; hayes: number; olsen: number }) {
  const t = opts.today;
  const engine = new Engine(db, { today: () => t });
  const adm = new Administration(db, engine);
  const actor = { userId: opts.users.jordan };
  const d = (n: number) => addDays(t, n);

  // ---------------------------------------------------------------- Olsen
  const olsen = opts.olsen;
  const a = adm.admins(olsen).find((x) => x.kind === "death")!;
  const margaret = a.subject_person_id;
  // The seeded steps, moved onto dates that fit K.S.A. 59-2209 (hearing at least 10 days after the
  // third weekly publication) so letters four days ago are possible.
  const move = (kind: string, on: ISODate) => db.prepare("UPDATE estate_events SET on_date = ? WHERE household_id = ? AND kind = ? AND deleted_at IS NULL").run(on, olsen, kind);
  move("petition_filed", d(-34));
  move("order_fixing_hearing", d(-33));
  move("first_publication", d(-31));
  const ev = (kind: string, on: ISODate, details: any = {}) =>
    db.prepare("INSERT INTO estate_events (household_id, person_id, kind, on_date, details, recorded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)").run(olsen, margaret, kind, on, JSON.stringify({ administrationId: a.id, ...details }), opts.users.jordan, nowIso());
  ev("other", d(-33), { trigger: "ssa_notified", notes: "Elliott Mortuary (demo) reported the death" });
  ev("other", d(-27), { trigger: "hearing_notice_mailed", notes: "Mailed to Paul Olsen and Ruth Becker" });
  ev("last_publication", d(-17), { newspaper: "The Hutchinson News" });
  ev("hearing_held", d(-5), { notes: "Will admitted; simplified administration granted" });
  ev("other", d(-3), { trigger: "ein_obtained" });
  ev("creditor_actual_notice", d(-20), { creditor: "Hutchinson Regional (demo)" });
  ev("creditor_actual_notice", d(-2), { creditor: "Mastercard (demo)", notes: "Mailed a copy of the published notice" });

  // Date-of-death values still missing on the IRA's companion records, and asset progress.
  const asset = (desc: string) => (db.prepare("SELECT id FROM estate_assets WHERE household_id = ? AND description LIKE ?").get(olsen, desc + "%") as any)?.id;
  const checking = asset("Checking");
  const house = asset("House");
  db.prepare("UPDATE estate_assets SET dod_value_source = ? WHERE id = ?").run("Bank statement, date-of-death balance", checking);
  db.prepare("UPDATE estate_assets SET dod_value_source = ? WHERE id = ?").run("Statement as of date of death", asset("Brokerage"));
  db.prepare("UPDATE estate_assets SET dod_value_source = ? WHERE id = ?").run("Custodian's date-of-death valuation", asset("IRA"));
  db.prepare("UPDATE estate_assets SET dod_value_source = ? WHERE id = ?").run("NADA guide, private party", asset("2012 Buick"));

  const L = (kind: string, on: ISODate, cents: number, party: string, memo: string, extra: any = {}) =>
    adm.addLedger(olsen, a.id, { kind, onDate: on, amountCents: cents, party, memo, ...extra }, actor, t);
  L("receipt", d(-12), 21240, "Midwest Medicare Supplement (demo)", "Refund of unused premium");
  L("receipt", d(-6), 8815, "Reno County Treasurer (demo)", "Property tax refund");
  L("disbursement", d(-30), 845000, "Elliott Mortuary (demo)", "Funeral and burial");
  L("disbursement", d(-31), 18600, "The Hutchinson News", "Publication of notice (3 weeks)");
  L("disbursement", d(-34), 19500, "Clerk of the District Court, Reno County", "Filing fee (demo amount)");
  L("disbursement", d(-8), 26300, "Evergy (demo)", "Utilities at the house");
  L("claim", d(-9), 412000, "Hutchinson Regional (demo)", "Final hospital stay", { claimStatus: "allowed" });
  L("claim", d(-1), 96000, "Mastercard (demo)", "Card balance at death", { claimStatus: "filed" });
  void house;

  // Timeline rows, a task and calendar entries for the nearest real deadlines.
  const items = adm.sync(olsen, t, actor);
  const inv = items.find((i: any) => i.ruleId === "ks-inventory-30d");
  if (inv?.id) adm.addTask(olsen, inv.id, actor, t);
  const rmd = items.find((i: any) => i.ruleId === "fed-rmd-year-of-death");
  if (rmd?.id) adm.setStatus(olsen, rmd.id, { status: "done", note: "Vanguard confirms Margaret took her full 2026 distribution in March.", doneOn: d(-10) }, actor, t);
  const notice = items.filter((i: any) => i.ruleId === "ks-inventory-30d" || i.ruleId === "ks-creditor-actual-notice").map((i: any) => i.id);
  adm.addToCalendar(olsen, actor, t, notice);

  // ---------------------------------------------------------------- Hayes: a life event to follow up
  const hayes = opts.hayes;
  const robert = (db.prepare("SELECT id FROM estate_people WHERE household_id = ? AND role = 'client'").get(hayes) as any)?.id;
  adm.recordEvent(hayes, { kind: "asset_change", onDate: d(-12), personId: robert, details: { notes: "Robert sold the Gibson guitar; the specific gift to Thomas may adeem" } }, actor, t, { sync: false });
  adm.sync(hayes, t, actor);
}
