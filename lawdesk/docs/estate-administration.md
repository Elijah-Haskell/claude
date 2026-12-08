# Estate administration and the adaptive timeline

**Not legal advice.** Every rule here was taken from `research/kansas-admin-deadlines.md` and must be reviewed by
the supervising attorney before the firm relies on it. The screens say so too.

## What it does
- **Administration tab** (`public/js/views/estate/tabs/administration.js`): choose the path (small estate affidavit,
  simplified, supervised, refusal to grant letters, trust only, guardianship/conservatorship, POA only), with a suggestion
  based on the asset data; fiduciary, county and case number; events with quick buttons (petition filed, letters issued,
  publication, creditor notice, ...); inventory with date-of-death values; a ledger of receipts, disbursements and claims
  (each claim shows its bar date and whether it was filed in time); a printable accounting; and "who gets what".
- **Timeline tab** (`public/js/views/estate/tabs/timeline.js`): items grouped by month with a today marker; filters
  (open / finished / all, category, projected); add to tasks; add all open deadlines to the calendar; mark done,
  not applicable or waived with a note; a what-if panel that saves nothing; and a "check with counsel" notes card.
  Living clients get plan-review items and life-event prompts instead.

## Rules as data
`src/estate/timeline/rules.ts` holds 66 rule objects covering 68 verified research ids, plus 11 notes. Each rule has a
trigger, an offset (months/days or a calculation), a citation and link, who is responsible, and the event that
finishes it (`doneBy`). Left out as deadlines because the research marks them unverified, and shown only as
"check with counsel" notes: the supervised-estate earliest close, supervised accountings and appeals, a one-year
creditor bar, TOD affidavits, TOD securities, Kansas estate/inheritance tax, the Form 1041 fiscal-year choice, the
appeal time on the will order, whether K.S.A. 60-206 rolls probate dates, the pre-2026 guardianship act, and the
POA disability petition.

Date rules (`timeline/dates.ts`): calendar months clamp to the end of the month; IRS dates roll to the next business
day (IRC 7503, including DC Emancipation Day); Kansas probate dates are **not** rolled and instead carry a note when
they land on a weekend or holiday.

## How it adapts
`timeline/engine.ts` is pure: facts + events + assets in, items out. Each item has an earliest date and/or a due date
and a "basis" sentence saying how it was worked out.
- **Triggers** come from recorded events (death, letters issued, first publication, creditor notices, ...). The claims
  period is the later of first publication + 4 months and each creditor notice + 30 days.
- **Projection**: on probate paths missing steps (petition, order, publication, hearing, letters) are projected from
  today so the lawyer sees the whole road. Projected items are marked and never stored.
- **Persistence** (`administration.ts` `sync()`): items are upserted into `estate_timeline` by rule and instance.
  Statuses and notes survive recomputes. Items no longer computed are marked stale, not deleted. An event listed in
  `doneBy` marks the item done automatically; deleting that event reopens it. When a due date moves, the linked task
  and calendar entry move with it.
- **Automatic start**: recording a death or incapacity (or setting the date on the People tab) creates an
  administration with path "undecided" and a suggested path. Every write and every timeline read re-syncs.
- **Earliest close** is computed for the chosen path, or for every path while undecided.

## Data
New tables (end of `src/estate/schema.ts`, `-- [administration]` section): `estate_admin_facts`, `estate_timeline_meta`.
Money is integer cents throughout. Waived / not applicable and ledger deletion are attorney-only.

## Files touched outside the area
- `src/estate/schema.ts`: the administration section only.
- `src/estate/seed.ts`: one import and the call that replaced the `// [administration seed]` marker
  (`timeline/demo.ts` adds a fuller Olsen file and plan-review items for Hayes).

## Open questions for the attorney
1. Does K.S.A. 60-206 extend probate deadlines that fall on weekends and holidays?
2. Appeal period on the order admitting the will (59-2401a).
3. Earliest close date for supervised estates.
4. K.S.A. 59-610 and the effect of divorce on a will.
5. Fiscal year for Form 1041.
6. Cases still under the pre-2026 guardianship act.
7. Is 30 days the right follow-up after a life event (firm convention, not law)?
8. May staff mark items done, or only attorneys?
9. Path suggestion heuristics: real estate rules out the small estate affidavit; insolvency points to supervised.
