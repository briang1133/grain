# M1 end-to-end test against the dev workspace

Run by the owner on 15 November 2026 with `npm run e2e:m1` (`e2e/src/m1.ts`), against the deployed app on the Databricks Free Edition dev workspace and the reference analytics repo `briang1133/dental-synthetic-data-generator`. All five M1 acceptance criteria passed.

## Results

| Criterion | Result | Evidence |
|---|---|---|
| 1. Issue, PRD with three requirements signed off, TRD covering them, all three covered | Pass, light and dark | GR-4 (light) and GR-5 (dark): R1, R2, R3 covered; design approved; issue moved to Build. Also passed for GR-2 and GR-3 in the run before. |
| 2. Editing a signed-off requirement marks coverage stale and clears design approval | Pass, light and dark | GR-4, GR-5: R2 stale, R1 and R3 still covered, design approval cleared |
| 3. Committed documents in the analytics repo on the issue's branch, engineer as author | Pass | `grain/gr-4` and `grain/gr-5`: `specs/GR-n/prd.md` and `trd.md`, one commit each, author `the engineer's workspace email` |
| 4. Restarting the app loses no drafts | Pass | `--restart-only GR-4 GR-5`: the app was stopped and started with the Databricks CLI; both PRD drafts left only in Lakebase were intact |
| 5. Light and dark mode | Pass | Criteria 1 and 2 passed in both modes with no page errors |

"Revise with agent" also worked from the deployed app, so the app reaches `databricks-gpt-oss-120b` as its own service principal (decision 36).

Criteria 1, 2, 3 and 5 come from the full run at 20:02 UTC (report `m1-2026-11-15T20-02-14`); criterion 4 from the restart-only run at 20:42 UTC on the issues that run left behind.

## What the runs taught us

Each was fixed in the test before the passing run.

- **The saved theme applies after the first paint.** A page first shows the theme the browser last saw, then the saved choice once `/api/me` answers (decision 30). The test now waits for it (#101).
- **The Databricks CLI often signs in under a named profile.** `databricks auth login` saves a profile named after the workspace, not `DEFAULT`. The test now checks the CLI before creating anything and lists the profiles (#102).
- **A deploy and a test restart must not overlap.** Merging to `main` redeploys the app; a merge during the restart test left the app stopped for about five minutes until the deploy started it. Don't merge while the test runs.
- **The app's session does not survive a stop and start, or about an hour.** After either, the saved browser session got HTTP 401 from the app's API. Loading an app page signs back in silently through the workspace; the test now does that, and otherwise says to run `npm run e2e:login` (#103).

## Left behind

Test issues GR-1 to GR-5 are on the board (Grain cannot delete issues yet), and their branches `grain/gr-1` to `grain/gr-5` are in the analytics repo. They can be deleted on GitHub.
