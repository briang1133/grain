# M2: the test agent on the dev workspace (issue #30)

## Result: all eight checks passed on the second run

Run by the owner on 19 November 2026 (13:26 UTC) with `GRAIN_E2E_ISSUE=GR-13 npm run e2e:test`, after
#128 (the refresh, decision 55) and briang1133/dental-synthetic-data-generator#18 were merged.

| Check | Detail |
|---|---|
| The agent runs the tests | Done in 84 s, the refresh included: "All 11 tests passed in workspace.grain_dev_gr_13, and every requirement (R1, R2, R3, R4, R5) has at least one." |
| Every test is recorded, in the issue's dev schema | Run 9: 11 tests in `workspace.grain_dev_gr_13` |
| Every test names a signed-off requirement, and every requirement has a test | R1 2/2, R2 2/2, R3 4/4, R4 1/1, R5 2/2 passing |
| Every test passes on the sample mart | 11 of 11, including the two reconciliation tests that failed on the stale build |
| The Tests panel shows the results by requirement | "11 of 11 passing" |
| A failing test is the agent's finding: the run succeeds and its summary leads with the failures | Done in 40 s: "1 of 12 tests failed in workspace.grain_dev_gr_13: e2e__breaks_on_purpose." |
| The failing test is reported with its requirement and the rows that break it | `e2e__breaks_on_purpose` under R1, 2 rows, with examples (`payer_organization_id=ORG-001133, adjudication_month=2026-07-01; ...`) |
| No errors in the page | None |

The refresh fixed the stale build: after it, the mart reconciled with that day's `fact_claim` to the
claim and to the cent. A test run took 84 s the first time and 40 s the next, the refresh included each time. The check put the tests file back
afterwards.

This meets M2 criterion 3 for the sample mart: every test names a requirement ID, and every
requirement ID has at least one test. The evidence pack task will carry these results into
`specs/<ISSUE-ID>/evidence.md`.

## First run: the agent worked, but it tested a stale build

Run by the owner on 19 November 2026 (12:51 UTC) with `GRAIN_E2E_ISSUE=GR-13 npm run e2e:test`
against the deployed app, after #126, #127 and the reference repo's `.grain/agents/test.md`
(briang1133/dental-synthetic-data-generator#17) were merged. GR-13 is the issue `npm run e2e:build`
created (`docs/findings/m2-build-agent.md`).

| Check | Result | Detail |
|---|---|---|
| The agent runs the tests | PASS | Done in 40 s: 2 of 11 tests failed in `workspace.grain_dev_gr_13` |
| Every test is recorded, in the issue's dev schema | PASS | Run 7: 11 tests |
| Every test names a signed-off requirement, and every requirement has a test | PASS | R1 2/2, R2 1/2, R3 4/4, R4 0/1, R5 2/2 passing |
| Every test passes on the sample mart | FAIL | Two reconciliation tests; see below |
| The Tests panel shows the results by requirement | PASS | "2 tests failing", grouped R1 to R5 |
| A failing test is the agent's finding: the run succeeds and its summary leads with it | FAIL | A fault in the check; see below |
| The failing test is reported with its requirement and the rows that break it | FAIL | A fault in the check; see below |
| No errors in the page | PASS | None |

### The two failing tests: a stale build

| Test | Requirement | Expected (from `fact_claim`) | In the mart |
|---|---|---|---|
| `mart_payer_adjudication_monthly__only_adjudicated_claims` | R2 | 80,609 adjudicated claims | 80,546 |
| `mart_payer_adjudication_monthly__paid_amount_reconciles` | R4 | 25,669,440.42 paid | 25,642,207.07 |

The mart's query was not at fault. Every adjudicated claim in `fact_claim` has a payer, and every payer
is in `dim_organization`, so the inner join drops no claims. The source changed under the build:

- `fact_claim` is rebuilt every day at about 07:15 UTC (`CREATE OR REPLACE TABLE AS SELECT` in its
  Delta history): 83,539 rows on 18 November, 83,637 on 19 November.
- GR-13 was built at 03:08 UTC on 19 November, before that day's rebuild. The tests ran at 12:51 UTC,
  after it.

So the tests compared yesterday's mart with today's `fact_claim`: 63 more adjudicated claims and
27,233.35 more paid. Any test that compares a model with its sources would fail the same way, in
this workspace every day, and in any warehouse whose sources change.

**Fixed:** the test agent now reruns the issue's dev pipeline from the branch before it tests, and
tests nothing if that refresh fails (decision 55). It was the owner's choice of three: refresh, warn
that a source changed after the build, or leave the rebuild to a person.

### Two faults in the check itself

With the broken test added, the second run reported exactly what it should: "3 of 12 tests failed",
including `e2e__breaks_on_purpose` under R1 with 2 failing rows and examples
(`payer_organization_id=ORG-001101, adjudication_month=2024-08-01; ...`). The check wrongly expected
the summary to start "1 of" and exactly one failure, assuming the first run had none. It now compares
with the first run: one more failure, and the broken test is the only new one. The check restored
the tests file afterwards.

### Seen in the page

- **A failure's detail had a double period** ("...a final adjudication date.. It is: ..."), when a
  test's `checks` line ends with a period. Fixed in the engine.
- **The first screenshot shows both agent buttons disabled and an empty Sign-offs panel.** It was
  taken while the page was still loading, as on the build run; the second screenshot of the same
  page shows the gates given and the buttons enabled.
- **The issue still stands at Requirements.** The checks give sign-off and approval through the API
  without moving the stage (`docs/findings/m2-build-agent.md`).
- **The owner's own identity cannot read `workspace.grain_dev_gr_13`** (no `USE SCHEMA`); only the
  app's identity can. This is the intended split, and it is why the totals above came from
  `fact_claim` and the test results rather than from the mart directly.
