import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0008: Migration = {
  id: 8,
  name: "agent_run",
  sql: `
-- One row per agent run (issue #24). Stage runs execute as jobs and report here, so their
-- progress survives an app redeploy and the board can show it. Every step is also an audit event.
create table grain.agent_run (
  id            bigint generated always as identity primary key,
  issue_id      bigint      not null references grain.issue (id),
  agent         text        not null check (agent ~ '^[a-z0-9][a-z0-9-]{0,62}$'),
  status        text        not null default 'requested'
                            check (status in ('requested', 'queued', 'running', 'succeeded', 'failed', 'cancelled')),
  -- The job run that executes it, once started.
  job_run_id    bigint,
  requested_by  text        not null,
  requested_at  timestamptz not null default now(),
  started_at    timestamptz,
  finished_at   timestamptz,
  -- The latest progress line, shown on the board while the run is active.
  summary       text        not null default '' check (length(summary) <= 500),
  error         text        check (length(error) <= 4000),
  -- The worker's last sign of life; a run that stops reporting can be told apart from a slow one.
  heartbeat_at  timestamptz
);

create index agent_run_issue on grain.agent_run (issue_id, id desc);
create index agent_run_active on grain.agent_run (status) where status in ('requested', 'queued', 'running');

alter table grain.event
  add constraint event_agent_run_fk foreign key (agent_run_id) references grain.agent_run (id);
`,
};
