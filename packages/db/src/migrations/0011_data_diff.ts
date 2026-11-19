import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0011: Migration = {
  id: 11,
  name: "data_diff",
  sql: `
-- Each model the data diff agent compared, with the whole result (issue #31, decision 56). One row
-- per model per run; a run's rows are written together with its audit event. Verify and the
-- evidence pack read the newest run's rows.
create table grain.data_diff (
  id            bigint generated always as identity primary key,
  agent_run_id  bigint      not null references grain.agent_run (id),
  issue_id      bigint      not null references grain.issue (id),
  -- Main's version, built at the same time, and the issue's, as catalog.schema.
  base_target   text        not null check (length(base_target) between 3 and 300),
  target        text        not null check (length(target) between 3 and 300),
  asset_kind    text        not null check (asset_kind in ('model', 'metric_view', 'dashboard')),
  asset_name    text        not null check (length(asset_name) between 1 and 255),
  status        text        not null check (status in ('compared', 'new', 'duplicate_keys', 'failed')),
  -- The engine's DiffResult: counts, columns, totals by period and example keys.
  result        jsonb       not null,
  created_at    timestamptz not null default now()
);

create index data_diff_issue on grain.data_diff (issue_id, agent_run_id);
`,
};
