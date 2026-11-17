# M2: the design agent on the dev workspace (issue #27)

Run by the owner on 17 November 2026 with `npm run e2e:design` against the deployed app, after
#118, #119 and the reference repo's `.grain/agents/design.md`
(briang1133/dental-synthetic-data-generator#15) were merged. Issue GR-12, from the M2 sample PRD.

## Result: all seven checks passed

| Check | Detail |
|---|---|
| The agent drafts the TRD | One model, `mart_payer_monthly_adjudication`, as a job under the app's service principal |
| The draft is the agent's, with valid layouts | Saved by `agent:design`; the layout parses and validates |
| The criteria are the PRD's | R1 to R5, carried by Grain |
| Its sources are real tables | `workspace.dental_claims.fact_claim`, `workspace.dental_claims.dim_organization` |
| Every requirement is covered | R1 to R5, by the layout's tests |
| No errors stop design approval | None |
| No errors in the page | None |

The design was sound: one mart keyed on payer and adjudication month, the payer's name from
`dim_organization` filtered on `organization_type = 'payer'` (a real value, decision 50), median and
90th percentile days, paid claim count with `claim_status = 'paid'`, and two real open decisions
(the month's definition and whether paid amount includes denied claims).

## Found in the TRD it drafted

The checks passed, but three of its tests could never have passed when run:

- **Two model tests listed both counts with `UNION ALL`** (`test_r1_row_count`,
  `test_r2_claim_counts`). They always return two rows, and a test fails when it returns rows.
- **A relationship test checked the 90th percentile against the same model's median column**,
  which says every p90 value must appear among the medians.
- **The median and 90th percentile columns were typed BIGINT**; `percentile` returns DOUBLE, so the
  build would have failed on the declared column types.

Fixed for the next run: the prompt now shows the comparison pattern
(`SELECT expected, actual ... WHERE expected <> actual`, money rounded to cents), says a
relationship test points at another table's key, and gives the result types of `percentile`,
`median`, `avg`, `count` and `sum`. Grain now reports a relationship test against its own model and
a test that lists values with `UNION ALL` without comparing them, and the agent asks again. Tried on
the sample PRD after the fix: the first reply had no problems, every comparison test used
`WHERE expected <> actual`, and the percentile columns were DOUBLE.

Grain cannot yet tell a wrong test from a right one in general before the model exists. The build
and test agents run every test in the issue's dev schema, where a wrong test fails with its rows
shown. Proposed earlier check (decision 52): compile each test on the warehouse against an empty
stand-in for the model, which catches unknown columns and syntax at design time.
