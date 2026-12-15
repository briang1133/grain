---
name: sql-style
description: How this team names models and columns, documents them, and writes pipeline SQL. The standards agent checks every changed model against these rules.
---
# SQL style

These rules apply to the pipeline SQL in `pipelines/` and the model tests in `tests/models/`. Comments are not code: the rules about SQL apply to statements, not to `--` lines. A rule about a model's query applies to the part between `-- grain:query:start` and `-- grain:query:end`.

## layer-prefix: A model's name starts with its layer

`stg_` for staging, `int_` for intermediate, `fact_` or `dim_` for the core layer, and `mart_` for marts. The layer is the model's `grain.layer` table property.

## snake-case: Names are lower snake case

Model names, column names and aliases use lowercase letters, digits and underscores only.

## column-suffixes: A column's name says what it holds

- Identifiers end in `_id`, dates in `_date`, timestamps in `_at`, months in `_month`.
- Counts end in `_count` and money in `_amount`.
- Booleans start with `is_` or `has_`.
- Durations name their unit, such as `days_to_adjudication`.

## column-comments: Every column has a comment that is a sentence

Each column in the model's column list has a `COMMENT` that says what it holds in a full sentence ending with a period. A duration says its unit; a count says what it counts.

## keywords-upper: SQL keywords and functions are upper case

Write `SELECT`, `FROM`, `JOIN`, `CASE WHEN`, `GROUP BY` and function names such as `COUNT`, `SUM`, `CAST`, `DATE_TRUNC` and `PERCENTILE` in upper case. Column and table names stay lower case.

## table-aliases: Every table has an alias, and columns name it

Every table in `FROM` and `JOIN` has a short alias introduced with `AS`. When a query reads more than one table, every column reference is qualified with its table's alias.

## qualified-sources: Tables outside the repository are named in full

A table that is not a model in this repository is named as `catalog.schema.table`. Models in this repository are named bare.

## no-select-star: Model queries list their columns

A model's query never uses `SELECT *`; it lists each column. Tests may use `SELECT *` to return the rows that break them.

## money-decimal: Money is DECIMAL(18,2)

A column whose name ends in `_amount` has the type `DECIMAL(18,2)`, and the query casts it to that type.
