import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0006: Migration = {
  id: 6,
  name: "document_commit",
  sql: `
-- Committing drafts to the analytics repo (issue #18). A draft remembers the Git blob it was
-- based on, so a file changed in Git since is never overwritten, and which of its versions was
-- last committed, so the screen can say whether there are uncommitted changes.
alter table grain.document_draft rename column base_commit to base_blob_sha;
alter table grain.document_draft add column committed_version integer;
alter table grain.document_draft add column committed_commit_sha text;
alter table grain.document_draft add column committed_by text;
alter table grain.document_draft add column committed_at timestamptz;
`,
};
