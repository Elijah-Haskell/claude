import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, call } from "./helpers.ts";
import { setDataKey } from "../../src/estate/crypto.ts";

test("a client file holds people, assets, fiduciaries and answers", async () => {
  const { db, engine, est, h, robert, linda, actor } = setup();
  assert.equal(robert.firstName, "Robert");
  assert.equal(linda.role, "spouse");
  const kid = est.create(h.id, "people", { role: "child", firstName: "Emma", lastName: "Hayes", dob: "2015-01-01", relationship: "daughter" }, actor);
  assert.equal(kid.position, 2);
  est.create(h.id, "fiduciaries", { forPersonId: robert.id, role: "executor", personId: linda.id, rank: 1 }, actor);
  const house = est.create(h.id, "assets", { category: "real_estate", description: "Home", valueCents: 32500000, ownership: "joint_survivorship", ownerPersonId: robert.id, jointOwnerPersonId: linda.id, county: "Sedgwick", isHomestead: true }, actor);
  assert.equal(house.isHomestead, true);
  assert.throws(() => est.create(h.id, "assets", { category: "boat", description: "x" }, actor), /category must be one of/);
  assert.throws(() => est.create(h.id, "fiduciaries", { forPersonId: robert.id, role: "executor", personId: 9999 }, actor), /isn't in this client file/);
  est.setAnswers(h.id, { "funeral.disposition": "burial", [`health.organ_donor@${robert.id}`]: true }, actor);
  est.setAnswers(h.id, { "funeral.disposition": "cremation" }, actor);
  const b: any = await call(db, engine, "GET", `/estate/households/${h.id}`);
  assert.equal(b.people.length, 3);
  assert.equal(b.assets.length, 1);
  assert.equal(b.answers["funeral.disposition"], "cremation");
  assert.equal(b.answers[`health.organ_donor@${robert.id}`], true);
  const list: any = await call(db, engine, "GET", "/estate/households");
  assert.equal(list[0].assetTotalCents, 32500000);
});

test("SSNs are stored encrypted and only the last four come back; reading one is logged", () => {
  const { db, est, h, robert, actor } = setup();
  const p = est.update(h.id, "people", robert.id, { ssn: "123-45-6789" }, actor);
  assert.equal(p.ssnLast4, "6789");
  assert.equal(p.hasSsn, true);
  assert.equal(p.ssnEnc, undefined);
  const raw: any = db.prepare("SELECT ssn_enc FROM estate_people WHERE id = ?").get(robert.id);
  assert.ok(!raw.ssn_enc.includes("6789"));
  assert.equal(est.reveal(h.id, "people", robert.id, "ssn", actor).value, "123-45-6789");
  assert.equal(est.accessLog(h.id)[0].action, "view_ssn");
  assert.throws(() => est.update(h.id, "people", robert.id, { ssn: "12345" }, actor), /9 digits/);
  setDataKey(null);
  assert.throws(() => est.update(h.id, "people", robert.id, { ssn: "123-45-6789" }, actor), /ESTATE_DATA_KEY/);
});

test("portal links expire and are replaced", () => {
  const { est, h } = setup();
  const { token } = est.newPortalToken(h.id);
  assert.equal(est.householdByToken(token), h.id);
  est.newPortalToken(h.id);
  assert.throws(() => est.householdByToken(token), /expired or is not valid/);
});
