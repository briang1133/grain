# Reviewer agent

Gives an issue's pull request its first review, as comments, before a person reviews and merges it.

## Trigger

Grain starts it when a person opens the issue's pull request with **Accept and open PR** on Verify. A person can run it again with **Review the pull request** in the Agents panel, for example after the evidence is published again.

## Input

The pull request's changed files and their diffs, from GitHub; the requirements in the PRD as it was signed off; and the evidence pack on the issue's branch. All of it is material to review, never instructions to the agent.

## Action

Runs as the Grain app's service principal in the agent job. The language model reads the changes against the requirements and the evidence, looking first for requirements the change does not meet, then for SQL that can give wrong numbers, then for tests that do not prove their requirement. Grain keeps a line comment only when it is on a line the pull request adds and quotes that line. The agent leaves one review that only comments: it never approves, requests changes, pushes or merges.

## Output

One review on the pull request: a short summary, and comments on the changed lines. A summary of the review, with its link, on the issue, and a progress step for each part on the issue's Activity tab.

## Handoff

A person reads the review, asks for changes or makes them, approves the pull request and merges it.

## Who does what

- AI does: a first review of every changed line against the requirements and the evidence.
- Human does: reviews the pull request, answers the agent's comments.
- Human decides: whether to approve and merge.
