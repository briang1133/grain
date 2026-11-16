-- The query for mart_payer_adjudication_monthly: what the build agent should write between the
-- grain:query markers of the scaffolded pipeline file (layout.yml). Used by the Lakeflow engine's
-- check on the dev workspace (engines/lakeflow/README.md).
WITH adjudicated AS (
  SELECT
    payer_organization_id,
    CAST(date_trunc('MONTH', final_adjudication_date) AS DATE) AS adjudication_month,
    days_to_adjudication,
    claim_status,
    paid_amount
  FROM workspace.dental_claims.fact_claim
  WHERE final_adjudication_date IS NOT NULL
)
SELECT
  a.payer_organization_id,
  o.organization_name AS payer_name,
  a.adjudication_month,
  COUNT(*) AS adjudicated_claim_count,
  CAST(percentile(a.days_to_adjudication, 0.5) AS DOUBLE) AS median_days_to_adjudication,
  CAST(percentile(a.days_to_adjudication, 0.9) AS DOUBLE) AS p90_days_to_adjudication,
  COUNT_IF(a.claim_status = 'paid') AS paid_claim_count,
  CAST(SUM(a.paid_amount) AS DECIMAL(18,2)) AS paid_amount
FROM adjudicated AS a
LEFT JOIN workspace.dental_claims.dim_organization AS o
  ON o.organization_id = a.payer_organization_id
GROUP BY a.payer_organization_id, o.organization_name, a.adjudication_month
