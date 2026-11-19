// Test results against the PRD's requirements (issue #30, M2 criterion 3): every test names a
// requirement in the signed-off PRD, and every requirement has at least one test. Engine-neutral:
// it reads TestResults, whatever engine ran them.
import type { TestResult } from "../engine.ts";

export interface RequirementTests {
  id: string;
  tests: number;
  passing: number;
}

export interface TestCoverage {
  total: number;
  passed: number;
  /** Each signed-off requirement, in the PRD's order, with how many tests name it and how many pass. */
  requirements: RequirementTests[];
  /** Requirements no test names. */
  uncovered: string[];
  /** Tests that name no requirement, or one the signed-off PRD does not have. */
  unmapped: { name: string; requirementId: string }[];
  /** True when every test passed, every requirement has a test, and every test names one. */
  ok: boolean;
}

export function testCoverage(requirementIds: string[], results: TestResult[]): TestCoverage {
  const known = new Set(requirementIds);
  const requirements = requirementIds.map((id) => {
    const mine = results.filter((r) => r.requirementId === id);
    return { id, tests: mine.length, passing: mine.filter((r) => r.passed).length };
  });
  const uncovered = requirements.filter((r) => r.tests === 0).map((r) => r.id);
  const unmapped = results
    .filter((r) => !known.has(r.requirementId))
    .map((r) => ({ name: r.name, requirementId: r.requirementId }));
  const passed = results.filter((r) => r.passed).length;
  return {
    total: results.length,
    passed,
    requirements,
    uncovered,
    unmapped,
    ok: results.length > 0 && passed === results.length && uncovered.length === 0 && unmapped.length === 0,
  };
}

const list = (items: string[], max = 3) =>
  items.length <= max ? items.join(", ") : `${items.slice(0, max).join(", ")} and ${items.length - max} more`;

/** The outcome in one or two plain sentences, failures first. `where` is the schema tested. */
export function describeCoverage(c: TestCoverage, results: TestResult[], where: string): string {
  if (c.ok) {
    return `All ${c.total} tests passed in ${where}, and every requirement (${c.requirements.map((r) => r.id).join(", ")}) has at least one.`;
  }
  const parts: string[] = [];
  const failed = results.filter((r) => !r.passed);
  if (c.total === 0) parts.push(`No tests ran in ${where}.`);
  else if (failed.length > 0)
    parts.push(
      `${failed.length} of ${c.total} tests failed in ${where}: ${list(failed.map((r) => r.name))}.`,
    );
  else parts.push(`All ${c.total} tests passed in ${where}.`);
  if (c.uncovered.length > 0)
    parts.push(`${list(c.uncovered, 5)} ${c.uncovered.length === 1 ? "has" : "have"} no test.`);
  if (c.unmapped.length > 0) {
    const none = c.unmapped.filter((u) => !u.requirementId).map((u) => u.name);
    const other = c.unmapped.filter((u) => u.requirementId);
    if (none.length > 0) parts.push(`${list(none)} ${none.length === 1 ? "names" : "name"} no requirement.`);
    if (other.length > 0)
      parts.push(
        `${list(other.map((u) => `${u.name} names ${u.requirementId}`))}, which the signed-off PRD does not have.`,
      );
  }
  return parts.join(" ");
}
