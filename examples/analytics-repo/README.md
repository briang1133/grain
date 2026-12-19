# Starter `.grain/` folder

Copy `.grain/` from here into the root of your analytics repo, on its default branch, through a pull request. It is what Grain needs to work on that repo:

| Path | What to change |
|---|---|
| `.grain/grain.yml` | Your catalogs, schemas, SQL warehouse, secret scope and repo. Required. See [`docs/config.md`](../../docs/config.md) |
| `.grain/policy.yml` | The human gates for each risk tier. The defaults follow `docs/product.md` |
| `.grain/agents/*.md` | One definition per agent Grain runs. Keep all of them: an agent whose definition is missing cannot run. Edit the wording to describe how your team uses each one |
| `.grain/skills/*/SKILL.md` | Your team's standards. `sql-style` and `model-tests` are a start, drawn from the playbooks of the reference analytics repo; change, remove or add rules to match your team |

`.github/workflows/deploy-prod.yml` is optional: it deploys the bundle's `prod` target and the models Grain built after each merge, as your deploy service principal. See step 11 of [`docs/deploy.md`](../../docs/deploy.md).

After the pull request merges, Grain's **Agents** page lists every agent and skill it found, and says which ones cannot be used and why.

This folder is also the one Grain's own tests read, so it stays in step with the agents Grain has code for.
