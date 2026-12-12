# Reader-reported reading-count discrepancy — corrective implementation and remaining audit

**Origin:** Inkbound / Dev Damien. **Observed:** December 11, 2026. **Status:** Code correction and diagnostics implemented in PR #27; synthetic reporting checks pass in CI. The affected account's exact records are not inspected, and the new code is not yet released.

## Reader evidence

Screenshots show these values around the same evening:
- Home, **This month:** 6 books finished; 1,234 pages read; 0 hours read; 0 reading sessions.
- Home, **Reading goal:** 203 of 208 books (98%).
- My Library: **209 matching items · 424 total**.
- Reader says they have already exceeded the annual goal.

Do not infer that 209 is the number of 2026 completions: the library count is `filteredBooks.length`, potentially reflecting status, search, material type, tags, and other filters not visible in the screenshot.

## Confirmed source behavior

- `src/components/HomeDashboard.tsx` computes annual completions via `countCompletedReadsInPeriod(book, YYYY-01-01, YYYY-12-31)`; monthly completed reads use the same function for the month. It computes hours and timed-session counts only from sessions with positive duration.
- `src/features/reading/bookReadingState.ts` counts dated completion events, including recorded rereads. Explicit `readingCompletions` supersede `dateFinished` to avoid double counting; undated reread counts cannot be assigned to a specific year.
- `src/features/reading/readingPageTotals.ts` may derive a month's pages from finished print/ebook edition page counts for entries with trustworthy finish dates and no tracked page history. Therefore pages can be positive when timed sessions are zero; do not claim sessions were lost without inspecting records.
- `src/components/LibraryScreen.tsx` shows `filteredBooks.length` as “matching items” and `books.length` as “total”; filters include reading status and other selectors.
- These four source files and `readingPreferences.ts` have identical blob SHAs on the pre-billing auth checkpoint `194ff394` and the latest Android billing/button release branch checked during this investigation. The current screenshot does **not** establish that billing or the 30.0.16 button fix introduced the counting discrepancy.

## Still unknown — do not guess

- Which My Library filter produced the 209 matches?
- Whether the reader has 209 finished-status records, and how many have a valid 2026 finish date/completion event.
- Whether the missing expected goal completions are undated, from prior years, represented as distinct rereads, or actually missing after sync.
- Whether the same account's exported local records and web/Android views agree.

## Safe investigation steps

1. Confirm the screenshot is from the same account/year across views and record active library filters. Do not conflate it with the studio owner's reading data.
2. Obtain an **opt-in, read-only** diagnostic from the affected reader's Inkbound backup, preferably run locally without sharing book titles, account identifiers, or the full backup. Compare: all records; statuses; valid 2026 completion dates; finished entries missing finish dates; completion events; historical rereads; current-month page/session evidence; configured annual goal.
3. Account for every difference in totals before changing any calculation. Check existing regressions in `scripts/reporting-math-regressions.ts` and add synthetic cases for the identified gap, not unobserved guesses.
4. Compare Android and web after full hydration and refresh; distinguish a view/cache problem from stored metadata.
5. Require a non-destructive fix if verified; no updates to existing reader records, imports, dates, sessions, or Firestore without a separately reviewed, reversible migration plan and owner approval.

## Acceptance criteria for any eventual fix

- Annual goal accurately counts the intended, valid, dated completions in the selected year, including legitimate rereads exactly once; undated/ambiguous history is not silently assigned a date.
- Library matching/total counts remain correct for the selected filters; clear UI labeling prevents false comparisons with annual completions.
- Monthly pages never double-count tracked and historical data; timed-session counts reflect actual timed sessions only; any inferred historical page data is distinguished clearly.
- Regression suite includes imported historical records, missing/invalid dates, multiple completions, rereads spanning years, account hydration, and cross-device display parity.
- Tested against representative anonymized fixtures before rollout; no claim of live fix without observed evidence.

**Release guard:** No speculative database edits, no reading-history reimport, no status/date rewrite, no unrelated billing or iOS changes. Public Android billing gate is independent and should not be toggled during this investigation.

**ICC:** Intentionally not contacted because the owner stated ICC is disconnected. When ICC is reconnected, first check existing Inkbound tasks to prevent duplicates before recording verified findings.


## Implemented corrective behavior (no stored record changes)

- `src/features/reading/annualReadingGoalAudit.ts`: derives actual dated completions this year alongside all-time Finished title count, out-of-year completions, missing finish dates, conflicting explicit histories and undated rereads. It never writes data.
- Home's annual-goal card explains the two counting scopes and provides Book Details links for the reader to explicitly correct missing/ambiguous finish dates. It does **not** assign a guessed date.
- Home now counts page-only/audio-only reading activity without requiring timer minutes, consistent with Monthly Wrapped's canonical predicate.
- Home separates recorded pages from estimated historical page totals and fits four monthly metrics into two columns on phones.
- Bottom navigation displays `Sessions` on narrow screens while its accessible label remains `Reading Sessions`.
- `scripts/reporting-math-regressions.ts` includes an explicit 209 all-time vs 203 in-year synthetic fixture, undated/ambiguous finish history, reread dates and manual progress with zero timed minutes; Android billing CI now executes the reporting tests.

**What this does not prove:** Whether the affected reader's 203 / 208 is wrong or right. Without the reader's actual permitted and safely handled backup, any automatic adjustment to 209 would be fabricated. The new UI makes the missing evidence diagnosable and provides a route for explicit corrections.

**Release readiness:** Source checks and synthetic reporting tests are necessary but not enough. A signed Android candidate and device/web comparison are required before any claim of a live UI fix.
