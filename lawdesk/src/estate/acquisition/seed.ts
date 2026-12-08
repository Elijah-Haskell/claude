// DEMO DATA ONLY: vault items and one pending import for the Hayes demo file, so the Vault and
// Import data tabs have something to show. Files are generated here (a small PDF and text).

import type { DB } from "../../db.ts";
import { Engine } from "../../engine.ts";
import { Documents } from "../../documents/documents.ts";
import { existingDocuments } from "../../documents/routes.ts";
import { buildPdf } from "../../documents/seed.ts";
import { Estate } from "../store.ts";
import { Vault } from "../vault.ts";
import { Acquisitions } from "./proposals.ts";
import { extractFromText } from "./extract.ts";
import { passwordExportToProposals } from "./passwords.ts";
import { SAMPLE_BANK_STATEMENT } from "./samples.ts";

export function seedAcquisition(db: DB, opts: { householdId: number; userId: number; today: string }) {
  const est = new Estate(db);
  const engine = new Engine(db, { today: () => opts.today });
  const docs = existingDocuments(db) ?? new Documents(db, { today: () => opts.today });
  const vault = new Vault(db, engine, docs, est);
  const actor = { userId: opts.userId };
  const hid = opts.householdId;
  const people = est.list(hid, "people");
  const find = (first: string) => people.find((p: any) => p.firstName === first);
  const robert = find("Robert"),
    linda = find("Linda"),
    sarah = find("Sarah"),
    michael = find("Michael");

  const pdf = (lines: string[]) => buildPdf(lines.map((text, i) => ({ text, bold: i === 0, size: i === 0 ? 14 : 11 })));
  vault.add(
    hid,
    { kind: "healthcare_poa", title: "Robert's durable power of attorney for health care decisions (2019)", ownerPersonId: robert.id, originalLocation: "Firm vault, drawer 3", releaseOn: "incapacity", releaseTo: [linda.id, sarah.id] },
    { filename: "Hayes R - Health care POA 2019.pdf", data: pdf(["DURABLE POWER OF ATTORNEY FOR HEALTH CARE DECISIONS", "Robert James Hayes (DEMO DOCUMENT - not a real instrument)", "Agent: Linda Marie Hayes. Alternate agent: Sarah Hayes-Ortiz.", "Signed and acknowledged 2019 (demo)."]) },
    actor,
  );
  vault.add(
    hid,
    { kind: "living_will", title: "Robert's living will declaration", ownerPersonId: robert.id, originalLocation: "Firm vault, drawer 3; copy at Wesley Medical Center (demo)", releaseOn: "now", releaseTo: [linda.id, sarah.id] },
    { filename: "Hayes R - Living will.pdf", data: pdf(["LIVING WILL DECLARATION (DEMO DOCUMENT)", "Robert James Hayes", "This is fictional demo content for the Lawdesk vault."]) },
    actor,
  );
  vault.add(hid, { kind: "will", title: "Old wills from 1998 (Hutchinson attorney, retired)", ownerPersonId: robert.id, originalLocation: "Client's safe deposit box, Prairie State Bank (demo), box 214", releaseOn: "death", releaseTo: [linda.id, sarah.id], notes: "To be revoked by the new plan. Copy only; the originals are in the box." }, null, actor);
  vault.add(hid, { kind: "insurance_policy", title: "Midwest Mutual term life policy", ownerPersonId: robert.id, originalLocation: "Home fire safe", releaseOn: "death", releaseTo: [linda.id] }, { filename: "Midwest Mutual policy page.txt", data: Buffer.from("Midwest Mutual Life Insurance Company (demo)\nPolicy Number: ML-20-5577731\nInsured: Robert J. Hayes\nFace Amount: $500,000.00\nPrimary Beneficiary: Linda M. Hayes\n", "utf8") }, actor);
  vault.add(hid, { kind: "letter_of_instruction", title: "Letter about the farm lease and the dogs", ownerPersonId: linda.id, originalLocation: "Firm file", releaseOn: "never", notes: "Firm keeps until the plan is signed." }, { filename: "Letter of instruction (draft).txt", data: Buffer.from("Demo letter of instruction: Sarah takes Biscuit and Pepper. The farm is cash-rented to a neighbor through 2027 (demo).\n", "utf8") }, actor);

  // A pending import from a sample statement: read by the same rules staff use.
  const stmt = vault.add(hid, { kind: "statement", title: "Prairie State Bank savings statement (October)", ownerPersonId: linda.id, releaseOn: "never", notes: "Uploaded to read its data" }, { filename: "Prairie State Bank statement Oct.pdf", data: pdf(SAMPLE_BANK_STATEMENT.split("\n")) }, actor);
  const acq = new Acquisitions(db, est);
  const r = extractFromText(SAMPLE_BANK_STATEMENT, { people, assets: est.list(hid, "assets") });
  acq.create(hid, { source: "document_extraction", label: `Reading of Prairie State Bank statement Oct.pdf (${r.kindLabel.toLowerCase()})`, documentId: stmt.documentId, proposals: r.proposals }, actor);

  // And a small password-manager import, passwords dropped.
  const csv = [
    "name,url,username,password,note",
    "Gmail,https://accounts.google.com/,robert.hayes@example.com,demo-not-real,",
    "Facebook,https://www.facebook.com/,linda.hayes@example.com,demo-not-real,",
    "Coinbase,https://www.coinbase.com/signin,robert.hayes@example.com,demo-not-real,",
    "Prairie State Bank,https://online.prairiestatebank.example/,rhayes,demo-not-real,",
    "Netflix,https://www.netflix.com/login,linda.hayes@example.com,demo-not-real,",
    "Southwest,https://www.southwest.com/,RHAYES66,demo-not-real,",
  ].join("\n");
  const pw = passwordExportToProposals(csv, { keepPasswords: false, ownerPersonId: robert.id });
  acq.create(hid, { source: "password_manager", label: `${pw.formatLabel} export (demo): ${pw.proposals.length} accounts, passwords dropped`, proposals: pw.proposals }, actor);

  vault.newCard(hid, robert.id, { medicalNotes: "Demo: allergic to penicillin." }, actor);
  void michael;
}
