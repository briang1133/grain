// The issue vocabulary shared by the server and the client. No dependencies, so the client can
// import it without pulling in the config loader.

/** What an issue changes. `fix` is a correction to an existing asset of any type. */
export const ISSUE_KINDS = ["model", "metric_view", "dashboard", "fix"] as const;
export type IssueKind = (typeof ISSUE_KINDS)[number];

export const KIND_LABELS: Record<IssueKind, string> = {
  model: "Model",
  metric_view: "Metric view",
  dashboard: "Dashboard",
  fix: "Fix",
};

export const isIssueKind = (value: unknown): value is IssueKind =>
  typeof value === "string" && (ISSUE_KINDS as readonly string[]).includes(value);

/** Board stages in lifecycle order. `done` is off the board. */
export const STAGES = ["inbox", "requirements", "tech_design", "build", "verify", "review", "done"] as const;
export type Stage = (typeof STAGES)[number];

export const RISK_TIERS = ["low", "medium", "high"] as const;
export type RiskTier = (typeof RISK_TIERS)[number];

/**
 * Issue keys are `GR-<number>`. The key names the spec folder (`specs/GR-12/`), the branch and the
 * dev schema, so it never changes once an issue exists.
 */
export const ISSUE_KEY_PREFIX = "GR";

export const issueKey = (id: number): string => `${ISSUE_KEY_PREFIX}-${id}`;

/** The numeric id in an issue key, or null if the text is not a key. Accepts any case. */
export function parseIssueKey(key: string): number | null {
  const match = /^([A-Za-z]+)-([1-9][0-9]{0,15})$/.exec(key.trim());
  if (!match || match[1]!.toUpperCase() !== ISSUE_KEY_PREFIX) return null;
  const id = Number(match[2]);
  return Number.isSafeInteger(id) ? id : null;
}

export const STAGE_LABELS: Record<Stage, string> = {
  inbox: "Inbox",
  requirements: "Requirements",
  tech_design: "Tech design",
  build: "Build",
  verify: "Verify",
  review: "Review and ship",
  done: "Done",
};

export const RISK_LABELS: Record<RiskTier, string> = {
  low: "Low risk",
  medium: "Medium risk",
  high: "High risk",
};
export * from "./board.ts";
export * from "./transitions.ts";

/** The issue's branch in the analytics repo: specs are committed here, and later the build. */
export const issueBranch = (key: string): string => `grain/${key.toLowerCase()}`;
export * from "./events.ts";
export * from "./advance.ts";
