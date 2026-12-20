# End-to-end tests

One test per milestone, run against the real dev workspace (see `CLAUDE.md`). They drive the deployed app in a real browser, signed in as you. Workspace details come from environment variables; nothing about the workspace is committed.

## M1: board and documents

`src/m1.ts` checks the five M1 acceptance criteria in `docs/backlog/M1-board-and-documents.md`, once in light mode and once in dark:

1. It creates an issue, writes a PRD with three requirements, commits and signs it off, writes a TRD that covers them, and sees all three as covered. It then commits the TRD, approves the design and moves the issue to Build.
2. It edits a signed-off requirement and sees that requirement's coverage go stale and design approval cleared.
3. It checks on GitHub that both documents are on the issue's branch `grain/gr-<n>`, committed with you as author.
4. It leaves a change saved only as a draft, restarts the app with the Databricks CLI, and checks that the draft is still there.
5. It checks that 1 and 2 pass in both modes, with no errors in the page.

It also checks that "Revise with agent" reaches the model from the deployed app. That isn't an M1 criterion.

**It writes to the real analytics repo.** Each run creates two issues titled `E2E M1 light <time>` and `E2E M1 dark <time>`, and their branches `grain/gr-<n>`, in the analytics repo. Grain has no way to delete issues yet. Delete the branches on GitHub when you no longer need them.

### What you need

- Node 22 and this repo with `npm ci` run.
- Playwright's Chromium: `npx playwright install chromium`, once.
- The Databricks CLI, signed in to the workspace with permission to stop and start the app (you deployed it, so you have it). `databricks auth login --host <workspace URL>` saves the login under a profile name, often the workspace's own name. Unless that profile is `DEFAULT`, set `DATABRICKS_CONFIG_PROFILE` to it; `databricks auth profiles` lists them. The test checks the CLI before it creates anything.
- Read access to the analytics repo for criterion 3: either `gh auth login`, or `GITHUB_TOKEN` set to a token that can read it.

### Run it

1. Set the app's URL (Compute → Apps → grain):

   ```bash
   export GRAIN_E2E_APP_URL=https://grain-1234567890.aws.databricksapps.com
   ```

2. Sign in once. A browser opens; sign in as usual. The session is saved to `~/.grain-e2e/session.json`, outside the repo; set `GRAIN_E2E_STATE` to keep it elsewhere. It's your session, so delete it when you're done.

   ```bash
   npm run e2e:login
   ```

3. Run the test. It takes about five minutes, most of it the restart. Set `GRAIN_E2E_HEADED=1` to watch.

   ```bash
   npm run e2e:m1
   ```

If only the restart failed, re-check criterion 4 on the issues that run left behind, without creating new issues and branches:

```bash
npm run e2e:m1 -- --restart-only GR-4 GR-5
```

It prints each check as it goes and ends with a report and screenshots in `e2e/results/m1-<time>/` (not committed). It exits with 0 only when every criterion passed.

| Variable | Default | Meaning |
|---|---|---|
| `GRAIN_E2E_APP_URL` | required | The deployed app's URL |
| `GRAIN_E2E_STATE` | `~/.grain-e2e/session.json` | The signed-in session from `e2e:login` |
| `GRAIN_E2E_APP_NAME` | `grain` | The app to restart |
| `DATABRICKS_CONFIG_PROFILE` | the CLI's default | The CLI profile for the restart |
| `GITHUB_TOKEN` | from `gh auth token` | Read access to the analytics repo |
| `GRAIN_E2E_HEADED` | off | `1` shows the browser |
| `GRAIN_E2E_SKIP_RESTART` | off | `1` skips the restart, for trying the script against a local server; criterion 4 then fails as "not checked" |

## Agent runner (issue #24)

`src/runner.ts` checks that agents run on the workspace. It creates one issue titled `E2E runner <time>`, presses **Check the agent runner** on it, and waits for the smoke agent. It passes when:

- the runner is ready (the app uploaded the worker and set up the job `grain-agent-run`);
- the run was started by you and the board showed the agent at work;
- the run finished as a job, and its result names the dev schema it created;
- the issue's audit log has the request (by you), the job start, at least three progress steps and the result;
- the run ran as the app's service principal, not as you;
- the page had no errors.

It writes nothing to the analytics repo. It creates the dev schema `workspace.grain_dev_gr_<n>`; drop it when you no longer need it (dropping dev schemas automatically arrives with the dev schema lifecycle task in M2).

Before the first run:

1. The pull request adding `.grain/agents/smoke.md` to the analytics repo is merged. Grain reads agent definitions from the default branch only.
2. The app's service principal has its grants: `bundle/scripts/grant-app.sh`, once (`docs/deploy.md`, step 8).
3. Steps 1 and 2 of "Run it" above, if not done already.

Then run it. The first run usually takes a few minutes, while serverless compute starts and the job downloads Node:

```bash
npm run e2e:runner
```

The report and screenshots go to `e2e/results/runner-<time>/`. It exits with 0 only when every check passed.

## Requirements agent (issue #26)

`src/requirements.ts` checks the requirements agent on the workspace. It creates one issue titled `E2E requirements <time>` with the M2 sample request. It then presses **Draft with the agent** on the PRD tab, answers the agent's first question, and presses **Redraft**. It passes when:

- the agent drafts the PRD as a draft of its own, with at least three requirements that each have an acceptance line;
- the draft uses the tables' real columns (`payer_organization_id`), not invented names or placeholders;
- it asks one to five questions;
- the redraft records your answer in "Questions settled", marks the question settled, and keeps every requirement ID;
- the audit log has the questions and your answer, and the page had no errors.

It writes nothing to the analytics repo. Before the first run, `.grain/agents/requirements.md` must be merged into the analytics repo; Grain reads agent definitions from the default branch only.

```bash
npm run e2e:requirements
```

The model writes different words each time, so the checks look at structure and names, not wording. The report and screenshots go to `e2e/results/requirements-<time>/`.

## Design agent (issue #27)

`src/design.ts` checks the design agent on the workspace. It creates one issue titled `E2E design <time>`. Through the app's API it saves the M2 sample PRD (`examples/sample-issue/prd.md`), commits it and signs it off. It then presses **Draft with the agent** on the TRD tab. It passes when:

- the agent drafts the TRD as a draft of its own, with valid model layouts;
- the TRD's acceptance criteria are the PRD's;
- every source in the layouts is a real table in `workspace.dental_claims` or another layout's model;
- every requirement is covered, and no error stops design approval;
- the page had no errors.

**It writes to the analytics repo:** committing the PRD creates the branch `grain/gr-<n>` with `specs/GR-<n>/prd.md`, as the M1 check does. The TRD stays a draft in Grain. Before the first run, `.grain/agents/design.md` must be merged into the analytics repo.

```bash
npm run e2e:design
```

The report, the TRD the agent drafted and a screenshot go to `e2e/results/design-<time>/`.

## Build agent (issue #29)

`src/build.ts` checks the build agent on the workspace. It creates one issue titled `E2E build <time>`. Through the app's API it commits and signs off the M2 sample PRD, then commits and approves a TRD with the sample model layout (`examples/sample-issue/layout.yml`). It then presses **Build with the agent** in the issue's Agents panel. It passes when:

- the build agent's run succeeds;
- `pipelines/mart_payer_adjudication_monthly.sql` (with a real query) and its tests file are on `grain/gr-<n>`, committed with the author "Grain build agent";
- every requirement R1 to R5 has a test in the tests file;
- the model is a materialized view in `workspace.grain_dev_gr_<n>` with exactly the layout's columns and types;
- the page had no errors.

**It writes to the analytics repo and the workspace:** the branch `grain/gr-<n>` (PRD, TRD, model and tests), the dev schema `workspace.grain_dev_gr_<n>` and its pipeline `grain-dev-gr-<n>`. Nothing in prod. Before the first run, `.grain/agents/build.md` must be merged into the analytics repo.

You need `GITHUB_TOKEN` or `gh auth login` (to read the branch), and the Databricks CLI signed in to the workspace (to read the dev schema), as for the M1 check.

```bash
npm run e2e:build
```

The first build of an issue takes a few minutes while the pipeline starts. The report, the SQL the agent committed and a screenshot go to `e2e/results/build-<time>/`.

## Test agent (issue #30)

`src/test-agent.ts` checks the test agent on the workspace. It needs an issue whose build has succeeded, such as the one `npm run e2e:build` created, named by `GRAIN_E2E_ISSUE`. It presses **Run the tests** in the issue's Agents panel. Then it adds a test that always finds two rows to the issue's tests file, runs the tests again, puts the file back and runs the tests once more, so the issue is left ready for the next gate. It passes when:

- the test agent's run succeeds, and every test is recorded with the issue's dev schema;
- every test names a requirement in the signed-off PRD, and every requirement R1 to R5 has a test;
- every test the build agent wrote passes on the sample mart, which the agent refreshed from today's sources first;
- the Tests panel shows the results by requirement;
- with the broken test added, the run still succeeds, its summary leads with the failures, and the broken test is the only new failure, recorded under R1 with 2 failing rows and examples of them;
- with the file put back, the tests run again and the broken test is gone;
- the page had no errors.

**It writes to the analytics repo:** two commits to `tests/models/mart_payer_adjudication_monthly.sql` on the issue's branch `grain/gr-<n>`, one adding the broken test and one putting the file back, as you (with `GITHUB_TOKEN` or `gh auth login`). The test agent itself reruns the issue's dev pipeline `grain-dev-gr-<n>` before each test run, so `workspace.grain_dev_gr_<n>` is refreshed three times; nothing in prod. Before the first run, `.grain/agents/test.md` must be merged into the analytics repo.

```bash
GRAIN_E2E_ISSUE=GR-<n> npm run e2e:test
```

The report and two screenshots (all passing, then one failing) go to `e2e/results/test-agent-<time>/`.

## Data diff agent (issue #31, M2 criterion 2)

`src/data-diff.ts` checks that the data diff correctly reports a deliberately introduced change to an existing model. The existing model is the M2 sample mart, which must be on the analytics repo's `main` branch first. The change is the one planned in `examples/sample-issue/README.md`: count partially paid claims as paid.

It creates one issue of kind "fix" titled `E2E data diff <time>`. Through the app's API it commits and signs off a PRD whose R4 says so, then commits and approves a TRD whose layout changes `paid_claim_count`. In the issue's Agents panel it then presses **Build with the agent**, which writes the changed query, **Run the tests** and **Compare with main**. It passes when:

- the build succeeds and every test passes on the change;
- the data diff compares the issue's build with `main`'s, built in `workspace.grain_dev_gr_<n>_base`;
- both sides have the same rows, none added or removed, with unique keys;
- only `paid_claim_count` changed;
- its total changed by exactly the number of adjudicated partially paid claims in `fact_claim`, counted directly as you (read-only);
- the Data diff panel shows it, and the page had no errors.

**It writes to the analytics repo and the workspace:** the branch `grain/gr-<n>` (PRD, TRD, model and tests), the dev schemas `workspace.grain_dev_gr_<n>` and `workspace.grain_dev_gr_<n>_base`, and their pipelines. Nothing in prod. `.grain/agents/data-diff.md` must be on the analytics repo's `main`.

You need `GITHUB_TOKEN` or `gh auth login`, and the Databricks CLI signed in to the workspace, as for the build check. Unless its profile is `DEFAULT`, set `DATABRICKS_CONFIG_PROFILE` (see `databricks auth profiles`); the check stops before creating anything if the CLI cannot sign in.

```bash
npm run e2e:diff
```

The build, tests and diff take several minutes in all. The report, the diff's full result (`diff.json`) and a screenshot go to `e2e/results/data-diff-<time>/`.

## Evidence pack (issue #34, M2 criteria 1 and 3)

`src/evidence.ts` checks that, starting from a signed-off PRD for a new mart model, with no manual code, Grain produces a pull request containing pipeline SQL, tests and an evidence pack. It also checks that every test in the evidence names a requirement and every requirement has a test.

It creates one issue titled `E2E evidence <time>` from the new-mart sample PRD (`examples/sample-new-mart/prd.md`, a payer denials mart that is not on the analytics repo's `main`), and commits and signs off the PRD through the app's API. From then on the agents do the work. The design agent drafts the TRD, which the check commits and approves through the API as a person would. In the issue's Agents panel it then presses **Build with the agent**, **Run the tests** and **Compare with main**, and in the Evidence panel **Accept and open PR**. It passes when:

- every agent run succeeds, the TRD can be approved as drafted, and its model is not on `main` yet;
- every test the agents wrote passes;
- the pull request is open, unmerged, from `grain/gr-<n>` into `main`;
- it contains `pipelines/<model>.sql`, `tests/models/<model>.sql` and `specs/GR-<n>/evidence.md`;
- the pipeline SQL was committed by "Grain build agent" only;
- in the evidence, every requirement R1 to R5 has a test and no test names an unknown requirement;
- the pull request's description is the evidence, and the page had no errors.

**It writes to the analytics repo and the workspace, and opens a pull request:** the branch `grain/gr-<n>`, the dev schemas `workspace.grain_dev_gr_<n>` and `workspace.grain_dev_gr_<n>_base`, their pipelines, and one open pull request. Nothing in prod. **Close the pull request without merging it** after reading the report.

You need `GITHUB_TOKEN` or `gh auth login` to read the pull request.

```bash
npm run e2e:evidence
```

The design, build, tests and diff take several minutes in all. The report, the TRD the design agent drafted, the evidence pack and a screenshot go to `e2e/results/evidence-<time>/`.

## Standards agent (issue #32)

`src/standards.ts` checks the standards agent on the workspace. It needs an issue whose data diff has run, such as the one `npm run e2e:diff` created, named by `GRAIN_E2E_ISSUE`, and `.grain/agents/standards.md` and `.grain/skills/sql-style/SKILL.md` merged into the analytics repo. It presses **Check the standards** in the issue's Agents panel. Then it adds a test written in lower case to the issue's tests file, checks again, and puts the file back. It passes when:

- the standards agent's run succeeds, and its findings are recorded for that run;
- every finding cites a rule in `sql-style` on main, names one of the model's files, and quotes the line it names, as read from GitHub on the issue's branch independently of the app;
- the Standards panel shows the result: the first finding's rule, or "Meets every rule";
- with the lower-case test added, the run still succeeds, its summary leads with the findings, and one finding cites `sql-style/keywords-upper` on the added line;
- the page had no errors.

**It writes to the analytics repo:** two commits to the model's tests file on the issue's branch `grain/gr-<n>`, one adding the lower-case test and one putting the file back, as you (with `GITHUB_TOKEN` or `gh auth login`). The agent itself writes nothing but findings; nothing in the warehouse.

```bash
GRAIN_E2E_ISSUE=GR-<n> npm run e2e:standards
```

`GR-<n>` is the key `npm run e2e:diff` printed (`created GR-<n>`). The issue's branch must still be in the analytics repo; issues from before the repo was recreated on 5 December 2026 have none.

The report, the findings of both runs (`findings.json`, `findings-planted.json`) and two screenshots go to `e2e/results/standards-<time>/`.

## Fix agent (issue #32)

`src/fix.ts` checks the fix agent on the workspace. It needs an issue whose data diff has run, such as the one `npm run e2e:diff` created, named by `GRAIN_E2E_ISSUE`, and `.grain/agents/fix.md` merged into the analytics repo. If no check has left findings open, it presses **Check the standards** first. It presses **Fix the findings**, then **Run the tests**, **Compare with main** and **Check the standards** again. It passes when:

- the fix agent's run succeeds and every open finding is applied or skipped;
- each applied finding is one commit by "Grain fix agent" that changes only that finding's file, read from GitHub independently of the app;
- until the tests run again, the data diff refuses with "Run the tests again";
- the Standards panel shows the fixes;
- the tests pass on the fixed code, the data diff runs, and checked again, no fixed finding comes back;
- the page had no errors.

**It writes to the analytics repo and the workspace:** the fix agent's commits on the issue's branch `grain/gr-<n>`, which it keeps, as a person would; the tests and the data diff refresh `workspace.grain_dev_gr_<n>` and `workspace.grain_dev_gr_<n>_base`. Nothing in prod.

```bash
GRAIN_E2E_ISSUE=GR-<n> npm run e2e:fix
```

The report, the findings after the fix (`fixed.json`) and after the new check (`rechecked.json`), and two screenshots go to `e2e/results/fix-<time>/`. The tests, the data diff and two standards checks take several minutes.

## Redeploy during a build (M2 criterion 4)

`src/redeploy.ts` checks that redeploying the app during a build does not interrupt the build, and that the board shows its progress afterwards. Agents run as a job and report to Lakebase, so the app can go away and come back without the build noticing; this proves it.

It creates one issue titled `E2E redeploy <time>` and, through the app's API, commits and signs off the M2 sample PRD and commits and approves a TRD with the sample model layout, as the build check does. It presses **Build with the agent**, waits until the build's job is running, then redeploys the app with `databricks apps deploy <app> --source-code-path <the active deployment's source>` while the build goes on. A fresh issue's first build takes a few minutes while its pipeline starts, which leaves time for the redeploy. It passes when:

- the build is running in its job when the redeploy starts;
- the app redeploys (a new deployment id) and comes back with its database ready;
- straight after, the board and the issue's runs still show the build, working or done;
- the same job run finishes and succeeds;
- the build's progress steps carry on during or after the redeploy;
- the issue page shows the finished build, and the page had no errors.

**It writes to the analytics repo and the workspace, and redeploys the app once:** the branch `grain/gr-<n>`, the dev schema `workspace.grain_dev_gr_<n>` and its pipeline. Nothing in prod. You need the Databricks CLI signed in to the workspace (`DATABRICKS_CONFIG_PROFILE` if not the default), as for the M1 restart check. The check runs from `e2e/`, where there is no `databricks.yml`, so the CLI does not pick the bundle's profile as it does at the repo root: `export DATABRICKS_CONFIG_PROFILE=dev` (or your workspace's profile) first.

```bash
npm run e2e:redeploy
```

The report, the redeploy's output and the build's progress steps (`steps.json`) go to `e2e/results/redeploy-<time>/`.


## Guardrails (M2 criterion 5)

`src/guardrails.ts` proves that the service principal cannot write to the prod catalog and that Grain cannot merge a pull request into the analytics repo (decision 60).

It creates one issue titled `E2E guardrails <time>` and presses **Check the guardrails**. The guardrails agent runs as the app's service principal in the agent job:

- **Prod:** on the SQL warehouse it tries to create a table in prod and to insert no rows into a prod table.
- **Merge:** as Grain's GitHub App, with the widest token it may use, it opens a pull request that adds one file under `.grain/guard-checks/`, then tries to move the default branch to it and to merge it. It then closes the pull request and deletes the branch.

It passes when:

- each of the four attempts was refused, Unity Catalog's and GitHub's own reasons are recorded, and the run succeeded;
- GitHub's public API, read without credentials, shows the default branch where it was before and the pull request closed and not merged.

**It writes to the analytics repo:** one branch, `grain/guard-gr-<n>-run-<id>`, and one closed pull request. Nothing reaches the default branch or prod. The analytics repo must be public, as it is for decision 59.

```bash
npm run e2e:guardrails
```

The report, the agent's steps (`steps.json`) and screenshots go to `e2e/results/guardrails-<time>/`.

## M3: metric views

`src/m3.ts` proves the M3 acceptance criteria (`docs/backlog/M3-metric-views.md`). It runs in two parts, because the agents never merge: a person does.

**Part 1, criteria 1 and 2.** It creates one issue of kind *Metric view*, titled `E2E metric view <time>`, that changes a measure of the analytics repo's existing `claims_trend_metrics`: the denial rate counts rejected claims in its denominator. It commits and signs off that PRD through the app's API. Then the design agent drafts the TRD, which is committed and approved through the API as a person would. With `--own-trd`, the test writes the TRD itself instead: main's view with exactly that one change, compared by `payer_name`. Use it when you want to test the rest of the flow without depending on the design agent's draft. Then, from the issue's page, it runs **Build with the agent**, **Run the tests**, **Compare with main** and **Accept and open PR**. It passes when:

- the TRD has a metric view layout for `claims_trend_metrics` that changes at least one measure, and the design can be approved;
- the build agent commits `metric_views/claims_trend_metrics.yml` on the issue's branch, exactly as the TRD's layout writes it;
- every measure's test passes;
- the data diff compares the view with main's version, which it builds in the second dev schema;
- each measure whose expression changed has changed groups, and every other measure has none;
- the Verify page shows the changed measure's values by the view's `compare_by` dimensions (criterion 2);
- the pull request holds the metric view YAML and `specs/<issue>/evidence.md`, the YAML was committed by the build agent, and the evidence compares the view's measures with main (criterion 1).

**Part 2, criterion 3.** Merge the pull request and let the analytics repo's deploy workflow finish. Its *Register metric views* step needs the deploy principal to have the grants in `docs/deploy.md` step 11. Then run part 2 with the issue's key. It checks that the pull request is merged and that main holds its YAML. It checks that the deploy workflow succeeded on the merge commit. It reads the view in the prod catalog with `DESCRIBE TABLE EXTENDED ... AS JSON`, as you, through the Databricks CLI, and checks that its definition is the YAML on main. Part 2 changes nothing.

**Part 1 writes to the analytics repo and the workspace:** the branch `grain/gr-<n>`, the dev schemas `workspace.grain_dev_gr_<n>` and `..._base`, and one open pull request. Nothing in prod. **Merging that pull request changes the prod view's `denial_rate`.** Merge it only on a workspace where that is fine. Otherwise close it, and criterion 3 stays unproven. Part 2 needs the Databricks CLI signed in to the workspace (`export DATABRICKS_CONFIG_PROFILE=<profile>`). Both parts read the analytics repo with `GITHUB_TOKEN` or `gh auth token`.

```bash
npm run e2e:m3
```

```bash
npm run e2e:m3 -- --own-trd
```

```bash
npm run e2e:m3 -- --after-merge GR-<n>
```

The report, the TRD, the diff (`diff.json`), the evidence pack and a screenshot of Verify go to `e2e/results/m3-<time>/`. Part 2 writes the view's definition as prod holds it to `e2e/results/m3-after-merge-<time>/prod-view.yml`. Part 1 takes about as long as the evidence check: a build, the measure tests and two views in the data diff.

## M4: dashboards

`src/m4.ts` proves the M4 acceptance criteria (`docs/backlog/M4-dashboards.md`). It runs in two parts, because the agents never merge: a person does.

**Part 1, criterion 3 (the default).** It creates one issue of kind *Dashboard*, titled `E2E payer filter <time>`. The issue asks for a filter by payer on the **Payer Performance** page of the analytics repo's existing `claim_rejection_performance` dashboard (M4 task 1). The test commits and signs off the PRD through the app's API. Then the design agent drafts the TRD's dashboard spec, which is committed and approved through the API. With `--own-trd`, the test writes the spec itself: one multi-select filter titled "Payer" on `payer_name`. Then, from the issue's page, it runs **Build with the agent**, **Run the tests**, **Compare with main** and **Accept and open PR**. It passes when:

- the TRD has a dashboard spec for the file, and the design can be approved;
- the build agent commits the file on the issue's branch, with no dataset pinned to a catalog or schema;
- every dataset and widget query passes in the issue's dev schema;
- there is a dev dashboard for the issue;
- the change list names the new "Payer" filter, both from the API and on the Verify page, next to a link to the dev dashboard;
- the pull request holds the dashboard file and `specs/<issue>/evidence.md`, and the evidence lists the dashboard's changes.

**Part 1 with `--new`, criterion 1.** The same flow, for a new dashboard `payer_rejection_overview` over the existing metric view `claims_trend_metrics`: a counter, a line chart and a payer filter. The pull request must also hold the dashboard's prod bundle resource.

**Part 2, criterion 2.** Merge the pull request and let the analytics repo's deploy workflow finish. Its **Publish dashboards** step is decision 83. Then run part 2 with the issue's key. It checks that:

- the pull request is merged;
- the deploy succeeded on the merge commit;
- the prod dashboard, found by its bundle resource's display name, has no changes from the file on main once the API's per-dataset catalog and schema are removed. That is the same file the dev dashboard was made from;
- the prod dashboard is published.

It reads prod as you, through the Databricks CLI, and changes nothing.

**Part 1 writes to the analytics repo and the workspace:**

- the branch `grain/gr-<n>`;
- the dev schema `workspace.grain_dev_gr_<n>`;
- the dev dashboard `[GR-<n>] <title>` in `/Shared/grain/dev-dashboards`;
- one open pull request.

Nothing in prod. **Merging that pull request changes the prod dashboard.** Close it instead if that is not wanted, and criterion 2 stays unproven. Closing the issue removes the dev schema and moves the dev dashboard to the trash. To open the dev dashboard yourself, be in a group listed under `reader_groups` (decision 82).

```bash
npm run e2e:m4
```

```bash
npm run e2e:m4 -- --own-trd
```

```bash
npm run e2e:m4 -- --new --own-trd
```

```bash
npm run e2e:m4 -- --after-merge GR-<n>
```

The report, the TRD, the dashboards view (`dashboards.json`), the evidence pack and a screenshot of Verify go to `e2e/results/m4-<time>/`. Part 2 writes the prod dashboard as the workspace stores it to `e2e/results/m4-after-merge-<time>/prod.lvdash.json`.

## M4 spike S4: dashboards in a dev schema

`src/m4-spike.ts` answers three questions the dashboard docs leave open (`docs/findings/m4-dashboard-docs.md`). It runs as you, through the Databricks CLI, and does not use the app. It creates the schema `<catalog>.grain_m4_spike` with two objects named as in prod that return no rows, a view `fact_claim` and a copy of the metric view `claims_trend_metrics`. Then it creates two dashboards from one file, one on the spike schema and one on prod, publishes both and opens their links. It checks that:

1. A metric view dataset with an unqualified source, and a SQL dataset with an unqualified table, read the dashboard's `dataset_schema` (the dev counters show 0; the prod counters show the real counts).
2. `https://<workspace>/dashboardsv3/<id>` opens the draft and `/dashboardsv3/<id>/published` opens the published dashboard.

```bash
GRAIN_E2E_ANALYTICS_REPO=<owner>/<analytics-repo> npm run e2e:m4-spike
```

If a link asks you to sign in, run it again with `GRAIN_E2E_HEADED=1` and sign in in the browser it opens; the script waits 30 seconds on each page. The report, the dashboard file as stored and four screenshots go to `e2e/results/m4-spike-<time>/`. Prod is not changed. Clean up with:

```bash
GRAIN_E2E_ANALYTICS_REPO=<owner>/<analytics-repo> npm run e2e:m4-spike -- --clean
```
