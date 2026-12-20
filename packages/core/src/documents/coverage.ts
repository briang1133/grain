// Requirement coverage (issue #20): for each PRD requirement, where the TRD covers it, and whether
// that still holds after the PRD changed.
import { dashboardBlocks, layoutBlocks, metricViewBlocks } from "./layouts.ts";
import { oneLine } from "./markdown.ts";
import type { Criterion } from "./trd.ts";
import { requirementTags, TRD_SECTIONS, type Trd, type TrdProseKey } from "./trd.ts";

export type CoverageState = "covered" | "decision" | "open" | "stale";

export interface CoverageLocation {
  section: TrdProseKey;
  heading: string;
  /** The line that carries the tag, trimmed for display. */
  text: string;
}

export interface RequirementCoverage {
  id: string;
  text: string;
  state: CoverageState;
  locations: CoverageLocation[];
  /** Why the coverage is stale, when it is. */
  staleReasons: string[];
}

/** Sections whose tags count as covering a requirement. Open decisions only say it is unsettled. */
const COVERING: TrdProseKey[] = ["summary", "changes", "verification", "maintenance", "tasks"];

/** Every line of the TRD's prose that tags a requirement, by requirement ID. */
export function tagLocations(trd: Trd): Map<string, CoverageLocation[]> {
  const found = new Map<string, CoverageLocation[]>();
  for (const { key, heading } of TRD_SECTIONS) {
    if (key === "criteria") continue;
    for (const line of trd[key].split("\n")) {
      const ids = requirementTags(line);
      if (ids.length === 0) continue;
      const text = oneLine(line.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")).slice(0, 200);
      for (const id of ids) found.set(id, [...(found.get(id) ?? []), { section: key, heading, text }]);
    }
  }
  // A test in a model layout covers the requirement it names (decision 51); so does a measure.
  const add = (id: string, text: string) =>
    found.set(id, [
      ...(found.get(id) ?? []),
      { section: "changes", heading: "Proposed changes", text: text.slice(0, 200) },
    ]);
  for (const { layout } of layoutBlocks(trd.changes)) {
    if (!layout) continue;
    add(layout.keys.requirement, `${layout.name}: ${layout.keys.primary.join(", ")} identify one row`);
    for (const c of layout.columns)
      for (const t of c.tests)
        add(t.requirement, `${layout.name}: ${c.name} ${t.type.replace("_", " ")} test`);
    for (const t of layout.tests) add(t.requirement, `${layout.name}: ${t.description}`);
  }
  // A metric view's measure covers each requirement it names: the test agent tests it (decision 75).
  for (const { layout } of metricViewBlocks(trd.changes)) {
    if (!layout) continue;
    for (const m of layout.measures)
      for (const id of m.requirements) add(id, `${layout.name}: measure ${m.name}`);
  }
  // A dashboard widget covers each requirement it names: the test agent runs its query (decision 80).
  for (const { spec } of dashboardBlocks(trd.changes)) {
    if (!spec) continue;
    for (const w of spec.widgets)
      for (const id of w.requirements) add(id, `${spec.name}: ${w.title} on ${w.page}`);
  }
  return found;
}

const same = (a: Criterion, b: Criterion) =>
  oneLine(a.text) === oneLine(b.text) && oneLine(a.acceptance) === oneLine(b.acceptance);

/** Requirement IDs that differ between two versions of a PRD's requirements: changed, added or removed. */
export function changedRequirements(before: readonly Criterion[], after: readonly Criterion[]): string[] {
  const old = new Map(before.map((r) => [r.id, r]));
  const now = new Map(after.map((r) => [r.id, r]));
  const ids = [...new Set([...old.keys(), ...now.keys()])];
  return ids.filter((id) => {
    const a = old.get(id);
    const b = now.get(id);
    return !a || !b || !same(a, b);
  });
}

/**
 * Coverage of each PRD requirement by the TRD. `signedOff` is the requirements as last signed off,
 * if ever: a requirement changed since then is stale until it is signed off again.
 */
export function coverage(
  requirements: readonly Criterion[],
  trd: Trd,
  signedOff: readonly Criterion[] | null,
): RequirementCoverage[] {
  const tags = tagLocations(trd);
  const carried = new Map(trd.criteria.map((c) => [c.id, c]));
  const changed = new Set(signedOff ? changedRequirements(signedOff, requirements) : []);
  return requirements.map((r) => {
    const locations = tags.get(r.id) ?? [];
    const staleReasons: string[] = [];
    if (changed.has(r.id)) staleReasons.push("Changed in the PRD since it was signed off.");
    const criterion = carried.get(r.id);
    if (criterion && !same(criterion, r)) staleReasons.push("The TRD carries an older version of it.");
    const state: CoverageState =
      staleReasons.length > 0
        ? "stale"
        : locations.some((l) => COVERING.includes(l.section))
          ? "covered"
          : locations.length > 0
            ? "decision"
            : "open";
    return { id: r.id, text: oneLine(r.text), state, locations, staleReasons };
  });
}
