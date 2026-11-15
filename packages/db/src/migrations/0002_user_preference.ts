import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0002: Migration = {
  id: 2,
  name: "user_preference",
  sql: `
-- Per-user settings. The app is stateless across restarts, so they live here (issue #8).
-- user_email is the workspace identity Databricks Apps forwards, never a value the browser sends.
create table grain.user_preference (
  user_email text        primary key check (length(user_email) between 3 and 320),
  theme      text        not null default 'system' check (theme in ('light', 'dark', 'system')),
  updated_at timestamptz not null default now()
);
`,
};
