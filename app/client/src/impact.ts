// "Who will see different numbers" on Verify (M5 task 8): everything that reads what the issue
// changes, from the lineage its risk score was worked out with, and whether the latest data diff
// shows the numbers it reads changing. Pure, so it is tested without a page.
import type { DiffView } from "./api.ts";

/** A reader of a changed asset, as the risk score stores it. */
export interface ReaderFact {
  kind: "model" | "metric_view" | "dashboard";
  name: string;
  /** From the changed asset to what this reads directly. */
  via: string[];
}

export type ImpactState = "different" | "same" | "new" | "unknown";

export interface ImpactRow extends ReaderFact {
  state: ImpactState;
  /** Why, in a sentence. */
  why: string;
}

/** What the latest data diff says about each changed asset's numbers, by name. */
function diffStates(diff: DiffView): Map<string, ImpactState> {
  const states = new Map<string, ImpactState>();
  for (const r of diff.run?.results ?? []) {
    if (r.status === "new") states.set(r.asset.name, "new");
    else if (r.status === "compared")
      states.set(r.asset.name, r.added > 0 || r.removed > 0 || r.changed > 0 ? "different" : "same");
  }
  for (const v of diff.run?.measures ?? []) {
    if (v.status === "new") states.set(v.asset.name, "new");
    else if (v.status === "compared")
      states.set(
        v.asset.name,
        v.measures.some(
          (m) => m.status !== "compared" || (m.changed ?? 0) > 0 || m.baseTotal !== m.issueTotal,
        )
          ? "different"
          : "same",
      );
  }
  return states;
}

const KIND: Record<ReaderFact["kind"], string> = {
  model: "model",
  metric_view: "metric view",
  dashboard: "dashboard",
};

export function impactRows(readers: readonly ReaderFact[], diff: DiffView): ImpactRow[] {
  const states = diffStates(diff);
  const order: Record<ImpactState, number> = { different: 0, unknown: 1, new: 2, same: 3 };
  return readers
    .map((r): ImpactRow => {
      const source = r.via[0] ?? "";
      const through = r.via.length > 1 ? `, through ${r.via.slice(1).join(" and ")}` : "";
      const state = diff.run ? (states.get(source) ?? "unknown") : "unknown";
      const why =
        state === "different"
          ? `Reads ${source}${through}, whose numbers change in the data diff.`
          : state === "same"
            ? `Reads ${source}${through}; the data diff shows no change in its numbers.`
            : state === "new"
              ? `Reads ${source}${through}, which this issue adds: nothing on main reads it yet.`
              : diff.run
                ? `Reads ${source}${through}; the data diff did not compare ${source}.`
                : `Reads ${source}${through}. Compare with main to see whether its numbers change.`;
      return { ...r, state, why };
    })
    .toSorted(
      (a, b) =>
        order[a.state] - order[b.state] ||
        (a.kind === "dashboard" ? 0 : 1) - (b.kind === "dashboard" ? 0 : 1) ||
        a.name.localeCompare(b.name),
    );
}

/** One line for the panel's head: how many of each kind will, may or will not see a change. */
export function impactSummary(rows: readonly ImpactRow[]): string {
  if (rows.length === 0) return "Nothing in the repo reads what this issue changes.";
  const count = (state: ImpactState) => rows.filter((r) => r.state === state);
  const words = (list: readonly ImpactRow[]) => {
    const kinds = (["dashboard", "metric_view", "model"] as const)
      .map((k) => [k, list.filter((r) => r.kind === k).length] as const)
      .filter(([, n]) => n > 0)
      .map(([k, n]) => `${n} ${KIND[k]}${n === 1 ? "" : "s"}`);
    return kinds.join(", ");
  };
  const different = count("different");
  const unknown = count("unknown");
  if (different.length > 0) return `${words(different)} will see different numbers.`;
  if (unknown.length > 0) return `${words(unknown)} may see different numbers.`;
  return `${words(rows)} read what this issue changes, and none will see different numbers.`;
}
