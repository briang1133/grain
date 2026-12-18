---
name: model-tests
description: What every model's tests file must prove, from the QA section of the reference repo's data pipeline playbook. The standards agent checks each changed model's tests against these rules.
---
# Model tests

These rules apply to the tests files in `tests/models/`, one per model. Each test is a `-- test: <name>` block with its `-- requirement:` and `-- checks:` lines, then one query that returns the rows that break it. A successful build is not proof of valid data: the tests are.

## key-unique: The model's key is tested unique and not null

The tests file has a test that returns the rows whose key columns repeat, or are null, using the key the model layout gives. A model with a composite key tests all of its key columns together.

## relationships-tested: Every column that refers to another table is tested

A column the layout relates to another table has a test that returns its values with no match there, ignoring nulls. The other table is named as `catalog.schema.table` unless it is a model in this repository.

## requirement-named: Every test names the requirement it proves

Each test has a `-- requirement:` line naming one requirement ID from the signed-off PRD, such as `R2`, and a `-- checks:` line that says in words what it checks.

## returns-breaking-rows: A test returns the rows that break it

A test's query is one `SELECT` that returns only the rows that break the check, so it passes when it returns none. It does not return counts or flags for every row, and it has no `LIMIT`.
