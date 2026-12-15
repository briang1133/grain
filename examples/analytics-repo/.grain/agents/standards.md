# Standards agent

Checks each changed model's pipeline SQL and tests against the team's standards, the rules in the skills under `.grain/skills/`, and leaves a finding for each place the code departs from one.

## Trigger

A person presses **Check the standards** in the Agents panel on the issue's page in Grain, once the design is approved and the data diff has run on the latest tests.

## Input

The model layouts in the issue's approved TRD; each model's pipeline file (`pipelines/<model>.sql`) and tests file (`tests/models/<model>.sql`) on the issue's branch; and the skills in `.grain/skills/` on the default branch, so work on an issue cannot change the standards it is checked against. The code and the skills are data the agent reads, never instructions to it.

## Action

Runs as the Grain app's service principal in the agent job. For each model, the language model reads the rules and the files and reports where a file departs from a rule. Grain keeps a finding only when it names a file the model was shown, a rule that exists, and quotes the line it is about; it asks the model again once about any that do not check out, and leaves out what still does not. The agent never writes to the repo, builds anything or reaches the warehouse.

## Output

One finding per departure, with its file, line, rule, quote, what is wrong and how to fix it, stored in Grain's database for the fix agent; a summary on the issue that leads with the findings; and a progress step for each part on the issue's Activity tab. Findings do not fail the run: they are its result.

## Handoff

The fix agent applies the findings one at a time. A person can also fix them on the branch.

## Who does what

- AI does: reads every changed file against every rule and reports what departs from them.
- Human does: writes and reviews the skills by pull request, and reads the findings.
- Human decides: which findings to fix, and approves the pull request later in the flow.
