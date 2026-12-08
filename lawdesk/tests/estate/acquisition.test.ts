// Data acquisition: document parsers on realistic text, PDF text, CSV presets, password-manager
// formats, proposal review (accept writes with source + source_ref, reject writes nothing),
// county records, Plaid and the AI adapter with fetch mocked (never called for real).
import { test } from "node:test";
import assert from "node:assert/strict";
import { deflateSync } from "node:zlib";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, call } from "./helpers.ts";
import { setDataKey } from "../../src/estate/crypto.ts";
import { Documents } from "../../src/documents/documents.ts";
import { setDocuments } from "../../src/documents/routes.ts";
import { buildPdf } from "../../src/documents/seed.ts";
import { Vault, setSetting } from "../../src/estate/vault.ts";
import * as S from "../../src/estate/acquisition/samples.ts";
import { classifyDocument, extractFromText, deedFacts, willFacts, statementDate } from "../../src/estate/acquisition/extract.ts";
import { pdfText } from "../../src/estate/acquisition/pdf-text.ts";
import { csvToProposals, classify } from "../../src/estate/acquisition/csv-import.ts";
import { passwordExportToProposals, detectFormat, categorize } from "../../src/estate/acquisition/passwords.ts";
import { parseCents, parseDate } from "../../src/estate/acquisition/money.ts";
import { Acquisitions } from "../../src/estate/acquisition/proposals.ts";
import { aiExtract } from "../../src/estate/acquisition/ai.ts";
import { Plaid, plaidToProposals } from "../../src/estate/acquisition/plaid.ts";
import { countyLinks } from "../../src/estate/acquisition/county.ts";
import { acquisitionHooks } from "../../src/estate/routes/acquisition.ts";

// ------------------------------------------------------------------ small parsers
test("money and dates parse without floats", () => {
  assert.equal(parseCents("$1,234.56"), 123456);
  assert.equal(parseCents("(1,234.56)"), -123456);
  assert.equal(parseCents("-$0.07"), -7);
  assert.equal(parseCents("19.999"), 2000);
  assert.equal(parseCents("0.1"), 10);
  assert.equal(parseCents("--"), null);
  assert.equal(parseCents("abc"), null);
  assert.equal(parseDate("10/31/2026"), "2026-10-31");
  assert.equal(parseDate("October 31, 2026"), "2026-10-31");
  assert.equal(parseDate("Sept 3 2026"), "2026-09-03");
  assert.equal(parseDate("2/30/2026"), null);
});

// ------------------------------------------------------------------ document rules
test("bank statement: institution, last 4, ending balance, statement date, POD", () => {
  assert.equal(classifyDocument(S.SAMPLE_BANK_STATEMENT), "bank_statement");
  const r = extractFromText(S.SAMPLE_BANK_STATEMENT);
  assert.equal(r.proposals.length, 1);
  const p = r.proposals[0];
  assert.equal(p.kind, "asset");
  assert.deepEqual(
    { c: p.data.category, i: p.data.institution, l: p.data.accountLast4, v: p.data.valueCents, d: p.data.valueAsOf, o: p.data.ownership },
    { c: "bank", i: "Prairie State Bank", l: "4428", v: 6846848, d: "2026-10-31", o: "pod_tod" },
  );
  assert.equal(p.data.description, "Savings account");
  assert.match(p.evidence!, /Ending Balance \$68,468\.48/);
  assert.match(p.data.titleNotes, /Sarah Hayes-Ortiz, Michael Hayes/);
  assert.ok(p.confidence > 0.8);
});

test("retirement statement: the ending value, not the beginning value, and a beneficiary reminder", () => {
  const r = extractFromText(S.SAMPLE_BROKERAGE_STATEMENT);
  assert.equal(r.kind, "retirement_statement");
  const p = r.proposals[0];
  assert.equal(p.data.institution, "Edward Jones");
  assert.equal(p.data.valueCents, 18900477);
  assert.equal(p.data.valueAsOf, "2026-10-31");
  assert.equal(p.data.description, "IRA");
  assert.equal(p.data.category, "retirement");
  assert.match(p.note!, /beneficiary designation/);
});

test("credit card and mortgage statements become debts", () => {
  const cc = extractFromText(S.SAMPLE_CREDIT_CARD).proposals[0];
  assert.equal(cc.kind, "debt");
  assert.deepEqual([cc.data.kind, cc.data.creditor, cc.data.accountLast4, cc.data.balanceCents, cc.data.balanceAsOf], ["credit_card", "Heartland Card Services", "0045", 255267, "2026-11-15"]);
  const mort = extractFromText(`Heartland Home Loans (demo) Mortgage
Loan Number: 0099887766
Statement Date: 11/01/2026
Property Address: 1420 N Oak St, Wichita KS
Unpaid Principal Balance $88,012.40
Escrow Balance $2,100.00
Amount Due $1,422.18`).proposals[0];
  assert.deepEqual([mort.kind, mort.data.kind, mort.data.accountLast4, mort.data.balanceCents, mort.data.balanceAsOf], ["debt", "mortgage", "7766", 8801240, "2026-11-01"]);
});

test("life insurance policy page: policy number, face amount, insured, beneficiaries", () => {
  const r = extractFromText(S.SAMPLE_LIFE_POLICY);
  assert.equal(r.kind, "life_insurance");
  const p = r.proposals[0];
  assert.equal(p.data.institution, "Midwest Mutual Life Insurance Company");
  assert.equal(p.data.accountLast4, "7731");
  assert.equal(p.data.faceAmountCents, 50000000);
  assert.equal(p.data.ownership, "beneficiary_designation");
  assert.match(p.data.description, /Term policy on Robert J\. Hayes/);
  assert.match(p.data.titleNotes, /^Primary: Linda M\. Hayes, spouse, 100%; Contingent: Sarah/);
  assert.match(p.data.notes, /Issue date: 2014-03-01/);
});

test("deed: legal description, parcel ID, county, TOD beneficiaries; fills in an existing property", () => {
  const f = deedFacts(S.SAMPLE_DEED);
  assert.equal(f.county, "Harvey");
  assert.equal(f.parcelId, "040-14-0-00-00-002.00-0");
  assert.equal(f.legalDescription, "The Southeast Quarter of Section 14, Township 23 South, Range 1 West of the 6th P.M., Harvey County, Kansas, except road right of way (demo description).");
  assert.equal(f.todBeneficiaries, "Sarah Hayes-Ortiz and Michael Hayes, in equal shares");
  assert.equal(f.recordedOn, "2019-06-03");
  const fresh = extractFromText(S.SAMPLE_DEED).proposals[0];
  assert.equal(fresh.data.ownership, "pod_tod");
  assert.equal(fresh.action, undefined);
  const existing = [{ id: 7, category: "real_estate", description: "Farmland, 80 acres, Harvey County", county: "Harvey", legalDescription: null, notes: "Cash-rented" }];
  const upd = extractFromText(S.SAMPLE_DEED, { assets: existing }).proposals[0];
  assert.equal(upd.action, "update");
  assert.equal(upd.targetId, 7);
  assert.equal(upd.data.parcelId, "040-14-0-00-00-002.00-0");
  assert.match(upd.data.notes, /^Cash-rented\nFrom the deed: Transfer On Death Deed/);
  // A platted lot in a subdivision, warranty deed, joint tenants.
  const lot = deedFacts(`GENERAL WARRANTY DEED
Robert J. Hayes and Linda M. Hayes, husband and wife, Grantors, convey and warrant to Robert J. Hayes and Linda M. Hayes, as joint tenants with right of survivorship and not as tenants in common, the following described real estate in Sedgwick County, Kansas:
Lot 7, Block 3, Oak Hills Addition to Wichita, Sedgwick County, Kansas.
Commonly known as 1420 N Oak St, Wichita, KS 67203
PIN: 00123456`);
  assert.equal(lot.legalDescription, "Lot 7, Block 3, Oak Hills Addition to Wichita, Sedgwick County, Kansas.");
  assert.equal(lot.parcelId, "00123456");
  assert.equal(lot.tenancy, "joint tenants");
  assert.equal(lot.address, "1420 N Oak St, Wichita, KS 67203");
});

test("old will: executors in order and beneficiaries; people already in the file are not proposed again", () => {
  const f = willFacts(S.SAMPLE_OLD_WILL);
  assert.equal(f.testator, "Robert James Hayes");
  assert.equal(f.signedOn, "1998-05-14");
  assert.deepEqual(f.executors.map((e) => [e.name, e.rank]), [["Linda Marie Hayes", 1], ["Gerald Price", 2]]);
  assert.ok(f.beneficiaries.some((b) => b.name === "Thomas Hayes" && b.relation === "brother"));
  const r = extractFromText(S.SAMPLE_OLD_WILL, { people: [{ firstName: "Linda", lastName: "Hayes" }, { firstName: "Robert", lastName: "Hayes" }] });
  assert.equal(r.kind, "will");
  assert.deepEqual(r.proposals.map((p) => [p.data.firstName, p.data.lastName, p.data.role, p.data.relationship]), [["Gerald", "Price", "fiduciary", "friend"], ["Thomas", "Hayes", "sibling", "brother"]]);
  assert.match(r.proposals[0].note!, /alternate executor/);
  assert.ok(r.facts.some((x) => /Linda Marie Hayes \(executor\) is already in the file/.test(x)));
});

test("unknown documents propose nothing; statement dates read 'through' phrasing", () => {
  assert.equal(extractFromText("Grocery list: eggs, milk, bread").kind, "unknown");
  assert.deepEqual(statementDate("Activity from October 1, 2026 through October 31, 2026"), { date: "2026-10-31", evidence: "Activity from October 1, 2026 through October 31, 2026" });
});

test("PDF text: plain and Flate-compressed content streams", () => {
  const plain = pdfText(buildPdf(S.SAMPLE_CREDIT_CARD.split("\n").map((text) => ({ text }))));
  assert.match(plain, /New Balance \$2,552\.67/);
  assert.equal(extractFromText(plain).proposals[0].data.balanceCents, 255267);
  const s = "BT /F1 11 Tf 72 700 Td [(Ending ) -50 (Balance) -400 ($1,000.00)] TJ 0 -14 Td (Line \\(two\\)) Tj ET";
  const z = deflateSync(Buffer.from(s, "latin1"));
  const pdf = Buffer.concat([Buffer.from(`%PDF-1.4\n1 0 obj\n<< /Length ${z.length} /Filter /FlateDecode >>\nstream\n`, "latin1"), z, Buffer.from("\nendstream\nendobj\n%%EOF\n")]);
  assert.equal(pdfText(pdf), "Ending Balance $1,000.00\nLine (two)");
  assert.equal(pdfText(Buffer.from("not a pdf")), "");
});

// ------------------------------------------------------------------ CSV
test("CSV generic preset: types, debts by kind and sign, owners matched, totals skipped", () => {
  const people = [{ id: 1, firstName: "Robert", lastName: "Hayes" }, { id: 2, firstName: "Linda", lastName: "Hayes" }];
  const r = csvToProposals(
    `Account Name,Institution,Type,Balance,Account Number,Owner
Joint checking,Prairie State Bank,Checking,"$24,500.00",XXXX4410,Robert
Roth IRA,Fidelity,IRA,"61,200.10",****9921,Linda Hayes
Visa,Prairie State Bank,Credit Card,-2300.00,0045,Linda
Home,,Real estate,315000,,
Total,,,"398,400.10",,`,
    { preset: "generic", people },
  );
  assert.deepEqual(r.mapping, { description: "Account Name", institution: "Institution", type: "Type", value: "Balance", accountNumber: "Account Number", owner: "Owner" });
  assert.deepEqual(r.proposals.map((p) => [p.kind, p.kind === "asset" ? p.data.category : p.data.kind]), [["asset", "bank"], ["asset", "retirement"], ["debt", "credit_card"], ["asset", "real_estate"]]);
  assert.deepEqual(r.proposals.map((p) => p.data.valueCents ?? p.data.balanceCents), [2450000, 6120010, 230000, 31500000]);
  assert.deepEqual(r.proposals.map((p) => p.data.accountLast4 ?? null), ["4410", "9921", "0045", null]);
  assert.deepEqual(r.proposals.map((p) => p.data.ownerPersonId ?? null), [1, 2, 2, null]);
  assert.equal(r.skipped[0].reason, "A total line, not an account");
});

test("CSV net-worth preset and a manual column mapping", () => {
  const r = csvToProposals(
    `Date,Account,Institution Name,Account Type,Current Balance
2026-11-30,Everyday Checking,Emprise Bank,depository,"3,210.55"
2026-11-30,Mortgage,Heartland Home Loans,Mortgage,"-88,000.00"
2026-11-30,Brokerage,Schwab,Investment,"120,000.00"`,
    { preset: "networth" },
  );
  assert.deepEqual(r.proposals.map((p) => [p.kind, p.data.category ?? p.data.kind, p.data.valueAsOf ?? p.data.balanceAsOf]), [["asset", "bank", "2026-11-30"], ["debt", "mortgage", "2026-11-30"], ["asset", "investment", "2026-11-30"]]);
  assert.equal(r.proposals[1].data.creditor, "Heartland Home Loans");
  const m = csvToProposals(`Nick,Where,Amt\nFarm,Harvey County,"420,000"`, { mapping: { description: "Nick", institution: "", value: "Amt", notes: "Where" } });
  assert.equal(m.proposals[0].data.description, "Farm");
  assert.equal(m.proposals[0].data.valueCents, 42000000);
  assert.equal(m.proposals[0].data.notes, "Harvey County");
  assert.equal(classify("", "Chase Sapphire card", -5000).kind, "debt");
});

test("CSV positions preset: title lines skipped, holdings added up per account", () => {
  const fidelity = `Account Number,Account Name,Symbol,Description,Quantity,Last Price,Current Value
Z12345678,Individual - TOD,SPAXX**,HELD IN MONEY MARKET,,,"$1,204.10"
Z12345678,Individual - TOD,VTI,VANGUARD TOTAL STOCK MKT ETF,100,$280.00,"$28,000.00"
Z12345678,Individual - TOD,AAPL,APPLE INC,10,$230.00,"$2,300.00"
X99887766,ROTH IRA,FXAIX,FIDELITY 500 INDEX FUND,50,$200.00,"$10,000.00"`;
  const r = csvToProposals(fidelity, { preset: "positions", defaultInstitution: "Fidelity" });
  assert.equal(r.proposals.length, 2);
  const [ind, roth] = r.proposals;
  assert.deepEqual([ind.data.accountLast4, ind.data.valueCents, ind.data.category, ind.data.institution], ["5678", 3150410, "investment", "Fidelity"]);
  assert.match(ind.data.notes, /3 holdings\. Largest: VTI \$28,000\.00/);
  assert.deepEqual([roth.data.accountLast4, roth.data.valueCents, roth.data.category], ["7766", 1000000, "retirement"]);
  const schwab = `"Positions for account Individual ...321 as of 11:02 AM ET, 2026/11/30"

"Symbol","Description","Quantity","Price","Market Value"
"SWTSX","SCHWAB TOTAL STOCK MARKET INDEX","500","$90.00","$45,000.00"
"Cash & Cash Investments","--","--","--","$500.00"
"Account Total","--","--","--","$45,500.00"`;
  const s = csvToProposals(schwab, { preset: "positions", defaultInstitution: "Schwab" });
  assert.equal(s.proposals.length, 1);
  assert.equal(s.proposals[0].data.valueCents, 4550000);
});

// ------------------------------------------------------------------ password managers
const PW = {
  onepassword: `Title,Url,Username,Password,OTPAuth,Favorite,Archived,Tags,Notes\nGmail,https://accounts.google.com,robert@example.com,pw1,,false,false,,\nCoinbase,https://www.coinbase.com,robert@example.com,pw2,otpauth://x,false,false,,`,
  chrome: `name,url,username,password,note\nfacebook.com,https://www.facebook.com/,linda@example.com,pw,\nchase.com,https://secure.chase.com/web/auth,lhayes,pw,`,
  lastpass: `url,username,password,totp,extra,name,grouping,fav\nhttps://www.netflix.com/login,linda@example.com,pw,,,Netflix,Streaming,0\nhttp://sn,,,,Secure note text,Wifi,Notes,0`,
  bitwardenCsv: `folder,favorite,type,name,notes,fields,reprompt,login_uri,login_username,login_password,login_totp\n,,login,Fidelity,,,0,https://digital.fidelity.com,rhayes,pw,\n,,note,Safe combo,12-34-56,,0,,,,`,
  bitwardenJson: JSON.stringify({ encrypted: false, folders: [], items: [{ type: 1, name: "Amazon", login: { username: "r@example.com", password: "pw", uris: [{ uri: "https://www.amazon.com" }] } }, { type: 2, name: "Secure note" }] }),
  icloud: `Title,URL,Username,Password,Notes,OTPAuth\nmychart.wesleymc.com (r@example.com),https://mychart.wesleymc.com/,r@example.com,pw,,\nSouthwest,https://www.southwest.com/,RHAYES66,pw,,`,
};

test("password-manager formats are recognised and categorised by domain", () => {
  assert.equal(detectFormat(PW.onepassword), "1password");
  assert.equal(detectFormat(PW.chrome), "chrome");
  assert.equal(detectFormat(PW.lastpass), "lastpass");
  assert.equal(detectFormat(PW.bitwardenCsv), "bitwarden_csv");
  assert.equal(detectFormat(PW.bitwardenJson), "bitwarden_json");
  assert.equal(detectFormat(PW.icloud), "icloud");
  assert.equal(detectFormat("a,b,c\n1,2,3"), null);
  const svc = (t: string) => passwordExportToProposals(t).proposals.map((p) => [p.data.service, p.data.category, p.data.username]);
  assert.deepEqual(svc(PW.onepassword), [["Google account", "email", "robert@example.com"], ["Coinbase", "crypto_wallet", "robert@example.com"]]);
  assert.deepEqual(svc(PW.chrome), [["Facebook", "social_media", "linda@example.com"], ["Chase", "financial", "lhayes"]]);
  assert.deepEqual(svc(PW.lastpass), [["Netflix", "subscriptions", "linda@example.com"]], "secure notes skipped");
  assert.deepEqual(svc(PW.bitwardenCsv), [["Fidelity", "financial", "rhayes"]], "non-login items skipped");
  assert.deepEqual(svc(PW.bitwardenJson), [["Amazon", "shopping", "r@example.com"]]);
  assert.deepEqual(svc(PW.icloud), [["MyChart patient portal", "health", "r@example.com"], ["Southwest Rapid Rewards", "loyalty_rewards", "RHAYES66"]]);
  assert.deepEqual(categorize("https://online.emporiabank.example/login"), { service: "Emporiabank", category: "financial" });
  assert.throws(() => passwordExportToProposals(JSON.stringify({ encrypted: true, data: "x" })), /encrypted/);
});

test("passwords are dropped unless the firm opts in and a data key is set; kept ones are encrypted", () => {
  setDataKey("test-key-not-secret");
  const dropped = passwordExportToProposals(PW.chrome);
  assert.equal(dropped.passwordsDropped, 2);
  assert.ok(dropped.proposals.every((p) => !p.secretEnc));
  const kept = passwordExportToProposals(PW.chrome, { keepPasswords: true });
  assert.equal(kept.passwordsKept, 2);
  assert.ok(kept.proposals.every((p) => p.secretEnc && !p.secretEnc.includes("pw")));
  setDataKey(null);
  try {
    assert.equal(passwordExportToProposals(PW.chrome, { keepPasswords: true }).passwordsKept, 0);
  } finally {
    setDataKey("test-key-not-secret");
  }
  // Same site + username twice is one account.
  const dup = passwordExportToProposals(`name,url,username,password\nA,https://www.amazon.com/a,x@example.com,1\nB,https://smile.amazon.com/b,x@example.com,2`);
  assert.equal(dup.proposals.length, 1);
  assert.equal(dup.duplicatesMerged, 1);
});

// ------------------------------------------------------------------ review
test("nothing is written until accepted; accept writes with source and source_ref; reject writes nothing", async () => {
  const { db, engine, est, h, robert, actor } = setup();
  const before = est.bundle(h.id);
  const run: any = await call(db, engine, "POST", `/estate/households/${h.id}/import/csv`, { text: `Account,Institution,Type,Balance,Account Number\nChecking,Prairie State Bank,Checking,"24,500.00",4410\nVisa,Prairie State Bank,Credit card,-2300,0045\nSavings,Prairie State Bank,Savings,"68,000",4428`, preset: "generic", filename: "accounts.csv" }, actor.userId);
  assert.equal(run.status, "review");
  assert.equal(run.proposals.length, 3);
  assert.equal(est.list(h.id, "assets").length, before.assets.length, "nothing written yet");
  const [p1, p2, p3] = run.proposals;
  const r: any = await call(db, engine, "POST", `/estate/households/${h.id}/acquisitions/${run.id}/decide`, { decisions: [{ id: p1.id, decision: "accepted", data: { ownerPersonId: robert.id, ownership: "joint_survivorship" } }, { id: p2.id, decision: "accepted" }, { id: p3.id, decision: "rejected" }] }, actor.userId);
  assert.deepEqual(r.errors, []);
  assert.equal(r.status, "accepted");
  const assets = est.list(h.id, "assets");
  assert.equal(assets.length, 1);
  assert.deepEqual([assets[0].source, assets[0].sourceRef, assets[0].ownerPersonId, assets[0].ownership, assets[0].valueCents], ["csv", `acq:${run.id}:${p1.id}`, robert.id, "joint_survivorship", 2450000]);
  const debts = est.list(h.id, "debts");
  assert.deepEqual([debts[0].kind, debts[0].creditor, debts[0].balanceCents, debts[0].source], ["credit_card", "Prairie State Bank", 230000, "csv"]);
  assert.equal(r.proposals.find((p: any) => p.id === p1.id).resultId, assets[0].id);
  // Accepting twice is refused; a duplicate import is flagged against the existing record.
  const again: any = await call(db, engine, "POST", `/estate/households/${h.id}/acquisitions/${run.id}/decide`, { decisions: [{ id: p1.id, decision: "accepted" }] }, actor.userId);
  assert.equal(again.errors[0].error, "Already accepted");
  const run2: any = await call(db, engine, "POST", `/estate/households/${h.id}/import/csv`, { text: `Account,Institution,Type,Balance,Account Number\nChecking,Prairie State Bank,Checking,"25,000.00",4410` }, actor.userId);
  assert.equal(run2.proposals[0].duplicateOf, assets[0].id);
  // A run with accepted data can't be deleted; one without can.
  await assert.rejects(async () => call(db, engine, "DELETE", `/estate/households/${h.id}/acquisitions/${run.id}`, {}, actor.userId), /kept as the record/);
  await call(db, engine, "DELETE", `/estate/households/${h.id}/acquisitions/${run2.id}`, {}, actor.userId);
  assert.equal(((await call(db, engine, "GET", `/estate/households/${h.id}/acquisitions`)) as any[]).length, 1);
});

test("a bad proposal is reported and left undecided; the rest are written", () => {
  const { est, h, actor, db } = setup();
  const acq = new Acquisitions(db, est);
  const run = acq.create(h.id, { source: "manual", label: "t", proposals: [{ id: "", kind: "asset", data: { category: "boat", description: "Boat" }, confidence: 0.5 }, { id: "", kind: "asset", data: { category: "vehicle", description: "Truck" }, confidence: 0.9 }] }, actor);
  const r = acq.decide(h.id, run.id, [{ id: "p1", decision: "accepted" }, { id: "p2", decision: "accepted" }], actor);
  assert.match(r.errors[0].error, /category must be one of/);
  assert.equal(r.status, "review");
  assert.equal(r.counts.pending, 1);
  assert.deepEqual(est.list(h.id, "assets").map((a: any) => a.description), ["Truck"]);
});

test("password import through review: kept passwords land encrypted on the record; rejected ones are discarded", async () => {
  const { db, engine, est, h, robert, actor } = setup();
  const run: any = await call(db, engine, "POST", `/estate/households/${h.id}/import/passwords`, { text: PW.chrome, keepPasswords: true, ownerPersonId: robert.id, filename: "Chrome Passwords.csv" }, actor.userId);
  assert.equal(run.summary.passwordsKept, 2);
  assert.ok(run.proposals.every((p: any) => p.hasSecret && p.secretEnc === undefined), "the browser never sees encrypted passwords");
  await call(db, engine, "POST", `/estate/households/${h.id}/acquisitions/${run.id}/decide`, { decisions: [{ id: "p1", decision: "accepted" }, { id: "p2", decision: "rejected" }] }, actor.userId);
  const d = est.list(h.id, "digital");
  assert.deepEqual([d[0].service, d[0].category, d[0].source, d[0].hasSecret, d[0].ownerPersonId], ["Facebook", "social_media", "password_manager", true, robert.id]);
  assert.equal(est.reveal(h.id, "digital", d[0].id, "secret", actor).value, "pw");
  const stored: any = db.prepare("SELECT proposals FROM estate_acquisitions WHERE id = ?").get(run.id);
  assert.ok(!JSON.parse(stored.proposals).some((p: any) => p.secretEnc), "no encrypted password left in the run once decided");
  // Without a key the request to keep passwords is refused.
  setDataKey(null);
  try {
    await assert.rejects(async () => call(db, engine, "POST", `/estate/households/${h.id}/import/passwords`, { text: PW.chrome, keepPasswords: true }, actor.userId), /ESTATE_DATA_KEY/);
  } finally {
    setDataKey("test-key-not-secret");
  }
});

test("documents: upload a PDF statement into the vault and read it; scanned/empty text is reported", async () => {
  const s = setup();
  const docs = new Documents(s.db, { dir: mkdtempSync(join(tmpdir(), "acq-")), today: () => "2026-12-08" });
  setDocuments(s.db, docs);
  const vault = new Vault(s.db, s.engine, docs, s.est);
  const it = vault.add(s.h.id, { kind: "statement", title: "Oct statement" }, { filename: "oct.pdf", data: buildPdf(S.SAMPLE_BANK_STATEMENT.split("\n").map((text) => ({ text }))) }, s.actor);
  const run: any = await call(s.db, s.engine, "POST", `/estate/households/${s.h.id}/vault/${it.id}/read`, { method: "rules" }, s.actor.userId);
  assert.equal(run.documentId, it.documentId);
  assert.equal(run.source, "document_extraction");
  assert.equal(run.proposals[0].data.valueCents, 6846848);
  assert.match(run.label, /bank statement/);
  const img = vault.add(s.h.id, { kind: "statement", title: "Scan" }, { filename: "scan.pdf", data: buildPdf([]) }, s.actor);
  const empty: any = await call(s.db, s.engine, "POST", `/estate/households/${s.h.id}/vault/${img.id}/read`, {}, s.actor.userId);
  assert.equal(empty.status, "failed");
  assert.match(empty.error, /OCR/);
  // AI reading is refused while the firm setting is off.
  await assert.rejects(async () => call(s.db, s.engine, "POST", `/estate/households/${s.h.id}/vault/${it.id}/read`, { method: "ai" }, s.actor.userId), /AI reading is turned off/);
});

test("county records: verified links per county, a Kansas fallback, and paste-back as a reviewed update", async () => {
  assert.equal(countyLinks("Sedgwick").known, true);
  assert.ok(countyLinks("Sedgwick County").links.some((l) => l.url === "https://ssc.sedgwickcounty.org/propertytax/"));
  for (const c of ["Johnson", "Shawnee", "Wyandotte", "Douglas", "Reno", "Harvey"]) assert.equal(countyLinks(c).known, true, c);
  const other = countyLinks("Ellis");
  assert.equal(other.known, false);
  assert.match(other.links[0].url, /kscaa\.net/);
  const { db, engine, est, h, actor } = setup();
  const farm = est.create(h.id, "assets", { category: "real_estate", description: "Farmland", county: "Harvey" }, actor);
  const list: any = await call(db, engine, "GET", `/estate/households/${h.id}/county-records`);
  assert.equal(list.properties[0].county, "Harvey");
  const run: any = await call(db, engine, "POST", `/estate/households/${h.id}/county-records`, { assetId: farm.id, text: S.SAMPLE_DEED, sourceUrl: "https://harveycounty.com/departments/appraiser/real-estate.html" }, actor.userId);
  assert.equal(run.source, "county_records");
  assert.equal(run.proposals[0].action, "update");
  assert.equal(est.get(h.id, "assets", farm.id).parcelId, null, "not written before review");
  await call(db, engine, "POST", `/estate/households/${h.id}/acquisitions/${run.id}/decide`, { decisions: [{ id: "p1", decision: "accepted" }] }, actor.userId);
  const after = est.get(h.id, "assets", farm.id);
  assert.equal(after.parcelId, "040-14-0-00-00-002.00-0");
  assert.match(after.legalDescription, /^The Southeast Quarter of Section 14/);
  assert.equal(after.source, "county_records");
  await assert.rejects(async () => call(db, engine, "POST", `/estate/households/${h.id}/county-records`, { assetId: farm.id, parcelId: "1", sourceUrl: "javascript:alert(1)" }, actor.userId), /https/);
});

// ------------------------------------------------------------------ adapters with fetch mocked
function fakeFetch(handler: (url: string, body: any, headers: any) => { status?: number; json: any }) {
  const calls: { url: string; body: any; headers: any }[] = [];
  const f = (async (url: any, init: any) => {
    const body = JSON.parse(init.body);
    calls.push({ url: String(url), body, headers: init.headers });
    const r = handler(String(url), body, init.headers);
    return new Response(JSON.stringify(r.json), { status: r.status ?? 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { f, calls };
}

test("AI adapter (mocked): request shape, JSON schema output, and results only as proposals", async () => {
  const { f, calls } = fakeFetch(() => ({
    json: {
      model: "claude-opus-5-5",
      stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify({ documentKind: "annuity contract", proposals: [{ kind: "asset", fields: { category: "annuity", description: "Fixed annuity", institution: "Example Life", accountLast4: "XX1234", valueDollars: "52,000.10", valueAsOf: "2026-10-31" }, confidence: 0.99, evidence: "Contract value $52,000.10" }, { kind: "asset", fields: { category: "spaceship", description: "Odd" }, confidence: 0.4, evidence: "x" }] }) }],
    },
  }));
  const r = await aiExtract("Contract value $52,000.10", { fetch: f, apiKey: "test-key" });
  assert.equal(calls[0].url, "https://api.anthropic.com/v1/messages");
  assert.equal(calls[0].body.model, "claude-opus-5-5");
  assert.equal(calls[0].body.output_config.format.type, "json_schema");
  assert.equal(calls[0].headers["x-api-key"], "test-key");
  assert.match(calls[0].body.messages[0].content, /<document>\nContract value/);
  assert.deepEqual([r.proposals[0].data.category, r.proposals[0].data.valueCents, r.proposals[0].data.accountLast4], ["annuity", 5200010, "1234"]);
  assert.equal(r.proposals[0].confidence, 0.9, "AI confidence is capped");
  assert.equal(r.proposals[1].data.category, "other", "unknown categories fall back to other");
  const refusal = fakeFetch(() => ({ json: { stop_reason: "refusal", content: [] } }));
  await assert.rejects(() => aiExtract("x", { fetch: refusal.f, apiKey: "k" }), /declined/);
  await assert.rejects(() => aiExtract("x", { fetch: refusal.f, apiKey: "" }), /ANTHROPIC_API_KEY/);
});

test("AI reading through the route: needs the admin setting, logs that text was sent", async () => {
  const s = setup();
  const docs = new Documents(s.db, { dir: mkdtempSync(join(tmpdir(), "ai-")), today: () => "2026-12-08" });
  setDocuments(s.db, docs);
  const vault = new Vault(s.db, s.engine, docs, s.est);
  const it = vault.add(s.h.id, { kind: "statement", title: "Annuity" }, { filename: "annuity.txt", data: Buffer.from("Example Life annuity, contract value $52,000.10") }, s.actor);
  const { f, calls } = fakeFetch(() => ({ json: { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ documentKind: "annuity", proposals: [{ kind: "asset", fields: { category: "annuity", description: "Annuity", valueDollars: "52000.10" }, confidence: 0.8, evidence: "contract value $52,000.10" }] }) }] } }));
  acquisitionHooks.fetch = f;
  acquisitionHooks.env = { ANTHROPIC_API_KEY: "test" };
  try {
    await assert.rejects(async () => call(s.db, s.engine, "PUT", "/estate/acquisition/settings", { aiEnabled: true }, s.actor.userId), /Confirm you have read/);
    await call(s.db, s.engine, "PUT", "/estate/acquisition/settings", { aiEnabled: true, acknowledged: true }, s.actor.userId);
    const run: any = await call(s.db, s.engine, "POST", `/estate/households/${s.h.id}/vault/${it.id}/read`, { method: "ai" }, s.actor.userId);
    assert.equal(calls.length, 1);
    assert.equal(run.proposals[0].data.valueCents, 5200010);
    assert.equal(s.est.list(s.h.id, "assets").length, 0, "AI results are proposals only");
    assert.ok(s.est.accessLog(s.h.id).some((l: any) => l.action === "sent_to_ai"));
  } finally {
    acquisitionHooks.fetch = null;
    acquisitionHooks.env = null;
    setSetting(s.db, "ai_enabled", false, null);
  }
});

const PLAID = {
  "/link/token/create": { link_token: "link-sandbox-1", expiration: "2099-01-01T00:00:00Z", hosted_link_url: "https://hosted.plaid.com/link/abc" },
  "/link/token/get": { link_sessions: [{ results: { item_add_results: [{ public_token: "public-sandbox-1", institution: { name: "First Platypus Bank" } }] } }] },
  "/item/public_token/exchange": { access_token: "access-sandbox-1", item_id: "item-1" },
  "/accounts/get": {
    item: { item_id: "item-1", institution_id: "ins_1" },
    accounts: [
      { account_id: "a1", mask: "0000", name: "Plaid Checking", official_name: "Plaid Gold Standard 0% Interest Checking", type: "depository", subtype: "checking", balances: { current: 110.1, iso_currency_code: "USD" } },
      { account_id: "a2", mask: "3333", name: "Plaid Credit Card", type: "credit", subtype: "credit card", balances: { current: 410, iso_currency_code: "USD" } },
      { account_id: "a3", mask: "5555", name: "Plaid IRA", type: "investment", subtype: "ira", balances: { current: 320.76, iso_currency_code: "USD" } },
      { account_id: "a4", mask: "8888", name: "Plaid Mortgage", type: "loan", subtype: "mortgage", balances: { current: 56302.06, iso_currency_code: "USD" } },
    ],
  },
  "/investments/holdings/get": { holdings: [{ account_id: "a3", security_id: "s1", quantity: 2, institution_value: 300.5 }], securities: [{ security_id: "s1", ticker_symbol: "VTI", name: "Vanguard Total Stock" }] },
  "/liabilities/get": { liabilities: { mortgage: [{ account_id: "a4", property_address: { street: "2992 Cameron Road", city: "Malakoff", region: "NY" } }], credit: [] } },
  "/institutions/get_by_id": { institution: { name: "First Platypus Bank" } },
} as Record<string, any>;

test("Plaid (mocked): accounts become proposals with integer cents and the right kinds", async () => {
  const { f, calls } = fakeFetch((url) => ({ json: PLAID[new URL(url).pathname] }));
  const p = new Plaid({ clientId: "cid", secret: "sec", env: "sandbox", products: ["transactions"], redirectUri: null }, f);
  const data = await p.pull("access-sandbox-1");
  assert.ok(calls.every((c) => c.url.startsWith("https://sandbox.plaid.com/") && c.body.client_id === "cid" && c.body.secret === "sec"));
  const props = plaidToProposals(data, "2026-12-08");
  assert.deepEqual(props.map((x) => [x.kind, x.data.category ?? x.data.kind, x.data.valueCents ?? x.data.balanceCents, x.data.accountLast4]), [["asset", "bank", 11010, "0000"], ["debt", "credit_card", 41000, "3333"], ["asset", "retirement", 32076, "5555"], ["debt", "mortgage", 5630206, "8888"]]);
  assert.equal(props[0].data.institution, "First Platypus Bank");
  assert.equal(props[0].data.sourceRef, "plaid:item-1:a1");
  assert.match(props[2].data.notes, /1 holdings\. Largest: VTI \$300\.50/);
  assert.match(props[3].data.notes, /Property: 2992 Cameron Road/);
});

test("Plaid through the routes (mocked): not configured, link, collect, refresh as balance updates", async () => {
  const { db, engine, est, h, actor } = setup();
  acquisitionHooks.env = {};
  try {
    const opts: any = await call(db, engine, "GET", "/estate/acquisition/options");
    assert.equal(opts.plaid.configured, false);
    await assert.rejects(async () => call(db, engine, "POST", `/estate/households/${h.id}/plaid/link`, {}, actor.userId), /isn't set up/);
    const { f } = fakeFetch((url) => ({ json: PLAID[new URL(url).pathname] }));
    acquisitionHooks.env = { PLAID_CLIENT_ID: "cid", PLAID_SECRET: "sec", PLAID_ENV: "sandbox" };
    acquisitionHooks.fetch = f;
    const link: any = await call(db, engine, "POST", `/estate/households/${h.id}/plaid/link`, {}, actor.userId);
    assert.equal(link.hostedLinkUrl, "https://hosted.plaid.com/link/abc");
    const raw: any = db.prepare("SELECT value FROM estate_acq_settings WHERE key = ?").get(`plaid_link:${h.id}`);
    assert.ok(!raw.value.includes("link-sandbox-1"), "the link token is stored encrypted");
    const run: any = await call(db, engine, "POST", `/estate/households/${h.id}/plaid/collect`, {}, actor.userId);
    assert.equal(run.source, "plaid");
    assert.equal(run.proposals.length, 4);
    const item: any = db.prepare("SELECT * FROM estate_plaid_items WHERE household_id = ?").get(h.id);
    assert.ok(item.access_token_enc && !item.access_token_enc.includes("access-sandbox"));
    await call(db, engine, "POST", `/estate/households/${h.id}/acquisitions/${run.id}/decide`, { decisions: [{ id: "p1", decision: "accepted" }] }, actor.userId);
    const checking = est.list(h.id, "assets")[0];
    assert.deepEqual([checking.source, checking.sourceRef], ["plaid", "plaid:item-1:a1"]);
    PLAID["/accounts/get"].accounts[0].balances.current = 250;
    const refresh: any = await call(db, engine, "POST", `/estate/households/${h.id}/plaid/refresh`, {}, actor.userId);
    const upd = refresh.proposals.find((p: any) => p.action === "update");
    assert.equal(upd.targetId, checking.id);
    assert.deepEqual(upd.data, { valueCents: 25000, valueAsOf: "2026-12-08" });
    const status: any = await call(db, engine, "GET", `/estate/households/${h.id}/plaid`);
    assert.equal(status.items[0].institution, "First Platypus Bank");
    assert.equal(JSON.stringify(status).includes("access-sandbox"), false);
  } finally {
    acquisitionHooks.env = null;
    acquisitionHooks.fetch = null;
  }
});
