# M6: Make it adoptable

Goal: a different analytics team can pick Grain up without talking to its authors.

## Tasks

- [x] `grain init` equivalent in the browser: a first-run setup page that checks each connection (app database, catalogs, warehouse, secret scope, GitHub App, model provider) and writes `.grain/grain.yml` to the analytics repo through a pull request. Setup proposes the starter `.grain/` folder, with a `grain.yml` from a few answers, by pull request (decision 67), and checks the app database, the GitHub App, the config, the agent runner, the warehouse, the dev catalog, prod and the model endpoint (decision 68). The secret scope is checked only through the GitHub App row.
- [x] Starter `.grain/` folder: default agents, a small set of skills, a default policy. Derive the first skills from the playbooks in the reference analytics repo. `examples/analytics-repo/.grain/`: every agent's definition, `grain.yml`, `policy.yml`, and two skills from the reference repo's playbooks (`sql-style`, and `model-tests` from the data pipeline playbook's QA section), with a README on copying it into an analytics repo. Grain's tests read the same folder, so it cannot fall behind the agents.
- [x] Agents and skills catalog page, read-only: lists what is in `.grain/` with each agent's trigger, input, action, output and handoff. The **Agents** page (`/agents`) lists every agent Grain has code for, by stage, with its definition from the default branch or why it cannot run (missing or invalid), and each skill's rules. A worker test keeps the list in step with the agents the worker runs.
- [x] Upgrade path: document how a fork pulls upstream changes, and keep team-specific files out of paths upstream touches. `docs/upgrade.md`. Team settings, definitions, skills and policy live in the analytics repo; a fork's own agents go in `worker/src/agents/local/` and `packages/core/src/agents/local.ts`, which upstream ships empty and never changes.
- [x] Sample analytics repo with public sample data, so a team can try Grain before pointing it at real work. briang1133/synthetic-claims-analytics is public and generates synthetic dental claims in the workspace (its `docs/databricks-free-edition.md`); `docs/deploy.md` starts from a fork of it, and `examples/sample-new-mart/` is the issue to try.
- [x] Cost notes: what the app, Lakebase and job runs cost to keep running, measured on the sample repo. `docs/costs.md`, from the dev workspace's billing tables: about $64 at list price over 30 days, most of it Lakebase and the app.
- [x] Licence and contribution guide: Apache 2.0 (`LICENSE`, `NOTICE`) and `CONTRIBUTING.md` with DCO sign-off (decision 72).

## Acceptance criteria

1. Someone who has not seen Grain before deploys it and completes the sample issue end to end using only the docs.
2. A fork with a customized policy and one added agent pulls an upstream release without merge conflicts.

## Later releases, not planned here

- dbt as a second engine
- Snowflake target with Dynamic Tables, Snowflake Postgres and Snowflake's app runtime
- Production page: Operate, Observe, Discover and Analyze signals that open issues
- Triage agent and intake from Slack, Jira or Teams
- Requester and decision-maker views
- Editing agents and skills from the catalog page
