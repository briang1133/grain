# M3: what the metric view docs say (2026-12-19)

Read at the start of M3, as `docs/backlog/M3-metric-views.md` asks, from the Databricks (AWS) docs:
the metric views overview, YAML reference, feature availability, create, query, manage and basic
modeling pages under `docs.databricks.com/aws/en/uc-semantics/metric-views/`. Not read yet: joins,
materialization, relationships, parameters.

## What M3 can rely on

| Need | What the docs say | Effect on M3 |
|---|---|---|
| One YAML file per metric view | Spec versions 0.1 and 1.1; examples use 1.1. Keys: `version`, `source` (required), `comment`, `parameters`, `filter`, `joins`, `fields` (`dimensions` accepted as a synonym), `measures`, `materialization`. Join keys: `name`, `source`, `on` or `using`, `cardinality`, nested `joins`, `rely` | The TRD's metric view layout uses these keys; Grain writes and validates spec 1.1. The sample repo's `claims_trend_metrics` already uses 1.1 with `fields` |
| Build in a dev schema | `CREATE OR REPLACE VIEW <name> WITH METRICS LANGUAGE YAML AS $$ ... $$` on a SQL warehouse or DBR 17.3+; needs SELECT on the sources, and USE SCHEMA and CREATE TABLE on the target schema | The build runs the statement on the configured warehouse in the issue's dev schema. The app's principal already has those on its dev schemas and SELECT on prod sources (decision 59) |
| Test measures | `SELECT <fields>, MEASURE(<measure>) FROM <view> GROUP BY ALL`; filters by field in `WHERE`; no `SELECT *` | Tests and the diff list fields and wrap each measure in `MEASURE()` |
| Compare with prod, and with Git after merge | `DESCRIBE TABLE EXTENDED <view> AS JSON` returns the YAML in "View Text"; `ALTER VIEW ... AS $$ <full YAML> $$` replaces it | Criterion 3 ("matches the YAML in Git") can compare that text with the file |
| Joins | Star joins are LEFT OUTER and many-to-one by default; `one_to_many` needs DBR 18.1 and spec 1.1, and its columns cannot be fields | Layout validation allows many-to-one joins only, for now |

## Still open

- **Unqualified table names**: the docs do not say how they resolve; every example is three-part.
  Grain writes sources as full three-part names, as the sample repo and Grain's model layouts do.
- **Lineage**: not stated directly. The manage page points to the Lineage tab before dropping a
  metric view, which suggests dependencies are tracked. Check on the workspace before M5 uses it.
- **Bundles and pipelines**: no page read says a bundle resource or a Lakeflow pipeline can declare a
  metric view, so prod registration after merge (the M3 deploy task) runs the `CREATE OR REPLACE`
  statement from a job, as the sample repo's job already does.
- **Limits**: no data profiling; ABAC policies cannot target a metric view; no materialization when a
  source has row filters, column masks or ABAC; joined tables cannot have MAP (or ARRAY) columns.
