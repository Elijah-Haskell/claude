# Estate vault and data import

Two tabs on an estate-planning client file: **Vault** (the client's documents, who receives
them and when, the access log, the Emergency Card and the inventory export) and **Import data**
(bringing accounts and details in from other sources, always through a review step).

## Vault

- **Storage.** Files go through the documents module (`doc_documents`, folder "Estate vault"),
  so they get versions, hashes and the documents activity log. `estate_vault_items.document_id`
  links each item to its file. An item can also be a paper original with no file.
- **Households with no matter.** Documents need a matter. On the first upload, a matter
  "Estate plan: <household name>" is opened under the estate-planning practice area (if the
  firm has one), with the uploader in their usual role, and linked to the household.
- **Details per item:** kind, title, whose document it is, where the original is kept, notes.
- **Release rules per item:** *Firm keeps it*, *Released now*, *On incapacity*, *On death*,
  to the people chosen. Incapacity releases also apply after death. Rules naming no recipient
  are flagged.
- **Who receives what.** For every recipient and fiduciary, each item and whether it is
  released yet. Deaths and incapacity come from the dates recorded on the people. Tick
  "Preview as if" to see what would be released. A preview records and sends nothing.
  "Record hand-over" logs that an item was given to someone (email, in person, mail, portal).
- **Access log.** Every view, download, upload, hand-over, card event, import and AI send is
  written to `estate_access_log` and shown on the tab.
- **Storage use.** Shown per client, counting all versions. The default limit is 5120 MB per
  client. Administrators can change it under Import data > Import settings.
- **Emergency Card.** A printable wallet card (front and back) for each client. It lists the
  health care agents and alternates, where the health care power of attorney and living will
  are kept, a family contact, and the law firm. A QR code links to
  `/api/estate/emergency/<token>`, a public page on this server with the same details plus
  optional medical notes.
  - The token is random (18 bytes). Anyone holding the card can open the page.
  - Each view of the page is logged.
  - Issuing a new card, or revoking one, stops the old QR code working.
  - The QR code is generated on the server (`acquisition/qr.ts`: byte mode, error correction
    level M). The tests check it against a reference matrix.
  - The link uses the app's public base URL.
- **Inventory.** A CSV and a printable HTML page covering assets, debts, online accounts
  (without passwords), people and fiduciaries, and vault documents.

Vault files are stored like other documents. They are **not** encrypted separately at rest.
`ESTATE_DATA_KEY` encrypts stored passwords and bank access tokens, not files.

## Import data

Every import creates an `estate_acquisitions` row of proposals, and nothing is written to the
client file until a person reviews it:

- **Each proposal shows:** what would be added or changed, a confidence score, a snippet of
  the source text as evidence, and a warning when it looks like a record already in the file.
- **Choices per proposal:** *Accept*, *Edit and accept*, or *Reject*. *Accept all* and
  *Reject the rest* handle every proposal still waiting.
- **On accept:** the record is written with its `source`. Assets also get a `source_ref`
  (e.g. `plaid:<item>:<account>`, or `acq:<run>:<proposal>`).
- **Deleting an import:** possible only while nothing from it has been accepted.

### Sources

| Source | What it reads |
| --- | --- |
| Spreadsheet (CSV) | Three layouts: *Any spreadsheet of accounts*; a *net-worth list* (Mint / Empower style); a *brokerage positions download* (Fidelity, Schwab and similar), with title lines skipped and holdings added up per account. Columns are guessed from the headings and can be changed before import. Negative balances and loan or card types become debts. |
| Password manager export | 1Password CSV, Chrome/Edge CSV, LastPass CSV, Bitwarden CSV and JSON, iCloud Keychain / Apple Passwords CSV, Firefox CSV. Secure notes and other non-login items are skipped. The same site and username twice counts as one account. Services are categorized by domain (email, financial, crypto, health, social…). |
| Document | PDF or text. Built-in rules find: the institution, the last 4 of the account number, ending balances, statement dates, POD/TOD wording, policy numbers and face amounts, insured and owner, legal descriptions, parcel IDs, county, transfer-on-death beneficiaries, and executors and beneficiaries named in earlier wills. People already in the file are not proposed again. A deed fills in a matching real-estate record (as an update) when one exists. The file is kept in the vault. |
| Bank link (Plaid) | Plaid **Hosted Link**: the app's content-security policy does not allow Plaid's Link script. Pulls accounts, investment holdings and liabilities. "Refresh balances" proposes new balances for accounts already imported. |
| County records | Links to the county's own parcel and appraisal sites for each property, plus paste-back of the page text, legal description, parcel ID and appraised value. This produces an update proposal. |

**Passwords** from a password-manager export are kept only when both of these are true:

- the person importing ticks *Keep the passwords, encrypted*;
- `ESTATE_DATA_KEY` is set on the server.

When kept:

- Each password is encrypted at import.
- It is stored on the account only if that proposal is accepted.
- It is cleared from the import as soon as a decision is made.

Otherwise passwords are dropped at import.

Scanned PDFs (pictures of text) can't be read: **there is no OCR.** Encrypted PDFs are not
read either.

### AI reading (optional, off by default)

An administrator can turn on AI reading under Import data > Import settings.

- **Before it can be turned on:** the administrator must tick that they have read a
  plain-English warning. The warning covers Kansas Rule of Professional Conduct 1.6(c):
  reasonable efforts to prevent unauthorized disclosure of client information, Anthropic's
  terms and retention settings, and client consent.
- **Logging:** turning it on or off is recorded in the activity log, and each document sent
  is recorded in the client's access log.
- **When on:** the person uploading a document can choose *AI reading* for that document.
  Its text is sent to the Anthropic Messages API (model `claude-opus-5-5`) with a JSON schema
  for the answer.
- **What comes back:** the same kind of proposals, with confidence capped at 0.9, for the same
  review.
- **Needs:** `ANTHROPIC_API_KEY`.

## Settings

| Variable | Purpose |
| --- | --- |
| `ESTATE_DATA_KEY` | Encrypts stored passwords and Plaid access tokens. Required for keeping passwords and for bank linking. |
| `ANTHROPIC_API_KEY` | AI reading of documents (also needs the firm setting). |
| `PLAID_CLIENT_ID`, `PLAID_SECRET` | Turn on bank linking. Without them the tab shows "Not configured". |
| `PLAID_ENV` | `sandbox` (default) or `production`. |
| `PLAID_PRODUCTS`, `PLAID_REDIRECT_URI` | Optional Plaid settings (`acquisition/plaid.ts`). |

Firm-wide settings (AI on or off, vault limit) are kept in `estate_acq_settings`.

## Not tested against the live services

- The Plaid and Anthropic adapters are tested only with a mocked `fetch`
  (`tests/estate/acquisition.test.ts`). Neither has been run against the real service.
- Plaid Hosted Link has not been tried end to end. Try it in Plaid's sandbox before using it
  with a client.
- The request and response shapes follow the published API documentation.

## County links

The county links in `acquisition/county.ts` were checked on 2026-12-08. They cover Sedgwick,
Johnson, Shawnee, Wyandotte, Douglas, Reno and Harvey counties. Every other county gets the
Kansas County Appraisers Association directory. County sites change: check the links
periodically.

## Files

- `src/estate/vault.ts`: vault, release rules, Emergency Card.
- `src/estate/acquisition/*`: importers, rules, QR encoder, PDF text, printable pages, demo seed.
- `src/estate/routes/acquisition.ts`: routes.
- `public/js/views/estate/tabs/vault.js`, `import.js`: the two tabs.
- `public/css/estate-vault.css`: their styles.
- Tests: `tests/estate/vault.test.ts`, `tests/estate/acquisition.test.ts`.
