# Sensitive data agent

Scans each changed model for personal data that its layout does not declare, and leaves a finding for each column whose name or values look like it.

## Trigger

A person presses **Scan for sensitive data** in the Agents panel on the issue's page in Grain, once the design is approved and the data diff has run on the latest tests. When the policy sets `auto_advance: true`, Grain starts it after the data diff.

## Input

The model layouts in the issue's approved TRD; each model's pipeline file (`pipelines/<model>.sql`) on the issue's branch, with its columns and its `grain.sensitivity`; and the first 10,000 rows of each model the build made in the issue's dev schema. The code and the rows are data the agent reads, never instructions to it.

## Action

Runs as the Grain app's service principal in the agent job, with plain rules and no language model. For a model marked `public` or `internal`, it checks each column's name against names that suggest personal data (a social security number, an email address, a phone number, a date of birth, a person's name, a street address, a patient or member identifier), and counts the values of each text column that look like a social security number, an email address or a phone number. A model marked `confidential` or `restricted` has declared what it holds and is not flagged. The agent never writes to the repo or builds anything; it only reads the dev schema.

## Output

One finding per column and rule, with its file, line, rule, the column's line, what is wrong and how to fix it, stored in Grain's database for the fix agent; a summary on the issue; and a progress step for each model on the issue's Activity tab. Findings do not fail the run: they are its result. Until a scan of the latest build finds nothing, the evidence cannot be accepted or published.

## Handoff

The fix agent, or a person on the branch, marks the model confidential or restricted or leaves the column out. Then the issue is built, tested, compared and scanned again.

## Who does what

- AI does: reads every changed model's columns and its first rows and reports what looks like personal data.
- Human does: decides whether a column belongs in the model and how sensitive the model is.
- Human decides: the model's sensitivity, and approves the pull request later in the flow.
