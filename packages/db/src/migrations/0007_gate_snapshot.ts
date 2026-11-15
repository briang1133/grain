import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0007: Migration = {
  id: 7,
  name: "gate_snapshot",
  sql: `
-- What a person approved (issues #20 and #21). For a PRD sign-off this is the requirements as
-- signed off, so a later change to one of them can be found and its coverage marked stale.
alter table grain.gate add column snapshot jsonb;
`,
};
