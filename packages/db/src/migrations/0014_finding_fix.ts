import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0014: Migration = {
  id: 14,
  name: "finding_fix",
  sql: `
-- What the fix agent did with each finding (issue #32): applied it in one commit on the issue's
-- branch, or skipped it with the reason. A finding is handled once; a later check of the gate records
-- new findings. Each row is written together with its audit event. An applied fix changes the code,
-- so the tests must run again before the gates after them trust it.
create table grain.finding_fix (
  id            bigint generated always as identity primary key,
  finding_id    bigint      not null unique references grain.finding (id),
  agent_run_id  bigint      not null references grain.agent_run (id),
  issue_id      bigint      not null references grain.issue (id),
  outcome       text        not null check (outcome in ('applied', 'skipped')),
  commit_sha    text        check ((outcome = 'applied') = (commit_sha is not null)),
  detail        text        not null check (length(detail) between 1 and 1000),
  created_at    timestamptz not null default now()
);

create index finding_fix_issue on grain.finding_fix (issue_id, outcome, agent_run_id);
`,
};
