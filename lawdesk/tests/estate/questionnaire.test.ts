import { test } from "node:test";
import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { setup, TODAY } from "./helpers.ts";
import { matchPath, type Route } from "../../src/http.ts";
import { routes } from "../../src/estate/routes.ts";
import * as Q from "../../src/estate/questionnaire.ts";
import { BUILT_IN_SECTIONS } from "../../src/estate/questionnaire/builtin.ts";
import { seedQuestionnaire } from "../../src/estate/questionnaire/seed.ts";
import { setDocuments } from "../../src/documents/routes.ts";
import { Documents } from "../../src/documents/documents.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMessage } from "../../src/email/parse.ts";

/** Call a route like the server does, with request headers (the portal key) and a caller address. */
async function req(s: any, method: string, path: string, opts: { body?: any; token?: string; ip?: string; raw?: Buffer; userId?: number | null } = {}) {
  const url = new URL("http://x" + path);
  for (const r of routes as Route[]) {
    const params = matchPath(r.path, url.pathname);
    if (!params || r.method !== method) continue;
    const headers: Record<string, string> = {};
    if (opts.token) headers["x-portal-token"] = opts.token;
    let rq: any = { headers };
    if (opts.raw) {
      rq = Readable.from([opts.raw]);
      rq.headers = { ...headers, "content-length": String(opts.raw.length) };
    }
    return r.handler({ db: s.db, engine: s.engine, params, query: url.searchParams, body: opts.body ?? {}, userId: opts.userId ?? null, req: rq, ip: opts.ip ?? "10.0.0.1" } as any);
  }
  throw new Error(`No route ${method} ${path}`);
}

const q = () => Q.getQuestionnaire(setup().db, null);

test("the built-in questionnaire is valid and covers what a Kansas plan needs", () => {
  const clean = Q.validateSections(BUILT_IN_SECTIONS);
  assert.deepEqual(clean.map((s) => s.id), BUILT_IN_SECTIONS.map((s) => s.id));
  const keys = new Set(clean.flatMap((s) => s.questions.map((x) => x.key)));
  for (const k of ["about.dob", "about.ssn", "about.marital_status", "marriage.date", "marriage.prenup", "family.children", "fid.guardian", "fid.executor", "fid.financial", "fid.health", "health.living_will", "health.organ_donor", "funeral.disposition", "funeral.honors", "pets.has_pets", "assets.real_estate", "kansas.homestead_acres", "kansas.out_of_state", "debts.list", "digital.accounts", "digital.content_access", "documents.existing", "documents.uploads", "plan.goals"])
    assert.ok(keys.has(k), k);
  // Every group writes to a known table and only to columns it may.
  assert.ok(clean.flatMap((s) => s.questions).filter((x) => x.type === "group").every((x) => Q.GROUP_ENTITIES.includes(x.entity!)));
});

test("firm copies validate edits: bad conditions, missing names, unknown fields", () => {
  const s = setup();
  const copy = Q.createQuestionnaire(s.db, { name: "Our intake" });
  assert.equal(copy.sections.length, BUILT_IN_SECTIONS.length);
  const secs = structuredClone(copy.sections);
  secs[0].questions = secs[0].questions.filter((x) => x.key !== "about.first_name");
  assert.throws(() => Q.updateQuestionnaire(s.db, copy.id!, { sections: secs }), /first and last name/);
  const secs2 = structuredClone(copy.sections);
  secs2.push({ id: "extra", title: "Farm", questions: [{ key: "farm.crops", label: "What do you grow?", type: "text", showIf: { key: "nope.x", isTrue: true } }] });
  assert.throws(() => Q.updateQuestionnaire(s.db, copy.id!, { sections: secs2 }), /isn't in this questionnaire/);
  secs2[secs2.length - 1].questions[0].showIf = { fact: "has_real_estate" };
  (secs2[0].questions[0] as any).field = "ssn_enc";
  assert.throws(() => Q.updateQuestionnaire(s.db, copy.id!, { sections: secs2 }), /can't store/);
  (secs2[0].questions[0] as any).field = "firstName";
  const saved = Q.updateQuestionnaire(s.db, copy.id!, { sections: secs2, isDefault: true });
  assert.equal(saved.sections.at(-1)!.title, "Farm");
  assert.equal(Q.questionnaireFor(s.db, s.est.household(s.h.id)).id, copy.id, "the firm default is used");
  assert.equal(Q.listQuestionnaires(s.db).find((x) => x.builtIn)!.isDefault, false);
  Q.deleteQuestionnaire(s.db, copy.id!);
  assert.equal(Q.questionnaireFor(s.db, s.est.household(s.h.id)).builtIn, true);
});

test("conditions: marriage, children, minor children, special needs, real estate, pets", () => {
  const s = setup();
  const qq = Q.getQuestionnaire(s.db, null);
  const view = () => Q.questionnaireView(s.est, s.h.id, qq, TODAY);
  const sec = (v: any, id: string) => v.state.sections.find((x: any) => x.id === id);
  const qs = (v: any, sid: string, key: string) => sec(v, sid).questions.find((x: any) => x.key === key);
  let v = view();
  assert.equal(v.state.facts.couple, true);
  assert.equal(v.state.facts.married, true);
  assert.equal(sec(v, "guardians").visible, false);
  assert.deepEqual(qs(v, "children", "family.children").visibleFor, []);
  assert.deepEqual(qs(v, "marriage", "marriage.date").visibleFor, [s.robert.id, s.linda.id]);
  assert.deepEqual(qs(v, "marriage", "marriage.late_spouse").visibleFor, []);
  // Per-client conditions: only Robert is a veteran, so only he is asked about honors.
  Q.saveAnswers(s.est, s.h.id, qq, { [`about.veteran@${s.robert.id}`]: true, [`about.veteran@${s.linda.id}`]: false, "family.has_children": true, "pets.has_pets": true }, { actor: s.actor, today: TODAY });
  v = view();
  assert.deepEqual(qs(v, "final", "funeral.honors").visibleFor, [s.robert.id]);
  assert.deepEqual(qs(v, "children", "family.children").visibleFor, [null]);
  assert.equal(qs(v, "pets", "fid.pets").visibleFor.length, 2);
  Q.addGroupItem(s.est, s.h.id, qq, "family.children", null, { firstName: "Emma", lastName: "Hayes", dob: "2019-03-01", relatedTo: "both", specialNeeds: true }, { actor: s.actor, today: TODAY });
  v = view();
  assert.equal(v.state.facts.has_minor_children, true);
  assert.equal(sec(v, "guardians").visible, true);
  assert.equal(qs(v, "children", "family.special_needs_details").visibleFor.length, 1);
  assert.equal(qs(v, "assets", "assets.real_estate").visibleFor.length, 0);
  Q.saveAnswers(s.est, s.h.id, qq, { "assets.has_real_estate": true }, { actor: s.actor, today: TODAY });
  assert.equal(qs(view(), "assets", "kansas.homestead_acres").visibleFor.length, 1);
  // A widowed client sees the late-spouse questions; divorced shows the decree question.
  Q.saveAnswers(s.est, s.h.id, qq, { [`about.marital_status@${s.linda.id}`]: "widowed" }, { actor: s.actor, today: TODAY });
  v = view();
  assert.deepEqual(qs(v, "marriage", "marriage.late_spouse").visibleFor, [s.linda.id]);
  assert.deepEqual(qs(v, "marriage", "marriage.date").visibleFor, [s.robert.id]);
});

test("progress counts each client's answers and lists marked as none", () => {
  const s = setup();
  const qq = Q.getQuestionnaire(s.db, null);
  const pets = () => Q.questionnaireView(s.est, s.h.id, qq, TODAY).state.sections.find((x: any) => x.id === "pets");
  assert.deepEqual([pets().done, pets().total], [0, 1]);
  Q.saveAnswers(s.est, s.h.id, qq, { "pets.has_pets": true }, { actor: s.actor, today: TODAY });
  assert.deepEqual([pets().done, pets().total], [1, 5]); // has pets, notes, caretaker x2, funds
  Q.saveAnswers(s.est, s.h.id, qq, { [`fid.pets.none@${s.robert.id}`]: true }, { actor: s.actor, today: TODAY });
  assert.equal(pets().done, 2);
  const about = Q.questionnaireView(s.est, s.h.id, qq, TODAY).state.sections[0];
  assert.ok(about.done >= 4, "names and dates of birth already on file count as answered");
  assert.ok(about.missingRequired > 0);
  // A "no" is an answer, too.
  Q.saveAnswers(s.est, s.h.id, qq, { [`about.veteran@${s.robert.id}`]: false }, { actor: s.actor, today: TODAY });
  const after = Q.questionnaireView(s.est, s.h.id, qq, TODAY).state.sections[0];
  assert.equal(after.done, about.done + 1);
});

test("answers go to the right place: client record, SSN encrypted, household, free answers", () => {
  const s = setup();
  const qq = Q.getQuestionnaire(s.db, null);
  const o = { actor: s.actor, today: TODAY };
  Q.saveAnswers(s.est, s.h.id, qq, { [`about.phone@${s.robert.id}`]: "316-555-0100", [`about.ssn@${s.linda.id}`]: "900-11-2222", [`marriage.prenup@${s.robert.id}`]: true, "plan.review_reminders": "quarterly", "plan.goals": "Keep it simple", [`health.organ_donor@${s.linda.id}`]: "no" }, o);
  const b = s.est.bundle(s.h.id);
  const robert = b.people.find((p: any) => p.id === s.robert.id);
  const linda = b.people.find((p: any) => p.id === s.linda.id);
  assert.equal(robert.phone, "316-555-0100");
  assert.equal(robert.hasPrenup, true);
  assert.equal(linda.ssnLast4, "2222");
  assert.equal(JSON.stringify(b.answers).includes("900-11-2222"), false);
  assert.equal(b.household.reviewFrequency, "quarterly");
  assert.equal(b.household.nextReviewOn, "2027-03-08");
  assert.equal(b.answers["plan.goals"], "Keep it simple");
  assert.equal(b.answers[`health.organ_donor@${s.linda.id}`], "no");
  const v = Q.questionnaireView(s.est, s.h.id, qq, TODAY);
  assert.equal(v.values[`about.ssn@${s.linda.id}`], "•••-••-2222");
  assert.throws(() => Q.saveAnswers(s.est, s.h.id, qq, { "health.organ_donor": "yes" }, o), /each client|whole family|which client/);
  assert.throws(() => Q.saveAnswers(s.est, s.h.id, qq, { "plan.goals@1": "x" }, o), /whole family/);
  assert.throws(() => Q.saveAnswers(s.est, s.h.id, qq, { [`health.organ_donor@${s.linda.id}`]: "maybe" }, o), /choose one/);
  assert.throws(() => Q.saveAnswers(s.est, s.h.id, qq, { "drafting.secret_flag": "x" }, o), /Unknown question/);
  assert.throws(() => Q.saveAnswers(s.est, s.h.id, qq, { "family.children": [] }, o), /Unknown question/);
  assert.equal(Q.nextReview("annual", "2028-02-29"), "2029-02-28");
  assert.equal(Q.nextReview("semiannual", "2026-08-31"), "2027-02-28");
});

test("lists write structured records and only the fields they cover", () => {
  const s = setup();
  const qq = Q.getQuestionnaire(s.db, null);
  const o = { actor: s.actor, today: TODAY, portal: true };
  const kid = Q.addGroupItem(s.est, s.h.id, qq, "family.children", null, { firstName: "Sam", lastName: "Hayes", dob: "2010-02-02", relatedTo: "client2", deceasedOn: null, notes: "x", role: "client", position: 0 } as any, o);
  assert.equal(kid.role, "child", "the list's preset wins; 'role' isn't one of its fields");
  assert.equal(kid.relatedTo, "client2");
  const acct = Q.addGroupItem(s.est, s.h.id, qq, "assets.bank", null, { description: "Checking", institution: "Demo Bank", accountLast4: "1234", ownerPersonId: s.robert.id, ownership: "joint_survivorship", valueCents: "$12,500.50", adminStatus: "sold" } as any, o);
  assert.equal(acct.category, "bank");
  assert.equal(acct.valueCents, 1250050);
  assert.equal(acct.jointOwnerPersonId, s.linda.id, "joint ownership fills in the other client");
  assert.equal(acct.source, "client");
  assert.equal(acct.adminStatus, "held");
  assert.throws(() => Q.addGroupItem(s.est, s.h.id, qq, "assets.bank", null, { description: "x", accountLast4: "123456789" }, o), /last four/);
  assert.throws(() => Q.addGroupItem(s.est, s.h.id, qq, "assets.bank", null, { description: "x", ownerPersonId: kid.id }, o), /one of the clients/);
  // A fiduciary named as someone new creates the person.
  const ex = Q.addGroupItem(s.est, s.h.id, qq, "fid.executor", s.robert.id, { personId: { newPerson: { firstName: "Pat", lastName: "Lee", relationship: "friend" } }, rank: "2" }, o);
  assert.equal(ex.role, "executor");
  assert.equal(ex.forPersonId, s.robert.id);
  assert.equal(ex.rank, 2);
  const pat = s.est.get(s.h.id, "people", ex.personId);
  assert.equal(pat.role, "fiduciary");
  assert.throws(() => Q.addGroupItem(s.est, s.h.id, qq, "fid.executor", kid.id, { personId: pat.id, rank: "1" }, o), /which client/);
  // Beneficiaries: the role must be one of the list's own.
  assert.throws(() => Q.addGroupItem(s.est, s.h.id, qq, "beneficiaries.others", null, { role: "spouse", firstName: "X" }, o), /choose one of the options/);
  const church = Q.addGroupItem(s.est, s.h.id, qq, "beneficiaries.others", null, { role: "charity", organization: "Demo Food Bank" }, o);
  // Items from one list can't be changed through another, and clients can't be removed.
  assert.throws(() => Q.updateGroupItem(s.est, s.h.id, qq, "family.children", church.id, { firstName: "Y" }, o), /Not found/);
  assert.throws(() => Q.removeGroupItem(s.est, s.h.id, qq, "beneficiaries.others", s.robert.id, o), /Not found/);
  Q.updateGroupItem(s.est, s.h.id, qq, "family.children", kid.id, { firstName: "Samuel" }, o);
  assert.equal(s.est.get(s.h.id, "people", kid.id).firstName, "Samuel");
  Q.removeGroupItem(s.est, s.h.id, qq, "assets.bank", acct.id, o);
  assert.equal(s.est.list(s.h.id, "assets").length, 0);
  const v = Q.questionnaireView(s.est, s.h.id, qq, TODAY, { portal: true });
  assert.deepEqual(Object.keys(v.groups["family.children"][0]).sort(), ["deceasedOn", "dob", "email", "firstName", "id", "lastName", "middleName", "name", "notes", "phone", "relatedTo", "relationship", "specialNeeds"].sort());
  assert.equal(v.groups[`fid.executor@${s.robert.id}`].length, 1);
});

test("couples: per-client answers side by side, with the household answer as a fallback", () => {
  const s = setup();
  const qq = Q.getQuestionnaire(s.db, null);
  s.est.setAnswers(s.h.id, { "funeral.disposition": "burial" }, s.actor);
  Q.saveAnswers(s.est, s.h.id, qq, { [`funeral.disposition@${s.linda.id}`]: "cremation" }, { actor: s.actor, today: TODAY });
  const v = Q.questionnaireView(s.est, s.h.id, qq, TODAY);
  assert.equal(v.values[`funeral.disposition@${s.robert.id}`], "burial");
  assert.equal(v.values[`funeral.disposition@${s.linda.id}`], "cremation");
  assert.deepEqual(v.clients.map((c: any) => c.firstName), ["Robert", "Linda"]);
});

test("portal: the link opens only its own file; bad, expired and revoked links are refused and rate-limited", async () => {
  const s = setup();
  const other = s.est.createHousehold({ name: "Other family", clients: [{ firstName: "Olga", lastName: "Other" }] }, s.actor);
  const olga = s.est.clients(other.id)[0];
  const otherKid = s.est.create(other.id, "people", { role: "child", firstName: "Oz", lastName: "Other" }, s.actor);
  const link: any = await req(s, "POST", `/estate/households/${s.h.id}/portal-link`, { body: { days: 10 }, userId: s.jordan });
  const token = link.url.split("#")[1];
  assert.ok(link.url.includes("/portal.html#"));
  const v: any = await req(s, "GET", "/estate/portal", { token });
  assert.equal(v.household.name, "Robert and Linda Hayes");
  assert.equal(v.household.id, undefined, "no internal ids or staff fields");
  assert.equal(JSON.stringify(v).includes("Olga"), false);
  await assert.rejects(req(s, "GET", "/estate/portal", {}), /expired or is not valid/);
  await assert.rejects(req(s, "GET", "/estate/portal", { token: token + "x" }), /expired or is not valid/);
  // Another household's people and rows are refused.
  await assert.rejects(req(s, "PUT", "/estate/portal/answers", { token, body: { values: { [`about.phone@${olga.id}`]: "1" } } }), /which client/);
  await assert.rejects(req(s, "PATCH", `/estate/portal/groups/family.children/${otherKid.id}`, { token, body: { item: { firstName: "Hacked" } } }), /Not found/);
  await assert.rejects(req(s, "DELETE", `/estate/portal/groups/family.children/${otherKid.id}`, { token }), /Not found/);
  await assert.rejects(req(s, "POST", "/estate/portal/groups/fid.executor", { token, body: { clientId: s.robert.id, item: { personId: otherKid.id, rank: "1" } } }), /isn't in your file/);
  assert.equal(s.est.get(other.id, "people", otherKid.id).firstName, "Oz");
  // A save moves the file to "Client filling in"; submit marks it submitted and logs it.
  const saved: any = await req(s, "PUT", "/estate/portal/answers", { token, body: { values: { "plan.goals": "Avoid probate", [`about.ssn@${s.robert.id}`]: "900-12-3456" } } });
  assert.equal(saved.household.status, "in_progress");
  assert.equal(JSON.stringify(saved).includes("3456"), true);
  assert.equal(JSON.stringify(saved).includes("900-12"), false, "an SSN is only ever echoed as the last four");
  const a: any = s.db.prepare("SELECT updated_by_client FROM estate_answers WHERE key = 'plan.goals'").get();
  assert.equal(a.updated_by_client, 1);
  const sub: any = await req(s, "POST", "/estate/portal/submit", { token });
  assert.equal(sub.household.status, "submitted");
  assert.ok(sub.household.submittedAt);
  assert.ok(s.est.accessLog(s.h.id).some((l: any) => l.action === "portal_submit" && l.viaPortal === 1));
  // Expired and revoked links stop working.
  s.db.prepare("UPDATE estate_households SET portal_token_expires = ? WHERE id = ?").run("2000-01-01T00:00:00Z", s.h.id);
  await assert.rejects(req(s, "GET", "/estate/portal", { token }), /expired/);
  const link2: any = await req(s, "POST", `/estate/households/${s.h.id}/portal-link`, { userId: s.jordan });
  await req(s, "DELETE", `/estate/households/${s.h.id}/portal-link`, { userId: s.jordan });
  await assert.rejects(req(s, "GET", "/estate/portal", { token: link2.url.split("#")[1] }), /expired or is not valid/);
  // Too many bad links from one address: refused for a while, even with a good link.
  const link3: any = await req(s, "POST", `/estate/households/${s.h.id}/portal-link`, { userId: s.jordan });
  for (let i = 0; i < 20; i++) await assert.rejects(req(s, "GET", "/estate/portal", { token: "guess" + i, ip: "10.9.9.9" }));
  await assert.rejects(req(s, "GET", "/estate/portal", { token: link3.url.split("#")[1], ip: "10.9.9.9" }), /Too many attempts/);
  await req(s, "GET", "/estate/portal", { token: link3.url.split("#")[1], ip: "10.1.1.1" });
});

test("portal uploads go to the vault, marked as from the client", async () => {
  const s = setup();
  setDocuments(s.db, new Documents(s.db, { dir: mkdtempSync(join(tmpdir(), "estq-")) }));
  const { token } = s.est.newPortalToken(s.h.id);
  const v: any = await req(s, "POST", "/estate/portal/upload?name=old-will.pdf&kind=will&title=Old%20will", { token, raw: Buffer.from("%PDF-1.4\n%demo\n") });
  assert.equal(v.groups["documents.uploads"].length, 1);
  const item = s.est.list(s.h.id, "vault")[0];
  assert.equal(item.uploadedByClient, true);
  assert.equal(item.kind, "will");
  assert.ok(item.documentId);
  assert.ok(s.est.household(s.h.id).matterId, "a matter was opened to hold the file");
  assert.ok(s.est.accessLog(s.h.id).some((l: any) => l.action === "portal_upload"));
});

test("invite email is queued with the link; review reminders and the due list", async () => {
  const s = setup();
  await assert.rejects(req(s, "POST", `/estate/households/${s.h.id}/portal-invite`, { userId: s.jordan }), /email address/);
  s.est.update(s.h.id, "people", s.robert.id, { email: "robert@example.com" }, s.actor);
  const r: any = await req(s, "POST", `/estate/households/${s.h.id}/portal-invite`, { userId: s.jordan, body: { message: "Looking forward to meeting you." } });
  assert.deepEqual(r.to, ["robert@example.com"]);
  const row: any = s.db.prepare("SELECT kind, subject, raw, sensitive FROM email_outbox WHERE id = ?").get(r.queued);
  assert.equal(row.kind, "estate_portal_invite");
  assert.equal(row.sensitive, 1);
  assert.ok(parseMessage(Buffer.from(row.raw)).text!.includes(r.url), "the email carries the link");
  assert.ok(s.est.accessLog(s.h.id).some((l: any) => l.action === "invite_sent"));
  await req(s, "PUT", `/estate/households/${s.h.id}/review`, { userId: s.jordan, body: { frequency: "semiannual", nextReviewOn: "2026-12-20" } });
  const due: any = await req(s, "GET", "/estate/reviews-due", { userId: s.jordan });
  assert.equal(due[0].id, s.h.id);
  await req(s, "PUT", `/estate/households/${s.h.id}/review`, { userId: s.jordan, body: { frequency: "off" } });
  assert.equal(((await req(s, "GET", "/estate/reviews-due", { userId: s.jordan })) as any).length, 0);
});

test("demo seed: Hayes complete, Reyes part-way with a working link", () => {
  const s = setup();
  // The Hayes file from the shared set-up is enough for the seed's Hayes half once it has the base seed's people.
  const { db, est } = s;
  const hayesKids = [est.create(s.h.id, "people", { role: "child", firstName: "Sarah", lastName: "Hayes-Ortiz", dob: "1990-02-11" }, s.actor)];
  void hayesKids;
  est.createHousehold({ name: "Daniel Reyes", clients: [{ firstName: "Daniel", lastName: "Reyes", email: "daniel.reyes@example.com", dob: "1985-11-02", maritalStatus: "single" }] }, s.actor);
  const out: any = seedQuestionnaire(db, { today: TODAY, hayes: s.h.id, users: { jordan: s.jordan } });
  assert.equal(est.householdByToken(out.reyesPortalToken), out.reyes);
  const qq = Q.getQuestionnaire(db, null);
  const r = Q.questionnaireView(est, out.reyes, qq, TODAY);
  assert.equal(r.household.status, "in_progress");
  assert.ok(r.state.percent > 5 && r.state.percent < 60, `Reyes is part-way (${r.state.percent}%)`);
  assert.equal(r.state.facts.has_minor_children, true);
  const h = Q.questionnaireView(est, s.h.id, qq, TODAY);
  assert.ok(h.state.percent > 40, `Hayes is well along (${h.state.percent}%)`);
});
