# M5: Risk policy and human gates

Goal: the risk tier is computed from the change, and the gates a person must pass follow from the tier. Until this milestone, every issue is treated as high risk.

## Tasks

- [x] Policy schema for `.grain/policy.yml` and a validator. See `examples/analytics-repo/.grain/policy.yml`.
  - Done: `packages/core/src/config/policy.ts`, documented in `docs/config.md`, shown on Setup (decision 84). A missing or invalid policy treats every issue as high risk.
- [ ] Risk scorer: inputs are the layer of each changed asset, downstream model and dashboard counts, governed metrics affected, sensitive columns added or exposed. Lineage comes from Unity Catalog, with a fallback that parses the repo.
  - In progress: the scorer and the repo's lineage are in `packages/core/src/risk/` (decision 85). Unity Catalog lineage is still to come (open question 28).
- [x] Recompute the tier when the TRD changes and again after build; show the reasons on the issue in plain language.
  - Done: Grain scores when the TRD is committed, at the end of each build, and when a person presses **Score again** on the issue's Risk panel; every score is kept in `grain.risk_score` and written to the audit log as `risk.scored` (decision 86).
- [x] Gate engine: required gates by tier (design approval, evidence acceptance, pull request approval). Low-risk issues proceed without stopping.
  - Done: every gate check uses the gates stored with the issue's latest score (decision 87). With `auto_advance: true` in the policy, Grain takes every step a person is not needed for and stops at each gate the tier requires (decision 88; `app/server/advance.ts`).
- [x] Preselected approvers: each gate can be limited to named approvers (set in `.grain/policy.yml`, and optionally per issue), and only they can give it. In M1 any signed-in person may give any gate (decision 38).
  - Changed: approvers are groups, never named people (decision 82). `approvers:` in the policy maps each gate to groups (decision 84); a per-issue choice also names groups.
  - Done without the per-issue choice (decision 89): the policy, changed through a pull request, is the one place approvers are set. Membership is read from SCIM and Grain refuses the gate when it cannot read it; open question 29 is what the dev workspace must confirm.
- [x] "Decision the agent could not make alone": agents can raise a question with a recommendation; the issue stops until a person answers.
  - Done for the design agent (decision 90): its decisions carry a recommendation, block design approval until answered, and its next run applies the answers.
- [x] Sensitive data scan as a Verify gate.
  - Done as the `sensitive-data` agent (decision 91): column names and the dev schema's first rows, findings for the fix agent, and the evidence waits for a clean scan of the latest build.
- [x] "Who will see different numbers" panel in Verify, from lineage.
  - Done from the repo lineage the risk score keeps, with the latest data diff (decision 92). Readers outside the repo wait on Unity Catalog lineage (open question 28).
- [x] Policy changes go through a pull request like any other file; the board shows which policy version scored each issue.
  - Done (decision 93): Grain reads the policy from the default branch only, so a change counts once merged; each board card shows the policy blob its latest score used.

## Acceptance criteria

1. Three sample changes score as low, medium and high for the reasons the policy states, and each stops at exactly the gates its tier requires.
2. A low-risk change goes from signed-off PRD to merged pull request with no human action after sign-off, other than what branch protection requires.
3. Changing a threshold in `policy.yml` changes the tier of a matching issue on the next recompute.
4. Every gate decision appears in the audit log with who, when and what was shown to them.

## End-to-end check

`e2e/src/m5.ts` proves the criteria against the dev workspace in three parts, because people merge and the agents never do. It needs the analytics repo's `.grain/policy.yml` to set `auto_advance: true` and to limit `approve_design` to `analytics-reviewers`, and `.grain/agents/sensitive-data.md` on main (synthetic-claims-analytics#19).

1. `npm run e2e:m5`: a confidential model scores high and stops at design approval, and the gates view shows whether Grain read your groups (open question 29). A payer scorecard scores low and goes from the PRD sign-off to an open pull request with no person acting. Merge that pull request (criterion 2).
2. `npm run e2e:m5 -- --medium`: a change to `mart_payer_adjudication_monthly`, which the scorecard now reads, scores medium, and Grain approves its design itself.
3. Raise the medium tier's `downstream_models_at_least` from 1 to 2 by pull request and merge it, then `npm run e2e:m5 -- --rescore GR-n`: the medium issue's next score is low, with the new policy version (criterion 3).

Each part checks that every gate decision is in the audit log with who, when and what was approved (criterion 4).

### Results (2026-12-21 and 2026-12-22, dev workspace)

All four criteria are met.

- Criterion 1: the confidential sample (GR-28, then GR-34) scored high and stopped at design approval. The scorecard (GR-29, GR-35) scored low and needed no gate. The change to `mart_payer_adjudication_monthly` (GR-31) scored medium because the scorecard reads it, and needed only `approve_pull_request`.
- Criterion 2: GR-29 went from the PRD sign-off to synthetic-claims-analytics#20 in eight minutes, with only Grain and its agents acting. A person merged it, as branch protection requires. GR-35 did the same and opened #23.
- Criterion 3: after synthetic-claims-analytics#21 raised the medium threshold to 2, GR-31's next score was low, with policy `fe0892d` in place of `8317cb1`.
- Criterion 4: every gate decision on every sample is in the audit log, with who, when, and the document path and commit.

Still open: Grain refused design approval to a member of `analytics-reviewers` on both runs, so approver groups (task 5) do not yet work on the workspace. See open question 29. Grain now also reads the group's members when the person's record does not list the group, and the app log says what each lookup saw.
