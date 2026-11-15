// The board: its columns, who has the ball on each card, and the filters (issue #14).
// Pure functions so the server can reuse them once agents start moving cards.
import type { RiskTier, Stage } from "./index.ts";

export interface BoardColumn {
  stage: Exclude<Stage, "done">;
  name: string;
  /** The ADLC stage the column belongs to. */
  adlcStage: "Intake" | "Plan" | "Develop" | "Test" | "Deploy";
  /** What happens in the column. */
  summary: string;
}

export const BOARD_COLUMNS: readonly BoardColumn[] = [
  { stage: "inbox", name: "Inbox", adlcStage: "Intake", summary: "New work, sorted and sized" },
  { stage: "requirements", name: "Requirements", adlcStage: "Plan", summary: "PRD with the requester" },
  {
    stage: "tech_design",
    name: "Tech design",
    adlcStage: "Plan",
    summary: "TRD: build, test and maintenance plan",
  },
  { stage: "build", name: "Build", adlcStage: "Develop", summary: "Code on a branch, built in a dev schema" },
  { stage: "verify", name: "Verify", adlcStage: "Test", summary: "Tests, data diff, evidence pack" },
  { stage: "review", name: "Review and ship", adlcStage: "Deploy", summary: "Review, then a person merges" },
];

/** What the board needs to know about an issue. */
export interface BoardIssue {
  stage: Stage;
  owner: string | null;
  epicId: number | null;
  riskTier: RiskTier;
  /** What an agent is doing on the issue right now, if anything. No agents run in M1. */
  agentActivity?: string | null;
}

/**
 * Who has the ball: an agent that is working, a person the issue waits on, or nobody yet.
 * Until gates exist (issue #21) the person is the issue's owner.
 */
export type BallHolder =
  | { type: "agent"; status: string }
  | { type: "person"; who: string; status: string }
  | { type: "nobody"; status: string };

const sameUser = (a: string | null | undefined, b: string | null | undefined) =>
  Boolean(a && b && a.toLowerCase() === b.toLowerCase());

export function ballHolder(issue: BoardIssue, me: string | null): BallHolder {
  if (issue.agentActivity) return { type: "agent", status: issue.agentActivity };
  if (issue.owner) {
    return {
      type: "person",
      who: issue.owner,
      status: sameUser(issue.owner, me) ? "Waiting on you" : `Waiting on ${issue.owner}`,
    };
  }
  return { type: "nobody", status: issue.stage === "inbox" ? "Not triaged yet" : "No owner" };
}

export interface BoardFilter {
  waitingOnMe: boolean;
  /** An epic id, `none` for issues outside every epic, or null for any. */
  epic: number | "none" | null;
  risk: RiskTier | null;
}

export const NO_FILTER: BoardFilter = { waitingOnMe: false, epic: null, risk: null };

export function matchesFilter(issue: BoardIssue, filter: BoardFilter, me: string | null): boolean {
  if (filter.waitingOnMe) {
    const holder = ballHolder(issue, me);
    if (holder.type !== "person" || !sameUser(holder.who, me)) return false;
  }
  if (filter.epic === "none" && issue.epicId !== null) return false;
  if (typeof filter.epic === "number" && issue.epicId !== filter.epic) return false;
  if (filter.risk && issue.riskTier !== filter.risk) return false;
  return true;
}

/** Issues grouped by column, in column order. Done issues are off the board. */
export function groupByColumn<T extends BoardIssue>(issues: readonly T[]): Map<BoardColumn["stage"], T[]> {
  const columns = new Map<BoardColumn["stage"], T[]>(BOARD_COLUMNS.map((c) => [c.stage, []]));
  for (const issue of issues) {
    if (issue.stage !== "done") columns.get(issue.stage)!.push(issue);
  }
  return columns;
}

/** Filters live in the URL, so a filtered board can be bookmarked and shared. */
export function filterFromSearch(params: URLSearchParams): BoardFilter {
  const epic = params.get("epic");
  const risk = params.get("risk");
  const epicId = epic && /^[1-9][0-9]{0,15}$/.test(epic) ? Number(epic) : null;
  return {
    waitingOnMe: params.get("waiting") === "me",
    epic: epic === "none" ? "none" : epicId,
    risk: risk === "low" || risk === "medium" || risk === "high" ? risk : null,
  };
}

export function filterToSearch(filter: BoardFilter): URLSearchParams {
  const params = new URLSearchParams();
  if (filter.waitingOnMe) params.set("waiting", "me");
  if (filter.epic !== null) params.set("epic", String(filter.epic));
  if (filter.risk) params.set("risk", filter.risk);
  return params;
}
