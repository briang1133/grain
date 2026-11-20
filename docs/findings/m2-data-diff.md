# M2: the data diff agent on the dev workspace (issue #31, acceptance criterion 2)

Run by the owner on 19 November 2026 (18:22 UTC) with `npm run e2e:diff` against the deployed app,
after #131 and #132, the reference repo's `.grain/agents/data-diff.md`
(briang1133/dental-synthetic-data-generator#19) and the GR-13 sample mart
(briang1133/dental-synthetic-data-generator#20) were merged. Issue GR-14, a fix issue: count
partially paid claims as paid in `mart_payer_adjudication_monthly`, the change planned for
criterion 2 in `examples/sample-issue/README.md`.

## Result: all nine checks passed

| Check | Detail |
|---|---|
| The build agent builds the change | Done in 81 s: built in `workspace.grain_dev_gr_14` from SQL committed to `grain/gr-14` |
| The tests pass on the change | Done in 46 s: all 11 tests passed, every requirement R1 to R5 has at least one |
| The data diff agent compares the change with main | Done in 72 s, both builds included |
| It compares with main's version built in a second dev schema | `workspace.grain_dev_gr_14` with `workspace.grain_dev_gr_14_base` |
| Row counts: the same rows on both sides, none added or removed, keys unique | 1,793 on main and in the issue; 0 added, 0 removed; no repeated keys |
| Only `paid_claim_count` changed | 1,105 rows changed, all in `paid_claim_count`; 688 unchanged |
| The change equals the adjudicated partially paid claims in `fact_claim` | 64,298 → 74,179 (+9,881); a direct count, run as the owner, also gives 9,881 |
| The Data diff panel shows it | Tiles, the changed column, and the effect by month |
| No errors in the page | None |

**M2 acceptance criterion 2 is met:** the data diff correctly reports a deliberately introduced
change to an existing model, with row counts and the changed metric.

## What the diff showed

The agent's summary: "mart_payer_adjudication_monthly: 1,793 rows on both sides; 1,105 changed, all
in paid_claim_count, total 64,298 → 74,179 (+9,881)."

- **Every other column was identical in every matched row.** That includes the `DOUBLE` median and
  90th percentile columns (decision 56's relative tolerance was not needed here: both sides summed
  to exactly the same value) and `paid_amount` to the cent.
- **All 37 months changed**, from November 2023 to November 2026, by between +18 (November 2023,
  the first month) and +337 (September 2026). November 2026, the current month, rose by 137. The
  panel shows the latest 24.
- The examples of changed rows name real payer and month pairs (`ORG-001101`, August 2024, and four
  more).
- The 9,881 matches the prototype run on the warehouse at about 13:50 UTC the same day (decision
  56), as expected: `fact_claim` is rebuilt once a day, at about 07:15 UTC.

## Seen in the page, not checked

- **The run took 72 s** for the issue's refresh, main's build into the baseline schema and the
  comparison, about as long as the build agent's run (81 s).
- **The issue still stood at Requirements**, as in the build and test checks: the checks give
  sign-off and approval through the API without moving the stage.
- **Totals of non-additive columns.** The diff stores the sum of every numeric column, including the
  medians and 90th percentiles, whose sums mean nothing. The panel only shows columns that
  changed, so they did not appear here; the evidence pack and Verify should show them only as
  "changed in N rows".
- **The baseline schema `workspace.grain_dev_gr_14_base` and its pipeline stay** until the dev
  schema lifecycle task drops them with the issue's dev schema (decision 56).
