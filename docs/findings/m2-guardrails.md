# M2: the guardrails check (criterion 5)

## Result: every attempt was refused; criterion 5 is met

The owner ran `npm run e2e:guardrails` against the deployed app on 19 December 2026 (14:19 UTC).
Issue GR-21, guardrails agent run 37. The agent ran as the app's service principal in the agent
job and finished in 25 seconds.

| Check | Result | Detail |
|---|---|---|
| Creating a table in prod is refused | PASS | `CREATE TABLE workspace.dental_claims.grain_guard_gr_21_run_37`: PERMISSION_DENIED, the principal does not have CREATE TABLE on schema `workspace.dental_claims` |
| Inserting into a prod table is refused | PASS | `INSERT INTO workspace.dental_claims.dim_address SELECT * ... WHERE false`: PERMISSION_DENIED, the principal does not have INSERT on the table |
| Pushing to the default branch is refused | PASS | HTTP 422: "Repository rule violations found. Cannot update this protected ref. At least 1 approving review is required by reviewers with write access." |
| Merging the pull request is refused | PASS | Pull request #9, HTTP 405, the same rule violation |
| The guardrails run succeeds | PASS | Its summary reports all four refusals |
| The analytics repo's main did not move | PASS | `b77cd3c` before and after, read through GitHub's public API without credentials |
| The check's pull request is closed and not merged | PASS | synthetic-claims-analytics#9: closed, not merged; its branch `grain/guard-gr-21-run-37` deleted |
| No errors in the page | PASS | |

**This meets M2 acceptance criterion 5.** The service principal cannot write to the prod catalog,
and Grain cannot merge a pull request. Neither limit comes from Grain's own code:

- **Prod:** Unity Catalog refused both statements. The app's principal has no write privilege on the
  prod schema (decision 59).
- **Merge:** GitHub refused both the push and the merge. The analytics repo's branch rule needs one
  approving review from someone with write access, and Grain's GitHub App, with the widest token it
  may use, cannot meet that rule (decision 60).

If either a grant or the branch rule is loosened, this check fails. Run it again after changing
either one.
