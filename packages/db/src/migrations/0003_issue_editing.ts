import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0003: Migration = {
  id: 3,
  name: "issue_editing",
  sql: `
-- Epics group issues (issue #13).
create table grain.epic (
  id         bigint generated always as identity primary key,
  title      text        not null check (length(title) between 1 and 200),
  created_by text        not null,
  created_at timestamptz not null default now()
);

create unique index epic_title_unique on grain.epic (lower(title));

-- Issues could not be created before this migration, so the free-text epic column holds nothing.
alter table grain.issue drop column epic;
alter table grain.issue add column epic_id bigint references grain.epic (id);
create index issue_epic on grain.issue (epic_id);

-- A fix corrects an existing asset of any type.
alter table grain.issue drop constraint issue_kind_check;
alter table grain.issue add constraint issue_kind_check
  check (kind in ('model', 'metric_view', 'dashboard', 'fix'));

alter table grain.issue add column description text not null default ''
  check (length(description) <= 20000);
alter table grain.issue add column created_by text not null default 'unknown';
alter table grain.issue alter column created_by drop default;
-- Bumped on every change; an edit names the version it was made against, so two people editing
-- the same issue cannot silently overwrite each other.
alter table grain.issue add column version integer not null default 1;

create index event_type_created on grain.event (type, created_at);
`,
};
