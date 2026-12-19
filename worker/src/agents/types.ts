import type { AgentDefinition, ConfigSource, Engine, GrainConfig, ModelProvider } from "@grain/core";
import type { AgentRun, Issue, SqlClient } from "@grain/db";
import type { MergeGuard, PullRequests, SpecRepo } from "@grain/github";
import type { Workspace } from "../workspace.ts";

/** What an agent's code gets for one run. */
export interface AgentContext {
  run: AgentRun;
  issue: Issue;
  definition: AgentDefinition;
  /** `.grain/grain.yml` from the analytics repo's default branch. */
  config: GrainConfig;
  /** The analytics repo's default branch: team configuration such as skills, which an issue cannot change. */
  repo: ConfigSource;
  workspace: Workspace;
  /** Lakebase, as the agents' identity. */
  db: SqlClient;
  /** The model, or null when the app has none configured. */
  model: ModelProvider | null;
  /** The analytics repo's files on any branch, such as the issue's spec documents. */
  specs: SpecRepo;
  /** Tries changes to the analytics repo's default branch that GitHub must refuse (guardrails agent). */
  mergeGuard?: MergeGuard;
  /** The analytics repo's pull requests, for the reviewer agent's comments; never merges. */
  pullRequests?: PullRequests;
  /** The transformation engine `.grain/grain.yml` names. */
  engine: Engine;
  /** Report a step; shown on the board and written to the audit log. */
  progress(message: string, detail?: Record<string, unknown>): Promise<void>;
}

export interface AgentResult {
  summary: string;
}

export type AgentCode = (ctx: AgentContext) => Promise<AgentResult>;
