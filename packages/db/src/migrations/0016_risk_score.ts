import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0016: Migration = {
  id: 16,
  name: "risk_score",
  sql: `
-- Each time Grain scores an issue's risk (M5, decisions 84 and 85). Append-only: the issue's tier is
-- its newest row, copied to grain.issue.risk_tier, and every score is kept with the gates the policy
-- asked for at that tier, the reasons in plain language, the facts it used and the policy version.
create table grain.risk_score (
  id          bigint generated always as identity primary key,
  issue_id    bigint      not null references grain.issue (id),
  tier        text        not null check (tier in ('low', 'medium', 'high')),
  gates       text[]      not null,
  reasons     jsonb       not null,
  facts       jsonb       not null,
  -- The policy file as read: its path, its blob sha (null when missing) and whether it was valid.
  policy      jsonb       not null,
  trigger     text        not null check (trigger in ('trd_committed', 'built', 'asked')),
  actor_type  text        not null check (actor_type in ('user', 'agent', 'system')),
  scored_by   text        not null,
  created_at  timestamptz not null default now()
);
create index risk_score_issue on grain.risk_score (issue_id, id desc);
`,
};
