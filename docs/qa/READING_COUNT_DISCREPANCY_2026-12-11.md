# Reader-reported reading-count discrepancy — investigation, not a fix

**Origin:** Inkbound / Dev Damien. **Observed:** December 11, 2026. **Status:** UNVERIFIED; read-only investigation only.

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
