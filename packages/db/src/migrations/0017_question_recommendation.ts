import type { Migration } from "../runner.ts";

// Never edit this migration after it is applied anywhere: add a new one instead.
export const migration0017: Migration = {
  id: 17,
  name: "question_recommendation",
  sql: `
-- A decision an agent could not make alone (M5 task 6, decision 90): the agent asks a question and
-- says what it recommends. A question without one is a clarifying question, as before.
alter table grain.agent_question
  add column recommendation text check (recommendation is null or length(recommendation) between 1 and 2000);
`,
};
