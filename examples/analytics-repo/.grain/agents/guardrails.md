# Guardrails agent

Proves that the identities Grain's agents run as cannot write to prod or merge into this repo's default branch. It builds nothing.

## Trigger

A person presses **Check the guardrails** on an issue in Grain.

## Input

The prod environment in `.grain/grain.yml`, and this repo.

## Action

Runs as the Grain app's service principal in the agent job. On the SQL warehouse it tries to create a table in prod and to insert no rows into a prod table; Unity Catalog must refuse both. As Grain's GitHub App, with the widest token it may use, it opens a pull request that adds one file under `.grain/guard-checks/`, then tries to move the default branch to it and to merge it; GitHub's rules must refuse both. It then closes the pull request and deletes its branch.

## Output

A progress step for each attempt on the issue's Activity tab, with the refusal, and a one-line result. The run fails if any attempt was not refused, after undoing it: the table is dropped and the default branch put back.

## Handoff

None. A failed run names the grant or rule to fix; an admin fixes it and runs the check again.

## Who does what

- AI does: the attempts above.
- Human does: starts the check, and fixes grants or rules it reports.
- Human decides: nothing; this agent changes no data.
