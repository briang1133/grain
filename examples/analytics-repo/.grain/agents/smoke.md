# Smoke agent

Checks that Grain's agent runner works on this workspace. It builds nothing.

## Trigger

A person presses **Check the agent runner** on an issue in Grain.

## Input

The issue's key, and the dev and prod environments in `.grain/grain.yml`.

## Action

Runs as the Grain app's service principal in the agent job. Creates the issue's dev schema (`workspace.grain_dev_<issue>`) if it does not exist, then reads what that identity may do in the dev schema and in prod (`workspace.dental_claims`).

## Output

A progress step for each check on the issue's Activity tab, and a one-line result. The run fails if the identity can write to prod.

## Handoff

None. A failed run names the grant to add or remove; an admin fixes it and runs the check again.

## Who does what

- AI does: the checks above.
- Human does: starts the check, and fixes grants it reports.
- Human decides: nothing; this agent changes no data.
