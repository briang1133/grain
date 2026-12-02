# M2: the evidence pack on the dev workspace (issue #34, criteria 1 and 3)

## First run: stopped at the tests, rightly; two checks were missing

Run by the owner on 20 November 2026 (12:55 UTC) with `npm run e2e:evidence` against the deployed
app, after #134 was merged. Issue GR-15, from the M2 sample PRD, signed off.

| Check | Result | Detail |
|---|---|---|
| The design agent's run succeeds | PASS | Done in 186 s, "with 1 problem to fix before approval": a relationship test against its own model |
| The design agent's TRD can be approved as drafted | PASS | One model, `mart_payer_adjudication_monthly` |
| The build agent's run succeeds | PASS | Done in 67 s |
| The test agent's run succeeds | PASS | Done in 60 s: 2 of 20 tests failed |
| Run the check | FAIL | Timed out waiting for **Compare with main**, which was disabled because the tests failed |

Grain did what it should with the failures: the data diff and the evidence both waited, and the
Agents and Evidence panels said why ("The latest test run did not pass: 18 of 20 tests passed").
The check itself should have said so instead of timing out; it now stops with the test agent's
summary.

### The two failing tests, and why approval let them through

Both were column relationship tests the design agent wrote:

- **`payer_organization_id` → `dim_organization`**, a bare table name. Tests run with the issue's
  dev schema as the default, so it could not run: `[TABLE_OR_VIEW_NOT_FOUND] The table or view
  dim_organization cannot be found`. The earlier design run (GR-12) wrote
  `workspace.dental_claims.dim_organization`.
- **`p90_days_to_adjudication` → `mart_payer_adjudication_monthly.median_days_to_adjudication`**,
  its own model, which says every 90th percentile must appear among the medians. Five rows broke
  it. The design agent noticed and said so in its summary, but only the agent knew that check: the
  TRD's own checks, which gate design approval, did not include it.

**Fixed (decision 58):** both are now TRD errors that stop design approval. A relationship test
must point at another model in the TRD or at a table named in full, and never at its own model.
The design agent also asks the model again for a target that is neither a table the PRD names nor
a model.

### Also seen

- **The design agent treated the PRD as a change to an existing model.** The sample mart has been
  on the analytics repo's `main` since briang1133/dental-synthetic-data-generator#20, so the agent
  proposed "Update pipelines/mart_payer_adjudication_monthly.sql" rather than a new mart.
  Criterion 1 asks for a new mart model, so the next run needs a PRD for a mart that is not on
  `main` yet.
- **One test the design agent wrote checks less than it says.**
  `r2_excludes_non_adjudicated_statuses` ("pending, rejected, held claims never appear") selects rows
  with `adjudicated_claim_count = 0`, which a grouped count can never return. It passed but proves
  nothing beyond R2's other test. The standards agent (later in M2) is where such tests should be
  caught.
- 20 tests this time against 11 on GR-13: the design agent added a not-null test per key column and
  several model tests. Every requirement had at least one, and none named an unknown requirement.
- The issue still stood at Requirements, as in the earlier checks.
