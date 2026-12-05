# Reference analytics repo

Grain is developed and tested against one real analytics repo: `briang1133/synthetic-claims-analytics` (public). Treat it as the first "team analytics repo". Do not copy its contents into this repo.

It replaced `briang1133/dental-synthetic-data-generator` (private) on 5 December 2026 (decision 59), so that GitHub can protect `main`: on a free account GitHub protects only public repos. It started from a snapshot of the old repo's `main` at `fe8a6d4`, in one commit, with `.grain/grain.yml` pointing at the new name. The old repo is kept, private and unchanged, as an archive. Pull request numbers and commits before that date in this repo's docs (for example #12, #20 and #21) are in the old repo.

`main` carries the ruleset in `bundle/github/analytics-main-ruleset.json`: only the repository admin role may update `main`, and only by merging a pull request; a pull request needs one approval; no force pushes or deletion. Grain's GitHub App is not on the bypass list, so it cannot merge, whatever its token allows.

Read on 14 November 2026 at commit `a2bdcd0`; `.grain/` added on 15 November 2026. Re-read it before relying on these notes.

## What it contains

| Area | What is there |
|---|---|
| Data | A Python generator that produces eight related tables for dental claims and their EDI transaction lifecycle: six dimensions, `fact_claim`, `fact_claim_transaction`. Definitions in `schema.sql` |
| Orchestration | `databricks/dental_claims_job.py`, run as serverless jobs: a one-time backfill and a daily job, declared in `resources/dental_claims_jobs.yml` |
| Metric view | `claims_trend_metrics`, created by the job with `CREATE OR REPLACE VIEW ... WITH METRICS LANGUAGE YAML`. The YAML is a string inside the Python file |
| Dashboards | Two AI/BI dashboards as `.lvdash.json` under `databricks/`, each with a bundle resource in `resources/` that sets `dataset_catalog` and `dataset_schema` |
| Genie space | `databricks/dental_claims.geniespace.json` |
| Bundle | `databricks.yml` with one target, `dev`, deploying to the `workspace` catalog and a `dental_claims` schema |
| Playbooks | `docs/playbooks/` for data pipeline, metric view, Genie space, dashboard and version control, with shared delivery gates |
| Tests | Python unit tests for the generator and the job. No CI workflow runs them yet (Grain open question 21) |

## How it differs from what Grain expects

| Grain expects | The repo today | What to do |
|---|---|---|
| Models as Lakeflow declarative pipeline SQL under `pipelines/` | Base tables are written by a Python generator; there is no declarative pipeline | Leave the generator alone. Grain-built models are new pipeline SQL that reads the generated tables, for example marts over `fact_claim` |
| One YAML file per metric view under `metric_views/` | YAML embedded in Python | Early M3 task: move the definition to a YAML file that the job reads, through a pull request to that repo |
| Dashboards under `dashboards/` | Under `databricks/` | Make asset paths configurable in `.grain/grain.yml` instead of moving files |
| Separate dev and prod catalogs | One catalog, one `dev` target | Done in M0 (issue #11): environments may differ by schema; see `docs/config.md` |
| A `.grain/` folder | Added in M0 (briang1133/dental-synthetic-data-generator#12): one `workspace` catalog, prod in `dental_claims`, per-issue `grain_dev_<issue>` schemas, dashboards in `databricks/` | Keep it in sync with Grain's config format (`docs/config.md`) |
| Skills | Playbooks in `docs/playbooks/` | Use the playbooks as the source for the first skills and for the default quality gates |

## Constraints to check in M0

The repo documents deployment to Databricks Free Edition. If Grain is developed against that workspace, confirm early whether these limits block the architecture, and record the answer in `docs/open-questions.md`:

- whether Databricks Apps are available
- one Lakebase project per account
- one SQL warehouse, small size
- a cap on concurrent job tasks, which limits how many agent stage runs can happen at once
- one active pipeline per pipeline type

## Working with it

- This repo needs read access to explore and push access to open pull requests. All changes to it go through pull requests.
- The data is synthetic. It is safe to use in tests, examples and screenshots.
