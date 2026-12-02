# PRD for GR-?: Payer denials mart

## Business case

The revenue cycle team cannot see which payers deny the most claims, for what reasons, or how much billing those denials hold back. Today an analyst counts denials by hand from `fact_claim` each month, and the counts are never broken down by reason, so the team cannot tell a coding problem from an eligibility problem.

## Users and decisions

- Decision-maker: the revenue cycle lead decides which denial reasons to work on first with which payers.
- Analyst: compares payers' denial rates month by month and follows the trend by reason.
- Engineer: the data team owns the mart after it ships.

## Metric definition

Denial rate: denied claims divided by adjudicated claims, for one payer and month. A claim is denied when `fact_claim.claim_status` is `denied`; it is adjudicated when it is paid, partially paid or denied, which is when it has a `final_adjudication_date`. A claim belongs to the month of its `final_adjudication_date`. The reason is `fact_claim.denial_reason_category`, one of coding, eligibility, provider, payer_routing and documentation.

## Requirements

### R1. One row per payer organization and adjudication month

Accepted when: no two rows share a payer organization and month, and the number of rows equals the number of distinct payer and month pairs among adjudicated claims in `fact_claim`.

### R2. Denied claims and the denial rate for each payer and month

Accepted when: the denied claim count summed over all rows equals the number of adjudicated `fact_claim` rows with status `denied`, and every denial rate is the row's denied count divided by its adjudicated count, between 0 and 1.

### R3. Billed amount held back by denials

Accepted when: the denied billed amount summed over all rows equals the sum of `fact_claim.billed_amount` for denied claims, to the cent.

### R4. Denied claims by reason

Accepted when: each row has a denied claim count for each of the five reason categories, and in every row those five counts add up to the row's denied claim count.

### R5. Each row names its payer

Accepted when: every row carries the payer's `organization_name` from `dim_organization`, and no row has a missing name.

## Out of scope

- Claims that are pending, rejected or held at the clearinghouse.
- Denial reason codes and remark codes below the category.
- Breakdowns by practice, procedure or patient.
- A dashboard or metric view over the mart; those come later.

## Questions settled

- Which month does a denial belong to? The month of its final adjudication, as in the payer adjudication timeliness mart.
- Is a partially paid claim a denial? No: only status `denied` counts.
- Should the rate use claims submitted or claims adjudicated? Adjudicated: a claim still pending has not been decided.
