// Requirement coverage (issue #20): for each PRD requirement, where the TRD covers it, and whether
// that still holds after the PRD changed.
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
