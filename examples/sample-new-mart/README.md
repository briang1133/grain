# The new-mart sample issue

The first sample (`examples/sample-issue/`) is on the analytics repo's `main` branch, so a run from its PRD changes that mart rather than adding one. M2 acceptance criterion 1 asks for a pull request for a **new** mart, so `npm run e2e:evidence` starts from this PRD instead.

| | |
|---|---|
| Title | Payer denials by reason mart |
| Kind | Model |
| Reads | `workspace.dental_claims.fact_claim`, `workspace.dental_claims.dim_organization` |
| Builds | A new mart, one row per payer organization, adjudication month and denial reason category: denied claims, their share of the payer's month, and the billed amount denied. The design agent names the model. |
| PRD | [`prd.md`](prd.md), five requirements, R1 to R5 |

Its grain is not the payer adjudication timeliness mart's (payer and month), and the PRD says it is a new mart, so the design agent should not extend that one. The first version of this PRD had the same grain and a column per reason; the design agent extended the existing mart, and its five reason columns could not hold all thirteen categories (`docs/findings/m2-evidence.md`).

## The data, as of 2 December 2026

Checked on the dev workspace with read-only queries:

- 6,464 denied claims from 55 payers. Every one has a `final_adjudication_date` and a `denial_reason_category`.
- 13 reason categories: documentation (2,753), frequency, coordination, benefit_maximum, coverage, clinical, bundling, eligibility, authorization, coding, timely_filing, provider and duplicate.
- 2,956 distinct payer, month and reason combinations: the row count R1 expects.
- 2,950,755.14 billed on denied claims, R3's total.
- 80,943 adjudicated claims, the denominators behind R2's shares.

The generator adds data daily, so tests compare the mart with `fact_claim` when they run, not with these figures.
