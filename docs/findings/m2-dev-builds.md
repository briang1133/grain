# M2: how per-issue dev builds run (open question 14)

Measured on the dev workspace (Databricks Free Edition) on 15 November 2026, before building the engine (issues #24 and #25).

## The question

Free Edition lists "Lakeflow pipelines: One active pipeline per pipeline type" (docs, last updated 18 October 2026). The docs do not say what "active" means. If it meant "existing", Grain could not give each issue its own pipeline; if it meant "running", two issues in Build at once would queue or fail.

## What the docs say

- One pipeline can publish to its default catalog and schema and, by fully qualified name, to other schemas.
- SQL in a pipeline can take parameters (`:name`, with `IDENTIFIER()` for names), set per update. The `parameters` field is Beta.
- A pipeline runs one update at a time.
- A materialized view created on a SQL warehouse gets its own serverless pipeline behind it.

## What we measured

A spike created a throwaway SQL file with one materialized view over `workspace.dental_claims.fact_claim`, and serverless pipelines that each published it to their own schema `workspace.grain_spike_m2_<x>`, then deleted all of it.

| Run | Result |
|---|---|
| Two pipelines, updates started 2 s apart | Both ran at the same time: waiting for resources, initializing, running, completed in about 41 s each |
| Three pipelines at once | All three ran at the same time and completed in about 39 s |
| Output | Each schema got the view with the right numbers: 64 payers and 83,326 claims, matching `fact_claim` |

The workspace already had two other pipelines, idle, so "active" is not "existing". Three serverless updates running together were not blocked, so on this workspace the limit did not stop concurrent triggered builds. It may apply to continuous pipelines or be enforced differently; the docs don't say.

## Answer

- **Each issue gets its own pipeline**, named for the issue, whose default schema is the issue's dev schema `<schema_prefix>_<issue>` (decision 28). Its source files are the pipeline SQL on the issue's branch. No shared pipeline, no per-run parameters, and no risk of one issue's build writing into another's schema.
- **Builds are triggered updates**, never continuous.
- **Grain still limits how many builds run at once.** Builds run as jobs, and Free Edition allows 5 concurrent job tasks per account (decision 16), so the agent runner queues work beyond a small limit rather than relying on the pipeline limit staying lenient. If a pipeline update is refused for a limit, the build waits and retries and says why on the board.
- **The issue's pipeline and dev schema are dropped when the issue closes** (M2 task "dev schema lifecycle").
- Not yet measured: whether the app's service principal can create pipelines and schemas in the dev catalog with only the grants decision 19 and CLAUDE.md allow. That is part of the agent runner and M2 criterion 5.
