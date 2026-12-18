// The agents the worker can run, by name. An agent also needs `.grain/agents/<name>.md` in the
// analytics repo; the definition says what it is for, this code is what it does.
import { buildAgent } from "./build.ts";
import { cleanupAgent } from "./cleanup.ts";
import { dataDiffAgent } from "./data-diff.ts";
import { designAgent } from "./design.ts";
import { reviewerAgent } from "./reviewer.ts";
import { fixAgent } from "./fix.ts";
import { guardrailsAgent } from "./guardrails.ts";
import { requirementsAgent } from "./requirements.ts";
import { smokeAgent } from "./smoke.ts";
import { standardsAgent } from "./standards.ts";
import { testAgent } from "./test.ts";
import type { AgentCode } from "./types.ts";

export const AGENTS: ReadonlyMap<string, AgentCode> = new Map([
  ["smoke", smokeAgent],
  ["requirements", requirementsAgent],
  ["design", designAgent],
  ["build", buildAgent],
  ["test", testAgent],
  ["data-diff", dataDiffAgent],
  ["guardrails", guardrailsAgent],
  ["standards", standardsAgent],
  ["fix", fixAgent],
  ["reviewer", reviewerAgent],
  ["cleanup", cleanupAgent],
]);
export type { AgentCode, AgentContext, AgentResult } from "./types.ts";
