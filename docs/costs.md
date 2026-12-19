# What Grain costs to run

Measured on the dev workspace (Databricks Free Edition, AWS) from `system.billing.usage`, for the
30 days to 18 December 2026, priced with `system.billing.list_prices` (USD list price). Free Edition
does not charge; these are the list-price equivalents of the same use on a paid workspace. Grain was
deployed and used on about ten of those days, mostly 5 to 18 December, while M2 was built and tested.

## By product

| Product | What in Grain uses it | DBUs, 30 days | List price per DBU | List cost |
|---|---|---|---|---|
| Lakebase | The app database (one project, `grain`) | 56.0 | $0.40 | $22.40 |
| Apps | The Grain app | 38.9 | $0.75 | $29.18 |
| SQL | Model tests, data diff, Verify's SQL box, Setup checks (serverless warehouse) | 12.0 | $0.70 | $8.39 |
| Lakeflow pipelines | Per-issue dev builds, the `main` baseline, the prod `grain_models` pipeline | 6.7 | $0.35 | $2.35 |
| Jobs | `grain-agent-run` (every agent), and the sample repo's daily generator | 4.4 | $0.35 | $1.52 |
| Model serving | Agents' calls to `databricks-gpt-oss-120b` | 0.5 | $0.07 | $0.04 |
| **Grain's share** | | **118.5** | | **≈ $64** |
| Predictive optimization | Table maintenance across the workspace, mostly the sample repo's data; not Grain | 34.2 | $0.35 | $11.96 |

## Per day

- **Lakebase** is the steady cost: 5.3 to 5.5 DBUs on a day it runs, about **$2.20 a day** (≈ $65 a
  month) at list price. Lakebase scales its compute to zero when idle; the days it ran all day are
  the days Grain was used.
- **The app** used 1.0 to 6.6 DBUs a day (**$0.75 to $5**), by how long it was up. Free Edition
  stops an app after 24 hours (`docs/findings/m0-workspace-limits.md`); stop it yourself when no one
  is using Grain to pay nothing for it.
- **Agent work is small.** One agent run is a serverless job of seconds to minutes; a dev build is
  one serverless pipeline update (about 40 s for the sample mart). On the busiest day (16 December,
  repeated end-to-end runs) pipelines, jobs, SQL and model serving together cost about **$3**.
- **The model** cost four cents for the month.

## Keeping it low

- Stop the app when it is not in use; nothing is lost, because all state is in Lakebase and Git.
- Close issues: the cleanup agent removes their dev pipelines and schemas (decision 64).
- The SQL warehouse is the one in `.grain/grain.yml`; a serverless warehouse stops on its own when idle.

To measure your own workspace, run the same query in the SQL editor:

```sql
SELECT u.billing_origin_product,
       ROUND(SUM(u.usage_quantity), 2) AS dbus,
       ROUND(SUM(u.usage_quantity * p.pricing.default), 2) AS list_cost_usd
FROM system.billing.usage u
LEFT JOIN system.billing.list_prices p
  ON u.sku_name = p.sku_name AND u.cloud = p.cloud AND p.currency_code = 'USD'
 AND u.usage_start_time >= p.price_start_time
 AND (p.price_end_time IS NULL OR u.usage_start_time < p.price_end_time)
WHERE u.usage_date >= current_date() - INTERVAL 30 DAYS AND u.usage_unit = 'DBU'
GROUP BY ALL ORDER BY dbus DESC;
```
