# M2: Models, end to end

Goal: one issue of kind "model" goes from signed-off PRD to a pull request with evidence, with agents doing the work and Lakeflow declarative pipelines as the engine.

Design reference: `docs/design/` screens TRD (model layout) and Verify.

## Tasks

- [x] Use the reference analytics repo: the sample issue is a new mart over its generated `fact_claim` table, built as pipeline SQL. Do not change the Python generator. See `examples/sample-issue/`: a payer adjudication timeliness mart (R1 to R5), and the planned change for criterion 2.

- [x] Agent runner in `worker/`: loads an agent definition from `.grain/agents/<name>.md` (trigger, input, action, output, handoff), runs as a job, writes progress and audit events to Lakebase. Definitions and run records (decision 43); the worker, its job and the smoke agent (decision 44). Proven on the dev workspace by `npm run e2e:runner` (`docs/findings/m2-agent-runner.md`).
- [x] Engine interface and the Lakeflow pipelines implementation: `scaffold`, `build`, `test`, `describe`, `deployResources`. Decisions 46 and 47; checked on the dev workspace with the sample mart (`docs/findings/m2-engine.md`). Building as the app's identity is shown by the build agent; the bundle file is validated by the deploy-to-prod task (open question 24).
- [x] Requirements agent: drafts a PRD from the intake text and asks the requester clarifying questions in the app. Decisions 48 and 49; checked on the dev workspace with `npm run e2e:requirements` (`docs/findings/m2-requirements-agent.md`).
- [x] Design agent: turns a signed-off PRD into a TRD, including a structured model layout per new or changed model. Decisions 51 and 52; checked on the dev workspace with `npm run e2e:design` (`docs/findings/m2-design-agent.md`).
- [x] Model layout in the TRD: model definition (description, layer, materialization, grain, schedule, owner, sensitivity, tags, target), keys and relationships, column list (name, type, definition, tests, requirement IDs). Editable as a form and as YAML. Expandable per model in the proposed-changes list. Done: each layout in Proposed changes is a card that expands to the definition, keys and relationships, sources, columns and model tests, editable as a form or as YAML (decision 51); target and dev schema come from `.grain/grain.yml`.
- [x] Build agent: creates the branch, writes pipeline SQL from the layout, builds into a per-issue dev schema. Decision 53; the agent and its button in the issue's Agents panel. Checked on the dev workspace with `npm run e2e:build` (`docs/findings/m2-build-agent.md`).
- [x] Test agent: runs tests and maps each to a requirement ID. Decisions 54 and 55: it refreshes the issue's dev pipeline, runs every test and checks them against the signed-off requirements; its **Run the tests** button is in the Agents panel and the Tests panel on the issue page. Checked on the dev workspace with `npm run e2e:test` (`docs/findings/m2-test-agent.md`).
- [x] Data diff agent: compares changed models by key; reports rows added, removed and changed, key uniqueness, and the effect on named metrics. Changed by decision 56 (owner's choice): it compares the issue's dev build with a baseline built from `main` in a second dev schema at the same time, not with prod, so new data in a source does not show up as part of the change. Its **Compare with main** button is in the Agents panel and the Data diff panel on the issue page. Checked on the dev workspace with `npm run e2e:diff`, which also meets acceptance criterion 2 (`docs/findings/m2-data-diff.md`).
- [x] Standards agent and fix agent: standards leaves findings; the fix agent applies findings from all gates one at a time. In progress: the standards agent checks each model's files against the rules in `.grain/skills/` and records findings in `grain.finding` (decision 61, part 1); the **Check the standards** button, the Standards panel on the issue page and `npm run e2e:standards` (part 2). The fix agent applies open findings one at a time, one checked commit each, and records each finding as applied or skipped in `grain.finding_fix`; an applied fix makes the tests run again (decision 62, part 3). Part 4 adds the **Fix the findings** button, each finding's outcome in the Standards panel and `npm run e2e:fix`.
- [ ] Verify page: gates in order with status, data diff summary, effect on reported numbers, run details, and an in-browser SQL box that runs against dev or prod on the SQL warehouse.
- [x] Evidence pack written to `specs/<ISSUE-ID>/evidence.md` and attached to the pull request description. Decisions 57 and 58: the pack is written from stored results, given the evidence acceptance gate, and published with **Accept and open PR** as a commit and a pull request. Checked on the dev workspace with `npm run e2e:evidence` and briang1133/dental-synthetic-data-generator#21, which also meets acceptance criteria 1 and 3 (`docs/findings/m2-evidence.md`).
- [ ] Reviewer agent: first review on the pull request, as comments.
- [ ] Dev schema lifecycle: create on first build, drop when the issue closes.
- [ ] Deploy models to prod after merge: when an issue's pull request merges, deploy its pipeline resources to the prod environment, as the deploy principal and never as the agents' identity, and record the deployment on the issue. Criterion 2 needs the sample mart in prod before its change is made. Added by the owner (decision 41).

## Acceptance criteria

1. Starting from a signed-off PRD for a new mart model, with no manual code, Grain produces a pull request containing pipeline SQL, tests and an evidence pack.
2. The data diff correctly reports a deliberately introduced change to an existing model: row counts and at least one changed metric.
3. Every test in the evidence pack names a requirement ID, and every requirement ID has at least one test.
4. Redeploying the app during a build does not interrupt the build, and the board shows its progress afterwards. Met: checked on the dev workspace with `npm run e2e:redeploy` on GR-18 (`docs/findings/m2-redeploy.md`).
5. The service principal cannot write to the prod catalog or merge the pull request; a test proves both. Checked by `npm run e2e:guardrails` (decisions 59 and 60), not yet run on the dev workspace.
