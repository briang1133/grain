# Keeping a fork up to date

A team runs Grain from its own fork (`docs/deploy.md`, step 1). This page says how to pull upstream releases into it, and where a team's own changes go so that those pulls do not conflict.

## Where a team's changes go

| What | Where | Upstream touches it? |
|---|---|---|
| Settings: catalogs, warehouse, secret names, paths | `.grain/grain.yml` in the analytics repo | No: it is not in this repo |
| Agent definitions (how your team describes each agent) | `.grain/agents/*.md` in the analytics repo | No |
| Standards | `.grain/skills/*/SKILL.md` in the analytics repo | No |
| Risk tiers and human gates | `.grain/policy.yml` in the analytics repo | No |
| Deploy settings: workspace, app name, GitHub App ids | The fork's GitHub Actions secrets and variables (step 6) | No |
| Your own agents' code | `worker/src/agents/local/` | **Never**: upstream ships it empty and does not change it |
| Your own agents in the catalog and on the issue page | `packages/core/src/agents/local.ts` | **Never**: likewise |

Everything else in this repo belongs to upstream. If you change it, expect to resolve conflicts when you pull.

The starter folder in `examples/analytics-repo/.grain/` changes when upstream adds or changes agents. It is not read from your fork at run time, so a pull never changes your team's `.grain/`. Upstream's release notes say when a new agent needs its definition copied into the analytics repo; the **Agents** page lists any definition that is missing.

## Adding an agent of your own

1. Write its code in `worker/src/agents/local/`, and list it in `LOCAL_AGENT_CODE` in `worker/src/agents/local/index.ts`. The comment there shows the smallest agent; the other agents in `worker/src/agents/` show the rest of the context (the issue, the analytics repo, the workspace, the model).
2. List its name, lifecycle stage and button label in `LOCAL_AGENTS` in `packages/core/src/agents/local.ts`. The issue page shows the button in the Agents panel, and the **Agents** page lists it.
3. Add its definition, `.grain/agents/<name>.md`, to the analytics repo's default branch by pull request. Without it the agent refuses to run.
4. Run `npm run check`. A test fails if the worker's agents and the catalog disagree.

Agents run as the app's service principal, with the grants from step 8 of `docs/deploy.md`: they can build in dev schemas and read prod, never write to prod or merge. A team agent has the same limits.

## Pulling an upstream release

Once, add upstream as a remote:

```bash
git remote add upstream https://github.com/briang1133/grain.git
```

For each release:

```bash
git fetch upstream
```

```bash
git merge upstream/main
```

```bash
npm ci && npm run check
```

Then push to your fork's `main`. The deploy workflow builds and deploys the app, and the app runs any new database migrations when it starts, so a release needs no manual database step. Migrations run forward only: to go back to an older release, restore the database too. Read `docs/decisions.md` for decisions added since your last pull; a decision that changes what a team must do says so.
