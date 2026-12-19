# M3: metric views end to end

## Result: all three acceptance criteria are met

The owner ran `npm run e2e:m3` against the deployed app on 19 December 2026. The issue was GR-25, and the change was "denial rate counts rejected claims in its denominator" in the analytics repo's `claims_trend_metrics`. They then merged synthetic-claims-analytics#12 and ran `npm run e2e:m3 -- --after-merge GR-25`.

### Criteria 1 and 2: from a signed-off PRD to a pull request, with the change in Verify

| Step | Result |
|---|---|
| Design agent | Drafted a metric view layout that changes only `denial_rate` (R1) and tags the other 26 measures R2, compared by `payer_name` and `service_month`. Approved as drafted. |
| Build agent (run 50, 19 s) | Committed `metric_views/claims_trend_metrics.yml`, exactly the TRD's layout, as the only commit on `grain/gr-25`, and created the view in `workspace.grain_dev_gr_25`. |
| Test agent (run 51, 53 s) | 27 of 27 measures matched plain SQL over the source in all 1,888 payer-and-month groups. |
| Data diff agent (run 52, 47 s) | Compared with main's view built in `workspace.grain_dev_gr_25_base`: `denial_rate` changed in 264 of 1,888 groups (total 0.08009 → 0.07962), and every other measure changed in none. |
| Verify | Showed `denial_rate` by payer and month, for example Aetna Dental, 2023-11-01: 0.0628 → 0.0625 (−0.0003019). |
| Accept and open PR | synthetic-claims-analytics#12 held the YAML and `specs/GR-25/evidence.md`, whose metric view section compares every measure with main. |

The report recorded two failures, but both came from a copy of the check older than #179. That copy compared Verify's dates with raw timestamps, and counted main's own commit of the YAML as a manual edit. Replaying the current check against the run's data passes both: only the build agent committed on the branch, and the first changed row in Verify is the expected one.

### Criterion 3: after merge, prod matches Git

| Check | Result |
|---|---|
| The pull request is merged | `86cb262` |
| Main holds the issue's YAML | Yes |
| The deploy workflow ran on the merge | **Deploy to prod** succeeded; its **Register metric views** step replaced the view as the deploy principal |
| The view exists in prod | `workspace.dental_claims.claims_trend_metrics`, 266 lines of YAML |
| The prod view matches the YAML in Git | The same definition: Databricks stores it reformatted, and it parses to the same layout |

## What the first runs found

GR-22, GR-23 and GR-24 failed before GR-25 passed. Their failures led to these fixes:

- **Design approval ignored measures (#178).** Coverage counted `[R]` tags and model layout tests, but not the requirements on metric view measures. The design agent wrote "(R1)" rather than "[R1]", so approval refused a TRD whose measures covered every requirement. #178 also fixed prose the model had double-escaped.
- **Measure changes were rounded away (#179).** Verify and the evidence pack used model-column formatting, two decimals with a change threshold of 0.005, so all 264 changed groups read "0.06 → 0.06, none". Measures now show four significant figures, and months show as dates.
- **Setup: hand the view over with MANAGE, not ownership (#176).** A non-admin cannot transfer a view to a service principal. The view's owner grants it MANAGE instead, and the first deploy that replaces the view becomes its owner.

Each workspace step was fast: the build took about 20 s, the 27 measure tests about 50 s, and the two-view comparison about 50 s.
