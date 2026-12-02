# M2: the evidence pack on the dev workspace (issue #34, criteria 1 and 3)

## Result: the pull request opened; criteria 1 and 3 are met

After #138 (pull request calls ask for `contents: read` too) was deployed on 2 December 2026, the
owner pressed **Open PR** on GR-17 again, the issue the third run below left one step short. Grain
opened briang1133/dental-synthetic-data-generator#21 at 05:59 UTC. Checked through GitHub's API:

| Check | Result |
|---|---|
| Open and unmerged, from `grain/gr-17` into `main`, opened by `grain-adlc[bot]` | Yes |
| Adds `pipelines/mart_payer_denial_reason_monthly.sql`, `tests/models/mart_payer_denial_reason_monthly.sql` and `specs/GR-17/evidence.md` (and the PRD and TRD) | Yes, every file new: a new mart |
| No manual code: the pipeline SQL was committed only by "Grain build agent" | Yes |
| Every requirement in the evidence has a test, and every test names one | R1 2 of 2, R2 4 of 4, R3 2 of 2, R4 2 of 2, R5 3 of 3 passed; none unmapped |
| The pull request's description is the evidence file | Yes, identical |

**This meets M2 acceptance criteria 1 and 3:** starting from a signed-off PRD for a new mart model,
with no manual code, Grain produced a pull request containing pipeline SQL, tests and an evidence
pack, and every test in the pack names a requirement ID that has at least one test.

So adding `contents: read` to the pull request token was the fix for the 422. The branch carries five
evidence commits: one from the run, three from retries before #138, and one when the fixed pack
(now stamped with its newest run's time, not the time of writing) replaced them. Publishing again
with the same runs now commits nothing.


## Third run: every agent passed; GitHub refused the pull request

Run by the owner on 2 December 2026 (04:58 UTC), after #137 (the corrected new-mart PRD) was
merged. Issue GR-17.

| Check | Result | Detail |
|---|---|---|
| The design agent's run succeeds | PASS | One new model, `mart_payer_denial_reason_monthly`; every requirement has a test |
| The design agent's TRD can be approved as drafted | PASS | |
| The design is for a new mart, not on main yet | PASS | |
| The build agent's run succeeds | PASS | |
| Every test the agents wrote passes | PASS | 13 of 13; every requirement R1 to R5 has at least one |
| The data-diff agent's run succeeds | PASS | New: 2,956 rows, the count R1 expects |
| Accept and open PR opens a pull request | FAIL | No pull request after 60 s |

The evidence was committed to `grain/gr-17` with the owner as author, then GitHub refused the pull
request: "Could not open a pull request from grain/gr-17 in briang1133/dental-synthetic-data-generator
(HTTP 422)". The branch was 7 commits ahead of `main` and 0 behind, the description about 6 KB, and
the GitHub App's installation grants read and write on code and pull requests.

- **Likely cause, fixed:** Grain asked GitHub for a token with `pull_requests: write` and metadata
  only, no `contents`. Spike S3, which opened a pull request, had `contents: write` too. Without
  contents access the token may not be able to resolve the branches a pull request names, and
  GitHub answers 422 rather than 403. The pull request calls now ask for `contents: read` as well,
  never write. This is the likely cause, not proven: the app's tokens cannot be made outside the app.
- **GitHub's reason is now in the error.** The message gave only the status code. Pull request
  errors now carry GitHub's own message and validation details; token errors still do not, since
  their answers are about credentials. The e2e records the Evidence panel's error and a screenshot
  when publishing fails.
- **Publishing again committed the evidence again.** Each attempt wrote a new commit (three on
  `grain/gr-17`), because the pack carried the time it was written. It now carries the time the
  newest run it comes from finished, so the same runs always give the same file.


## Second run: a faulty sample PRD

Run by the owner on 2 December 2026 (04:37 UTC), after #135 (decision 58) and #136 (the new-mart
sample PRD) were merged. Issue GR-16. First the app had to be brought back: it was crashing on
start (already at 03:53 UTC that day), while its Lakebase compute was disabled and the `production`
branch archived. Re-enabling the compute through the API and restarting the app fixed it.

| Check | Result | Detail |
|---|---|---|
| The design agent's run succeeds | PASS | One model; every requirement has a test |
| The design agent's TRD can be approved as drafted | PASS | |
| The design is for a new mart, not on main yet | FAIL | It extended `mart_payer_adjudication_monthly` |
| The build agent's run succeeds | PASS | |
| The test agent's run succeeds | PASS | 1 of 12 tests failed |
| Every test the agents wrote passes | FAIL | `reason_counts_sum_to_denied_total` (R4) |

Both failures came from the sample PRD, not from Grain:

- **It had the existing mart's grain** (payer and adjudication month) over the same tables, and did
  not say it was a separate mart. The design agent added the denial columns to the existing mart
  instead, a reasonable reading of that PRD. The new check caught it.
- **It said denials fall into five reason categories.** They fall into thirteen: the five-value list
  taken from `schema.sql` belongs to another column, and the PRD was written while the warehouse
  was down, so it was not checked against the data. R4's test, that the five reason counts add up
  to the denied count, failed as it should.

**Fixed:** the sample PRD now asks for a new mart with one row per payer, month and reason
category, taking every category as recorded, and says the existing mart stays as it is. Its figures
were checked on the warehouse (`examples/sample-new-mart/README.md`).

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
