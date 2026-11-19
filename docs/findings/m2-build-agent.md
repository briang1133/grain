# M2: the build agent on the dev workspace (issue #29)

Run by the owner on 18 November 2026 (2026-11-19T03:07 UTC) with `npm run e2e:build` against the
deployed app, after #123 and #124 were merged. Issue GR-13, from the M2 sample PRD and the sample
layout in `examples/sample-issue/`. The check signs off the PRD and approves the design through the
app's API, then presses **Build with the agent** in the issue's Agents panel.

## Result: all five checks passed

| Check | Detail |
|---|---|
| The agent builds the model | Done in 76 s by the agent (about 80 s as the check timed it): built 1 model, `mart_payer_adjudication_monthly`, in `workspace.grain_dev_gr_13` from SQL committed to `grain/gr-13` |
| The model and its tests are on the issue's branch, by the agent | `grain/gr-13` in the analytics repo: the pipeline file committed by "Grain build agent", the tests file present; a query of 17 lines |
| Every requirement has a test in the tests file | R1 to R5, 11 tests: R1 2, R2 2, R3 4, R4 1, R5 2 |
| The model is built in the issue's dev schema with the layout's columns | `workspace.grain_dev_gr_13.mart_payer_adjudication_monthly`, a materialized view: `payer_organization_id` string, `payer_name` string, `adjudication_month` date, `adjudicated_claim_count` bigint, `median_days_to_adjudication` double, `p90_days_to_adjudication` double, `paid_claim_count` bigint, `paid_amount` decimal(18,2) |
| No errors in the page | None |

The agent ran as a job under the app's service principal and wrote only to the issue's branch and
dev schema. Nothing was written to prod.

## The query it wrote

Between the `grain:query` markers, under the scaffold's column list, comments and table properties:

```sql
SELECT
  fc.payer_organization_id AS payer_organization_id,
  o.organization_name AS payer_name,
  CAST(date_trunc('MONTH', fc.final_adjudication_date) AS DATE) AS adjudication_month,
  COUNT(*) AS adjudicated_claim_count,
  CAST(percentile(fc.days_to_adjudication, 0.5) AS DOUBLE) AS median_days_to_adjudication,
  CAST(percentile(fc.days_to_adjudication, 0.9) AS DOUBLE) AS p90_days_to_adjudication,
  SUM(CASE WHEN fc.claim_status = 'paid' THEN 1 ELSE 0 END) AS paid_claim_count,
  CAST(SUM(fc.paid_amount) AS DECIMAL(18,2)) AS paid_amount
FROM workspace.dental_claims.fact_claim AS fc
JOIN workspace.dental_claims.dim_organization AS o
  ON o.organization_id = fc.payer_organization_id
WHERE fc.final_adjudication_date IS NOT NULL
GROUP BY
  fc.payer_organization_id,
  o.organization_name,
  CAST(date_trunc('MONTH', fc.final_adjudication_date) AS DATE)
```

It follows each column's definition in the layout. It casts to the layout's types and filters to
adjudicated claims, so `COUNT(*)` counts adjudicated claims. This run did not compare its totals
with the reference query; the trial recorded in decision 53 did, and they matched.

Two points for the test and data diff agents. Neither is a fault in the build:

- **The join does not filter on `organization_type = 'payer'`.** The design agent's TRD did
  (decision 50), but the sample layout's definition of `payer_name` does not ask for it. The join is
  on `payer_organization_id`, so it gives the same rows unless an organization ID is shared across
  types. The test agent's run will show this if it happens.
- **`paid_amount` sums every adjudicated claim**, including denied and partially paid ones, as the
  layout defines it ("Total paid amount of the month's adjudicated claims"). This was one of the two
  open decisions in the design agent's TRD.

## Seen in the page, not checked

- **The issue stayed in the Requirements stage while the build ran.** The check gives the PRD
  sign-off and the design approval through the API but does not move the stage. The build agent
  requires an approved design, not a stage (decision 53), so it ran. Whether the agent should also
  require the Build stage is left to M5's gate engine, which decides what stops an issue.
- **The Sign-offs and approvals panel was empty in the final screenshot**, with no error, and the
  header still showed `github: checking…`. The screenshot was most likely taken before the page
  finished loading. The check confirmed the gates through the API before it pressed the button.
