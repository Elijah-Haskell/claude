// DEMO DATA ONLY: marks the Hayes client file as linked to a made-up Clio matter and contacts
// (ids start with "demo-", so the screens show them without links into Clio), with a few log
// entries and one difference waiting for review. No tokens are seeded: Clio and WealthCounsel
// show as not connected until the firm connects them.

import type { DB } from "../../db.ts";
import { Estate } from "../store.ts";
import { localVals } from "./mapping.ts";
import { SyncStore } from "./store.ts";

export function seedEstateSync(db: DB, opts: { hayes: number }) {
  const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
  const store = new SyncStore(db, () => ago(50));
  const est = new Estate(db);
  const b = est.bundle(opts.hayes);
  const by = (first: string) => b.people.find((p: any) => p.firstName === first);
  store.saveLink("clio", "household", opts.hayes, "matter", "demo-1001", { etag: '"demo"', hash: "demo" });
  store.saveLink("clio", "note", opts.hayes, "note", "demo-3001", { hash: "demo" });
  const ids: [string, string][] = [
    ["Robert", "demo-2001"],
    ["Linda", "demo-2002"],
    ["Sarah", "demo-2003"],
    ["Michael", "demo-2004"],
  ];
  for (const [first, rid] of ids) {
    const p = by(first);
    if (!p) continue;
    const l = store.saveLink("clio", "person", p.id, "contact", rid, { etag: '"demo"', hash: "demo", remoteUpdatedAt: ago(50) });
    store.setBase(l.id, localVals(p));
  }
  store.log("clio", opts.hayes, "push", true, "Sent to Clio (questionnaire submitted): 7 added, 0 updated, 0 unchanged");
  const sarah = by("Sarah");
  const michael = by("Michael");
  const later = new SyncStore(db, () => ago(20));
  if (michael) {
    later.addConflict({ householdId: opts.hayes, system: "clio", entity: "person", localId: michael.id, remoteId: "demo-2004", field: "email", ours: "", theirs: "michael.hayes@example.com", theirsAt: ago(21), status: "took_theirs" });
    est.update(opts.hayes, "people", michael.id, { email: "michael.hayes@example.com" }, { userId: null });
    const ml = store.link("clio", "person", michael.id, "contact");
    if (ml) store.setBase(ml.id, { ...store.base(ml.id), email: "michael.hayes@example.com" });
    later.log("clio", opts.hayes, "webhook", true, "Took email for Michael Hayes from Clio");
  }
  if (sarah) {
    // Changed here (new work address) and in Clio (a paralegal typed another one) since the last sync.
    const ours = "sarah.ortiz@work.example.com";
    est.update(opts.hayes, "people", sarah.id, { email: ours }, { userId: null });
    const now = new SyncStore(db, () => ago(2));
    now.addConflict({ householdId: opts.hayes, system: "clio", entity: "person", localId: sarah.id, remoteId: "demo-2003", field: "email", ours, theirs: "sarah.hayesortiz@example.com", oursAt: ago(6), theirsAt: ago(3) });
    now.log("clio", opts.hayes, "webhook", true, "Sarah Hayes-Ortiz's email changed in both Lawdesk and Clio: waiting for review");
  }
}
