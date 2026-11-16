import type { AgentDefinition, GrainConfig } from "@grain/core";
import type { AgentRun, Issue } from "@grain/db";
import type { Workspace } from "../workspace.ts";

/** What an agent's code gets for one run. */
export interface AgentContext {
  run: AgentRun;
  issue: Issue;
  definition: AgentDefinition;
  /** `.grain/grain.yml` from the analytics repo's default branch. */
  config: GrainConfig;
  workspace: Workspace;
  /** Report a step; shown on the board and written to the audit log. */
  progress(message: string, detail?: Record<string, unknown>): Promise<void>;
}

export interface AgentResult {
  summary: string;
}

export type AgentCode = (ctx: AgentContext) => Promise<AgentResult>;
