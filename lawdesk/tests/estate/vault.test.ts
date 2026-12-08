// The vault: files through the documents store, release rules, the release preview, access
// logging, storage use and limits, the Emergency Card, the Inventory export and permissions.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setup, call } from "./helpers.ts";
import { Documents } from "../../src/documents/documents.ts";
import { setDocuments } from "../../src/documents/routes.ts";
import { buildPdf } from "../../src/documents/seed.ts";
import { Vault, setSetting } from "../../src/estate/vault.ts";
import { acquisitionRoutes } from "../../src/estate/routes/acquisition.ts";
import { qrEncode, qrSvg } from "../../src/estate/acquisition/qr.ts";
import { inventoryCsv } from "../../src/estate/acquisition/render.ts";
import { parseCsv } from "../../src/clio_import/csv.ts";

function vaultSetup() {
  const s = setup();
  const docs = new Documents(s.db, { dir: mkdtempSync(join(tmpdir(), "vault-")), today: () => "2026-12-08" });
  setDocuments(s.db, docs);
  const vault = new Vault(s.db, s.engine, docs, s.est);
  const sarah = s.est.create(s.h.id, "people", { role: "child", firstName: "Sarah", lastName: "Hayes", phone: "913-555-0177" }, s.actor);
  s.est.create(s.h.id, "fiduciaries", { forPersonId: s.robert.id, role: "healthcare_agent", personId: s.linda.id, rank: 1 }, s.actor);
  s.est.create(s.h.id, "fiduciaries", { forPersonId: s.robert.id, role: "healthcare_agent", personId: sarah.id, rank: 2 }, s.actor);
  s.est.create(s.h.id, "fiduciaries", { forPersonId: s.robert.id, role: "executor", personId: sarah.id, rank: 1 }, s.actor);
  return { ...s, docs, vault, sarah };
}
const pdf = (t: string) => buildPdf([{ text: t }]);

test("a file goes into the documents store under a matter made for the client file", () => {
  const { vault, est, h, robert, actor, db } = vaultSetup();
  assert.equal(est.household(h.id).matterId, null);
  const it = vault.add(h.id, { kind: "will", title: "Robert's will", ownerPersonId: robert.id, originalLocation: "Firm vault, drawer 2" }, { filename: "will.pdf", data: pdf("Will") }, actor);
  const hh = est.household(h.id);
  assert.ok(hh.matterId, "a matter was created and linked");
  assert.match(String((db.prepare("SELECT name FROM matters WHERE id = ?").get(hh.matterId) as any).name), /Estate plan: Robert and Linda Hayes/);
  const doc: any = db.prepare("SELECT * FROM doc_documents WHERE id = ?").get(it.documentId);
  assert.equal(doc.matter_id, hh.matterId);
  assert.equal(doc.folder, "Estate vault");
  assert.equal(it.file.mime, "application/pdf");
  assert.equal(it.originalLocation, "Firm vault, drawer 2");
  // A second file reuses the same matter; a same-named file is renamed, not refused.
  const it2 = vault.add(h.id, { kind: "will", title: "Copy" }, { filename: "will.pdf", data: pdf("Will 2") }, actor);
  assert.equal(est.household(h.id).matterId, hh.matterId);
  assert.notEqual(it2.documentId, it.documentId);
  // New version of the file.
  const v2 = vault.replaceFile(h.id, it.id, { filename: "will.pdf", data: pdf("Will, signed") }, actor);
  assert.equal(v2.file.version, 2);
});

test("downloads are logged in the client file's access log", () => {
  const { vault, est, h, actor } = vaultSetup();
  const it = vault.add(h.id, { kind: "deed", title: "Deed" }, { filename: "deed.pdf", data: pdf("Deed") }, actor);
  const f = vault.download(h.id, it.id, actor);
  assert.equal(f.data.subarray(0, 5).toString(), "%PDF-");
  vault.download(h.id, it.id, actor, { inline: true });
  const log = est.accessLog(h.id);
  assert.deepEqual(log.slice(0, 3).map((l: any) => [l.action, l.target]), [["view", `vault:${it.id}`], ["download", `vault:${it.id}`], ["upload", `vault:${it.id}`]]);
  assert.equal(log[0].userName, "Jordan Ellis");
  const noFile = vault.add(h.id, { kind: "will", title: "Original in the box" }, null, actor);
  assert.throws(() => vault.download(h.id, noFile.id, actor), /No file/);
});

test("release rules: never, now, on incapacity, on death; preview and recorded events", () => {
  const { vault, est, h, robert, linda, sarah, actor } = vaultSetup();
  const never = vault.add(h.id, { kind: "other", title: "Firm notes", releaseOn: "never" }, null, actor);
  const now = vault.add(h.id, { kind: "living_will", title: "Living will", ownerPersonId: robert.id, releaseOn: "now", releaseTo: [linda.id, sarah.id] }, null, actor);
  const inc = vault.add(h.id, { kind: "healthcare_poa", title: "Health care POA", ownerPersonId: robert.id, releaseOn: "incapacity", releaseTo: [sarah.id] }, null, actor);
  const death = vault.add(h.id, { kind: "will", title: "Will", ownerPersonId: robert.id, releaseOn: "death", releaseTo: [sarah.id] }, null, actor);
  const lindas = vault.add(h.id, { kind: "will", title: "Linda's will", ownerPersonId: linda.id, releaseOn: "death", releaseTo: [sarah.id] }, null, actor);
  assert.throws(() => vault.add(h.id, { kind: "will", title: "x", releaseOn: "someday" }, null, actor), /never, now, incapacity or death/);
  assert.throws(() => vault.update(h.id, never.id, { releaseTo: [99999] }, actor), /isn't in this client file/);

  const forSarah = (r: any) => Object.fromEntries(r.recipients.find((x: any) => x.personId === sarah.id).items.map((i: any) => [i.title, i.released]));
  let r = vault.release(h.id);
  assert.deepEqual(forSarah(r), { "Living will": true, "Health care POA": false, Will: false, "Linda's will": false });
  assert.match(r.recipients.find((x: any) => x.personId === sarah.id).items.find((i: any) => i.title === "Will").when, /On the death of Robert/);
  assert.ok(r.recipients.find((x: any) => x.personId === sarah.id).roles.some((x: any) => x.role === "executor"));
  // Preview Robert's incapacity: the POA opens, the will doesn't.
  r = vault.release(h.id, [`incapacity:${robert.id}`]);
  assert.deepEqual(forSarah(r), { "Living will": true, "Health care POA": true, Will: false, "Linda's will": false });
  assert.deepEqual(r.assumed, ["incapacity of Robert Hayes"]);
  // Record Robert's death: his will and (still) the POA are released; Linda's will is not.
  est.update(h.id, "people", robert.id, { deceasedOn: "2026-12-01" }, actor);
  r = vault.release(h.id);
  assert.deepEqual(forSarah(r), { "Living will": true, "Health care POA": true, Will: true, "Linda's will": false });
  assert.deepEqual(r.events, ["Robert died 2026-12-01"]);
  // An item set to release with nobody named is flagged.
  vault.update(h.id, death.id, { releaseTo: [] }, actor);
  assert.deepEqual(vault.release(h.id).unassigned.map((x: any) => x.title), ["Will"]);
  void now;
  void inc;
  void lindas;
});

test("recording a release writes to the access log", () => {
  const { vault, est, h, sarah, actor } = vaultSetup();
  const it = vault.add(h.id, { kind: "will", title: "Will", releaseOn: "now", releaseTo: [sarah.id] }, null, actor);
  vault.recordRelease(h.id, it.id, { personId: sarah.id, method: "email", note: "Sent a PDF copy" }, actor);
  assert.equal(est.accessLog(h.id)[0].action, "release:email");
  assert.equal(est.accessLog(h.id)[0].target, `vault:${it.id}>person:${sarah.id}`);
  assert.match(est.get(h.id, "vault", it.id).notes, /released to Sarah Hayes \(email\): Sent a PDF copy/);
});

test("storage use counts every version; the firm's limit is enforced", () => {
  const { vault, db, h, actor } = vaultSetup();
  const a = vault.add(h.id, { kind: "statement", title: "A" }, { filename: "a.txt", data: Buffer.alloc(3000, 65) }, actor);
  vault.replaceFile(h.id, a.id, { filename: "a.txt", data: Buffer.alloc(2000, 66) }, actor);
  const u = vault.usage(h.id);
  assert.equal(u.files, 1);
  assert.equal(u.versions, 2);
  assert.equal(u.bytes, 5000);
  setSetting(db, "vault_quota_mb", 10, null);
  assert.throws(() => vault.add(h.id, { kind: "x", title: "big" }, { filename: "big.txt", data: Buffer.alloc(10 * 1024 * 1024, 67) }, actor), /over its 10 MB limit/);
});

test("vault routes: list, metadata update, delete keeps the stored document; documentId can't be pointed elsewhere", async () => {
  const { vault, db, engine, h, actor } = vaultSetup();
  const it = vault.add(h.id, { kind: "deed", title: "Deed" }, { filename: "deed.pdf", data: pdf("Deed") }, actor);
  const other = vault.add(h.id, { kind: "deed", title: "Other" }, { filename: "other.pdf", data: pdf("Other") }, actor);
  const upd: any = await call(db, engine, "PATCH", `/estate/households/${h.id}/vault/${it.id}`, { title: "Warranty deed", documentId: other.documentId, releaseOn: "death" }, actor.userId);
  assert.equal(upd.title, "Warranty deed");
  assert.equal(upd.documentId, it.documentId, "documentId is not changeable through the API");
  const list: any = await call(db, engine, "GET", `/estate/households/${h.id}/vault`);
  assert.equal(list.length, 2);
  await call(db, engine, "DELETE", `/estate/households/${h.id}/vault/${it.id}`, {}, actor.userId);
  assert.equal(((await call(db, engine, "GET", `/estate/households/${h.id}/vault`)) as any[]).length, 1);
  assert.ok(db.prepare("SELECT 1 FROM doc_documents WHERE id = ? AND deleted_at IS NULL").get(it.documentId), "the file itself stays in the matter's documents");
});

test("permissions: a client file on a restricted matter is hidden; settings are admin-only; the card page is public", async () => {
  const { vault, db, engine, h, actor, est } = vaultSetup();
  vault.add(h.id, { kind: "deed", title: "Deed" }, { filename: "deed.pdf", data: pdf("Deed") }, actor);
  const matterId = est.household(h.id).matterId;
  const outsider = engine.addUser("Pat Outsider", "staff", "pat@example.test");
  db.prepare("INSERT INTO auth_matter_access (matter_id, user_id) VALUES (?, ?)").run(matterId, actor.userId);
  for (const [m, p] of [
    ["GET", `/estate/households/${h.id}/vault`],
    ["GET", `/estate/households/${h.id}/vault-release`],
    ["GET", `/estate/households/${h.id}/inventory.csv`],
    ["GET", `/estate/households/${h.id}/acquisitions`],
    ["POST", `/estate/households/${h.id}/import/passwords`],
  ])
    await assert.rejects(async () => call(db, engine, m, p, { text: "name,url,username,password\nA,https://a.com,u,p" }, outsider), /Matter not found/);
  assert.equal(((await call(db, engine, "GET", `/estate/households/${h.id}/vault`, {}, actor.userId)) as any[]).length, 1);
  const route = (m: string, p: string) => acquisitionRoutes.find((r) => r.method === m && r.path === p)!;
  assert.deepEqual(route("PUT", "/estate/acquisition/settings").roles, ["admin"]);
  assert.equal(route("GET", "/estate/emergency/:token").public, true);
  assert.equal(acquisitionRoutes.filter((r) => r.public).length, 1, "only the card page is public");
});

test("emergency card: health care agents and document locations; old cards stop working; views are logged", async () => {
  const { vault, db, engine, h, robert, linda, actor, est } = vaultSetup();
  vault.add(h.id, { kind: "healthcare_poa", title: "Health care POA", ownerPersonId: robert.id, originalLocation: "Firm vault, drawer 3" }, null, actor);
  vault.add(h.id, { kind: "will", title: "Will", ownerPersonId: robert.id, originalLocation: "Safe" }, null, actor);
  const first = vault.newCard(h.id, robert.id, { medicalNotes: "Allergic to <penicillin>" }, actor);
  const card = vault.cardRow(h.id, first.id);
  const html: any = await call(db, engine, "GET", `/estate/emergency/${card.token}`);
  const page = html.body.toString();
  assert.match(page, /Linda Hayes/);
  assert.match(page, /Firm vault, drawer 3/);
  assert.match(page, /Allergic to &lt;penicillin&gt;/, "user text is escaped");
  assert.doesNotMatch(page, /Safe/, "only health documents are listed");
  assert.match(html.headers["Content-Security-Policy"], /default-src 'none'/);
  assert.equal(est.accessLog(h.id)[0].action, "emergency_card_viewed");
  const printed: any = await call(db, engine, "GET", `/estate/households/${h.id}/emergency-cards/${first.id}/print`, {}, actor.userId);
  assert.match(printed.body.toString(), /<svg[^>]+aria-label="QR code"/);
  assert.match(printed.body.toString(), new RegExp(`/api/estate/emergency/${card.token}`));
  // A new card replaces the old one.
  vault.newCard(h.id, robert.id, {}, actor);
  const gone: any = await call(db, engine, "GET", `/estate/emergency/${card.token}`);
  assert.equal(gone.status, 404);
  assert.match(gone.body.toString(), /no longer active/);
  assert.throws(() => vault.newCard(h.id, est.create(h.id, "people", { role: "child", firstName: "K", lastName: "H" }, actor).id, {}, actor), /for the clients themselves/);
  void linda;
});

test("QR encoder: version, size and finder patterns", () => {
  const q = qrEncode("https://office.example.com/api/estate/emergency/AbCdEfGhIjKlMnOpQrStUvWx");
  assert.equal(q.version, 5);
  assert.equal(q.size, 37);
  const finder = (x0: number, y0: number) => Array.from({ length: 7 }, (_, y) => Array.from({ length: 7 }, (_, x) => (q.modules[y0 + y][x0 + x] ? 1 : 0)).join("")).join("/");
  const F = "1111111/1000001/1011101/1011101/1011101/1000001/1111111";
  assert.equal(finder(0, 0), F);
  assert.equal(finder(30, 0), F);
  assert.equal(finder(0, 30), F);
  // Same modules as a reference encoder (python-qrcode, byte mode, level M, mask 2) for "lawdesk".
  const small = qrEncode("lawdesk", { mask: 2 });
  assert.equal(small.modules.map((r) => r.map((b) => (b ? 1 : 0)).join("")).join("/"), "111111100111101111111/100000100010001000001/101110101010101011101/101110101100001011101/101110101000101011101/100000101001001000001/111111101010101111111/000000001100000000000/101111100101001111100/100011011001111100101/011100110010101101110/101111011011111011100/000111111110100111011/000000001100100111101/111111100001010001010/100000101100000011111/101110101011010100010/101110101101111011100/101110101100101000100/100000100101111001100/111111101100100000010");
  assert.match(qrSvg("x"), /^<svg /);
  assert.throws(() => qrEncode("x".repeat(400)), /too long/);
});

test("Inventory: CSV has every section; printable page escapes text and logs the export", async () => {
  const { vault, db, engine, h, robert, actor, est } = vaultSetup();
  est.create(h.id, "assets", { category: "bank", description: "Checking <joint>", institution: "Prairie State Bank", accountLast4: "4410", valueCents: 2450000, ownership: "joint_survivorship", ownerPersonId: robert.id }, actor);
  est.create(h.id, "debts", { kind: "mortgage", creditor: "Heartland Home Loans", balanceCents: 8800000 }, actor);
  est.create(h.id, "digital", { category: "email", service: "Gmail", username: "r@example.com", secret: "hunter2" }, actor);
  vault.add(h.id, { kind: "will", title: "Will", originalLocation: "Safe" }, null, actor);
  const csv = parseCsv(inventoryCsv(est.bundle(h.id)));
  const sections = csv.rows.map((r) => r.cells[0]);
  for (const s of ["Asset", "Debt", "Digital asset", "Person", "Vault document"]) assert.ok(sections.includes(s), s);
  const asset = csv.rows.find((r) => r.cells[0] === "Asset")!.cells;
  assert.equal(asset[8], "24500.00");
  assert.equal(asset[7], "Outside probate");
  assert.equal(csv.rows.find((r) => r.cells[0] === "Debt")!.cells[8], "-88000.00");
  assert.ok(!inventoryCsv(est.bundle(h.id)).includes("hunter2"), "no passwords in exports");
  const page: any = await call(db, engine, "GET", `/estate/households/${h.id}/inventory.html`, {}, actor.userId);
  const html = page.body.toString();
  assert.match(html, /Checking &lt;joint&gt;/);
  assert.match(html, /\$24,500\.00/);
  assert.match(html, /Executor for Robert/);
  const csvResp: any = await call(db, engine, "GET", `/estate/households/${h.id}/inventory.csv`, {}, actor.userId);
  assert.match(csvResp.headers["Content-Disposition"], /Inventory - Robert and Linda Hayes/);
  assert.deepEqual(est.accessLog(h.id).slice(0, 2).map((l: any) => l.action), ["export_csv", "export_print"]);
});
