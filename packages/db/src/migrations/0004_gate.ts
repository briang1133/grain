import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0004: Migration = {
  id: 4,
  name: "gate",
  sql: `
-- Human gate decisions (issues #15 and #21). Append-only: a gate's current state is its newest
-- row, so a sign-off that is later cleared keeps its history.
create table grain.gate (
  id          bigint generated always as identity primary key,
  issue_id    bigint      not null references grain.issue (id),
  gate_type   text        not null
              check (gate_type in ('prd_signoff', 'approve_design', 'accept_evidence', 'approve_pull_request')),
  decision    text        not null check (decision in ('approved', 'cleared')),
  actor_type  text        not null check (actor_type in ('user', 'system')),
  decided_by  text        not null,
  reason      text        not null default '' check (length(reason) <= 2000),
  created_at  timestamptz not null default now()
);

create index gate_issue_type_created on grain.gate (issue_id, gate_type, id desc);

create function grain.reject_gate_change() returns trigger language plpgsql as $$
begin
  raise exception 'grain.gate is append-only: % is not allowed', tg_op;
end;
$$;

create trigger gate_append_only
  before update or delete on grain.gate
  for each row execute function grain.reject_gate_change();

create trigger gate_no_truncate
  before truncate on grain.gate
  for each statement execute function grain.reject_gate_change();
`,
};
