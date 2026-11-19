import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0010: Migration = {
  id: 10,
  name: "test_result",
  sql: `
-- Each test the test agent ran, with the requirement it names (issue #30). One row per test per
-- run; a run's rows are written together with its audit event. Verify and the evidence pack read
-- the newest run's rows.
create table grain.test_result (
  id              bigint generated always as identity primary key,
  agent_run_id    bigint      not null references grain.agent_run (id),
  issue_id        bigint      not null references grain.issue (id),
  -- Where the test ran, as catalog.schema.
  target          text        not null check (length(target) between 3 and 300),
  asset_kind      text        not null check (asset_kind in ('model', 'metric_view', 'dashboard')),
  asset_name      text        not null check (length(asset_name) between 1 and 255),
  test_name       text        not null check (length(test_name) between 1 and 255),
  -- Empty when the test names no requirement.
  requirement_id  text        not null check (requirement_id = '' or requirement_id ~ '^R[1-9][0-9]{0,3}$'),
  passed          boolean     not null,
  failing_rows    bigint,
  detail          text        not null default '' check (length(detail) <= 4000),
  created_at      timestamptz not null default now()
);

create index test_result_issue on grain.test_result (issue_id, agent_run_id);
create index test_result_run on grain.test_result (agent_run_id);
`,
};
