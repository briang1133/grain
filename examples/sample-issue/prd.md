# PRD for GR-?: Payer adjudication timeliness mart

## Business case

Operations and Finance cannot see how quickly each payer adjudicates claims or how much it pays each month. Today an analyst rebuilds the numbers by hand from `fact_claim` for each review, and two reviews have reported different figures for the same payer and month.

## Users and decisions

- Decision-maker: the revenue cycle lead decides which payers to escalate for slow adjudication.
- Analyst: compares payers month by month and tracks the trend.
- Engineer: the data team owns the mart after it ships.

## Metric definition

Days to adjudication: calendar days from the date the clearinghouse first sent a claim to the payer to the date of the payer's 835 remittance, as `fact_claim.days_to_adjudication`. Reported per payer and month as the median and the 90th percentile, never as an average. A claim belongs to the month of its `final_adjudication_date`.

## Requirements

### R1. One row per payer organization and adjudication month

Accepted when: no two rows share a payer organization and month, and the number of rows equals the number of distinct payer and month pairs among adjudicated claims in `fact_claim`.

### R2. Only adjudicated claims are counted: paid, partially paid and denied

Accepted when: the total adjudicated claim count across all rows equals the count of `fact_claim` rows with a `final_adjudication_date`, and pending, rejected and held claims never appear.

### R3. Median and 90th percentile days to adjudication for each payer and month

Accepted when: neither is ever negative or null, and the 90th percentile is never below the median.

### R4. Paid claim count and paid amount for each payer and month

Accepted when: the paid amount summed over all rows equals the sum of `fact_claim.paid_amount` for adjudicated claims, and a paid claim is one with status `paid`.

### R5. Each row names its payer

Accepted when: every row carries the payer's `organization_name` from `dim_organization`, and no row has a missing name.

## Out of scope

- Claims that are pending, rejected or held at the clearinghouse.
- Breakdowns by practice, procedure or patient.
- A dashboard or metric view over the mart; those come later.

## Questions settled

- Average or median days? Median and 90th percentile: a few very slow claims distort the average.
- Which month does a claim belong to? The month of its final adjudication, not of service or submission.
- Are partially paid claims "paid"? Not in this mart: the paid claim count counts status `paid` only. The paid amount includes every adjudicated claim's payment.
