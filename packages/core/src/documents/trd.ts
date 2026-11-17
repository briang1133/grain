// The TRD format, stored as specs/<ISSUE-ID>/trd.md (issue #17).
//
//   # TRD for GR-12: Payer payment timeliness mart
//   ## Summary
//   ## Acceptance criteria
//   - R1. One row per payer, plan and month
//     Accepted when: no duplicate payer, plan and month combinations
//   ## Proposed changes
//   ## Verification plan
//   ## Maintenance plan
//   ## Open decisions
//   ## Task plan
//
// Acceptance criteria are carried from the PRD by ID. Elsewhere, any line can say which
// requirements it serves with a tag such as [R1] or [R1, R3]; requirement coverage reads those.
import { block, demoteHeadings, headings, normalise, oneLine } from "./markdown.ts";
import { checkLayouts } from "./layouts.ts";
import { REQUIREMENT_ID, type Requirement } from "./prd.ts";

export const TRD_SECTIONS = [
  { key: "summary", heading: "Summary" },
  { key: "criteria", heading: "Acceptance criteria" },
  { key: "changes", heading: "Proposed changes" },
  { key: "verification", heading: "Verification plan" },
  { key: "maintenance", heading: "Maintenance plan" },
  { key: "decisions", heading: "Open decisions" },
  { key: "tasks", heading: "Task plan" },
] as const;

export type TrdProseKey = Exclude<(typeof TRD_SECTIONS)[number]["key"], "criteria">;

export const TRD_PROSE_HINTS: Record<TrdProseKey, string> = {
  summary: "What will be built, in a few sentences.",
  changes:
    "Each file to add or change and why. Tag lines with the requirements they serve, such as [R1, R2].",
  verification:
    "The tests and checks that will show each requirement is met. Tag each with its requirements.",
  maintenance: "Who owns it after it ships, how it is monitored, and how to roll it back.",
  decisions:
    "Questions the design could not settle alone, with a recommendation for each. Write None if there are none.",
  tasks: "The steps to build it, in order.",
};

/** A PRD requirement as carried into the TRD. */
export type Criterion = Pick<Requirement, "id" | "text" | "acceptance">;

export interface Trd {
  summary: string;
  criteria: Criterion[];
  changes: string;
  verification: string;
  maintenance: string;
  decisions: string;
  tasks: string;
  extra: { heading: string; body: string }[];
}

export interface TrdProblem {
  severity: "error" | "warning";
  at: string;
  message: string;
}

export const emptyTrd = (): Trd => ({
  summary: "",
  criteria: [],
  changes: "",
  verification: "",
  maintenance: "",
  decisions: "",
  tasks: "",
  extra: [],
});

const CRITERION = /^[-*+]\s+(R[1-9][0-9]{0,3})[.:)]?\s+(.*)$/;
const ACCEPTANCE = /^\s+(?:\*\*)?accepted when:?(?:\*\*)?:?\s*(.*)$/i;
const TAG = /\[((?:R[1-9][0-9]{0,3})(?:\s*,\s*R[1-9][0-9]{0,3})*)\]/g;

/** Requirement IDs a piece of Markdown points at with tags such as [R1] or [R1, R3]. */
export function requirementTags(text: string): string[] {
  const ids = new Set<string>();
  for (const match of text.matchAll(TAG)) for (const id of match[1]!.split(",")) ids.add(id.trim());
  return [...ids];
}

function parseCriteria(lines: string[], problems: TrdProblem[]): Criterion[] {
  const criteria: Criterion[] = [];
  for (const line of lines) {
    if (line.trim() === "") continue;
    const item = CRITERION.exec(line);
    if (item) {
      criteria.push({ id: item[1]!, text: item[2]!.trim(), acceptance: "" });
      continue;
    }
    const accepted = ACCEPTANCE.exec(line);
    const last = criteria.at(-1);
    if (accepted && last && !last.acceptance) {
      last.acceptance = accepted[1]!.trim();
      continue;
    }
    problems.push({
      severity: "warning",
      at: "criteria",
      message: `"${line.trim().slice(0, 80)}" is not an acceptance criterion; criteria are carried from the PRD and this line is dropped when saved.`,
    });
  }
  return criteria;
}

/** Parse a trd.md. Never throws: anything that does not fit the format is reported. */
export function parseTrd(markdown: string): { trd: Trd; problems: TrdProblem[] } {
  const lines = normalise(markdown).split("\n");
  const problems: TrdProblem[] = [];
  const trd = emptyTrd();
  const sections = headings(lines).filter((h) => h.level === 2);
  const seen = new Set<string>();
  sections.forEach((heading, i) => {
    const body = lines.slice(heading.line + 1, sections[i + 1]?.line ?? lines.length);
    const known = TRD_SECTIONS.find((s) => s.heading.toLowerCase() === heading.text.toLowerCase());
    if (!known) {
      trd.extra.push({ heading: heading.text, body: block(body) });
      problems.push({
        severity: "warning",
        at: heading.text,
        message: `"${heading.text}" is not a TRD section; it is kept as written.`,
      });
      return;
    }
    if (seen.has(known.key)) {
      problems.push({
        severity: "error",
        at: known.key,
        message: `"${known.heading}" appears more than once.`,
      });
      return;
    }
    seen.add(known.key);
    if (known.key === "criteria") trd.criteria = parseCriteria(body, problems);
    else trd[known.key] = block(body);
  });
  return { trd, problems: [...problems, ...checkTrd(trd)] };
}

/**
 * Problems with a TRD's content: what must be fixed before it can be approved. With the PRD's
 * requirements, also whether the carried criteria still match them.
 */
export function checkTrd(trd: Trd, prdRequirements?: readonly Criterion[]): TrdProblem[] {
  const problems: TrdProblem[] = [];
  for (const { key, heading } of TRD_SECTIONS) {
    if (key === "criteria") continue;
    if (!trd[key].trim()) problems.push({ severity: "error", at: key, message: `${heading} is empty.` });
  }
  if (trd.criteria.length === 0) {
    problems.push({
      severity: "error",
      at: "criteria",
      message: "No acceptance criteria: carry them from the PRD.",
    });
  }
  const ids = new Set<string>();
  for (const c of trd.criteria) {
    if (!REQUIREMENT_ID.test(c.id))
      problems.push({ severity: "error", at: c.id, message: `${c.id} is not a requirement ID such as R1.` });
    if (ids.has(c.id))
      problems.push({ severity: "error", at: c.id, message: `${c.id} is carried more than once.` });
    ids.add(c.id);
  }
  if (prdRequirements) {
    const prd = new Map(prdRequirements.map((r) => [r.id, r]));
    for (const r of prdRequirements) {
      if (!ids.has(r.id))
        problems.push({
          severity: "error",
          at: r.id,
          message: `${r.id} is in the PRD but not carried into the TRD.`,
        });
    }
    for (const c of trd.criteria) {
      const source = prd.get(c.id);
      if (!source)
        problems.push({ severity: "error", at: c.id, message: `${c.id} is no longer in the PRD.` });
      else if (
        oneLine(source.text) !== oneLine(c.text) ||
        oneLine(source.acceptance) !== oneLine(c.acceptance)
      ) {
        problems.push({
          severity: "error",
          at: c.id,
          message: `${c.id} differs from the PRD: carry it again.`,
        });
      }
    }
  }
  const body = [trd.summary, trd.changes, trd.verification, trd.maintenance, trd.decisions, trd.tasks].join(
    "\n",
  );
  for (const id of requirementTags(body)) {
    if (!ids.has(id))
      problems.push({
        severity: "warning",
        at: id,
        message: `[${id}] is tagged but is not an acceptance criterion.`,
      });
  }
  problems.push(...checkLayouts(trd, prdRequirements));
  return problems;
}

/** The PRD's requirements as acceptance criteria, in PRD order. */
export const carryCriteria = (requirements: readonly Requirement[]): Criterion[] =>
  requirements.map(({ id, text, acceptance }) => ({
    id,
    text: oneLine(text),
    acceptance: oneLine(acceptance),
  }));

/** Render a TRD as Markdown. Rendering what parseTrd returns gives the same file again. */
export function renderTrd(trd: Trd, issueKey: string, title: string): string {
  const out: string[] = [`# TRD for ${issueKey}: ${oneLine(title)}`, ""];
  const section = (heading: string, body: string) => {
    out.push(`## ${heading}`, "");
    if (body.trim()) out.push(block(demoteHeadings(body, 3).split("\n")), "");
  };
  section("Summary", trd.summary);
  out.push("## Acceptance criteria", "");
  if (trd.criteria.length > 0) {
    for (const c of trd.criteria) {
      out.push(`- ${c.id}. ${oneLine(c.text)}`);
      if (oneLine(c.acceptance)) out.push(`  Accepted when: ${oneLine(c.acceptance)}`);
    }
    out.push("");
  }
  section("Proposed changes", trd.changes);
  section("Verification plan", trd.verification);
  section("Maintenance plan", trd.maintenance);
  section("Open decisions", trd.decisions);
  section("Task plan", trd.tasks);
  for (const extra of trd.extra) section(extra.heading, extra.body);
  return `${block(out)}\n`;
}

const obj = (v: unknown, at: string) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${at}: must be an object`);
  return v as Record<string, unknown>;
};
const text = (v: unknown, at: string, max = 50_000) => {
  if (typeof v !== "string") throw new Error(`${at}: must be text`);
  if (v.length > max) throw new Error(`${at}: must be at most ${max} characters`);
  return v;
};
const only = (o: Record<string, unknown>, keys: string[], at: string) => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new Error(`${at}.${k}: is not part of a TRD`);
};

/** Validate a TRD sent by the browser. Throws an Error naming the bad field. */
export function readTrdInput(value: unknown): Trd {
  const t = obj(value, "trd");
  only(
    t,
    ["summary", "criteria", "changes", "verification", "maintenance", "decisions", "tasks", "extra"],
    "trd",
  );
  if (!Array.isArray(t.criteria) || t.criteria.length > 200)
    throw new Error("trd.criteria: must be a list of at most 200");
  const extra = t.extra === undefined ? [] : t.extra;
  if (!Array.isArray(extra) || extra.length > 50)
    throw new Error("trd.extra: must be a list of at most 50 sections");
  return {
    summary: text(t.summary, "trd.summary"),
    criteria: t.criteria.map((c, i) => {
      const at = `trd.criteria[${i}]`;
      const o = obj(c, at);
      only(o, ["id", "text", "acceptance"], at);
      const id = text(o.id, `${at}.id`, 6);
      if (!REQUIREMENT_ID.test(id)) throw new Error(`${at}.id: must be an ID such as R1`);
      return {
        id,
        text: text(o.text, `${at}.text`, 1000),
        acceptance: text(o.acceptance, `${at}.acceptance`, 2000),
      };
    }),
    changes: text(t.changes, "trd.changes"),
    verification: text(t.verification, "trd.verification"),
    maintenance: text(t.maintenance, "trd.maintenance"),
    decisions: text(t.decisions, "trd.decisions"),
    tasks: text(t.tasks, "trd.tasks"),
    extra: extra.map((e, i) => {
      const o = obj(e, `trd.extra[${i}]`);
      only(o, ["heading", "body"], `trd.extra[${i}]`);
      return {
        heading: oneLine(text(o.heading, `trd.extra[${i}].heading`, 200)),
        body: text(o.body, `trd.extra[${i}].body`),
      };
    }),
  };
}
