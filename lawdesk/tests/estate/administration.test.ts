// Estate administration with a database: starting an administration from a recorded death,
// adaptivity (items appear, go stale, keep their status), what-if, path suggestions, the ledger
// and accounting, tasks and calendar, and permissions. All data is made up.
import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, call, TODAY } from "./helpers.ts";
import { Administration } from "../../src/estate/administration.ts";
import { seedEstate } from "../../src/estate/seed.ts";
import { administrationRoutes } from "../../src/estate/routes/administration.ts";

const get = (db: any, engine: any, hid: number, uid: number, q = "") => call(db, engine, "GET", `/estate/households/${hid}/timeline${q}`, {}, uid) as Promise<any>;
const byRule = (items: any[], id: string) => items.filter((i) => i.ruleId === id);

function couple() {
  const s = setup();
  const { est, h, robert, linda, actor } = s;
  const paul = est.create(h.id, "people", { role: "child", firstName: "Paul", lastName: "Hayes", dob: "1990-01-01" }, actor);
  est.create(h.id, "fiduciaries", { forPersonId: robert.id, role: "executor", personId: linda.id, rank: 1 }, actor);
  est.create(h.id, "assets", { category: "real_estate", description: "Home", ownership: "joint_survivorship", ownerPersonId: robert.id, jointOwnerPersonId: linda.id, valueCents: 30000000 }, actor);
  est.create(h.id, "assets", { category: "bank", description: "Checking", ownership: "individual", ownerPersonId: robert.id, valueCents: 2000000 }, actor);
  est.create(h.id, "assets", { category: "retirement", description: "IRA", ownership: "beneficiary_designation", ownerPersonId: robert.id, valueCents: 10000000, designations: [{ personId: linda.id, kind: "primary", pct: 100 }] }, actor);
  return { ...s, paul };
}

test("recording a client's death starts the administration and its timeline", async () => {
  const { db, engine, h, robert, jordan } = couple();
  let t = await get(db, engine, h.id, jordan);
  assert.equal(t.administrations.length, 0);
  assert.ok(t.items.every((i: any) => i.administrationId == null)); // only plan upkeep

  await call(db, engine, "POST", `/estate/households/${h.id}/events`, { kind: "death", onDate: "2026-11-02", personId: robert.id }, jordan);
  t = await get(db, engine, h.id, jordan, "?all=1");
  assert.equal(t.administrations.length, 1);
  const a = t.administrations[0];
  assert.equal(a.kind, "death");
  assert.equal(a.path, "undecided");
  assert.equal(a.fiduciaryName, "Linda Hayes");
  assert.equal(a.facts.survivingSpouse, true);
  // $20,000 of probate personal property: small estate affidavit suggested, with reasons.
  assert.equal(a.suggestion.suggested, "small_estate_affidavit");
  assert.match(a.suggestion.reasons[0], /\$75,000 limit \(K\.S\.A\. 59-1507b\)/);
  assert.equal(a.suggestion.probateCents, 2000000);
  assert.equal(a.suggestion.nonProbateCents, 40000000);
  const share = byRule(t.items, "ks-elective-share-6mo")[0];
  assert.equal(share.dueOn, "2027-05-02");
  assert.ok(share.id, "stored");
  assert.equal(byRule(t.items, "fed-final-1040")[0].dueOn, "2027-04-15");
  assert.equal((db.prepare("SELECT deceased_on FROM estate_people WHERE id = ?").get(robert.id) as any).deceased_on, "2026-11-02");
  assert.equal((db.prepare("SELECT status FROM estate_households WHERE id = ?").get(h.id) as any).status, "administration");
  // The plan review stops once no client is alive? Linda is alive, so it stays.
  assert.ok(t.items.some((i: any) => i.ruleId.startsWith("plan-review")));
});

test("a date of death typed on the People tab also starts the timeline on the next look", async () => {
  const { db, engine, est, h, robert, jordan, actor } = couple();
  est.update(h.id, "people", robert.id, { deceasedOn: "2026-10-01" }, actor);
  const t = await get(db, engine, h.id, jordan);
  assert.equal(t.administrations.length, 1);
  assert.equal(byRule(t.items, "ks-creditor-lien-only-6mo")[0].dueOn, "2027-04-01");
});

test("adaptive: path change, events recorded and deleted, statuses kept, stale rows kept", async () => {
  const { db, engine, h, robert, jordan } = couple();
  const adm = new Administration(db, engine);
  const a = adm.start(h.id, { personId: robert.id, kind: "death", date: "2026-11-02", path: "simplified", hasWill: true }, { userId: jordan }, TODAY);
  let t = await get(db, engine, h.id, jordan, "?all=1");
  const inv = byRule(t.items, "ks-inventory-30d")[0];
  assert.equal(inv.projected, true); // no letters yet
  assert.equal(inv.id, null);

  // Letters issued -> the inventory deadline becomes real.
  const letters: any = await call(db, engine, "POST", `/estate/households/${h.id}/events`, { kind: "letters_issued", onDate: "2026-12-01", personId: robert.id }, jordan);
  t = await get(db, engine, h.id, jordan);
  const real = byRule(t.items, "ks-inventory-30d")[0];
  assert.equal(real.dueOn, "2026-12-31");
  assert.equal(real.projected, false);
  // Mark the spouse notice done; it must survive recomputation.
  const sp = byRule(t.items, "ks-spouse-notice-10d")[0];
  assert.equal(sp.dueOn, "2026-12-11");
  await call(db, engine, "POST", `/estate/households/${h.id}/timeline/${sp.id}/status`, { status: "done", note: "Mailed by certified mail" }, jordan);
  // Edit the letters date: the inventory deadline moves, the status stays.
  await call(db, engine, "PATCH", `/estate/households/${h.id}/events/${letters.id}`, { onDate: "2026-12-05" }, jordan);
  t = await get(db, engine, h.id, jordan);
  assert.equal(byRule(t.items, "ks-inventory-30d")[0].dueOn, "2027-01-04");
  const sp2 = byRule(t.items, "ks-spouse-notice-10d")[0];
  assert.equal(sp2.status, "done");
  assert.equal(sp2.note, "Mailed by certified mail");
  assert.equal(sp2.dueOn, "2026-12-15");

  // Delete the letters event: rows built on it go stale (kept, with their status).
  await call(db, engine, "DELETE", `/estate/households/${h.id}/events/${letters.id}`, {}, jordan);
  t = await get(db, engine, h.id, jordan, "?all=1");
  const stale = t.items.filter((i: any) => i.stale).map((i: any) => i.ruleId);
  assert.ok(stale.includes("ks-inventory-30d") && stale.includes("ks-spouse-notice-10d"));
  assert.equal(t.items.find((i: any) => i.stale && i.ruleId === "ks-spouse-notice-10d").status, "done");
  assert.ok(t.items.some((i: any) => !i.stale && i.ruleId === "ks-inventory-30d" && i.projected)); // projected again

  // Change the path to small estate affidavit: probate-only rows go stale, 59-618a appears.
  await call(db, engine, "PATCH", `/estate/households/${h.id}/administrations/${a.id}`, { path: "small_estate_affidavit" }, jordan);
  t = await get(db, engine, h.id, jordan);
  assert.ok(t.items.find((i: any) => i.ruleId === "ks-will-probate-6mo").stale);
  assert.ok(t.items.find((i: any) => i.ruleId === "ks-will-file-preserve-6mo" && !i.stale));
  assert.equal(t.administrations[0].close.chosen.basis.includes("No waiting period"), true);

  // A recorded step marks its deadline done; deleting the step reopens it.
  await call(db, engine, "PATCH", `/estate/households/${h.id}/administrations/${a.id}`, { path: "simplified" }, jordan);
  const pet: any = await call(db, engine, "POST", `/estate/households/${h.id}/events`, { kind: "petition_filed", onDate: "2026-11-20", personId: robert.id }, jordan);
  t = await get(db, engine, h.id, jordan);
  const will = t.items.find((i: any) => i.ruleId === "ks-will-probate-6mo");
  assert.equal(will.status, "done");
  assert.equal(will.doneOn, "2026-11-20");
  assert.equal(will.autoMarked, true);
  await call(db, engine, "DELETE", `/estate/households/${h.id}/events/${pet.id}`, {}, jordan);
  t = await get(db, engine, h.id, jordan);
  assert.equal(t.items.find((i: any) => i.ruleId === "ks-will-probate-6mo").status, "open");

  // Deleting the death itself: everything for the administration goes stale.
  const death = adm.events(h.id).find((e) => e.kind === "death")!;
  await call(db, engine, "DELETE", `/estate/households/${h.id}/events/${death.id}`, {}, jordan);
  t = await get(db, engine, h.id, jordan);
  assert.ok(t.items.filter((i: any) => i.administrationId === a.id).every((i: any) => i.stale));
});

test("what-if shows projected dates and saves nothing", async () => {
  const { db, engine, h, robert, jordan } = couple();
  const adm = new Administration(db, engine);
  const a = adm.start(h.id, { personId: robert.id, kind: "death", date: "2026-11-02", path: "simplified" }, { userId: jordan }, TODAY);
  await get(db, engine, h.id, jordan);
  const snapshot = () => JSON.stringify(["estate_events", "estate_timeline", "estate_timeline_meta", "estate_administrations", "estate_people", "tasks"].map((t) => db.prepare(`SELECT * FROM ${t}`).all()));
  const before = snapshot();
  const r: any = await call(db, engine, "POST", `/estate/households/${h.id}/timeline/what-if`, { administrationId: a.id, events: [{ kind: "letters_issued", date: "2027-01-15" }, { kind: "first_publication", date: "2026-12-20" }] }, jordan);
  assert.equal(r.saved, false);
  const inv = r.changes.find((c: any) => c.key.endsWith(":ks-inventory-30d:"));
  assert.equal(inv.after.dueOn, "2027-02-14");
  assert.equal(inv.after.projected, false);
  assert.equal(inv.before.projected, true);
  assert.equal(r.close.chosen.earliestOn, "2027-05-02"); // later of death + 6 months and Apr 20 claims end
  assert.equal(snapshot(), before);
  await assert.rejects(() => call(db, engine, "POST", `/estate/households/${h.id}/timeline/what-if`, { administrationId: a.id, events: [] }, jordan), /one to ten/);
});

test("path suggestions follow the asset data", () => {
  const { db, engine, est, h, robert, actor, jordan } = couple();
  const adm = new Administration(db, engine);
  const a = adm.start(h.id, { personId: robert.id, kind: "death", date: "2026-11-02", hasWill: true }, { userId: jordan }, TODAY);
  assert.equal(adm.suggestPath(h.id, a.id).suggested, "small_estate_affidavit");
  const farm = est.create(h.id, "assets", { category: "real_estate", description: "Farm", ownership: "individual", ownerPersonId: robert.id, valueCents: 40000000 }, actor);
  let s = adm.suggestPath(h.id, a.id);
  assert.equal(s.suggested, "simplified");
  assert.equal(s.options.find((o: any) => o.path === "small_estate_affidavit").fit, "no");
  assert.equal(s.options.find((o: any) => o.path === "determination_of_descent").fit, "no"); // there is a will
  est.create(h.id, "debts", { kind: "medical", creditor: "Hospital", balanceCents: 90000000, ownerPersonId: robert.id }, actor);
  assert.equal(adm.suggestPath(h.id, a.id).suggested, "supervised"); // debts exceed probate assets
  est.remove(h.id, "assets", farm.id);
  est.update(h.id, "assets", (est.list(h.id, "assets") as any[]).find((x) => x.description === "Checking").id, { ownership: "pod_tod", titleNotes: "POD to Linda" }, actor);
  s = adm.suggestPath(h.id, a.id);
  assert.equal(s.probateCents, 0);
  assert.equal(s.suggested, "non_probate_only");
});

test("ledger and accounting: integer cents, claims with bar dates, distributions", async () => {
  const { db, engine, h, robert, linda, jordan } = couple();
  const adm = new Administration(db, engine);
  const a = adm.start(h.id, { personId: robert.id, kind: "death", date: "2026-08-31", path: "simplified" }, { userId: jordan }, TODAY);
  await call(db, engine, "POST", `/estate/households/${h.id}/events`, { kind: "first_publication", onDate: "2026-09-20", personId: robert.id }, jordan);
  await call(db, engine, "POST", `/estate/households/${h.id}/events`, { kind: "creditor_actual_notice", onDate: "2026-12-01", personId: robert.id, details: { creditor: "Card Co" } }, jordan);
  const base = `/estate/households/${h.id}/administrations/${a.id}/ledger`;
  const add = (b: any) => call(db, engine, "POST", base, b, jordan);
  await add({ kind: "receipt", onDate: "2026-10-01", amountCents: 10001, party: "Insurer refund" });
  await add({ kind: "disbursement", onDate: "2026-10-02", amountCents: 333, party: "Newspaper" });
  await add({ kind: "claim", onDate: "2026-12-20", amountCents: 50000, party: "Card Co", claimStatus: "paid" });
  await add({ kind: "claim", onDate: "2027-01-25", amountCents: 7000, party: "Late Lender" });
  await add({ kind: "distribution", onDate: "2026-11-01", amountCents: 100000, partyPersonId: linda.id });
  await add({ kind: "valuation", onDate: "2026-11-01", amountCents: -1000, memo: "Car sold for less" });
  await assert.rejects(() => add({ kind: "receipt", onDate: "2026-10-01", amountCents: 1.5 }), /whole number of cents/);
  await assert.rejects(() => add({ kind: "receipt", onDate: "2026-10-01", amountCents: -5 }), /more than zero/);
  const d: any = await call(db, engine, "GET", `/estate/households/${h.id}/administrations/${a.id}`, {}, jordan);
  // Opening inventory: probate = checking $20,000 (home is joint, IRA designated).
  assert.equal(d.accounting.openingCents, 2000000);
  assert.equal(d.accounting.onHandCents, 2000000 - 1000 + 10001 - 333 - 50000 - 100000);
  assert.equal(d.accounting.claimsPendingCents, 7000);
  const claims = d.ledger.filter((l: any) => l.kind === "claim");
  const card = claims.find((c: any) => c.party === "Card Co");
  assert.equal(card.barOn, "2027-01-20"); // later of Jan 20 (4 months) and Dec 31 (notice + 30)
  assert.equal(card.timely, true);
  const late = claims.find((c: any) => c.party === "Late Lender");
  assert.equal(late.barOn, "2027-01-20");
  assert.equal(late.timely, false);
  // No gifts recorded: intestate note; non-probate designations listed.
  assert.equal(d.distribution.intestate, true);
  assert.ok(d.distribution.nonProbate.some((n: any) => n.name === "Linda Hayes" && n.cents === 10000000));
  assert.equal(d.distribution.beneficiaries.find((b: any) => b.name === "Linda Hayes").distributedCents, 100000);
  assert.deepEqual(Administration.accounting(100, [{ kind: "receipt", amountCents: 5 }, { kind: "claim", amountCents: 50, claimStatus: "allowed" }]).onHandCents, 105);
});

test("residuary shares split the estimated residue to the cent", async () => {
  const { db, engine, est, h, robert, linda, paul, jordan, actor } = couple();
  est.create(h.id, "gifts", { forPersonId: robert.id, kind: "residuary", beneficiaryPersonId: linda.id, sharePct: 33.33 }, actor);
  est.create(h.id, "gifts", { forPersonId: robert.id, kind: "residuary", beneficiaryPersonId: paul.id, sharePct: 66.67 }, actor);
  est.create(h.id, "gifts", { forPersonId: robert.id, kind: "cash", beneficiaryPersonId: paul.id, amountCents: 100001 }, actor);
  const adm = new Administration(db, engine);
  const a = adm.start(h.id, { personId: robert.id, kind: "death", date: "2026-11-02", path: "simplified" }, { userId: jordan }, TODAY);
  const dist = adm.distribution(h.id, a.id, TODAY);
  assert.equal(dist.residueCents, 2000000 - 100001);
  const shares = dist.probateGifts.filter((g: any) => g.kind === "residuary").map((g: any) => g.cents);
  assert.equal(shares[0] + shares[1], dist.residueCents);
  assert.ok(shares.every((c: number) => Number.isInteger(c)));
});

test("tasks and calendar entries follow a moving deadline", async () => {
  const { db, engine, h, robert, jordan } = couple();
  db.prepare("UPDATE estate_households SET owner_id = ? WHERE id = ?").run(jordan, h.id);
  const adm = new Administration(db, engine);
  adm.start(h.id, { personId: robert.id, kind: "death", date: "2026-11-02", path: "simplified" }, { userId: jordan }, TODAY);
  const letters: any = await call(db, engine, "POST", `/estate/households/${h.id}/events`, { kind: "letters_issued", onDate: "2026-12-01", personId: robert.id }, jordan);
  let t = await get(db, engine, h.id, jordan);
  const inv = byRule(t.items, "ks-inventory-30d")[0];
  const r: any = await call(db, engine, "POST", `/estate/households/${h.id}/timeline/${inv.id}/task`, {}, jordan);
  assert.equal(r.created, true);
  const task: any = db.prepare("SELECT * FROM tasks WHERE id = ?").get(r.taskId);
  assert.equal(task.due_date, "2026-12-31");
  assert.equal(task.assignee_id, jordan);
  assert.match(task.description, /K\.S\.A\. 59-1201/);
  assert.equal(((await call(db, engine, "POST", `/estate/households/${h.id}/timeline/${inv.id}/task`, {}, jordan)) as any).created, false);
  const cal: any = await call(db, engine, "POST", `/estate/households/${h.id}/timeline/calendar`, {}, jordan);
  assert.ok(cal.added >= 3);
  assert.equal(((await call(db, engine, "POST", `/estate/households/${h.id}/timeline/calendar`, {}, jordan)) as any).added, 0);
  const ev: any = db.prepare("SELECT * FROM cal_events WHERE source_ref = ?").get(`estate_timeline:${inv.id}`);
  assert.equal(ev.start_date, "2026-12-31");
  assert.equal(ev.kind, "court_deadline");
  // Letters date corrected: task and calendar move with it.
  await call(db, engine, "PATCH", `/estate/households/${h.id}/events/${letters.id}`, { onDate: "2026-12-04" }, jordan);
  assert.equal((db.prepare("SELECT due_date FROM tasks WHERE id = ?").get(r.taskId) as any).due_date, "2027-01-03");
  assert.equal((db.prepare("SELECT start_date FROM cal_events WHERE id = ?").get(ev.id) as any).start_date, "2027-01-03");
  // Marking the item done completes the task.
  t = await get(db, engine, h.id, jordan);
  await call(db, engine, "POST", `/estate/households/${h.id}/timeline/${inv.id}/status`, { status: "done" }, jordan);
  assert.equal((db.prepare("SELECT status FROM tasks WHERE id = ?").get(r.taskId) as any).status, "done");
});

test("validation: waive needs a note; future events are refused", async () => {
  const { db, engine, h, robert, jordan } = couple();
  new Administration(db, engine).start(h.id, { personId: robert.id, kind: "death", date: "2026-11-02" }, { userId: jordan }, TODAY);
  const t = await get(db, engine, h.id, jordan);
  const it = t.items.find((i: any) => i.id && i.administrationId);
  await assert.rejects(() => call(db, engine, "POST", `/estate/households/${h.id}/timeline/${it.id}/status`, { status: "waived" }, jordan), /short note/);
  await assert.rejects(() => call(db, engine, "POST", `/estate/households/${h.id}/events`, { kind: "letters_issued", onDate: "2027-02-01", personId: robert.id }, jordan), /in the future/);
  await assert.rejects(() => call(db, engine, "POST", `/estate/households/${h.id}/events`, { kind: "other", onDate: "2026-12-01", details: { trigger: "rm -rf" } }, jordan), /Unknown step/);
});

test("permissions: restricted matters hide the file; staff can't waive or delete ledger entries", async () => {
  const { db, engine, h, robert, jordan } = couple();
  const adm = new Administration(db, engine);
  const a = adm.start(h.id, { personId: robert.id, kind: "death", date: "2026-11-02" }, { userId: jordan }, TODAY);
  const t = await get(db, engine, h.id, jordan);
  const it = t.items.find((i: any) => i.id && i.administrationId);
  const sam = engine.addUser("Sam Staff", "assistant", "sam@example.test");
  const now = Date.now();
  db.prepare("INSERT INTO auth_accounts (user_id, email, role, password_hash, created_at) VALUES (?, ?, 'staff', 'x', ?)").run(sam, "sam@example.test", now);
  db.prepare("INSERT INTO auth_accounts (user_id, email, role, password_hash, created_at) VALUES (?, ?, 'attorney', 'x', ?)").run(jordan, "jordan@example.test", now);
  await assert.rejects(() => call(db, engine, "POST", `/estate/households/${h.id}/timeline/${it.id}/status`, { status: "waived", note: "x" }, sam), /Only an attorney/);
  await call(db, engine, "POST", `/estate/households/${h.id}/timeline/${it.id}/status`, { status: "done" }, sam); // staff may mark done
  await call(db, engine, "POST", `/estate/households/${h.id}/timeline/${it.id}/status`, { status: "waived", note: "Spouse waived in writing" }, jordan);
  const l: any = await call(db, engine, "POST", `/estate/households/${h.id}/administrations/${a.id}/ledger`, { kind: "receipt", onDate: "2026-11-10", amountCents: 100 }, sam);
  await assert.rejects(() => call(db, engine, "DELETE", `/estate/households/${h.id}/administrations/${a.id}/ledger/${l.id}`, {}, sam), /Only an attorney/);
  await call(db, engine, "DELETE", `/estate/households/${h.id}/administrations/${a.id}/ledger/${l.id}`, {}, jordan);

  // Restrict the client file's matter to Jordan: Sam gets 404 on every administration route.
  const m = engine.createMatter({ name: "Hayes estate" });
  db.prepare("UPDATE estate_households SET matter_id = ? WHERE id = ?").run(m, h.id);
  db.prepare("INSERT INTO auth_matter_access (matter_id, user_id) VALUES (?, ?)").run(m, jordan);
  for (const [method, path] of [
    ["GET", `/estate/households/${h.id}/timeline`],
    ["POST", `/estate/households/${h.id}/timeline/what-if`],
    ["GET", `/estate/households/${h.id}/administrations/${a.id}`],
    ["POST", `/estate/households/${h.id}/events`],
    ["GET", `/estate/households/${h.id}/administrations/${a.id}/ledger`],
  ])
    await assert.rejects(() => call(db, engine, method, path, {}, sam), /not found/i);
  assert.ok((await get(db, engine, h.id, jordan)).items.length);
  // Another file's administration can't be reached through this file's id.
  const other = (db.prepare("INSERT INTO estate_households (name, created_at, updated_at) VALUES ('Other', 'x', 'x')").run().lastInsertRowid as number);
  await assert.rejects(() => call(db, engine, "GET", `/estate/households/${other}/administrations/${a.id}`, {}, jordan), /No such administration/);
  assert.ok(administrationRoutes.every((r) => !r.public));
});

test("demo seed: the Olsen estate's timeline is consistent and rich", async () => {
  const { db, engine, jordan } = setup();
  const ids = seedEstate(db, { today: TODAY, users: { jordan } });
  const t = await get(db, engine, ids.olsen, jordan, "?all=1");
  const admin = t.administrations[0];
  assert.equal(admin.path, "simplified");
  assert.equal(admin.close.chosen.earliestOn, "2027-05-02");
  const open = t.items.filter((i: any) => i.status === "open" && !i.stale && i.kind !== "note");
  const done = t.items.filter((i: any) => i.status === "done");
  assert.ok(open.length >= 12 && done.length >= 8, `${open.length} open, ${done.length} done`);
  assert.ok(byRule(t.items, "ks-creditor-claims-actual-30d").length === 2);
  assert.equal(byRule(t.items, "ks-inventory-30d")[0].dueOn, "2027-01-03");
  assert.ok(byRule(t.items, "ks-inventory-30d")[0].taskId);
  // Hayes: plan review and a life-event follow-up.
  const hay = await get(db, engine, ids.hayes, jordan);
  assert.deepEqual(hay.items.map((i: any) => i.ruleId).sort(), ["life-asset_change", "plan-review"]);
  const d: any = await call(db, engine, "GET", `/estate/households/${ids.olsen}/administrations/${admin.id}`, {}, jordan);
  assert.equal(d.ledger.filter((l: any) => l.kind === "claim").length, 2);
  assert.ok(d.accounting.onHandCents > 0);
});
