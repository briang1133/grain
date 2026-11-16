import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0009: Migration = {
  id: 9,
  name: "agent_question",
  sql: `
-- Questions an agent asks the people on an issue, and their answers (issue #26). The requirements
-- agent asks while drafting a PRD; a later run reads the answers and records them in the PRD's
-- "Questions settled". Asking and answering are both audit events.
create table grain.agent_question (
  id                 bigint generated always as identity primary key,
  issue_id           bigint      not null references grain.issue (id),
  agent_run_id       bigint      not null references grain.agent_run (id),
  agent              text        not null check (agent ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  question           text        not null check (length(question) between 1 and 1000),
  answer             text        check (length(answer) between 1 and 4000),
  answered_by        text,
  answered_at        timestamptz,
  -- The run that wrote the answer into the document; a settled question is no longer open.
  settled_by_run_id  bigint      references grain.agent_run (id),
  created_at         timestamptz not null default now(),
  check ((answer is null) = (answered_by is null) and (answer is null) = (answered_at is null))
);

create index agent_question_issue on grain.agent_question (issue_id, id);
`,
};
