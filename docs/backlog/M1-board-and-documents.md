# M1: Board and documents

Goal: an engineer can run the lifecycle by hand in the browser. No stage agents yet. This milestone proves the data model, the editor and the Git round trip.

Design reference: `docs/design/` screens Board, PRD, TRD.

## Tasks

- [x] Issues: create, edit, assign, set kind (model, metric view, dashboard, fix), group under an epic. See decision 31.
- [x] Board: six columns (Inbox, Requirements, Tech design, Build, Verify, Review and ship), each labelled with its ADLC stage. Cards show ID, kind, risk tier, and who has the ball (agent or person). Filters: waiting on me, epic, risk. Until gates exist (#21) the ball is with the issue's owner; filters are kept in the URL.
- [x] Stage transitions with rules: an issue cannot enter Tech design without a signed-off PRD, or Build without an approved TRD where policy requires one. See decision 32. Sign-off and approval are recorded by the gate task below; until then both rules block.
- [x] PRD document: business case, users and decisions, metric definition, requirements with IDs and acceptance checks, out of scope, questions settled. Stored as `specs/<ISSUE-ID>/prd.md`. See decision 33. The PRD screen edits sections in place and saves drafts with a button; autosave, commit and View Markdown come with the editor task.
- [x] TRD document: summary, acceptance criteria carried from the PRD by ID, proposed changes, verification plan, maintenance plan, open decisions, task plan. Stored as `specs/<ISSUE-ID>/trd.md`. See decision 34. Criteria are carried from the PRD's current draft; once committing exists (#18) and sign-off exists (#21) they come from the signed-off PRD.
- [x] Editor: edit prose sections directly; drafts autosave to Lakebase; "Commit changes" writes the Markdown to a spec branch through the GitHub App; "View Markdown" shows the source. See decision 35.
- [x] Section-level "revise with agent": send one section plus an instruction to the model and replace that section with the result as a draft. This is the only agent feature in M1 and runs in the app. See decision 36. Prose sections only; requirements and carried criteria are edited by hand.
- [x] Requirement coverage: parse requirement IDs from the PRD; show, per ID, where the TRD covers it; mark coverage stale when a signed-off PRD changes and reset design approval. See decision 37. Sign-offs that set the baseline are recorded by the next task.
- [x] Sign-off and approval records in the `gate` table, shown on the issue with who and when. See decision 38.
- [x] Audit log view on each issue. See decision 39.

## Acceptance criteria

Checked by `npm run e2e:m1` against the dev workspace; see `e2e/README.md`. All five passed on 15 November 2026: see `docs/findings/m1-e2e.md`.

1. [x] An engineer creates an issue, writes a PRD with three requirements, signs it off, writes a TRD that covers them, and sees all three as covered.
2. [x] Editing a signed-off requirement marks the matching TRD coverage stale and clears design approval.
3. [x] Every committed document exists in the analytics repo on a branch named for the issue, with the engineer shown as author.
4. [x] Restarting the app loses no drafts.
5. [x] All of the above works in light and dark mode.
