# PRD for GR-?: Payer denials by reason mart

## Business case

The revenue cycle team cannot see which payers deny the most claims, for which reasons, or how much billing those denials hold back. Today an analyst counts denials by hand from `fact_claim` each month, and the counts are never broken down by reason, so the team cannot tell a documentation problem from an eligibility problem. This is a new mart of its own: the payer adjudication timeliness mart stays as it is.

## Users and decisions

- Decision-maker: the revenue cycle lead decides which denial reasons to work on first with which payers.
- Analyst: compares payers' denials month by month and follows the trend by reason.
- Engineer: the data team owns the mart after it ships.

## Metric definition

A claim is denied when `fact_claim.claim_status` is `denied`. Its reason is `fact_claim.denial_reason_category`, exactly as recorded; every denied claim has one. A claim belongs to the month of its `final_adjudication_date`. A reason's share of a payer's month is the denied claims for that reason divided by all of the payer's adjudicated claims that month, where adjudicated means paid, partially paid or denied: having a `final_adjudication_date`.

## Requirements

### R1. One row per payer organization, adjudication month and denial reason

Accepted when: no two rows share a payer organization, month and denial reason category, and the number of rows equals the number of distinct payer, month and reason combinations among denied claims in `fact_claim`.

### R2. Denied claims and their share of the payer's month

Accepted when: the denied claim count summed over all rows equals the number of `fact_claim` rows with status `denied`, and every row's share equals its denied count divided by the payer's adjudicated claims that month, between 0 and 1.

### R3. Billed amount held back by denials

Accepted when: the denied billed amount summed over all rows equals the sum of `fact_claim.billed_amount` for denied claims, to the cent.

### R4. Every denial reason as recorded

Accepted when: the reason categories in the mart are exactly the distinct `denial_reason_category` values of denied claims in `fact_claim`, with none grouped, renamed or left out.

### R5. Each row names its payer

Accepted when: every row carries the payer's `organization_name` from `dim_organization`, and no row has a missing name.

## Out of scope

- Changes to the payer adjudication timeliness mart.
- Claims that are paid, partially paid, pending, rejected or held at the clearinghouse, except as the adjudicated total behind each share.
- Denial reason codes and remark codes below the category.
- Breakdowns by practice, procedure or patient.
- A dashboard or metric view over the mart; those come later.

## Questions settled

- Which month does a denial belong to? The month of its final adjudication, as in the payer adjudication timeliness mart.
- Is a partially paid claim a denial? No: only status `denied` counts.
- Why one row per reason rather than a column per reason? The categories come from the data and can grow; a row per reason keeps every category without changing the mart.
