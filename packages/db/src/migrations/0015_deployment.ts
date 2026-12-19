import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0015: Migration = {
  id: 15,
  name: "deployment",
  sql: `
-- The prod deployment of an issue's merged pull request (decision 69). The analytics repo's deploy
-- workflow deploys as the deploy principal; Grain only reads the result from GitHub and records it,
-- one row per merge commit. Each change of status is also an audit event.
create table grain.deployment (
  id            bigint generated always as identity primary key,
  issue_id      bigint      not null references grain.issue (id),
  pull_request  integer     not null check (pull_request > 0),
  merge_commit  text        not null check (merge_commit ~ '^[0-9a-f]{40}$'),
  merged_by     text        not null,
  merged_at     timestamptz not null,
  status        text        not null check (status in ('waiting', 'running', 'succeeded', 'failed')),
  conclusion    text,
  url           text        check (url is null or url ~ '^https://'),
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (issue_id, merge_commit)
);
`,
};
