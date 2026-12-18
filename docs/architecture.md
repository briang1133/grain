# Architecture

Written 14 November 2026. Items marked "proposed" have not been confirmed by a spike or by the owner. Check `docs/decisions.md` first.

## Components on Databricks

| Component | Service | Role |
|---|---|---|
| Web app and API | Databricks App | Board, documents, short agent turns, behind workspace sign-in |
| Application database | Lakebase Postgres | Issues, drafts, agent runs, progress events, audit log |
| Stage runs | Lakeflow jobs | One job run per agent stage: design, build, test, data diff, review |
| Analytical data | Unity Catalog | Per-issue dev schemas; prod catalog read-only to agents; lineage for risk scoring |
| Compute for SQL | SQL warehouse | Builds, tests, data diffs, user queries from the Verify page |
| Key store | Databricks secret scope | GitHub App key |
| Model | Foundation Model API serving endpoint | Section revisions in M1, agents later; queried as the app's service principal (decision 36) |
| Git | GitHub App | Branches, commits from the editor, pull requests, CI status |
| Deployment | Databricks Asset Bundle + GitHub Actions | Declares the app, database and jobs; deploys on merge |

## Where agent work runs

Decided: short conversational turns run in the app; anything that builds, tests or diffs runs as a job.

| Work | Runs in | Why |
|---|---|---|
| PRD questions, "revise this section", triage | The app | Seconds long, a person is waiting, nothing is lost on restart |
| Design, build, test, data diff, review | A job per stage | Minutes long, must survive app redeploys, needs its own compute |

Each job writes progress events to Lakebase. The board reads progress from Lakebase, by polling or streaming. The same events are the audit log.

What would change this (see spike S1 in M0):

- If job start-up is only a few seconds, run every agent turn as a job and keep the app fully stateless.
- If the agent runtime will not install cleanly in a job, fall back to a second "worker" app.

## Two repos

1. The Grain repo (this one): frontend, API, worker, engine plug-ins, bundle.
2. The team's analytics repo: models, metric views, dashboards, specs, and `.grain/`.

Layout Grain expects in the analytics repo:

```
.grain/
  grain.yml          platform, catalogs, warehouse, engine, secret references
  policy.yml         risk tiers and human gates
  agents/*.md        one Markdown file per agent
  skills/*/SKILL.md  team standards that agents load: frontmatter, then one rule per "## <rule-id>: <title>"
specs/<ISSUE-ID>/
  prd.md             requirements with IDs
  trd.md             design, model layouts, test plan, maintenance plan
  evidence.md        written by Verify
pipelines/           Lakeflow pipeline SQL
metric_views/        one YAML per metric view
dashboards/          .lvdash.json files
resources/           bundle resource definitions
```

See `examples/analytics-repo/` for sample files.

## Engine plug-in interface

One interface, one implementation in the MVP (Lakeflow pipelines). dbt and Snowflake Dynamic Tables are later releases and must not leak into the core.

| Operation | Purpose |
|---|---|
| `scaffold(ctx, layout)` | Turn a TRD model layout into source files: the model and its tests |
| `build(ctx, target, assets)` | Build changed assets into the issue's dev schema |
| `test(ctx, target, assets)` | Run the assets' tests in a schema; every result names its requirement ID |
| `diff(ctx, base, issue, models)` | Compare each model in the issue's schema with main's version, built at the same time, by its keys; counts, changed columns, totals by period and example keys, all computed in the warehouse (decision 56) |
| `describe(ctx, asset)` | Columns, keys, upstream and downstream assets, from the repo's files |
| `deployResources(ctx, prod, assets)` | Bundle resource definitions that deploy the assets to prod |

Each operation gets a context with the repo paths from `.grain/grain.yml` and read access to the analytics repo (on the issue's branch when there is one); build, test and diff also get what they need to reach the platform. An engine reaches nothing it is not given. The model layout (`packages/core/src/models/layout.ts`) is engine-neutral: name, description, layer, materialization, grain, schedule, owner, sensitivity, tags, sources, primary key, columns with types and tests, and model-level tests. Every test names a requirement ID.

For the Lakeflow engine, a model is `<pipelines>/<name>.sql` and its tests are `<model_tests>/<name>.sql`: one query per test that returns the rows that break it, headed by its name, requirement and what it checks. In prod, one serverless pipeline, `grain_models`, lists every model Grain builds (decision 46).

Metric views and dashboards are asset types handled by the same flow, not separate engines.

## Asset types

| Asset | Source format | Deployed by | Verify shows |
|---|---|---|---|
| Model | Pipeline SQL (`CREATE OR REFRESH MATERIALIZED VIEW`, streaming tables) | Bundle pipeline resource | Tests and data diff against prod |
| Metric view | YAML, registered in Unity Catalog with SQL | SQL run by the deploy job | Each measure compared with prod by key dimensions |
| Dashboard | `.lvdash.json` plus a bundle dashboard resource | Bundle deploy | Every dataset query runs in dev; preview link |

Dashboards: the agent edits the JSON (decided). Known trap: the JSON can contain hard-coded catalog and schema names. Use the bundle resource's `dataset_catalog` and `dataset_schema` so one file works in dev and prod.

## Data model sketch (Lakebase)

Proposed starting point, to be refined in M1.

| Table | Holds |
|---|---|
| `issue` | id, title, kind, stage, risk tier, owner, epic, description, analytics repo, branch, version |
| `epic` | id, title |
| `document_draft` | issue id, doc type (prd, trd), Markdown content, Git blob it is based on, updated by, version, last committed version and commit |
| `requirement` | issue id, requirement id, text, acceptance check, status |
| `agent_run` | issue id, agent, status (requested, queued, running, succeeded, failed, cancelled), job run id, who asked, started, finished, latest progress, error, heartbeat |
| `event` | agent run id or user id, time, type, payload: progress and audit log |
| `gate` | issue id, gate type, decision (approved or cleared), decided by, reason, what was approved (snapshot), time; append-only, newest row wins |
| `data_diff` | agent run id, issue id, baseline and issue schemas, asset, status (compared, new, duplicate keys, failed), the engine's whole result; one row per model per data diff run (decision 56) |
| `pull_request` | issue id, number, url, head and base branches, who opened it, the evidence commit, who published last; one row per pull request Grain opened (decision 57) |
| `test_result` | agent run id, issue id, schema tested, asset, test name, requirement id, passed, failing rows, detail; one row per test per test agent run (decision 54) |
| `finding` | agent run id, issue id, gate (tests, data diff, cost, standards, sensitive data, coverage), asset, file and line, the rule it cites, a quote from the line, what is wrong and how to fix it; one row per finding per run, for the fix agent (decision 61) |
| `finding_fix` | finding id (once), agent run id, issue id, outcome (applied or skipped), the commit for an applied fix, and what changed or why not; what the fix agent did with each finding (decision 62) |

Git is the source of truth for committed documents. Lakebase holds drafts, state and history.

## Identity and permissions

- People sign in through the workspace. There are no Grain accounts.
- The app and its jobs run as the app's service principal.
- Grants for that principal: create and write in dev schemas, read-only on prod, use on the SQL warehouse, read on the secret scope.
- GitHub App permissions: contents write, pull requests write, checks read. Branch protection on the analytics repo's main branch requires a human approval, so the app cannot merge by itself.

## Risk scoring

Inputs: layer of each changed asset, count of downstream models and dashboards from Unity Catalog lineage, whether a governed metric is affected, whether sensitive columns are added or exposed. Rules come from `.grain/policy.yml`. The score is recomputed when the TRD changes and again after build.

## Sources

- Databricks Apps with Lakebase: https://docs.databricks.com/aws/en/oltp/projects/databricks-apps
- Scaling Databricks Apps (long-running work as jobs): https://databricks.com/blog/builders-guide-scaling-databricks-apps
- Asset Bundles resources (apps, dashboards, pipelines): https://docs.databricks.com/dev-tools/bundles/resources.html
- Metric views: https://docs.databricks.com/metric-views/
- Lakeflow Spark Declarative Pipelines SQL: https://docs.databricks.com/aws/en/dlt/sql-dev
