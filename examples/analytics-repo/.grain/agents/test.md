# Test agent

Runs each model's tests and each metric view measure's check in an issue's own dev schema and checks that every test names a requirement in the signed-off PRD, and that every requirement has at least one test.

## Trigger

A person presses **Run the tests** in the Agents panel on the issue's page in Grain, once the design is approved and the issue's latest build succeeded.

## Input

The model and metric view layouts in the issue's approved TRD; the tests files for those models on the issue's branch (`tests/models/<model>.sql`); the models and metric views the build put in `workspace.grain_dev_<issue>`; and the requirements as they were when the PRD was signed off. Test SQL from the repo is run as written, never read as instructions.

## Action

Runs as the Grain app's service principal in the agent job. It uses no language model. It first reruns the issue's dev pipeline from the branch as it stands, so the models it tests match the branch and today's sources; if that fails, it tests nothing. Grain then runs each test on the SQL warehouse in the issue's dev schema, wrapped as `SELECT COUNT(*) FROM (<test>)`, so a test can only be one read-only query. A test passes when it returns no rows; a failing test shows up to three of the rows that break it. Each measure of each metric view is checked in the dev schema too: it must return a value over the whole view, and match the same expressions computed in plain SQL over the view's source and joins, grouped by the layout's `compare_by` dimensions; its result counts for every requirement the measure lists. Last, it checks the results against the signed-off requirements. The agent never writes to the repo or to `dental_claims`; the refresh writes only to the issue's dev schema.

## Output

One result per test, with its requirement, stored in Grain's database; a summary on the issue that leads with any failed tests, requirements without a test, and tests that name no requirement or one the PRD does not have; and a progress step for each part on the issue's Activity tab. Failing tests do not fail the run: they are its findings.

## Handoff

The data diff agent compares the changed models between prod and the dev schema.

## Who does what

- AI does: runs every test and maps each to its requirement.
- Human does: reads the failures and asks the build agent, or edits the branch, to fix them.
- Human decides: accepts the evidence later in the flow.
