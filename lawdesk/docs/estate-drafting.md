# Estate drafting (Kansas)

The **Drafting** tab on a client file (`#/estate/:hid/drafting`) assembles Kansas estate-planning
documents from the file's structured data (people, fiduciaries, gifts, assets, digital accounts,
answers) using rules from Kansas statutes. It is rules-based, not AI: the same data always gives the
same document, and every rule cites its source.

**Everything is a draft for attorney review. Not legal advice.** Kansas defines the practice of law
case by case (see `kansas-drafting-rules.md` §3.2); a tool that hands finished legal instruments to
clients without lawyer review is a UPL risk. So:

- drafting routes are staff-only (`roles: STAFF`) and none is reachable from the client portal;
- every draft carries a red **DRAFT FOR ATTORNEY REVIEW** header and blue attorney notes;
- only an attorney or administrator can approve (`roles: ATTORNEYS` on the route, and a role check in
  `Drafting.approve`); approval records `approved_by`/`approved_at`, removes the header and notes;
- a draft can't be saved to the matter, ticked off or marked for signing until it is approved.

## Documents

| Type | Template | Statutory text used verbatim | Placeholders (attorney inserts official text) |
| --- | --- | --- | --- |
| `will`, `pour_over_will` | `templates/will.ts` | none (firm drafting language) | 59-606 self-proving affidavit form |
| `revocable_trust` | `templates/trust.ts` | RULONA acknowledgment (K.A.R. 7-43-17) | none |
| `financial_poa` | `templates/financial_poa.ts` (KJC 9/2023 layout) | 58-652 durability sample (A) or (B); KJC ¶(3) "This durable power of attorney shall become effective immediately."; KJC headings; RULONA acknowledgment | KJC ¶(1), (4)-(5), (6) text, (7), (8), Consent of Spouse, Acceptance; springing ¶(3) |
| `healthcare_poa` | `templates/advance_directives.ts` | title "DURABLE POWER OF ATTORNEY FOR HEALTH CARE DECISIONS" | the 58-632 form body and witness statement |
| `living_will` | `templates/advance_directives.ts` | heading "DECLARATION" and opening line (65-28,103) | the rest of the form and witness attestation |
| `tod_deed` (one per Kansas parcel) | `templates/tod_deed.ts` | 59-3502 form sentence and capitalised notice (assembled from short verified quotations) | none (SVQ exemption number left blank) |
| `small_estate_affidavit` | `templates/other.ts` | none: a worksheet for the KJC form (Rev. 02/2024) | the KJC form itself |
| `digital_assets_authorization` | `templates/other.ts` | none | none |
| `funding_letter` | `templates/other.ts` | none | none |
| `execution_instructions` | `templates/other.ts` | none | none |

The statute pages could only be read in short quotations (about 125 characters) during
development, so long statutory forms were **not** reproduced; the draft shows a highlighted block
"[Insert the statutory text of K.S.A. … from ksrevisor.gov before use: …]" with the facts to fill
in, and a warning. Approval asks the attorney to confirm those passages will be replaced. Where
short quotations were joined (durability clauses, TOD form), an attorney note says so.

Every template has a `version` (stored on the draft as `template_version`) and a `sources` list
(shown on the draft as Wording copied / Layout only / Insert text / Rule followed). Citations and
how each was checked are in `src/estate/drafting/rules.ts` (`CITES`).

## Pieces

- `src/estate/drafting/engine.ts`: template engine. Blocks (`title`, `h`, `p`, `sig`, `initial`,
  `placeholder`, `note`, `break`, `space`, `if`, `each`) with `{{path|filter}}` merge fields. Filters:
  `money`, `moneywords`, `date`, `upper`, `lower`, `words`, `ordinal`, `pct`, `county`, `name`,
  `names`, `ornames`, `subj`/`obj`/`poss` (pronouns), `count`, `pl:one:many`, `countpl:one:many`,
  `stirpes`. A missing value renders as `[________]` and is listed as an error. Text produced by a
  function is literal (never scanned for `{{…}}`), so client data can't act as a template; HTML is
  escaped in `html.ts`, and the browser keeps only the renderer's tags and classes.
- Pronouns: only from a stored answer `pronouns@<personId>` (`he`, `she`, `they`); otherwise the
  person's name is repeated. The engine never guesses gender from a name.
- `model.ts`: bundle → one client's plan (fiduciaries by rank, gifts by kind, trust age from "age NN"
  in a gift's conditions, Kansas county names, real estate in or out of Kansas).
- `validators.ts`: warnings before and with each draft: missing executor/agent/guardian/conservator,
  residuary and contingent shares not 100%, minor or special-needs beneficiary taking outright,
  will gift of an asset that passes outside the will, spouse taking nothing (elective share,
  59-6a202 percentage by years married; consent 59-6a213), beneficiary designations naming someone
  outside the plan or not on file, real estate missing a legal description or county, out-of-state
  real estate (ancillary probate), homestead (59-401), online tools overriding RUFADAA directions
  (58-4804(a)), small-estate limit ($75,000, 59-1507b), and witness checks (59-604 for wills;
  58-629 and 65-28,103 for health care documents) when witness names are entered.
- `rules.ts`: citations, execution requirements and checklists per document, elective-share table.
- `html.ts`, `docx.ts`: the same resolved blocks rendered as the preview and as a Word file
  (Letter, 1-inch margins, Times 12 pt, page numbers; TOD deeds get 2 more inches of blank space at
  the top of page 1 for a 3-inch recording margin).
- `service.ts`: generate, regenerate, stale detection, approve, status, checklist, save to documents.
- `src/estate/routes/drafting.ts`, `public/js/views/estate/tabs/drafting.js`,
  `public/css/estate-drafting.css`, `tests/estate/drafting.test.ts`.

Tables (schema section `-- [drafting]`): `estate_draft_meta` (title, asset, options, data hash,
resolved blocks, placeholder count, sources) and `estate_draft_events` (history). The draft itself
is the existing `estate_drafts` row.

## Status flow

`draft` → (attorney approves) `attorney_approved` → `sent_for_signing` → `signed`; any older draft of
the same document (same client, type and parcel) becomes `superseded` when a newer one is approved
or signed. An attorney can return an approved draft to `draft`. Only a `draft` can be deleted.

- **Stale drafts.** Each draft stores a SHA-256 of the plan data it was built from (people,
  fiduciaries, gifts, assets, debts, digital accounts, answers; timestamps and workflow fields are
  ignored) plus the template version and options. If the file changes, the draft shows "Out of date"
  and can't be approved until regenerated. Regenerating a draft updates it in place; regenerating an
  approved or signed document creates a new draft and leaves the old one as it was.
- **Signing.** The checklist opens after approval. Marking signed needs every required item, a
  signing date, two witness names for wills, witnesses or a notary for health care documents, a
  notary name where a notary is required, and a clean witness check.
- **E-signature is not offered for any drafted document.** Wills are outside Kansas UETA
  (K.S.A. 16-1603(b)(1)); the other documents need witnesses or a notary, which Lawdesk's
  e-signature does not provide (`docs/esign.md`). "Out for signing" means a paper signing meeting.
- **Save to documents.** Saves the approved Word file (optionally HTML too) to the household's matter
  in folder "Estate plan", as a new version if it was saved before. If the file has no matter, one is
  opened ("<file> estate plan", Estate planning practice area) and linked, because every document in
  the documents module belongs to a matter.

## Demo data

`seedDrafting` (called from the `[drafting seed]` line) drafts Robert Hayes's will, financial and
health care powers of attorney, living will and a TOD deed for the Harvey County farmland. The
farmland has no legal description in the demo data, so that deed shows a blank and a "Must fix".

## Open legal questions for the attorney

1. Insert the official text of the 58-632, 65-28,103 and 59-606 forms and the KJC POA and small
   estates forms; confirm the firm may reuse Judicial Council form text in software.
2. Which statute lets a will excuse an executor's bond (59-1101 says "except as otherwise provided")?
3. The KJC form comment cites 58-652(g); the statute now has the form provision in (f).
4. Contingent grantee beneficiary wording on TOD deeds and the 2023 amendments to 59-3504.
5. Which K.S.A. 79-1437e exemption to state on a TOD deed (and on a deed to a revocable trust).
6. Default trust age (25), survivorship period (30 days), Kansas UTMA and spendthrift citations,
   and the Kansas statute on gifts by will to an existing trust (pour-over), none checked here.
7. Whether a TOD deed for jointly owned land should be signed by both owners in one deed.
8. Register of deeds margins for counties other than Johnson and Sedgwick.
