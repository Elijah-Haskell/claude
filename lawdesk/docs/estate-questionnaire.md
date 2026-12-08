# Estate planning: the client questionnaire and portal

The questionnaire collects the facts an estate plan needs. Clients fill it in through a private link
(the client portal); staff can see and edit everything on the client file's **Questionnaire** tab.

## Files

| File | What it does |
| --- | --- |
| `src/estate/questionnaire/builtin.ts` | The built-in Kansas questionnaire (15 sections). Never edited in the database. |
| `src/estate/questionnaire.ts` | Types, validation of firm copies, conditions, progress, saving answers and list items. |
| `src/estate/routes/portal.ts` | Staff routes (questionnaires, the tab, link, invite, reminders) and the public portal routes. |
| `src/estate/questionnaire/seed.ts` | Demo answers: Hayes complete, Reyes part-way with a portal link. |
| `public/portal.html`, `public/js/portal/portal.js` | The client's step-by-step questionnaire. |
| `public/js/portal/form.js` | The form itself, shared by the portal and the staff tab. |
| `public/js/views/estate/tabs/questionnaire.js` | The staff tab. |
| `public/js/views/estate/questionnaires.js` | The firm's questionnaires (list and builder) and plan reviews coming due. |
| `public/css/estate-questionnaire.css`, `public/css/portal.css` | Styles (tokens from `app.css` only). |

## How a question is defined

```
section  { id, title, intro?, showIf?, questions }
question { key, label, type, help?, options?, required?, perClient?, showIf?, field?, householdField?, core? }
```

Types: `text`, `longtext`, `date`, `yesno`, `choice`, `multi`, `money` (integer cents), `number`, `email`,
`phone`, `ssn`, `address`, `group` (a repeating list), `upload`, `info` (text only).

Where an answer is stored:

- `field`: on the client's own record in `estate_people` (name, date of birth, marital status, marriage
  date, SSN, ...). Only the fields in `PERSON_FIELDS` are allowed.
- `householdField: "reviewFrequency"`: the client file's review reminder setting.
- otherwise `estate_answers`, as `key` (once for the family) or `key@personId` (`perClient`: asked of each
  client, side by side for couples). A per-client answer falls back to a family-wide answer with the
  same key, so older single answers still show.

A `group` question writes rows to a structured table through the `Estate` store: `entity` is one of
people, fiduciaries, gifts, assets, debts, digital, vault; `preset` fixes values on new rows (e.g.
`{ role: "child" }`), `match` says which existing rows belong to the list, and `fields` lists the only
columns the list may write. Fiduciary and gift lists are per client (`forPersonId`). A person field can
name someone new (`{ newPerson: { firstName, lastName, relationship } }`), which adds them to the file.
A list with nothing in it can be marked "None to list" (`<key>.none` answer) so progress counts it.

### Conditions (`showIf`)

One of:

- `{ fact }`: `couple`, `married`, `has_children`, `has_minor_children` (a living child under 18),
  `divorced_or_widowed`, `special_needs`, `has_real_estate`, `has_pets`;
- `{ key, isTrue }`, `{ key, equals }`, `{ key, oneOf }`, `{ key, answered }`: an answer to another
  question. For a per-client question the condition is checked for each client separately (only Robert
  is asked about military funeral honors if only he served);
- `{ all: [...] }`, `{ any: [...] }`, `{ not }`.

Progress counts each visible question once per client it is asked of. "Needed" questions that are blank
are counted separately so the tab and the review page can show them.

## Firm questionnaires

Estate planning > Questionnaires. The built-in questionnaire can be copied; a copy can be renamed, set as
the firm default, and edited: reorder or remove sections and questions, add sections and questions
(plain answer types), reword anything, change required / each-client flags and conditions. Questions that
save to the client record or to a list keep their kind. The clients' first and last name can't be
removed, and a question that others depend on can't be removed until those conditions are changed.
Everything is checked again on the server (`validateSections`). A client file uses its own choice
(Questionnaire tab > Which questionnaire), else the firm default, else the built-in one.

## The client portal

- Link: `/portal.html#<key>`. The key is after `#`, so browsers never send it to the server or in a
  Referer header. The page sends it to the API in an `X-Portal-Token` header. A link lasts 30 days by
  default (1 to 365); making a new link or sending a new invite replaces the old one; staff can turn it
  off.
- Routes: `GET /api/estate/portal`, `PUT /api/estate/portal/answers`, `POST|PATCH|DELETE
  /api/estate/portal/groups/:key[/:id]`, `POST /api/estate/portal/upload?name=&kind=&title=` (raw body),
  `POST /api/estate/portal/submit`. All `public: true`; they work only on the file the key opens. Rows of
  any other file, or rows outside the list being edited, are refused (404). Answers must belong to a
  question of the questionnaire; per-client answers must name one of the file's clients.
- Limits per address (hashed, table `estate_portal_hits`): 20 wrong or expired keys in 10 minutes blocks
  that address for a while; 600 saves in 10 minutes. Behind a proxy this needs the forwarded address,
  as for intake forms.
- What the portal returns: the questionnaire, the clients' names, names of people in the plan (for
  "who?" pickers), the answers to this questionnaire's own questions, and only the columns each list
  shows. No staff notes, ids of the matter or owner, or other answers. A stored SSN comes back only as
  `•••-••-1234`; a blank SSN box never erases one.
- Status: the first save moves an "Invited" file to "Client filling in"; Submit sets "Submitted" and
  `submitted_at`. Clients can keep updating afterwards. Visits (at most one log line per 30 minutes),
  uploads and submissions go to the access log with `via_portal = 1`; answers they save are marked
  `updated_by_client`.
- Uploads go to the documents store (folder "Client uploads") and a vault item marked
  `uploaded_by_client`. A client file with no matter gets one ("<name>: estate plan") the first time a
  file is uploaded, because documents are filed under a matter.

## Staff tab

Progress overall and per section; every answer in words (couples side by side); Edit opens that section
in the same form the client uses. The link card makes, shows (attorneys and admins), or turns off the
link, and **Email invite** queues an email through the email module (kind `estate_portal_invite`, marked
sensitive; saved as an `.eml` file when no mail server is set). The link in emails uses the Lawdesk
address from Settings > Email (`LAWDESK_APP_URL`). **Mark submitted** / **Start review** set the status.

**Keep the plan current**: off, every 3 or 6 months, or once a year; the next review date is counted from
today and can be changed. The client can choose it too (Goals section). `GET /api/estate/reviews-due`
lists files due within 30 days (or `?days=`); the Questionnaires page shows the next 60 days.

## Demo data

`npm run seed` prints the Reyes portal link (`http://localhost:<PORT>/portal.html#...`). Staff can also
open Daniel Reyes > Questionnaire > Show link.

## Not done yet

- The estate list page does not show the reviews-due list (it is on the Questionnaires page).
- No automatic email when a review comes due; the due list is the reminder for now.
- Clients can't download files from the portal, only upload them.
