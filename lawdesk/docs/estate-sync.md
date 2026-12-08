# Estate planning: sync with Clio and WealthCounsel

The firm keeps using Clio Manage and WealthCounsel. Each client file in Lawdesk (a "household") can be kept in
step with both: the **Clio & WealthCounsel** tab on a client file, and **Settings > Clio and WealthCounsel sync**
(`#/settings/estate-sync`).

> **Status: not yet tried against the real services.** Everything here was built from Clio's and WealthCounsel's
> published API documentation (summarised below)
> and is tested only against mocked services (`tests/estate/sync.test.ts`). Clio has no sandbox: try it with a free
> Clio developer account and one made-up client before the firm's real data. The screens say the same.

## What goes where

### Clio (two-way)

| Lawdesk | Clio | Notes |
|---|---|---|
| Each person in the file (clients, family, fiduciaries, charities) | Contact (Person, or Company for an organisation) | Before creating, Lawdesk looks for the same person: same email **and** first name (spouses often share an email), or same first + last name and date of birth (or the only contact with that name and no date of birth). A Clio contact is never linked to two people in one file. |
| The client file | Matter, practice area "Estate Planning" (created if missing), client = client 1 | A file whose status is Administration and that has an administration gets only the administration matter. |
| Each administration | Matter, practice area "Probate/Estate Administration", client = the personal representative (or the decedent) | |
| How each person relates to the matter | Relationship with a description such as `Child; Executor for Robert (alternate); Health care agent for Linda` | `relationshipDescription()` in `src/estate/sync/mapping.ts`. |
| Key facts | Matter custom fields the firm maps in Settings | Estate value, probate value, date of death, court case number, county, next deadline. Values are updated in place (Clio's composite value id), deleted when the fact is emptied. Currency/numeric fields get dollars, others text. |
| Intake summary | Matter note | No SSNs or full account numbers. |
| Inventory | Matter document (three-step upload: create, PUT to `put_url`, mark `fully_uploaded`) or a note | A changed inventory goes up as a new version of the same document. |
| Timeline deadlines | Clio tasks and/or all-day calendar entries | Assigned to the connected Clio user; the task description carries the Lawdesk item id. Done here → complete in Clio; completed (or reopened) in Clio → done (open) here. |

Every record created is remembered in `estate_sync_links`, so pushing again updates instead of adding copies;
unchanged records are skipped without a request (a hash of what was last sent).

**Pull.** Contact changes (name, email, phone, address, date of birth) come back through webhooks and through an
`updated_since` check every five minutes (the backstop for missed webhooks), and on "Get changes" on the tab. Each
field is compared three ways with what both sides agreed on at the last sync (`estate_sync_base`):

- changed only in Clio → taken, with an audit entry (`estate_sync_conflicts` status `took_theirs`, plus the log);
- changed only here → sent at the next push;
- changed in both → **needs review** on the tab ("Keep Lawdesk's" / "Take Clio's"); until someone chooses, a push
  leaves Clio's value alone. The firm can choose "keep the most recent change" instead (timestamps compared).

Updates are sent with `If-Match: <etag>`; a `412` means Clio changed meanwhile, so Lawdesk reads again, merges and
retries once.

**Import from Clio.** Settings > "Start a client file from a Clio matter": search matters, pick one. The matter's
client becomes client 1, a relationship described as spouse/wife/husband becomes client 2, and the other related
contacts come over with a role read from the description (child, executor, trustee ...; fiduciary words also add a
nomination for client 1). A Lawdesk matter created by the Clio import (`clio_import_map`) is reused.

**Rate limit and paging.** A token bucket of 50 requests a minute (Clio's documented peak default per token), and a
`429` waits `Retry-After`. Lists use `limit=200`, `order=id(asc)` and follow `meta.paging.next`.

**Webhooks.** One subscription each for contact, matter and task, with `fields` limited to `id,etag,...`, expiring
after 30 days (Clio allows 31) and renewed by the background job a week before. Each URL carries a random token
(`/api/estate/sync/clio/webhook/<token>`). The first request is the handshake: Lawdesk stores the `X-Hook-Secret`
(encrypted with `ESTATE_DATA_KEY`) and echoes it back; it accepts a handshake only for a subscription it created in
the last hour. After that every delivery must carry `X-Hook-Signature` = HMAC-SHA256 of the raw body with that secret
(checked in constant time; hex, base64 also accepted); otherwise `401`. An unknown or removed token gets `410`, which
tells Clio to stop. Our own writes coming back (same etag) are ignored.

### WealthCounsel (contacts and matters only)

WealthCounsel's API (`https://api.wealthcounsel.com/v1`, spec 0.1.0) has contacts and matters only, no webhooks and
no "changed since" filter. Two routes:

1. **API** (needs `WC_CLIENT_ID` / `WC_CLIENT_SECRET`: from WealthCounsel's partner programme,
   api.partnerships@wealthcounsel.com, or a member's own integration). Connect with OAuth (authorization code) or a
   member's own sign-in (password grant: the password is used once and never stored). Access tokens last an hour;
   refresh tokens rotate on every refresh and the newest is kept, encrypted with `ESTATE_DATA_KEY`.
   - Every person becomes a contact with `externalId = lawdesk-person-<id>` (matched by externalId first, then name
     and date of birth). Clients are `client: true`; the two clients are linked with `spouseId` both ways.
   - The file becomes a matter `estate-planning` with both clients in `clients` and `refnum = lawdesk-household-<id>`;
     an administration becomes `administration-death` with the decedent.
   - Pull: "Get changes" reads the linked contacts; the background job reads `GET /contacts?sort=modified` every five
     minutes. Same three-way rules as Clio.
2. **Zapier** (no approval needed).
   - Out: "Send to WealthCounsel" POSTs one JSON payload (`event: "household.push"`, `contacts[]` with `externalId`,
     `spouseExternalId` and `role`, `matters[]` with `clients` as externalIds) to the firm's catch hook (only
     `https://hooks.zapier.com/...` is accepted). Headers: `X-Lawdesk-Timestamp` and
     `X-Lawdesk-Signature: sha256=<hex HMAC-SHA256 of "<timestamp>.<body>" with the signing secret>`.
   - In: `POST /api/estate/sync/wealthcounsel/zapier` with header `X-Lawdesk-Secret: <inbound secret>` and body
     `{"type":"contact","data":{...WealthCounsel contact}}` or `{"type":"matter","data":{...}}`. A contact is matched
     by its WealthCounsel id or its `externalId`.
   - Settings makes both secrets and shows them once.

**Entry sheet.** Everything WealthCounsel's API can't take — children and descendants, other family, fiduciary
nominations per client in order of choice, gifts, assets with how each is titled and their beneficiary/POD/TOD
designations, debts — on a printable page in the order a drafter keys a Wealth Docx interview, with a "Keyed" column
to tick: `GET /api/estate/households/:hid/sync/wealthcounsel/entry-sheet` (linked from the tab).

## Automatic sending

With sync turned on and "send automatically" ticked, the background job (every five minutes, started by
`src/server.ts`; `LAWDESK_SYNC_WORKER=0` turns it off) sends a client file:
- once the client has submitted the questionnaire (`submitted_at` later than the last push), and
- for files already sent once, after an administration event or a timeline change (Clio: on by default; a setting).

Other areas need not call anything: the job reads those tables.

## What the firm must set up

**Clio**
1. In Clio's developer portal (signed in to the firm's paid Clio account), create a private app. Permissions:
   read/write Contacts, Matters, Custom Fields, Documents, Tasks, Calendars, Notes/Communications, and Webhooks.
   If the app already exists for the import (read-only), raise the permissions and connect again.
2. Redirect URIs: `<Lawdesk address>/api/estate/sync/clio/oauth/callback` (sync) and
   `<Lawdesk address>/api/clio-import/oauth/callback` (import). Both use the same stored connection.
3. Environment: `CLIO_CLIENT_ID`, `CLIO_CLIENT_SECRET`, `CLIO_TOKEN_KEY` (encrypts the Clio tokens), `CLIO_REGION`
   if not US; `ESTATE_CLIO_REDIRECT_URI` only if the callback differs from `LAWDESK_PUBLIC_URL` + the path above.
4. `LAWDESK_PUBLIC_URL=https://...` for live updates (webhooks). Without it, changes are fetched every five minutes.
5. `ESTATE_DATA_KEY` (already needed by the estate suite) stores the webhook secrets.
6. Settings > Clio and WealthCounsel sync: Connect, tick "Turn on Clio sync", load and map the custom fields (create
   them in Clio first: Estate value, Probate value, Date of death, Case number, County, Next deadline).

**WealthCounsel**: either `WC_CLIENT_ID`/`WC_CLIENT_SECRET` (and `WC_REDIRECT_URI` if needed;
`<address>/api/estate/sync/wealthcounsel/oauth/callback` by default), or two Zaps: (1) Catch Hook → WealthCounsel
Find/Create contact for each contact and Create matter; (2) WealthCounsel "New or updated contact/matter" →
Webhooks by Zapier POST to Lawdesk's address with `X-Lawdesk-Secret`.

## Not verified against the live services

- Clio: contact `date_of_birth`, the nested `email_addresses{...}/phone_numbers{...}/addresses{...}` update shape
  (we send the existing nested `id` to update in place), the Notes endpoints (`/notes.json`, `type: "Matter"`),
  Tasks `assignee`/`due_at`, calendar entries `calendar_owner`, uploading a new document version with a `Document`
  parent, the webhook delivery body (`{data:{id,etag,...}}`) and the signature encoding (hex assumed, base64
  accepted), and creating practice areas through the API (if refused, the matter is created without one).
- WealthCounsel: the shape of `emails`/`phones`/`addresses` sub-records (read defensively, written as
  `{type, email}`, `{type, number}`, `{type, line1, city, state, zip, county}`), the sort direction of
  `sort=modified`, the id in a POST response (body `id`, or the `Location` header), and whether a member may use the
  password grant for a private integration.
- Zapier's WealthCounsel app field names for the reverse Zap.

## Files

- `src/estate/sync/http.ts` Clio request layer (reuses the OAuth client and token store from `src/clio_import/api.ts`),
  token bucket, 429, paging, If-Match.
- `src/estate/sync/clio.ts` push, pull, matching, webhooks, import from a matter, conflict resolution.
- `src/estate/sync/wealthcounsel.ts` WealthCounsel API client, Zapier out/in.
- `src/estate/sync/mapping.ts` pure translations, three-way comparison, intake summary, inventory, entry sheet.
- `src/estate/sync/store.ts` links, base values, log, settings, conflicts. `scheduler.ts` wiring and the background job.
  `seed.ts` demo links for the Hayes file (ids `demo-…`, no tokens).
- `src/estate/routes/sync.ts`, `public/js/views/estate/tabs/sync.js`, `public/js/views/estate/sync-settings.js`,
  `public/css/estate-sync.css`. Tables in the `[sync]` section of `src/estate/schema.ts`.
