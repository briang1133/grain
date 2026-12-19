# Grain

Grain is the Analytics Development Lifecycle app for your data platform.

Grain is a developer hub for the analytics development lifecycle (ADLC). An analytics engineer works from a board in the browser: requests come in, agents draft requirements and technical designs, build and verify the change, and people approve at the points where risk is high. Everything Grain produces is code in a Git repo.

Status: M0 and M1 are done; M2 (models end to end) is done. On a Databricks workspace today, Grain takes a request from a PRD through a technical design to pipeline SQL and tests that agents write, build in a per-issue dev schema, test, compare with `main`, check against the team's standards and fix. Its Verify tab shows every gate, the effect on reported numbers and a read-only SQL box; it then opens a pull request with an evidence pack, a reviewer agent leaves a first review, merging deploys the models to prod as the deploy principal with the result recorded on the issue, and closing the issue removes its dev build. For a new team, Setup checks the workspace and proposes Grain's `.grain/` folder to the analytics repo by pull request, and the Agents page lists every agent and skill. Metric views (M3), dashboards (M4) and the risk policy (M5) are still to come.

**To try it**, follow [`docs/deploy.md`](docs/deploy.md): it ends with the agents building a sample mart in your workspace. To work on Grain itself, read [`CONTRIBUTING.md`](CONTRIBUTING.md) and `CLAUDE.md`.

## What the MVP does

An analytics engineer can create and modify three kinds of asset, all as code, without a local setup:

| Asset | File in the team's analytics repo | Engine in the MVP |
|---|---|---|
| Models | Lakeflow Spark Declarative Pipelines SQL | Lakeflow pipelines |
| Semantic models | One YAML file per Unity Catalog metric view | Metric views |
| Dashboards | AI/BI dashboard `.lvdash.json` plus a bundle resource | AI/BI dashboards |

The MVP targets Databricks only: Databricks Apps, Lakebase, Unity Catalog, Lakeflow jobs, and GitHub.

Not in the MVP: dbt, Snowflake and Dynamic Tables, the Production (operate and observe) page, editing agents from the catalog screen.

## Where things are

| Path | What it holds |
|---|---|
| `CLAUDE.md` | Working instructions for Claude Code in this repo |
| `docs/product.md` | What Grain is, who it is for, the lifecycle it follows |
| `docs/architecture.md` | Components, the two-repo model, agent runtime, data model |
| `docs/deploy.md` | How to fork Grain and deploy it to your workspace |
| `docs/costs.md` | What Grain costs to keep running, measured |
| `docs/upgrade.md` | How a fork pulls upstream releases, and where a team's own changes go |
| `docs/config.md` | The `.grain/grain.yml` format |
| `docs/decisions.md` | Decisions made so far, and what is still proposed |
| `docs/open-questions.md` | Things nobody has answered yet |
| `docs/reference-analytics-repo.md` | The existing analytics repo Grain is built and tested against |
| `docs/backlog/` | Milestones M0 to M6 with tasks and acceptance criteria |
| `docs/design/` | Screen-by-screen notes and the mockup source files |
| `examples/analytics-repo/` | What a team's `.grain/` folder is expected to look like |
| `app/` | The web app: one Databricks AppKit package, `server/` (API) and `client/` (React) |
| `worker/` | The agent runner that executes as a Lakeflow job |
| `engines/` | One folder per transformation engine; the MVP has `lakeflow` |
| `packages/core/` | Code shared by the app, the worker and the engines: the engine interface and the `.grain/grain.yml` schema |
| `packages/db/` | Lakebase migrations and the runner the app uses at startup |
| `packages/github/` | The GitHub App client: installation tokens and reading files from the analytics repo |
| `bundle/` | The bundle that declares the app and the Lakebase project |
| `scripts/` | Build helpers, such as staging the app for deployment |
| `spikes/` | Throwaway code from the M0 spikes; not built or deployed |

## Two repos

Grain separates the app from the work it manages.

1. This repo is the app. A team forks it, sets a few names in one config file, and a GitHub Actions workflow deploys it to their Databricks workspace.
2. The team's analytics repo holds their models, metric views, dashboards, specs, and a `.grain/` folder with agents, skills, policy and config.

Most customization belongs in `.grain/` in the analytics repo, so a team can change behavior without editing app code and can still pull updates from upstream.

## Develop

Needs Node.js 22. From the repo root:

```bash
npm ci
```

```bash
npm run check
```

`npm run check` runs lint (oxlint), the format check (Prettier), the typecheck and the unit tests (Vitest), the same as CI does on every pull request. `npm run build` builds every package, and `npm run stage:app` prepares `bundle/build/app` for deployment.

Running the app locally needs a Databricks workspace login (`databricks auth login`), because AppKit connects to the workspace at startup. Merges to `main` deploy through `.github/workflows/deploy.yml`; to set up your own deployment, follow `docs/deploy.md`.

## Licence

Grain is licensed under the [Apache License 2.0](LICENSE). Contributions are welcome under the same licence; see [`CONTRIBUTING.md`](CONTRIBUTING.md).
