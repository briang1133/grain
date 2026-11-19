import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0012: Migration = {
  id: 12,
  name: "pull_request",
  sql: `
-- The pull request Grain opened for an issue, with its evidence pack as the description (issue #34).
-- One row per pull request; publishing again updates the same row. Each publish is also an audit
-- event that names the runs the evidence came from.
create table grain.pull_request (
  id                bigint generated always as identity primary key,
  issue_id          bigint      not null references grain.issue (id),
  number            integer     not null check (number > 0),
  url               text        not null check (url ~ '^https://'),
  head              text        not null,
  base              text        not null,
  opened_by         text        not null,
  evidence_commit   text        not null,
  published_by      text        not null,
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (issue_id, number)
);
`,
};
