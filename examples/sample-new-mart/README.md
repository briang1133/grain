# The new-mart sample issue

The first sample (`examples/sample-issue/`) is now on the analytics repo's `main` branch, so a run from its PRD changes that mart rather than adding one. M2 acceptance criterion 1 asks for a pull request for a **new** mart, so `npm run e2e:evidence` starts from this PRD instead.

| | |
|---|---|
| Title | Payer denials mart |
| Kind | Model |
| Reads | `workspace.dental_claims.fact_claim`, `workspace.dental_claims.dim_organization` |
| Builds | One row per payer organization and adjudication month: denied claims, the denial rate, the billed amount denied, and denied claims by reason category. The design agent names the model. |
| PRD | [`prd.md`](prd.md), five requirements, R1 to R5 |

## The data it relies on

From the analytics repo's `schema.sql`, which enforces these rules on `fact_claim`:

- `claim_status` is one of `held_at_clearinghouse`, `pending`, `paid`, `partially_paid`, `denied` and `rejected`.
- A claim with status `denied` always has a `denial_reason_category`; any other claim never does.
- `denial_reason_category` is one of `coding`, `eligibility`, `provider`, `payer_routing` and `documentation`.
- `billed_amount` is never null.

The first sample's check on the dev workspace (15 November 2026) counted 6,406 denied claims among 80,378 adjudicated. The generator adds data daily, so tests compare the mart with `fact_claim` when they run, not with fixed figures. The figures here were not re-checked when this PRD was written: the dev workspace was stopped.
