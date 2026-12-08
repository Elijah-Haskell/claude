// Clio and WealthCounsel sync, against mocked services (an injected fetch). Nothing here talks to
// the real Clio or WealthCounsel.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { setup, call } from "./helpers.ts";
import { TokenStore, type ClioConfig } from "../../src/clio_import/api.ts";
import { ClioHttp, TokenBucket } from "../../src/estate/sync/http.ts";
import { ClioSync, verifySignature } from "../../src/estate/sync/clio.ts";
import { WcSync, signPayload, type WcConfig } from "../../src/estate/sync/wealthcounsel.ts";
import { SyncStore } from "../../src/estate/sync/store.ts";
import { autoPushCandidates, syncSetup } from "../../src/estate/sync/scheduler.ts";
import { entrySheet, entrySheetHtml, relationshipDescription, roleFromDescription, threeWay, localVals, customFieldValues } from "../../src/estate/sync/mapping.ts";

const HOST = "https://clio.test";
const CFG: ClioConfig = { clientId: "id", clientSecret: "secret", redirectUri: "https://firm.test/cb", region: "us", host: HOST, tokenKey: "token-key" };

type Res = { status: number; headers: { get(n: string): string | null }; text(): Promise<string> };
const reply = (status: number, body: any, headers: Record<string, string> = {}): Res => ({
  status,
  headers: { get: (n) => headers[n] ?? headers[n.toLowerCase()] ?? null },
  text: async () => (body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body)),
});

/** A small in-memory Clio API v4: CRUD, query/updated_since filters, cursor pages, ETags, 429s. */
class MockClio {
  clock = Date.parse("2026-12-08T15:00:00Z");
  seq = 100;
  db: Record<string, any[]> = { contacts: [], matters: [], relationships: [], notes: [], documents: [], tasks: [], calendar_entries: [], webhooks: [], practice_areas: [{ id: 7, name: "Estate Planning" }], custom_fields: [], calendars: [{ id: 55, name: "Jordan", type: "UserCalendar" }] };
  log: { method: string; path: string; body?: any; ifMatch?: string }[] = [];
  puts: { url: string; body: string }[] = [];
  force429 = 0;
  tick() {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }
  add(res: string, rec: any) {
    const r = { id: ++this.seq, etag: `"e${this.seq}"`, updated_at: this.tick(), ...rec };
    this.db[res].push(r);
    return r;
  }
  touch(r: any) {
    r.etag = `"e${++this.seq}"`;
    r.updated_at = this.tick();
  }
  fetch = async (url: string, init: any = {}): Promise<Res> => {
    const method = init.method ?? "GET";
    if (url.startsWith("https://s3.test/")) {
      this.puts.push({ url, body: init.body });
      return reply(200, "");
    }
    const u = new URL(url);
    const path = u.pathname.replace(/^\/api\/v4/, "");
    const body = init.body ? JSON.parse(init.body) : undefined;
    this.log.push({ method, path: path + u.search, body, ifMatch: init.headers?.["If-Match"] });
    if (this.force429 > 0) {
      this.force429--;
      return reply(429, { error: { message: "slow down" } }, { "Retry-After": "7" });
    }
    if (path === "/users/who_am_i.json") return reply(200, { data: { id: 9, name: "Jordan" } });
    let m = /^\/(\w+)\.json$/.exec(path);
    if (m) {
      const res = m[1];
      const list = this.db[res];
      if (!list) return reply(404, {});
      if (method === "GET") {
        let rows = list.slice();
        const q = u.searchParams.get("query")?.toLowerCase();
        if (q) rows = rows.filter((r) => JSON.stringify([r.name, r.first_name, r.last_name, `${r.first_name} ${r.last_name}`, r.email_addresses, r.description]).toLowerCase().includes(q));
        const since = u.searchParams.get("updated_since");
        if (since) rows = rows.filter((r) => r.updated_at > since);
        const mid = u.searchParams.get("matter_id");
        if (mid) rows = rows.filter((r) => String(r.matter?.id) === mid);
        const limit = Number(u.searchParams.get("limit") ?? 200);
        const start = Number(u.searchParams.get("page_token") ?? 0);
        const page = rows.slice(start, start + limit);
        const meta: any = { paging: {} };
        if (start + limit < rows.length) {
          const n = new URL(url);
          n.searchParams.set("page_token", String(start + limit));
          meta.paging.next = n.toString();
        }
        return reply(200, { data: page, meta });
      }
      if (method === "POST") {
        const d = { ...body.data };
        if (res === "contacts") d.name = d.type === "Company" ? d.name : `${d.first_name} ${d.last_name}`;
        if (res === "contacts") for (const k of ["email_addresses", "phone_numbers", "addresses"]) if (d[k]) d[k] = d[k].map((x: any) => ({ id: ++this.seq, ...x }));
        if (res === "matters" && d.custom_field_values) d.custom_field_values = d.custom_field_values.map((v: any) => ({ id: `cf-${++this.seq}`, custom_field: v.custom_field, value: v.value }));
        if (res === "documents") {
          const uuid = `u${this.seq + 1}`;
          d.latest_document_version = { uuid, put_url: `https://s3.test/${uuid}`, put_headers: [{ name: "x-amz-test", value: "1" }] };
        }
        return reply(201, { data: this.add(res, d) });
      }
    }
    m = /^\/(\w+)\/(\d+)(?:\/(\w+))?\.json$/.exec(path);
    if (m) {
      const list = this.db[m[1]];
      const r = list?.find((x) => String(x.id) === m![2]);
      if (!r) return reply(404, { error: { message: "not found" } });
      if (method === "GET") return reply(200, { data: r }, { ETag: r.etag });
      if (method === "DELETE") {
        list.splice(list.indexOf(r), 1);
        return reply(204, undefined);
      }
      if (init.headers?.["If-Match"] && init.headers["If-Match"] !== r.etag) return reply(412, { error: { message: "etag mismatch" } });
      const d = body.data;
      for (const [k, v] of Object.entries(d)) {
        if (k === "custom_field_values") {
          for (const cv of v as any[]) {
            if (cv.id) {
              const cur = r.custom_field_values.find((x: any) => x.id === cv.id);
              if (cv._destroy) r.custom_field_values.splice(r.custom_field_values.indexOf(cur), 1);
              else cur.value = cv.value;
            } else (r.custom_field_values ??= []).push({ id: `cf-${++this.seq}`, custom_field: cv.custom_field, value: cv.value });
          }
        } else if (Array.isArray(v) && Array.isArray(r[k])) {
          for (const item of v as any[]) {
            const cur = item.id ? r[k].find((x: any) => x.id === item.id) : null;
            if (cur) Object.assign(cur, item);
            else r[k].push({ id: ++this.seq, ...item });
          }
        } else r[k] = v;
      }
      if (m[1] === "tasks" && d.status === "complete") r.completed_at = new Date(this.clock).toISOString();
      this.touch(r);
      return reply(200, { data: r }, { ETag: r.etag });
    }
    return reply(404, {});
  };
  count(method: string, prefix: string) {
    return this.log.filter((l) => l.method === method && l.path.startsWith(prefix)).length;
  }
}

function clioSetup(publicUrl: string | null = null) {
  const s = setup();
  const mock = new MockClio();
  const slept: number[] = [];
  const http = new ClioHttp(s.db, CFG, { fetch: mock.fetch as any, sleep: async (ms) => void (slept.push(ms), (mock.clock += ms)), now: () => mock.clock });
  new TokenStore(s.db, CFG).save({ accessToken: "at", refreshToken: "rt", expiresAt: mock.clock + 30 * 86400_000 }, mock.clock);
  const sync = new ClioSync(s.db, http, { publicUrl });
  const kid = s.est.create(s.h.id, "people", { role: "child", firstName: "Sarah", lastName: "Hayes", dob: "1990-02-11", email: "sarah@example.com", relationship: "daughter" }, s.actor);
  s.est.update(s.h.id, "people", s.robert.id, { email: "robert@example.com", phone: "316-555-0142" }, s.actor);
  s.est.create(s.h.id, "fiduciaries", { forPersonId: s.robert.id, role: "executor", personId: s.linda.id, rank: 1 }, s.actor);
  s.est.create(s.h.id, "fiduciaries", { forPersonId: s.robert.id, role: "executor", personId: kid.id, rank: 2 }, s.actor);
  s.est.create(s.h.id, "fiduciaries", { forPersonId: s.linda.id, role: "healthcare_agent", personId: kid.id, rank: 1 }, s.actor);
  s.est.create(s.h.id, "assets", { category: "bank", description: "Checking", valueCents: 2500000, ownership: "individual", ownerPersonId: s.robert.id }, s.actor);
  return { ...s, mock, http, sync, kid, slept };
}

test("matching finds existing Clio contacts by email or name + date of birth, so nobody is duplicated", async () => {
  const { sync, mock, h } = clioSetup();
  mock.add("contacts", { type: "Person", first_name: "Robert", last_name: "Hayes", name: "Robert Hayes", email_addresses: [{ id: 1, address: "ROBERT@example.com", default_email: true }] });
  mock.add("contacts", { type: "Person", first_name: "Linda", last_name: "Hayes", name: "Linda Hayes", date_of_birth: "1960-09-21" });
  mock.add("contacts", { type: "Person", first_name: "Linda", last_name: "Hayes", name: "Linda Hayes", date_of_birth: "1971-01-01" }); // a different Linda
  const r = await sync.pushHousehold(h.id);
  assert.deepEqual(r.problems, []);
  const people = mock.db.contacts.filter((c) => c.type === "Person");
  assert.equal(people.length, 4, "only Sarah is new");
  assert.equal(people.filter((c) => c.first_name === "Robert").length, 1);
  assert.equal(people.filter((c) => c.first_name === "Linda").length, 2);
  // Robert's Clio contact got our phone, Linda's (the right one) was linked.
  assert.equal(mock.db.contacts[0].phone_numbers[0].number, "316-555-0142");
  const linda = sync.store.link("clio", "person", (await sync.est.clients(h.id))[1].id, "contact")!;
  assert.equal(linda.remoteId, String(mock.db.contacts[1].id));
  // Pushing again changes nothing and creates nothing.
  const before = mock.log.length;
  const again = await sync.pushHousehold(h.id);
  assert.equal(again.created, 0);
  assert.equal(mock.db.contacts.length, 4);
  assert.equal(mock.log.slice(before).filter((l) => l.method === "POST").length, 0);
});

test("a shared email does not merge two spouses into one Clio contact", async () => {
  const { sync, mock, h, est, linda, actor } = clioSetup();
  est.update(h.id, "people", linda.id, { email: "robert@example.com" }, actor);
  await sync.pushHousehold(h.id);
  assert.equal(mock.db.contacts.filter((c) => c.first_name === "Linda").length, 1);
  assert.equal(mock.db.contacts.filter((c) => c.first_name === "Robert").length, 1);
});

test("push creates the matter, relationships, note and inventory, then updates with If-Match (idempotent)", async () => {
  const { sync, mock, h, est, robert, actor } = clioSetup();
  const r1 = await sync.pushHousehold(h.id);
  assert.deepEqual(r1.problems, []);
  assert.equal(mock.db.matters.length, 1);
  const m = mock.db.matters[0];
  assert.equal(m.practice_area.id, 7);
  assert.equal(m.client.id, mock.db.contacts.find((c) => c.first_name === "Robert").id);
  assert.equal(mock.db.notes.length, 1);
  assert.match(mock.db.notes[0].detail, /Intake summary/);
  assert.doesNotMatch(mock.db.notes[0].detail, /\d{3}-\d{2}-\d{4}/, "no SSNs in the note");
  // Inventory: create → PUT to storage → fully_uploaded.
  assert.equal(mock.db.documents.length, 1);
  assert.equal(mock.puts.length, 1);
  assert.match(mock.puts[0].body, /Checking/);
  assert.equal(mock.db.documents[0].fully_uploaded, true);
  // Change a phone number: one PATCH with the etag we read.
  est.update(h.id, "people", robert.id, { phone: "316-555-0199" }, actor);
  mock.log = [];
  const r2 = await sync.pushHousehold(h.id);
  assert.equal(r2.created, 0);
  const patches = mock.log.filter((l) => l.method === "PATCH" && l.path.startsWith("/contacts/"));
  assert.equal(patches.length, 1);
  assert.ok(patches[0].ifMatch, "If-Match sent");
  assert.equal(mock.db.contacts.find((c) => c.first_name === "Robert").phone_numbers.length, 1, "updated in place, not added");
  assert.equal(mock.db.contacts.find((c) => c.first_name === "Robert").phone_numbers[0].number, "316-555-0199");
  // Nothing changed: no writes at all.
  mock.log = [];
  await sync.pushHousehold(h.id);
  assert.equal(mock.log.filter((l) => l.method !== "GET").length, 0);
});

test("a 412 from Clio (changed meanwhile) re-reads and merges instead of overwriting", async () => {
  const { sync, mock, h, est, robert, actor } = clioSetup();
  await sync.pushHousehold(h.id);
  est.update(h.id, "people", robert.id, { phone: "316-555-0100" }, actor);
  const c = mock.db.contacts.find((x) => x.first_name === "Robert");
  // Someone edits Robert's email in Clio right after our read: simulate by changing the etag on the first PATCH.
  const orig = mock.fetch;
  let once = true;
  mock.fetch = async (url: string, init: any = {}) => {
    if (once && init.method === "PATCH" && url.includes(`/contacts/${c.id}`)) {
      once = false;
      c.email_addresses[0].address = "bob@example.com";
      mock.touch(c);
    }
    return orig(url, init);
  };
  (sync.http as any).fetch = mock.fetch;
  await sync.pushHousehold(h.id);
  const p = est.get(h.id, "people", robert.id);
  assert.equal(p.email, "bob@example.com", "Clio's new email came in");
  assert.equal(c.phone_numbers[0].number, "316-555-0100", "our phone went out");
});

test("relationship descriptions name family roles and fiduciary roles", async () => {
  const { sync, mock, h, est } = clioSetup();
  const b = est.bundle(h.id);
  const sarah = b.people.find((p: any) => p.firstName === "Sarah");
  assert.equal(relationshipDescription(sarah, b), "Child; Executor for Robert (alternate); Health care agent for Linda");
  assert.equal(relationshipDescription(b.people[1], b), "Spouse; Executor for Robert");
  await sync.pushHousehold(h.id);
  const descs = mock.db.relationships.map((r) => r.description).sort();
  assert.deepEqual(descs, ["Child; Executor for Robert (alternate); Health care agent for Linda", "Spouse; Executor for Robert"]);
  assert.deepEqual(roleFromDescription("Son; Personal Representative"), { role: "child", fiduciaryRoles: ["executor"] });
  assert.equal(roleFromDescription("Wife").role, "spouse");
  assert.deepEqual(roleFromDescription("Successor Trustee").fiduciaryRoles, ["trustee"]);
});

test("mapped custom fields are set on the matter and updated in place", async () => {
  const { sync, mock, h, est, actor } = clioSetup();
  sync.store.saveSettings("clio", { config: { customFields: { estate_value: { id: "301", name: "Estate value", type: "currency" }, county: { id: "302", name: "County", type: "text_line" } } } });
  est.updateHousehold(h.id, { county: "Sedgwick" }, actor);
  await sync.pushHousehold(h.id);
  const m = mock.db.matters[0];
  assert.deepEqual(m.custom_field_values.map((v: any) => [v.custom_field.id, v.value]).sort(), [[301, 25000], [302, "Sedgwick"]]);
  est.create(h.id, "assets", { category: "vehicle", description: "Truck", valueCents: 1000000, ownership: "individual" }, actor);
  await sync.pushHousehold(h.id);
  assert.equal(m.custom_field_values.length, 2, "updated, not added");
  assert.equal(m.custom_field_values.find((v: any) => v.custom_field.id === 301).value, 35000);
  // Pure mapping: an emptied fact deletes the value.
  assert.deepEqual(customFieldValues({ county: { id: "302", type: "text_line" } }, { county: null }, [{ id: "cf-1", custom_field: { id: 302 }, value: "X" }]), [{ id: "cf-1", _destroy: true }]);
});

test("timeline deadlines become Clio tasks; completion flows both ways", async () => {
  const { sync, mock, h, db } = clioSetup();
  const ins = db.prepare("INSERT INTO estate_timeline (household_id, rule_id, title, due_on, status, updated_at, basis) VALUES (?,?,?,?,?,?,?)");
  const t1 = Number(ins.run(h.id, "r1", "File the inventory", "2027-01-15", "open", "2026-12-01T00:00:00Z", "Letters + 60 days").lastInsertRowid);
  const t2 = Number(ins.run(h.id, "r2", "Publish notice to creditors", "2026-12-20", "open", "2026-12-01T00:00:00Z", null).lastInsertRowid);
  sync.store.saveSettings("clio", { config: { deadlinesAs: "both" } });
  await sync.pushHousehold(h.id);
  assert.equal(mock.db.tasks.length, 2);
  assert.equal(mock.db.calendar_entries.length, 2);
  assert.equal(mock.db.tasks[0].assignee.id, 9);
  assert.equal(mock.db.calendar_entries[0].calendar_owner.id, 55);
  // Done here → complete in Clio (same task, no duplicate).
  db.prepare("UPDATE estate_timeline SET status = 'done', done_on = '2026-12-08' WHERE id = ?").run(t1);
  await sync.pushHousehold(h.id);
  assert.equal(mock.db.tasks.length, 2);
  const task1 = mock.db.tasks.find((t) => t.name === "File the inventory");
  assert.equal(task1.status, "complete");
  assert.match(mock.db.calendar_entries.find((c) => c.summary.includes("inventory")).summary, /^Done:/);
  // Completed in Clio → done here (via the poll).
  const task2 = mock.db.tasks.find((t) => t.name.startsWith("Publish"));
  task2.status = "complete";
  task2.completed_at = "2026-12-09T10:00:00Z";
  mock.touch(task2);
  await sync.poll();
  const row: any = db.prepare("SELECT status, done_on FROM estate_timeline WHERE id = ?").get(t2);
  assert.equal(row.status, "done");
  assert.equal(row.done_on, "2026-12-09");
  // And the next push doesn't reopen it.
  await sync.pushHousehold(h.id);
  assert.equal(task2.status, "complete");
});

test("pull: one side changed wins with an audit entry; both changed waits for review; keep ours / take theirs", async () => {
  const { sync, mock, h, est, robert, kid, actor } = clioSetup();
  await sync.pushHousehold(h.id);
  const rc = mock.db.contacts.find((c) => c.first_name === "Robert");
  const sc = mock.db.contacts.find((c) => c.first_name === "Sarah");
  // Only Clio changed Robert's phone.
  rc.phone_numbers[0].number = "316-555-7777";
  mock.touch(rc);
  // Both changed Sarah's email.
  sc.email_addresses[0].address = "sarah.clio@example.com";
  mock.touch(sc);
  est.update(h.id, "people", kid.id, { email: "sarah.lawdesk@example.com" }, actor);
  const r = await sync.pullHousehold(h.id);
  assert.equal(r.pulled, 1);
  assert.equal(r.conflicts, 1);
  assert.equal(est.get(h.id, "people", robert.id).phone, "316-555-7777");
  assert.equal(est.get(h.id, "people", kid.id).email, "sarah.lawdesk@example.com", "not overwritten");
  const all = sync.store.conflicts(h.id, "all");
  assert.ok(all.some((c) => c.status === "took_theirs" && c.field === "phone"), "audit entry");
  const open = sync.store.conflicts(h.id, "open");
  assert.equal(open.length, 1);
  assert.deepEqual([open[0].ours, open[0].theirs], ["sarah.lawdesk@example.com", "sarah.clio@example.com"]);
  // A push while it waits leaves Clio's value alone.
  await sync.pushHousehold(h.id);
  assert.equal(sc.email_addresses[0].address, "sarah.clio@example.com");
  // Keep ours → the next push sends it.
  await call(sync.db, null, "POST", `/estate/households/${h.id}/sync/conflicts/${open[0].id}/resolve`, { choice: "ours" });
  await sync.pushHousehold(h.id);
  assert.equal(sc.email_addresses[0].address, "sarah.lawdesk@example.com");
  // Both change again; take theirs.
  sc.email_addresses[0].address = "s2@example.com";
  mock.touch(sc);
  est.update(h.id, "people", kid.id, { email: "s3@example.com" }, actor);
  await sync.pullHousehold(h.id);
  const c2 = sync.store.conflicts(h.id, "open")[0];
  sync.resolve(c2.id, "theirs", null);
  assert.equal(est.get(h.id, "people", kid.id).email, "s2@example.com");
  // "Newest wins" instead of review: Clio's later edit is taken.
  sync.store.saveSettings("clio", { config: { conflictPolicy: "newest" } });
  est.update(h.id, "people", kid.id, { email: "older@example.com" }, actor);
  mock.clock = Date.now() + 3600_000; // Clio's edit is an hour newer than ours
  new TokenStore(sync.db, CFG).save({ accessToken: "at", refreshToken: "rt", expiresAt: mock.clock + 86400_000 }, mock.clock);
  sc.email_addresses[0].address = "newer@example.com";
  mock.touch(sc);
  await sync.pullHousehold(h.id);
  assert.equal(est.get(h.id, "people", kid.id).email, "newer@example.com");
  assert.equal(sync.store.conflicts(h.id, "open").length, 0);
});

test("three-way rules (pure)", () => {
  const v = (o: any) => ({ firstName: "", middleName: "", lastName: "", dob: "", email: "", phone: "", address: "", ...o });
  const base = v({ email: "a" });
  assert.deepEqual(threeWay(v({ email: "a" }), v({ email: "b" }), base).takeTheirs, { email: "b" });
  assert.deepEqual(threeWay(v({ email: "c" }), v({ email: "a" }), base).takeTheirs, {});
  assert.equal(threeWay(v({ email: "c" }), v({ email: "b" }), base).conflicts.length, 1);
  assert.deepEqual(threeWay(v({ email: "c" }), v({ email: "b" }), base, { policy: "newest", oursAt: "2026-01-02", theirsAt: "2026-01-01" }).keptOurs.map((x) => x.field), ["email"]);
  // First link: blanks are filled from theirs, ours otherwise stands.
  assert.deepEqual(threeWay(v({ email: "x" }), v({ email: "y", phone: "1" }), {}).takeTheirs, { phone: "1" });
});

test("webhooks: created with a URL token, handshake echoes the secret, signatures checked, renewed before expiry", async () => {
  const { sync, mock, h, est, robert } = clioSetup("https://office.firm.test");
  await sync.pushHousehold(h.id);
  const r = await sync.ensureWebhooks();
  assert.equal((r as any).created, 3);
  assert.deepEqual(mock.db.webhooks.map((w) => w.model).sort(), ["contact", "matter", "task"]);
  const hook = mock.db.webhooks.find((w) => w.model === "contact");
  assert.match(hook.url, /^https:\/\/office\.firm\.test\/api\/estate\/sync\/clio\/webhook\/[\w-]{20,}$/);
  assert.ok(Date.parse(hook.expires_at) - mock.clock <= 31 * 86400_000);
  const token = hook.url.split("/").pop();
  // Handshake.
  const hs = sync.handleWebhook(token, { "x-hook-secret": "shh-123" }, "");
  assert.equal(hs.status, 200);
  assert.equal(hs.headers!["X-Hook-Secret"], "shh-123");
  assert.equal(sync.handleWebhook(token, { "x-hook-secret": "again" }, "").status, 403, "a second handshake is refused");
  assert.equal(sync.handleWebhook("nope", {}, "{}").status, 410);
  // A change to Robert in Clio arrives.
  const rc = mock.db.contacts.find((c) => c.first_name === "Robert");
  rc.first_name = "Bob";
  mock.touch(rc);
  const raw = JSON.stringify({ data: { id: rc.id, etag: rc.etag } });
  const sig = createHmac("sha256", "shh-123").update(raw).digest("hex");
  assert.equal(sync.handleWebhook(token, { "x-hook-signature": "0".repeat(64) }, raw).status, 401);
  assert.equal(sync.handleWebhook(token, {}, raw).status, 401);
  assert.equal(sync.handleWebhook(token, { "x-hook-signature": sig }, raw).status, 200);
  await sync.idle();
  assert.equal(est.get(h.id, "people", robert.id).firstName, "Bob");
  assert.ok(verifySignature("k", "body", createHmac("sha256", "k").update("body").digest("base64")));
  assert.ok(!verifySignature("k", "body", null));
  // Renewal: nothing to do now; 25 days later every active hook is extended.
  for (const w of mock.db.webhooks.filter((x) => x.model !== "contact")) sync.handleWebhook(w.url.split("/").pop(), { "x-hook-secret": "s" }, "");
  mock.log = [];
  assert.equal((await sync.ensureWebhooks() as any).renewed, 0);
  mock.clock += 25 * 86400_000;
  const r2: any = await sync.ensureWebhooks();
  assert.equal(r2.renewed, 3);
  assert.equal(mock.count("PATCH", "/webhooks/"), 3);
  assert.ok(Date.parse(mock.db.webhooks[0].expires_at) > mock.clock + 29 * 86400_000);
});

test("without a public https address webhooks are not created (polling only)", async () => {
  const { sync, mock } = clioSetup(null);
  const r = await sync.ensureWebhooks();
  assert.equal(r.ok, false);
  assert.equal(mock.db.webhooks.length, 0);
});

test("rate limit: token bucket of 50 a minute, and a 429 waits Retry-After", async () => {
  const b = new TokenBucket(50, 60_000, 0);
  for (let i = 0; i < 50; i++) assert.equal(b.take(0), 0);
  assert.equal(b.take(0), 1200);
  assert.equal(b.take(1200), 0);
  const { http, mock, slept } = clioSetup();
  mock.force429 = 2;
  const r = await http.get("/contacts.json");
  assert.equal(r.status, 200);
  assert.deepEqual(slept.filter((x) => x === 7000).length, 2);
  // 60 quick requests: the last 10 had to wait.
  slept.length = 0;
  for (let i = 0; i < 60; i++) await http.get("/users/who_am_i.json");
  assert.ok(slept.length >= 10);
});

test("pagination follows meta.paging.next 200 at a time", async () => {
  const { http, mock } = clioSetup();
  for (let i = 0; i < 450; i++) mock.add("contacts", { type: "Person", first_name: `P${i}`, last_name: "X" });
  const all = await http.all("/contacts.json");
  assert.equal(all.length, 450);
  const gets = mock.log.filter((l) => l.path.startsWith("/contacts.json"));
  assert.equal(gets.length, 3);
  assert.match(gets[0].path, /limit=200/);
});

test("import a client file from an existing Clio matter", async () => {
  const { sync, mock, est, actor } = clioSetup();
  const client = mock.add("contacts", { type: "Person", first_name: "Ann", last_name: "Lee", date_of_birth: "1950-03-04", email_addresses: [{ id: 1, address: "ann@example.com", default_email: true }] });
  const spouse = mock.add("contacts", { type: "Person", first_name: "Tom", last_name: "Lee" });
  const son = mock.add("contacts", { type: "Person", first_name: "Max", last_name: "Lee" });
  const church = mock.add("contacts", { type: "Company", name: "Grace Church" });
  const m = mock.add("matters", { description: "Ann and Tom Lee estate plan", display_number: "00042-Lee", client: { id: client.id, name: "Ann Lee" }, practice_area: { name: "Estate Planning" } });
  mock.add("relationships", { matter: { id: m.id }, contact: { id: spouse.id }, description: "Husband" });
  mock.add("relationships", { matter: { id: m.id }, contact: { id: son.id }, description: "Son; Successor Trustee" });
  mock.add("relationships", { matter: { id: m.id }, contact: { id: church.id }, description: "Charity" });
  const found = await sync.searchMatters("Lee");
  assert.equal(found[0].number, "00042-Lee");
  const hh = await sync.importMatter(String(m.id), actor);
  const b = est.bundle(hh.id);
  assert.deepEqual(b.people.map((p: any) => [p.role, p.firstName || p.organization]), [["client", "Ann"], ["spouse", "Tom"], ["child", "Max"], ["charity", "Grace Church"]]);
  assert.equal(b.people[0].email, "ann@example.com");
  assert.equal(b.people[0].dob, "1950-03-04");
  assert.deepEqual(b.fiduciaries.map((f: any) => f.role), ["trustee"]);
  await assert.rejects(sync.importMatter(String(m.id), actor), /already linked/);
  // Pushing the imported file creates no new contacts or matter.
  await sync.pushHousehold(hh.id);
  assert.equal(mock.db.contacts.length, 4);
  assert.equal(mock.db.matters.length, 1);
});

test("automatic push picks submitted files and administration changes", () => {
  const { db, h, est, actor } = setup();
  const store = new SyncStore(db);
  assert.equal(autoPushCandidates(db, store, "clio", { adminChanges: true }).length, 0);
  db.prepare("UPDATE estate_households SET submitted_at = ?, status = 'submitted' WHERE id = ?").run("2026-12-08T10:00:00Z", h.id);
  assert.equal(autoPushCandidates(db, store, "clio", { adminChanges: true })[0].reason, "questionnaire submitted");
  db.prepare("INSERT INTO estate_sync_log (system, household_id, at, direction, ok, summary) VALUES ('clio', ?, '2026-12-08T11:00:00Z', 'push', 1, 'x')").run(h.id);
  assert.equal(autoPushCandidates(db, store, "clio", { adminChanges: true }).length, 0);
  db.prepare("INSERT INTO estate_events (household_id, kind, on_date, created_at) VALUES (?, 'letters_issued', '2026-12-08', '2026-12-08T12:00:00Z')").run(h.id);
  assert.equal(autoPushCandidates(db, store, "clio", { adminChanges: true })[0].reason, "administration or timeline change");
  assert.equal(autoPushCandidates(db, store, "clio", { adminChanges: false }).length, 0);
  void est;
  void actor;
});

// ---------------------------------------------------------------- WealthCounsel

class MockWc {
  contacts: any[] = [];
  matters: any[] = [];
  log: { method: string; path: string; body?: any; auth?: string }[] = [];
  hooks: { url: string; headers: any; body: string }[] = [];
  seq = 500;
  tokenCalls: string[] = [];
  refreshN = 0;
  fetch = async (url: string, init: any = {}): Promise<Res> => {
    const method = init.method ?? "GET";
    if (url.startsWith("https://hooks.zapier.com/")) {
      this.hooks.push({ url, headers: init.headers, body: init.body });
      return reply(200, { status: "success" });
    }
    if (url === "https://wc.test/oauth2/token") {
      const f = new URLSearchParams(init.body);
      this.tokenCalls.push(f.get("grant_type")!);
      if (f.get("grant_type") === "password" && f.get("password") !== "right") return reply(400, { error: "invalid_grant" });
      if (f.get("grant_type") === "refresh_token" && f.get("refresh_token") !== `r${this.refreshN}`) return reply(400, { error: "invalid_grant" });
      this.refreshN++;
      return reply(200, { access_token: `a${this.refreshN}`, refresh_token: `r${this.refreshN}`, expires_in: 3600 });
    }
    const u = new URL(url);
    const path = u.pathname.replace(/^\/v1/, "");
    const body = init.body ? JSON.parse(init.body) : undefined;
    this.log.push({ method, path: path + u.search, body, auth: init.headers?.Authorization });
    const list = path.startsWith("/contacts") ? this.contacts : this.matters;
    const id = path.split("/")[2];
    if (!id && method === "GET") {
      let rows = list.slice();
      if (u.searchParams.get("externalId")) rows = rows.filter((c) => c.externalId === u.searchParams.get("externalId"));
      if (u.searchParams.get("name")) rows = rows.filter((c) => `${c.firstName} ${c.lastName}`.toLowerCase().includes(u.searchParams.get("name")!.toLowerCase()));
      return reply(200, rows);
    }
    if (!id && method === "POST") {
      const rec = { ...body, id: String(++this.seq), modified: new Date().toISOString() };
      list.push(rec);
      return reply(201, rec);
    }
    const rec = list.find((x) => x.id === id);
    if (!rec) return reply(404, { message: "not found" });
    if (method === "GET") return reply(200, rec);
    if (method === "PUT") {
      for (const k of Object.keys(rec)) if (k !== "id") delete rec[k];
      Object.assign(rec, body, { modified: new Date().toISOString() });
      return reply(204, undefined);
    }
    return reply(405, {});
  };
}

const WCFG: WcConfig = { clientId: "wcid", clientSecret: "wcsecret", apiUrl: "https://wc.test/v1", tokenUrl: "https://wc.test/oauth2/token", authorizeUrl: "https://member.wc.test/oauth", redirectUri: "https://firm.test/wc/cb" };

test("WealthCounsel: contacts carry externalId, spouses are linked by spouseId, the matter lists both clients", async () => {
  const s = setup();
  s.est.create(s.h.id, "people", { role: "child", firstName: "Sarah", lastName: "Hayes", dob: "1990-02-11" }, s.actor);
  const mock = new MockWc();
  const wc = new WcSync(s.db, WCFG, { fetch: mock.fetch as any, sleep: async () => {} });
  await assert.rejects(wc.connectWithPassword("member", "wrong"), /refused/);
  await wc.connectWithPassword("member", "right");
  assert.equal(JSON.stringify(s.db.prepare("SELECT config FROM estate_sync_settings").all()).includes("right"), false, "password not stored");
  wc.store.saveSettings("wealthcounsel", { config: { mode: "api" } });
  const r: any = await wc.pushHousehold(s.h.id);
  assert.deepEqual(r.problems, []);
  assert.equal(mock.contacts.length, 3);
  const rob = mock.contacts.find((c) => c.firstName === "Robert");
  const lin = mock.contacts.find((c) => c.firstName === "Linda");
  assert.equal(rob.externalId, `lawdesk-person-${s.robert.id}`);
  assert.equal(rob.spouseId, lin.id);
  assert.equal(lin.spouseId, rob.id);
  assert.equal(rob.client, true);
  assert.equal(mock.contacts.find((c) => c.firstName === "Sarah").client, false);
  assert.equal(mock.matters.length, 1);
  assert.equal(mock.matters[0].type, "estate-planning");
  assert.deepEqual(mock.matters[0].clients, [rob.id, lin.id]);
  // Again: nothing new.
  await wc.pushHousehold(s.h.id);
  assert.equal(mock.contacts.length, 3);
  assert.equal(mock.matters.length, 1);
  // A change in WealthCounsel is pulled.
  lin.firstName = "Lynn";
  await wc.pullHousehold(s.h.id);
  assert.equal(s.est.get(s.h.id, "people", s.linda.id).firstName, "Lynn");
  // Access tokens last an hour; the rotated refresh token is the one kept.
  (wc as any).now = () => Date.now() + 2 * 3600_000;
  await wc.pullHousehold(s.h.id);
  assert.deepEqual(mock.tokenCalls, ["password", "password", "refresh_token"]);
  assert.equal(wc.tokens()!.refresh, "r2");
});

test("WealthCounsel administration matter uses administration-death", async () => {
  const s = setup();
  s.est.update(s.h.id, "people", s.robert.id, { deceasedOn: "2026-11-01" }, s.actor);
  s.db.prepare("INSERT INTO estate_administrations (household_id, subject_person_id, kind, path, court_county, case_number, opened_on) VALUES (?, ?, 'death', 'simplified', 'Sedgwick', '2026-PR-1', '2026-11-05')").run(s.h.id, s.robert.id);
  const mock = new MockWc();
  const wc = new WcSync(s.db, WCFG, { fetch: mock.fetch as any });
  await wc.connectWithPassword("m", "right");
  wc.store.saveSettings("wealthcounsel", { config: { mode: "api" } });
  await wc.pushHousehold(s.h.id);
  const adm = mock.matters.find((m) => m.type === "administration-death");
  assert.ok(adm);
  assert.equal(adm.refnum.startsWith("lawdesk-administration-"), true);
  assert.equal(mock.contacts.find((c) => c.firstName === "Robert").status, "Deceased");
});

test("Zapier: outbound payload is signed; inbound needs the shared secret", async () => {
  const s = setup();
  const mock = new MockWc();
  const wc = new WcSync(s.db, WCFG, { fetch: mock.fetch as any, now: () => 1_765_000_000_000 });
  const secrets = wc.newSecrets();
  wc.store.saveSettings("wealthcounsel", { config: { mode: "zapier", zapierHookUrl: "https://hooks.zapier.com/hooks/catch/1/abc/" } });
  await wc.pushHousehold(s.h.id);
  const sent = mock.hooks[0];
  const ts = sent.headers["X-Lawdesk-Timestamp"];
  assert.equal(sent.headers["X-Lawdesk-Signature"], `sha256=${signPayload(secrets.signingSecret, ts, sent.body)}`);
  const payload = JSON.parse(sent.body);
  assert.equal(payload.contacts[0].externalId, `lawdesk-person-${s.robert.id}`);
  assert.equal(payload.contacts[0].spouseExternalId, `lawdesk-person-${s.linda.id}`);
  assert.deepEqual(payload.matters[0].clients, [`lawdesk-person-${s.robert.id}`, `lawdesk-person-${s.linda.id}`]);
  // Inbound.
  const data = { id: "WC-9", externalId: `lawdesk-person-${s.linda.id}`, firstName: "Linda", lastName: "Hayes", dob: "1960-09-21", emails: [{ type: "home", email: "linda.new@example.com" }] };
  assert.equal(wc.handleZapierInbound({}, { type: "contact", data }).status, 401);
  assert.equal(wc.handleZapierInbound({ "x-lawdesk-secret": "wrong" }, { type: "contact", data }).status, 401);
  const ok = wc.handleZapierInbound({ "x-lawdesk-secret": secrets.inboundSecret }, { type: "contact", data });
  assert.equal(ok.status, 200);
  assert.equal(s.est.get(s.h.id, "people", s.linda.id).email, "linda.new@example.com");
  assert.equal(wc.store.link("wealthcounsel", "person", s.linda.id, "contact")!.remoteId, "WC-9");
  // Only Zapier's hooks host is accepted.
  await assert.rejects(call(s.db, s.engine, "PUT", "/estate/sync/settings/wealthcounsel", { zapierHookUrl: "https://evil.test/x" }), /hooks\.zapier\.com/);
});

test("entry sheet lists what WealthCounsel's API can't take, in drafting order, escaped", async () => {
  const s = setup();
  const kid = s.est.create(s.h.id, "people", { role: "child", firstName: "<b>Emma</b>", lastName: "Hayes", dob: "2015-01-01" }, s.actor);
  s.est.create(s.h.id, "fiduciaries", { forPersonId: s.robert.id, role: "guardian_minor", personId: s.linda.id, rank: 1 }, s.actor);
  s.est.create(s.h.id, "assets", { category: "real_estate", description: "Home", ownership: "joint_survivorship", ownerPersonId: s.robert.id, jointOwnerPersonId: s.linda.id, valueCents: 30000000 }, s.actor);
  const sheet = entrySheet(s.est.bundle(s.h.id));
  assert.deepEqual(sheet.sections.map((x) => x.title.slice(0, 2)), ["1.", "2.", "3.", "4.", "4.", "5.", "5.", "6.", "7."]);
  assert.equal(sheet.sections[1].rows[0][0], "<b>Emma</b> Hayes");
  const html = entrySheetHtml(s.est.bundle(s.h.id));
  assert.ok(html.includes("&lt;b&gt;Emma&lt;/b&gt;"));
  assert.ok(!html.includes("<b>Emma"));
  assert.match(html, /Joint with right of survivorship/);
  void kid;
});

test("routes: the sync tab's status shows links, log and conflicts", async () => {
  const s = setup();
  const store = new SyncStore(s.db);
  const l = store.saveLink("clio", "person", s.robert.id, "contact", "demo-1");
  store.setBase(l.id, localVals(s.robert));
  store.log("clio", s.h.id, "push", true, "Sent");
  store.addConflict({ householdId: s.h.id, system: "clio", entity: "person", localId: s.robert.id, remoteId: "demo-1", field: "email", ours: "a@x", theirs: "b@x" });
  syncSetup.clio = () => null;
  const st: any = await call(s.db, s.engine, "GET", `/estate/households/${s.h.id}/sync`);
  assert.equal(st.clio.configured, false);
  assert.equal(st.clio.links[0].label, "Robert Hayes");
  assert.equal(st.clio.links[0].url, null, "demo ids don't link to Clio");
  assert.equal(st.conflicts[0].who, "Robert Hayes");
  assert.equal(st.log[0].summary, "Sent");
  const after: any = await call(s.db, s.engine, "POST", `/estate/households/${s.h.id}/sync/conflicts/${st.conflicts[0].id}/resolve`, { choice: "theirs" });
  assert.equal(after.conflicts.length, 0);
  assert.equal(s.est.get(s.h.id, "people", s.robert.id).email, "b@x");
});
