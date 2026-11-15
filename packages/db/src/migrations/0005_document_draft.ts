import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0005: Migration = {
  id: 5,
  name: "document_draft",
  sql: `
-- Unsaved spec documents (issues #16 and #18). Git holds committed documents; a draft holds the
-- Markdown a person is working on, so a restart or redeploy loses nothing.
create table grain.document_draft (
  issue_id    bigint      not null references grain.issue (id),
  doc_type    text        not null check (doc_type in ('prd', 'trd')),
  content     text        not null check (octet_length(content) <= 200000),
  -- The commit the draft was started from; null until documents are committed (issue #18).
  base_commit text,
  updated_by  text        not null,
  updated_at  timestamptz not null default now(),
  version     integer     not null default 1,
  primary key (issue_id, doc_type)
);
`,
};
