import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0013: Migration = {
  id: 13,
  name: "finding",
  sql: `
-- What a Verify gate found that should change (issue #32). Every gate leaves its findings here, and
-- the fix agent applies them one at a time. The standards agent is the first gate to write them. One
-- row per finding per run; a run's rows are written together with its audit event, so a run that
-- found nothing still says so. Verify reads the newest successful run's rows.
create table grain.finding (
  id            bigint generated always as identity primary key,
  agent_run_id  bigint      not null references grain.agent_run (id),
  issue_id      bigint      not null references grain.issue (id),
  gate          text        not null check (gate in ('tests', 'data_diff', 'cost', 'standards', 'sensitive_data', 'coverage')),
  asset_kind    text        not null check (asset_kind in ('model', 'metric_view', 'dashboard')),
  asset_name    text        not null check (length(asset_name) between 1 and 255),
  -- The file in the analytics repo, on the issue's branch, and the line the finding is about.
  path          text        not null check (length(path) between 1 and 500),
  line          integer     check (line is null or line >= 1),
  -- What the finding cites, such as a standards rule as <skill>/<rule-id>.
  rule          text        not null check (length(rule) between 1 and 200),
  quote         text        not null default '' check (length(quote) <= 500),
  message       text        not null check (length(message) between 1 and 1000),
  fix           text        not null default '' check (length(fix) <= 1000),
  created_at    timestamptz not null default now()
);

create index finding_issue on grain.finding (issue_id, agent_run_id);
create index finding_run on grain.finding (agent_run_id);
`,
};
