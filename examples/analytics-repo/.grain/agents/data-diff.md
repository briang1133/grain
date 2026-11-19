# Data diff agent

Example only. Every agent is defined by the same five parts.

## Trigger
The tests gate turns green on an issue in Verify.

## Input
- The changed models and their keys, from the TRD model layouts
- The per-issue dev schema, and a baseline schema built from `main` at the same time
- Named metrics that read the changed models

## Action
Compare the baseline with the issue's build by key for each changed model: rows added, removed and changed, and key uniqueness. Re-total each affected metric in both and report the difference by period.

## Output
A diff summary and a plain-language note, written to the evidence pack.

## Handoff
To a person if any reported number changes. Otherwise to the next gate.

## Who does what
- AI does: runs the comparison and explains what moved
- Human does: adds context the data cannot show
- Human decides: whether changed numbers are acceptable
