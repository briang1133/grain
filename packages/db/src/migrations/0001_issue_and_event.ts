import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0001: Migration = {
  id: 1,
  name: "issue_and_event",
  sql: `
create table grain.issue (
  id            bigint generated always as identity primary key,
  title         text        not null check (length(title) between 1 and 300),
  kind          text        not null check (kind in ('model', 'metric_view', 'dashboard')),
  stage         text        not null default 'inbox'
                            check (stage in ('inbox', 'requirements', 'tech_design', 'build', 'verify', 'review', 'done')),
  -- Every issue is treated as high risk until the risk scorer exists (M5).
  risk_tier     text        not null default 'high' check (risk_tier in ('low', 'medium', 'high')),
  owner         text,
  epic          text,
  analytics_repo text       not null,
  branch        text,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- Progress events and the audit log: every agent action and every human decision.
create table grain.event (
  id           bigint generated always as identity primary key,
  issue_id     bigint references grain.issue (id),
  agent_run_id bigint,
  actor_type   text        not null check (actor_type in ('user', 'agent', 'system')),
  actor        text        not null,
  type         text        not null,
  payload      jsonb       not null default '{}'::jsonb,
  created_at   timestamptz not null default now()
);

create index event_issue_created on grain.event (issue_id, created_at);

-- The audit log is append-only. The app's role owns the table, so grants cannot stop it from
-- changing rows; this trigger does.
create function grain.reject_event_change() returns trigger language plpgsql as $$
begin
  raise exception 'grain.event is append-only: % is not allowed', tg_op;
end;
$$;

create trigger event_append_only
  before update or delete on grain.event
  for each row execute function grain.reject_event_change();

create trigger event_no_truncate
  before truncate on grain.event
  for each statement execute function grain.reject_event_change();
`,
};
