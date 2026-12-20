// A dashboard in the data diff (M4): the data diff agent records what each dashboard file on the
// issue branch changes compared with the default branch, so the evidence pack and the Verify gate
// can show it next to the models and metric views. A dashboard has no rows of its own to compare:
// its queries read the models and metric views, which are compared on their own.
import type { AssetRef } from "../engine.ts";
import type { DashboardChange } from "./dashboard.ts";

export interface DashboardDiff {
  asset: AssetRef;
  /** `new` when the default branch has no such file; `failed` when the branch's file cannot be read. */
  status: "compared" | "new" | "failed";
  changes: DashboardChange[];
  /** What the spec asks for that the change list does not show. */
  unmet: string[];
  /** Why it failed, when it did. */
  detail?: string;
}

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The dashboard's diff in one or two plain sentences. */
export function describeDashboardDiff(d: DashboardDiff): string {
  const name = `The dashboard ${d.asset.name}`;
  if (d.status === "failed") return `${name} could not be compared: ${d.detail ?? "no reason given"}`;
  const unmet =
    d.unmet.length > 0
      ? ` It does not yet do ${count(d.unmet.length, "thing", "things")} the spec asks for.`
      : "";
  if (d.status === "new") return `${name} is new, with ${count(d.changes.length, "part", "parts")}.${unmet}`;
  if (d.changes.length === 0) return `${name} is the same as on main.${unmet}`;
  return `${name} has ${count(d.changes.length, "change", "changes")} from main.${unmet}`;
}
