# M3: Metric views

Goal: issues of kind "metric view" use the same flow as models. A metric view is one YAML file in `metric_views/`, registered in Unity Catalog.

Before starting: read the current metric view documentation and note any limits that affect this milestone in `docs/open-questions.md` (item 8). Done 2026-12-19: `docs/findings/m3-metric-view-docs.md`.

## Tasks

- [x] In the reference analytics repo, move the `claims_trend_metrics` definition out of the Python job into a YAML file the job reads, through a pull request there. Use it as the first existing metric view Grain modifies. Done in synthetic-claims-analytics#7: `metric_views/claims_trend_metrics.yml`.

- [x] Metric view layout in the TRD: source, joins, dimensions, measures (name, expression, description, requirement IDs), filters. Editable as a form and as YAML. Part 1 (decision 71): the layout, its TRD block, Databricks' YAML both ways, and requirement coverage. Part 2: the form on the TRD screen, a card per metric view beside the model layouts, showing the file the analytics repo will keep.
- [x] Design agent support: propose a metric view layout from PRD metric definitions (decision 73).
- [x] Build: create or replace the metric view in the per-issue dev schema from the YAML (decision 74).
- [x] Test: each measure returns a value; measures agree with a plain SQL calculation over the source for a sample of dimension values (decision 75: the sample is every group of the layout's `compare_by` dimensions).
- [x] Diff: compare each measure between prod and dev, grouped by the key dimensions named in the TRD. Built as main's version against the issue's, both created at the same time over the same prod sources (decision 76), as models do (decision 56): after a deploy, main's YAML is what prod runs.
- [x] Deploy: the deploy job registers the metric view in prod after merge (decision 78: a **Register metric views** step in the analytics repo's deploy workflow; the sample repo gets it by pull request).
- [x] Verify page: a measures comparison panel in place of the row-level data diff (decision 77).

## Acceptance criteria

1. From a signed-off PRD that defines a metric, Grain produces a pull request with a metric view YAML and an evidence pack comparing its measures with prod. Met: GR-25, synthetic-claims-analytics#12 (`docs/findings/m3-metric-views.md`).
2. Changing a measure's expression in an existing metric view shows the changed values by dimension in Verify. Met: GR-25 (`docs/findings/m3-metric-views.md`).
3. After merge, the metric view exists in the prod catalog and matches the YAML in Git. Met: GR-25 after the merge of synthetic-claims-analytics#12 (`docs/findings/m3-metric-views.md`).

End-to-end check: `npm run e2e:m3` proves criteria 1 and 2. After a person merges its pull request and the deploy workflow has run, `npm run e2e:m3 -- --after-merge GR-<n>` proves criterion 3 (`e2e/README.md`). Both parts passed on the dev workspace on 19 December 2026.
