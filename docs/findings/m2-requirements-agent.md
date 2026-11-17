# M2: the requirements agent on the dev workspace (issue #26)

Run by the owner on 16 November 2026 with `npm run e2e:requirements` against the deployed app,
after #114, #115 and the reference repo's `.grain/agents/requirements.md`
(briang1133/dental-synthetic-data-generator#14) were merged. Issue GR-11.

## Result: all eight checks passed

| Check | Detail |
|---|---|
| The agent drafts the PRD | 7 requirements, 5 questions, as a job under the app's service principal |
| The draft is the agent's, with testable requirements | Saved by `agent:requirements`; every requirement has an acceptance line |
| It uses the tables' real columns | Named `payer_organization_id`; no invented column names or placeholders |
| It asks questions | Five, among them "final_adjudication_date or payer_submission_date for the month?" and "exclude claims with paid_amount = 0?" |
| A redraft records the answer and settles the question | "Questions settled" holds the question and the owner's answer; the question is settled |
| Requirement IDs are kept | R1 to R7 before and after |
| The audit log has the questions and the answer | Two `agent.asked` events; the answer by the owner |
| No errors in the page | None |

## Found in the screenshots

- **The redraft asked the open questions again.** After one answer, the panel showed 8 open questions:
  the 4 still unanswered and the same 4 asked again, despite the prompt telling the model not to
  repeat open questions. Fixed in code: a new question that matches an open one (ignoring case and
  punctuation) is dropped, and no run asks more than keeps five questions open.
- **The model guessed column values.** R7 says `claim_status` must be `'Paid'` or `'Closed'`; the
  real values are lowercase (`paid`, `partially_paid`, `denied`, and statuses that are not
  adjudicated). One question also assumes `organization_type = 'Payer'` where the data says `payer`.
  The agent gives the model column names and types but no values. The requester's review is the
  only check today. Proposed follow-up: give the model the distinct values of low-cardinality text
  columns, read on the SQL warehouse as data (decision 49).
- The draft chose averages for days to adjudication. The request did not say, and the model did not
  ask; the sample PRD settles on median and 90th percentile. A requester has to catch this, or answer
  a question about it if one is asked.
