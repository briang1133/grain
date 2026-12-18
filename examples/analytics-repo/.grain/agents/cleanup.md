# Cleanup agent

Removes what the agents built in the workspace for an issue once the issue is done, so closed work leaves no dev schemas or pipelines behind.

## Trigger

A person moves the issue to **Done**; Grain starts the agent then. If it could not start (another agent was still working, or the runner was down), a person presses **Remove the dev build** in the Agents panel of the done issue.

## Input

The issue's key and the dev catalog and schema prefix in `.grain/grain.yml`.

## Action

Runs as the Grain app's service principal in the agent job. For the issue's dev schema (`grain_dev_<issue>`) and the data diff's baseline (`grain_dev_<issue>_base`), it deletes the dev pipeline, the pipeline SQL the builds uploaded to the agents' workspace folder, and the schema with every table in it. It refuses to run on an issue that is not done, and refuses any schema that is not a per-issue dev schema, so it can never reach prod. What is already gone is skipped.

## Output

A summary of what it removed, and a progress step for each target on the issue's Activity tab.

## Handoff

None. The issue's branch, its pull request, its audit log and its results in Grain stay. Moving the issue back and building again recreates the dev build.

## Who does what

- AI does: removes the dev build.
- Human does: closes the issue.
- Human decides: when the issue is done.
