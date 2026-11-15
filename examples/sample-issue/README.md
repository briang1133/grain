# The M2 sample issue

M2 proves the whole flow on one issue of kind "model" (docs/backlog/M2-models.md). This is that issue, on the reference analytics repo `briang1133/dental-synthetic-data-generator`. It adds a mart over the repo's generated tables, built as Lakeflow pipeline SQL. The Python generator is not changed.

## The issue

| | |
|---|---|
| Title | Payer adjudication timeliness mart |
| Kind | Model |
| Reads | `workspace.dental_claims.fact_claim`, `workspace.dental_claims.dim_organization` |
| Builds | `mart_payer_adjudication_monthly`: one row per payer organization and adjudication month |
| Dev | `workspace.grain_dev_<issue>` (decision 28) |
| Prod | `workspace.dental_claims` |
| PRD | [`prd.md`](prd.md), five requirements, R1 to R5 |

To run it, create the issue in Grain, paste each section of `prd.md` into the PRD, commit and sign it off. From there the agents do the work (M2 acceptance criterion 1).

## The data, as of 15 November 2026

Checked on the dev workspace with read-only queries, so the requirements match real columns and values:

- `fact_claim` has 83,326 claims from 64 payers, with service dates from 8 November 2023 to 13 November 2026.
- 80,378 claims are adjudicated: 64,124 paid, 9,848 partially paid and 6,406 denied. Every adjudicated claim has a `final_adjudication_date` and `days_to_adjudication` between 5 and 54.
- 2,948 are not adjudicated: 2,366 pending, 474 rejected and 108 held at the clearinghouse. They have neither field.
- `dim_organization` names all 64 payers (`organization_type = 'payer'`).
- Payer × adjudication month gives 1,792 rows, which is what R1 expects the mart to have.

The generator adds data daily, so these numbers grow. Tests compare the mart with `fact_claim` at the time they run, not with these figures.

## The deliberate change, for M2 acceptance criterion 2

Criterion 2 needs a change to an *existing* model, whose effect the data diff must report. Once the mart above is merged and deployed to `dental_claims`, the second sample issue is:

| | |
|---|---|
| Title | Count partially paid claims as paid |
| Kind | Fix |
| Change | `paid_claim_count` counts `paid` and `partially_paid`, not only `paid` |
| Expected diff | Row count unchanged (1,792 at the time of writing). `paid_claim_count` rises in every payer and month that had partially paid claims, by 9,848 in total at the time of writing. Every other column is unchanged. |

That gives the data diff a known answer: the same rows, one metric changed by an amount anyone can check with one query against `fact_claim`.

## Before criterion 2 can be tested

The mart has to be in prod first. Deploying merged models to prod is not yet a Grain task for models: M3 and M4 have deploy tasks for metric views and dashboards, but M2 has none for models. Until it is, the first mart reaches `dental_claims` by merging its pull request and deploying the reference repo's bundle, `databricks bundle deploy` from that repo. That is a manual step for the M2 end-to-end test, recorded in the M2 milestone file.
