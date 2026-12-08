import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, call, TODAY } from "./helpers.ts";
import { expand, interpolate, plainText, BLANK, kansasCounty, KANSAS_COUNTIES, moneyWords, numberWords, ordinal } from "../../src/estate/drafting/engine.ts";
import { buildModel } from "../../src/estate/drafting/model.ts";
import { validate, witnessProblems } from "../../src/estate/drafting/validators.ts";
import { electiveSharePct } from "../../src/estate/drafting/rules.ts";
import { Drafting } from "../../src/estate/drafting/service.ts";
import { TEMPLATES } from "../../src/estate/drafting/templates/index.ts";
import { TOD_NOTICE_1, TOD_NOTICE_2 } from "../../src/estate/drafting/templates/tod_deed.ts";
import { readZip } from "../../src/documents/zip.ts";
import { Documents } from "../../src/documents/documents.ts";
import { setDocuments } from "../../src/documents/routes.ts";
import { draftingRoutes } from "../../src/estate/routes/drafting.ts";
import { DRAFT_TYPES } from "../../src/estate/schema.ts";

/** A fuller client file: children (one a minor), fiduciaries, gifts, a farm with and without a legal description. */
function plan() {
  const s = setup();
  const { est, h, robert, linda, actor, db } = s;
  const p = (x: any) => est.create(h.id, "people", x, actor);
  est.update(h.id, "people", robert.id, { middleName: "James", address: { line1: "1420 N Oak St", city: "Wichita", state: "KS", zip: "67203", county: "Sedgwick" } }, actor);
  const sarah = p({ role: "child", firstName: "Sarah", lastName: "Ortiz", dob: "1990-02-11", relationship: "daughter" });
  const sam = p({ role: "child", firstName: "Sam", lastName: "Hayes", dob: "2015-05-05", relationship: "son" });
  const church = p({ role: "charity", organization: "First Church (demo)", relatedTo: "none" });
  const f = (x: any) => est.create(h.id, "fiduciaries", x, actor);
  f({ forPersonId: robert.id, role: "executor", personId: linda.id, rank: 1 });
  f({ forPersonId: robert.id, role: "executor", personId: sarah.id, rank: 2 });
  f({ forPersonId: robert.id, role: "financial_agent", personId: linda.id, rank: 1 });
  f({ forPersonId: robert.id, role: "healthcare_agent", personId: linda.id, rank: 1 });
  f({ forPersonId: robert.id, role: "guardian_minor", personId: sarah.id, rank: 1 });
  const g = (x: any) => est.create(h.id, "gifts", { forPersonId: robert.id, ...x }, actor);
  g({ kind: "residuary", beneficiaryPersonId: linda.id, sharePct: 100, perStirpes: false });
  g({ kind: "contingent_residuary", beneficiaryPersonId: sarah.id, sharePct: 50, perStirpes: true });
  g({ kind: "contingent_residuary", beneficiaryPersonId: sam.id, sharePct: 50, perStirpes: true });
  g({ kind: "cash", beneficiaryPersonId: church.id, amountCents: 1000000 });
  const farm = est.create(h.id, "assets", { category: "real_estate", description: "Farm, Harvey County", ownership: "individual", ownerPersonId: robert.id, county: "Harvey", legalDescription: "The Northeast Quarter of Section 12, Township 23 South, Range 1 West (demo)", valueCents: 42000000 }, actor);
  const home = est.create(h.id, "assets", { category: "real_estate", description: "Home", ownership: "joint_survivorship", ownerPersonId: robert.id, jointOwnerPersonId: linda.id, county: "Sedgwick", isHomestead: true }, actor);
  est.create(h.id, "digital", { category: "email", service: "Gmail", ownerPersonId: robert.id, allowContentDisclosure: true }, actor);
  // Sign-in accounts: Jordan is an attorney; Sam the paralegal is staff.
  const staff = s.engine.addUser("Sam Staff", "paralegal", "sam@example.test");
  const acct = db.prepare("INSERT INTO auth_accounts (user_id, email, role, password_hash, created_at) VALUES (?,?,?,?,?)");
  acct.run(s.jordan, "jordan@example.test", "attorney", "x", Date.now());
  acct.run(staff, "sam@example.test", "staff", "x", Date.now());
  const dir = mkdtempSync(join(tmpdir(), "ld-draft-"));
  const docs = new Documents(db, { dir, today: () => TODAY });
  setDocuments(db, docs);
  const d = new Drafting(db, { today: () => TODAY });
  return { ...s, sarah, sam, church, farm, home, staff, d, docs };
}

const bodyText = (db: any, id: number) => plainText(JSON.parse((db.prepare("SELECT blocks FROM estate_draft_meta WHERE draft_id = ?").get(id) as any).blocks));

// ------------------------------------------------------------------ engine

test("template engine: merge fields, filters, conditionals, loops and missing values", () => {
  const missing = new Set<string>();
  const scope = { amt: 1000000, kids: [{ name: "Ann" }, { name: "Ben" }, { name: "Cy" }], one: [{ name: "Ann" }], c: "sedgwick county", p: { name: "Pat Doe" }, q: { name: "Quinn Roe", pronoun: "she" } };
  assert.equal(interpolate("{{amt|money}}", scope, missing), "$10,000.00");
  assert.equal(interpolate("{{amt|moneywords}}", scope, missing), "Ten Thousand Dollars ($10,000.00)");
  assert.equal(interpolate("{{kids|countpl:child:children}}; {{one|countpl:child:children}}", scope, missing), "three children; one child");
  assert.equal(interpolate("{{kids|names}}", scope, missing), "Ann, Ben, and Cy");
  assert.equal(interpolate("{{c|county}}", scope, missing), "Sedgwick County, Kansas");
  // No stored pronoun: the name is used, never a guessed gender.
  assert.equal(interpolate("{{p|poss}} share; {{p|subj}}", scope, missing), "Pat Doe's share; Pat Doe");
  assert.equal(interpolate("{{q|poss}} share; {{q|subj}}", scope, missing), "her share; she");
  assert.equal(interpolate("Executor: {{nobody.name}}", scope, missing), `Executor: ${BLANK}`);
  assert.deepEqual([...missing], ["nobody.name"]);
  const r = expand(
    [
      { t: "if", when: "kids", then: [{ t: "p", text: "Has {{kids|count}}" }], else: [{ t: "p", text: "None" }] },
      { t: "each", of: "kids", as: "k", body: [{ t: "p", text: "{{$n}}. {{k.name}}" }] },
      { t: "if", when: (s) => s.amt > 5, then: [{ t: "p", text: () => "literal {{not.a.field}}" }] },
    ],
    scope,
  );
  assert.deepEqual(r.blocks.map((b: any) => b.text), ["Has 3", "1. Ann", "2. Ben", "3. Cy", "literal {{not.a.field}}"]);
  assert.equal(numberWords(1234), "one thousand two hundred thirty-four");
  assert.equal(ordinal(2), "second");
  assert.equal(moneyWords(150), "One Dollar and 50/100 ($1.50)");
  assert.equal(KANSAS_COUNTIES.length, 105);
  assert.equal(kansasCounty("McPherson County, Kansas"), "McPherson");
  assert.equal(kansasCounty("Jackson County, Missouri"), null);
});

// ------------------------------------------------------------------ documents

test("every document type generates without undefined/null/NaN and with its required parts", () => {
  const { d, h, robert, db, actor, farm } = plan();
  const drafts = d.generate(h.id, { personId: robert.id, types: DRAFT_TYPES.filter((t) => t !== "tod_deed") as string[] }, actor);
  drafts.push(...d.generate(h.id, { personId: robert.id, types: ["tod_deed"], assetIds: [farm.id] }, actor));
  assert.equal(drafts.length, DRAFT_TYPES.length);
  const text: Record<string, string> = {};
  for (const x of drafts) {
    const t = bodyText(db, x.id);
    text[x.docType] = t;
    assert.doesNotMatch(t, /undefined|\bnull\b|NaN|\[object/, `${x.docType} has a bad value`);
    assert.doesNotMatch(x.body, /undefined|\bnull\b|NaN|\[object/, `${x.docType} HTML has a bad value`);
    assert.match(x.body, /DRAFT FOR ATTORNEY REVIEW/);
    assert.ok(x.templateVersion);
  }
  for (const t of ["will", "pour_over_will"]) {
    const w = text[t];
    const lastArticle = w.lastIndexOf("GENERAL PROVISIONS");
    const testator = w.indexOf("Testator", lastArticle);
    assert.ok(lastArticle > 0 && testator > lastArticle, "testator signs at the end, after the last article");
    assert.ok(w.indexOf("Witness 1", testator) > testator && w.indexOf("Witness 2", testator) > testator, "two witness lines after the signature");
    assert.match(w, /SELF-PROVING AFFIDAVIT/);
    assert.match(w, /\[Insert the statutory text of K\.S\.A\. 59-606 from https:\/\/ksrevisor\.gov/);
    assert.match(w, /Ten Thousand Dollars \(\$10,000\.00\) to First Church \(demo\), or its successor organization/);
    assert.match(w, /GUARDIAN AND CONSERVATOR FOR MINOR CHILDREN[\s\S]*Sarah Ortiz/);
    assert.match(w, /K\.S\.A\. 58-4801 et seq\./);
    assert.match(w, /content of my electronic communications/);
  }
  assert.match(text.pour_over_will, /Robert James Hayes Revocable Trust/);
  for (const t of ["financial_poa", "tod_deed", "revocable_trust"]) assert.match(text[t], /This record was acknowledged before me on .* by Robert James Hayes\./, `${t} has a notary block`);
  for (const t of ["healthcare_poa", "living_will"]) {
    assert.match(text[t], /Witness 1[\s\S]*Witness 2[\s\S]*\(OR\) NOTARY[\s\S]*acknowledged before me/);
  }
  assert.match(text.financial_poa, /This is a durable power of attorney and the authority of my attorney in fact shall not terminate if I become disabled/);
  assert.match(text.financial_poa, /This durable power of attorney shall become effective immediately\./);
  assert.match(text.tod_deed, /Robert James Hayes as owner transfers on death to Linda Hayes, as grantee beneficiary, the following described interest in real estate:/);
  assert.ok(text.tod_deed.includes(TOD_NOTICE_1) && text.tod_deed.includes(TOD_NOTICE_2));
  assert.match(text.tod_deed, /Northeast Quarter of Section 12/);
  assert.match(text.living_will, /^DECLARATION\nDeclaration made this ___________ day of ______ \(month, year\)\./);
  assert.match(text.small_estate_affidavit, /Judicial Council/);
  assert.match(text.funding_letter, /Farm, Harvey County\. We will prepare a deed/);
  assert.match(text.execution_instructions, /Kansas UETA does not apply to wills/);
  // A springing POA uses the statute's sample (B).
  const spring = d.generate(h.id, { personId: robert.id, types: ["financial_poa"], options: { poaEffective: "springing" } }, actor)[0];
  assert.match(bodyText(db, spring.id), /when effective, shall not terminate or be void or voidable if I am or become disabled/);
  // Every template lists its sources.
  for (const t of Object.values(TEMPLATES)) assert.ok(t.sources.length && t.version, t.type);
});

// ------------------------------------------------------------------ validators

test("validators: shares, missing fiduciaries, minors, elective share, designations, real estate", () => {
  const { est, h, robert, linda, sarah, sam, actor, farm } = plan();
  const m0 = buildModel(est.bundle(h.id), robert.id, TODAY);
  const codes0 = validate(m0).map((w) => w.code);
  assert.ok(!codes0.includes("no_executor"));
  assert.ok(!codes0.includes("residue_total"));
  assert.ok(codes0.includes("witness_beneficiary"));
  assert.ok(!codes0.includes("elective_share"), "spouse takes the residue");

  const gifts = est.list(h.id, "gifts");
  est.update(h.id, "gifts", gifts.find((g: any) => g.kind === "residuary").id, { beneficiaryPersonId: sarah.id, sharePct: 60 }, actor);
  est.create(h.id, "gifts", { forPersonId: robert.id, kind: "specific", beneficiaryPersonId: sam.id, description: "Coin collection" }, actor);
  est.update(h.id, "assets", farm.id, { legalDescription: "" }, actor);
  est.create(h.id, "assets", { category: "real_estate", description: "Lake cabin", ownership: "individual", ownerPersonId: robert.id, address: { city: "Branson", state: "MO" } }, actor);
  est.create(h.id, "assets", { category: "retirement", description: "IRA", ownership: "beneficiary_designation", ownerPersonId: robert.id, designations: [{ personId: est.create(h.id, "people", { role: "other", firstName: "Old", lastName: "Friend" }, actor).id, kind: "primary", pct: 100 }] }, actor);
  for (const f of est.list(h.id, "fiduciaries").filter((x: any) => x.role === "executor" || x.role === "guardian_minor")) est.remove(h.id, "fiduciaries", f.id);
  const m = buildModel(est.bundle(h.id), robert.id, TODAY);
  const ws = validate(m);
  const has = (code: string) => ws.find((w) => w.code === code);
  assert.equal(has("residue_total")?.level, "error");
  assert.match(has("residue_total")!.message, /60%/);
  assert.equal(has("no_executor")?.level, "error");
  assert.equal(has("no_guardian")?.level, "error");
  assert.match(has("minor_outright")!.message, /Sam Hayes is 11/);
  assert.match(has("elective_share")!.message, /Linda Hayes receives nothing[\s\S]*50% of the augmented estate/);
  assert.equal(has("elective_share")!.cite, "K.S.A. 59-6a201 et seq.; 59-6a202");
  assert.match(has("designation_outside_plan")!.message, /Old Friend/);
  assert.equal(has("no_legal_description")?.level, "error");
  assert.match(has("out_of_state")!.message, /ancillary probate/);
  assert.ok(has("homestead"));
  assert.equal(electiveSharePct(0.5), 0);
  assert.equal(electiveSharePct(10), 30);
  assert.equal(electiveSharePct(12), 38);
  assert.equal(electiveSharePct(40), 50);
  // Witness who is a beneficiary (59-604), and a relative witnessing a living will (65-28,103).
  assert.match(witnessProblems(m, "will", ["Sarah Ortiz", "Pat Neighbor"])[0], /59-604/);
  assert.deepEqual(witnessProblems(m, "will", ["Pat Neighbor", "Lee Clerk"]), []);
  assert.deepEqual(witnessProblems(m, "will", ["Sarah Ortiz", "Pat Neighbor", "Lee Clerk"]), [], "two other disinterested witnesses cure it");
  assert.match(witnessProblems(m, "living_will", ["Linda Hayes", "Pat Neighbor"])[0], /65-28,103/);
  void linda;
});

// ------------------------------------------------------------------ approval, staleness, status, files

test("only an attorney can approve; approval removes the DRAFT header and needs acknowledgments", () => {
  const { d, h, robert, staff, jordan } = plan();
  const [will] = d.generate(h.id, { personId: robert.id, types: ["will"] }, { userId: jordan });
  assert.throws(() => d.approve(h.id, will.id, { userId: staff }, { acknowledgeWarnings: true, acknowledgePlaceholders: true }), /Only an attorney/);
  assert.throws(() => d.approve(h.id, will.id, { userId: jordan }, {}), /statutory text|warnings/);
  const ok = d.approve(h.id, will.id, { userId: jordan }, { acknowledgeWarnings: true, acknowledgePlaceholders: true });
  assert.equal(ok.status, "attorney_approved");
  assert.equal(ok.approvedBy, jordan);
  assert.ok(ok.approvedAt);
  assert.doesNotMatch(ok.body, /DRAFT FOR ATTORNEY REVIEW|Attorney note/);
  assert.match(ok.body, /data-placeholder/, "placeholders stay visible until replaced");
  // Staff can't return it to draft either.
  assert.throws(() => d.setStatus(h.id, will.id, "draft", { userId: staff }), /Only an attorney/);
  // The approve route is limited to attorneys and administrators at the server.
  const route = draftingRoutes.find((r) => r.path.endsWith("/approve"))!;
  assert.deepEqual(route.roles, ["admin", "attorney"]);
});

test("stale drafts are detected after the client file changes, and regenerating clears it", () => {
  const { d, est, h, robert, sarah, actor, jordan } = plan();
  const [poa] = d.generate(h.id, { personId: robert.id, types: ["financial_poa"] }, actor);
  assert.equal(d.get(h.id, poa.id).stale, false);
  est.update(h.id, "people", robert.id, { notes: "called on Tuesday" }, actor); // notes are part of the file
  est.touch(h.id); // timestamps alone never make a draft stale
  const fid = est.list(h.id, "fiduciaries").find((f: any) => f.role === "financial_agent");
  est.update(h.id, "fiduciaries", fid.id, { personId: sarah.id }, actor);
  const stale = d.get(h.id, poa.id);
  assert.equal(stale.stale, true);
  assert.throws(() => d.approve(h.id, poa.id, { userId: jordan }, { acknowledgeWarnings: true, acknowledgePlaceholders: true }), /changed after this draft/);
  const fresh = d.regenerate(h.id, poa.id, actor);
  assert.equal(fresh.id, poa.id, "a draft is regenerated in place");
  assert.equal(fresh.stale, false);
  assert.match(fresh.body, /appoints Sarah Ortiz/);
  // Regenerating an approved document makes a new draft and keeps the approved one.
  d.approve(h.id, poa.id, { userId: jordan }, { acknowledgeWarnings: true, acknowledgePlaceholders: true });
  const next = d.regenerate(h.id, poa.id, actor);
  assert.notEqual(next.id, poa.id);
  assert.equal(d.get(h.id, poa.id).status, "attorney_approved");
  d.approve(h.id, next.id, { userId: jordan }, { acknowledgeWarnings: true, acknowledgePlaceholders: true });
  assert.equal(d.get(h.id, poa.id).status, "superseded");
});

test("status flow and execution checklist: signing needs the checklist, witnesses and a clean witness check", () => {
  const { d, h, robert, jordan, staff } = plan();
  const [will] = d.generate(h.id, { personId: robert.id, types: ["will"] }, { userId: jordan });
  assert.throws(() => d.updateExecution(h.id, will.id, { items: { testator_signed: true } }, { userId: staff }), /after the attorney approves/);
  assert.throws(() => d.setStatus(h.id, will.id, "signed", { userId: staff }), /can't be marked signed/);
  d.approve(h.id, will.id, { userId: jordan }, { acknowledgeWarnings: true, acknowledgePlaceholders: true });
  d.setStatus(h.id, will.id, "sent_for_signing", { userId: staff });
  assert.throws(() => d.setStatus(h.id, will.id, "signed", { userId: staff }), /Finish the execution checklist/);
  const items = Object.fromEntries(["id_checked", "testator_signed", "witness_1", "witness_2", "witnesses_disinterested"].map((k) => [k, true]));
  const r = d.updateExecution(h.id, will.id, { items, signedOn: TODAY, witnesses: ["Sarah Ortiz", "Pat Neighbor"] }, { userId: staff });
  assert.match(r.witnessProblems[0], /Sarah Ortiz takes under the will/);
  assert.throws(() => d.setStatus(h.id, will.id, "signed", { userId: staff }), /59-604/);
  d.updateExecution(h.id, will.id, { witnesses: ["Lee Clerk", "Pat Neighbor"] }, { userId: staff });
  const signed = d.setStatus(h.id, will.id, "signed", { userId: staff });
  assert.equal(signed.status, "signed");
  assert.ok(signed.events.some((e: any) => e.action === "approved" && e.userId === jordan));
  // E-signature is never offered for a will.
  assert.match(signed.requirements.eSignBlocked, /16-1603/);
});

test("Word output is a valid package, and an approved draft is saved to a matter (opened if missing)", async () => {
  const { d, h, robert, jordan, db, engine, docs, farm, est } = plan();
  const [deed] = d.generate(h.id, { personId: robert.id, types: ["tod_deed"], assetIds: [farm.id] }, { userId: jordan });
  const f = d.docx(h.id, deed.id);
  assert.match(f.filename, /\(DRAFT\)\.docx$/);
  const entries = readZip(f.data);
  const names = entries.map((e) => e.name);
  for (const n of ["[Content_Types].xml", "_rels/.rels", "word/document.xml", "word/styles.xml", "word/_rels/document.xml.rels", "word/footer1.xml"]) assert.ok(names.includes(n), n);
  const xml = entries.find((e) => e.name === "word/document.xml")!.data.toString("utf8");
  assert.match(xml, /^<\?xml/);
  assert.match(xml, /THIS TRANSFER ON DEATH DEED IS REVOCABLE/);
  assert.match(xml, /DRAFT FOR ATTORNEY REVIEW/);
  assert.match(xml, /w:before="2880"/, "2 inches of space + the 1-inch margin = 3-inch top on page 1");
  assert.equal((xml.match(/<w:p>/g) ?? []).length, (xml.match(/<\/w:p>/g) ?? []).length);
  assert.throws(() => d.saveToDocuments(h.id, deed.id, { userId: jordan }, { docs, engine }), /attorney-approved/);
  d.approve(h.id, deed.id, { userId: jordan }, { acknowledgeWarnings: true, acknowledgePlaceholders: true });
  assert.equal(est.household(h.id).matterId, null);
  const saved = await call(db, engine, "POST", `/estate/households/${h.id}/drafts/${deed.id}/save`, { html: true }, jordan);
  assert.equal(saved.createdMatter, true);
  assert.equal(est.household(h.id).matterId, saved.matterId);
  assert.match(saved.document.name, /Transfer-on-death deed.*\.docx$/);
  assert.equal(saved.document.mime, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  const approvedXml = readZip(docs.download(saved.document.id).data).find((e) => e.name === "word/document.xml")!.data.toString("utf8");
  assert.doesNotMatch(approvedXml, /DRAFT FOR ATTORNEY REVIEW|Attorney note/);
  assert.equal(d.get(h.id, deed.id).documentId, saved.document.id);
  // The download route sends the file as an attachment.
  const resp: any = await call(db, engine, "GET", `/estate/households/${h.id}/drafts/${deed.id}/docx`, {}, jordan);
  assert.equal(resp.__raw, true);
  assert.match(resp.headers["Content-Disposition"], /attachment/);
});

test("user text can't inject markup or template fields into a draft", () => {
  const { d, est, h, robert, actor, db } = plan();
  est.update(h.id, "people", robert.id, { firstName: "<script>alert(1)</script>{{client.name}}" }, actor);
  const [will] = d.generate(h.id, { personId: robert.id, types: ["will"] }, actor);
  assert.doesNotMatch(will.body, /<script>/);
  assert.match(will.body, /&lt;script&gt;/);
  assert.match(bodyText(db, will.id), /\{\{client\.name\}\}/, "kept as literal text, not merged");
});

test("the demo seed drafts Robert Hayes's will, powers of attorney, living will and farm TOD deed", async () => {
  const { seedEstate } = await import("../../src/estate/seed.ts");
  const s = setup();
  const ids = seedEstate(s.db, { today: TODAY, users: { jordan: s.jordan } });
  const list = new Drafting(s.db, { today: () => TODAY }).list(ids.hayes);
  assert.deepEqual(list.map((x) => x.docType).sort(), ["financial_poa", "healthcare_poa", "living_will", "tod_deed", "will"]);
  assert.ok(list.every((x) => x.status === "draft" && !x.stale));
  assert.match(list.find((x) => x.docType === "tod_deed")!.title, /Farmland/);
});
