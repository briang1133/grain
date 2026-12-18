// The agents Grain has code for, by lifecycle stage (M6 catalog). Each needs its definition in the
// analytics repo's `.grain/agents/<name>.md` on the default branch before it can run.

export const AGENT_STAGES = ["Plan", "Develop", "Verify", "Review and ship", "Housekeeping"] as const;
export type AgentStage = (typeof AGENT_STAGES)[number];

export const GRAIN_AGENTS: readonly { name: string; stage: AgentStage }[] = [
  { name: "requirements", stage: "Plan" },
  { name: "design", stage: "Plan" },
  { name: "build", stage: "Develop" },
  { name: "test", stage: "Verify" },
  { name: "data-diff", stage: "Verify" },
  { name: "standards", stage: "Verify" },
  { name: "fix", stage: "Verify" },
  { name: "reviewer", stage: "Review and ship" },
  { name: "cleanup", stage: "Housekeeping" },
  { name: "guardrails", stage: "Housekeeping" },
  { name: "smoke", stage: "Housekeeping" },
];
