// The PRD format, stored as specs/<ISSUE-ID>/prd.md (issue #16).
//
//   # PRD for GR-12: Payer payment timeliness mart
//   ## Business case
//   ## Users and decisions
//   ## Metric definition
//   ## Requirements
//   ### R1. One row per payer, plan and month
//   Accepted when: no duplicate payer, plan and month combinations
//   ## Out of scope
//   ## Questions settled
//
// Prose sections are free Markdown. Requirements carry stable IDs (R1, R2…) that the TRD and the
// evidence pack refer to, so an ID is never renumbered or reused.
import { block, demoteHeadings, headings, normalise, oneLine } from "./markdown.ts";

export const PRD_SECTIONS = [
  { key: "businessCase", heading: "Business case" },
  { key: "users", heading: "Users and decisions" },
  { key: "metric", heading: "Metric definition" },
  { key: "requirements", heading: "Requirements" },
  { key: "outOfScope", heading: "Out of scope" },
  { key: "questions", heading: "Questions settled" },
] as const;

export type PrdProseKey = Exclude<(typeof PRD_SECTIONS)[number]["key"], "requirements">;

export const PRD_PROSE_HINTS: Record<PrdProseKey, string> = {
  businessCase: "Why this work matters and what goes wrong without it.",
  users: "Who uses the result and which decision it informs.",
  metric: "What is measured, exactly, and how it is reported.",
  outOfScope: "What this work will not do.",
  questions: "Questions raised while drafting and how they were answered.",
};

export interface Requirement {
  /** R1, R2, … */
  id: string;
  text: string;
  /** How a person or a test can tell the requirement is met. */
  acceptance: string;
  /** Any further Markdown under the requirement. */
  notes: string;
}

export interface Prd {
  businessCase: string;
  users: string;
  metric: string;
  /** Text in the Requirements section before the first requirement. */
  requirementsIntro: string;
  requirements: Requirement[];
  outOfScope: string;
  questions: string;
  /** Sections that are not part of the format, kept so nothing a person wrote is lost. */
  extra: { heading: string; body: string }[];
}

export interface PrdProblem {
  /** An error stops sign-off; a warning is shown but does not. */
  severity: "error" | "warning";
  /** Where: a section key or a requirement ID. */
  at: string;
  message: string;
}

export const REQUIREMENT_ID = /^R([1-9][0-9]{0,3})$/;
const REQUIREMENT_HEADING = /^(R[1-9][0-9]{0,3})[.:)]?\s+(.+)$/;
const ACCEPTANCE = /^\s*(?:[-*]\s+)?(?:\*\*)?accepted when:?(?:\*\*)?:?\s*(.*)$/i;

export const emptyPrd = (): Prd => ({
  businessCase: "",
  users: "",
  metric: "",
  requirementsIntro: "",
  requirements: [],
  outOfScope: "",
  questions: "",
  extra: [],
});

/** The next unused requirement ID. IDs are never reused, so this is one past the highest. */
export function nextRequirementId(requirements: readonly Pick<Requirement, "id">[]): string {
  const highest = requirements.reduce((max, r) => {
    const match = REQUIREMENT_ID.exec(r.id);
    return match ? Math.max(max, Number(match[1])) : max;
  }, 0);
  return `R${highest + 1}`;
}

function parseRequirements(
  lines: string[],
  problems: PrdProblem[],
): Pick<Prd, "requirementsIntro" | "requirements"> {
  const subs = headings(lines).filter((h) => h.level === 3);
  const intro = block(lines.slice(0, subs[0]?.line ?? lines.length));
  const requirements: Requirement[] = [];
  subs.forEach((heading, i) => {
    const body = lines.slice(heading.line + 1, subs[i + 1]?.line ?? lines.length);
    const match = REQUIREMENT_HEADING.exec(heading.text);
    if (!match) {
      problems.push({
        severity: "error",
        at: "requirements",
        message: `"### ${heading.text}" is not a requirement: start the heading with an ID such as R${requirements.length + 1}.`,
      });
      const previous = requirements.at(-1);
      const kept = block([`### ${heading.text}`, ...body]);
      if (previous) previous.notes = block([previous.notes, "", kept]);
      return;
    }
    let acceptance = "";
    const notes: string[] = [];
    for (const line of body) {
      const accepted = acceptance === "" ? ACCEPTANCE.exec(line) : null;
      if (accepted) acceptance = accepted[1]!.trim();
      else notes.push(line);
    }
    requirements.push({ id: match[1]!, text: match[2]!.trim(), acceptance, notes: block(notes) });
  });
  return { requirementsIntro: intro, requirements };
}

/** Parse a prd.md. Never throws: anything that does not fit the format is reported. */
export function parsePrd(markdown: string): { prd: Prd; problems: PrdProblem[] } {
  const lines = normalise(markdown).split("\n");
  const problems: PrdProblem[] = [];
  const prd = emptyPrd();
  const sections = headings(lines).filter((h) => h.level === 2);
  const seen = new Set<string>();

  sections.forEach((heading, i) => {
    const body = lines.slice(heading.line + 1, sections[i + 1]?.line ?? lines.length);
    const known = PRD_SECTIONS.find((s) => s.heading.toLowerCase() === heading.text.toLowerCase());
    if (!known) {
      prd.extra.push({ heading: heading.text, body: block(body) });
      problems.push({
        severity: "warning",
        at: heading.text,
        message: `"${heading.text}" is not a PRD section; it is kept as written.`,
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
    if (known.key === "requirements") Object.assign(prd, parseRequirements(body, problems));
    else prd[known.key] = block(body);
  });

  const before = block(lines.slice(0, sections[0]?.line ?? lines.length).filter((l) => !/^\s*#\s/.test(l)));
  if (before)
    problems.push({
      severity: "warning",
      at: "document",
      message: "Text before the first section is not part of the PRD and is dropped when saved.",
    });

  return {
    prd,
    problems: [...problems, ...checkPrd(prd).filter((p) => !problems.some((q) => q.message === p.message))],
  };
}

/** Problems with a PRD's content: what must be fixed before it can be signed off. */
export function checkPrd(prd: Prd): PrdProblem[] {
  const problems: PrdProblem[] = [];
  for (const { key, heading } of PRD_SECTIONS) {
    if (key === "requirements") continue;
    if (!prd[key].trim()) problems.push({ severity: "error", at: key, message: `${heading} is empty.` });
  }
  if (prd.requirements.length === 0) {
    problems.push({ severity: "error", at: "requirements", message: "The PRD has no requirements." });
  }
  const ids = new Set<string>();
  for (const r of prd.requirements) {
    if (!REQUIREMENT_ID.test(r.id))
      problems.push({ severity: "error", at: r.id, message: `${r.id} is not a requirement ID such as R1.` });
    if (ids.has(r.id))
      problems.push({
        severity: "error",
        at: r.id,
        message: `${r.id} is used by more than one requirement.`,
      });
    ids.add(r.id);
    if (!oneLine(r.text)) problems.push({ severity: "error", at: r.id, message: `${r.id} has no text.` });
    if (!oneLine(r.acceptance))
      problems.push({ severity: "error", at: r.id, message: `${r.id} has no acceptance check.` });
  }
  return problems;
}

/** Render a PRD as Markdown. Rendering what parsePrd returns gives the same file again. */
export function renderPrd(prd: Prd, issueKey: string, title: string): string {
  const out: string[] = [`# PRD for ${issueKey}: ${oneLine(title)}`, ""];
  const section = (heading: string, body: string) => {
    out.push(`## ${heading}`, "");
    if (body.trim()) out.push(block(demoteHeadings(body, 3).split("\n")), "");
  };
  section("Business case", prd.businessCase);
  section("Users and decisions", prd.users);
  section("Metric definition", prd.metric);
  out.push("## Requirements", "");
  if (prd.requirementsIntro.trim()) out.push(block(demoteHeadings(prd.requirementsIntro, 4).split("\n")), "");
  for (const r of prd.requirements) {
    out.push(`### ${r.id}. ${oneLine(r.text)}`, "", `Accepted when: ${oneLine(r.acceptance)}`, "");
    if (r.notes.trim()) out.push(block(demoteHeadings(r.notes, 4).split("\n")), "");
  }
  section("Out of scope", prd.outOfScope);
  section("Questions settled", prd.questions);
  for (const extra of prd.extra) section(extra.heading, extra.body);
  return `${block(out)}\n`;
}

const MAX_TEXT = 50_000;

const obj = (v: unknown, at: string) => {
  if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error(`${at}: must be an object`);
  return v as Record<string, unknown>;
};
const text = (v: unknown, at: string, max = MAX_TEXT) => {
  if (typeof v !== "string") throw new Error(`${at}: must be text`);
  if (v.length > max) throw new Error(`${at}: must be at most ${max} characters`);
  return v;
};
const only = (o: Record<string, unknown>, keys: string[], at: string) => {
  for (const k of Object.keys(o)) if (!keys.includes(k)) throw new Error(`${at}.${k}: is not part of a PRD`);
};

/**
 * Validate a PRD sent by the browser. Throws an Error naming the bad field. Shape only: content
 * problems are reported by checkPrd and do not stop a draft being saved.
 */
export function readPrdInput(value: unknown): Prd {
  const p = obj(value, "prd");
  only(
    p,
    [
      "businessCase",
      "users",
      "metric",
      "requirementsIntro",
      "requirements",
      "outOfScope",
      "questions",
      "extra",
    ],
    "prd",
  );
  if (!Array.isArray(p.requirements)) throw new Error("prd.requirements: must be a list");
  if (p.requirements.length > 200) throw new Error("prd.requirements: at most 200 requirements");
  const extra = p.extra === undefined ? [] : p.extra;
  if (!Array.isArray(extra) || extra.length > 50)
    throw new Error("prd.extra: must be a list of at most 50 sections");
  return {
    businessCase: text(p.businessCase, "prd.businessCase"),
    users: text(p.users, "prd.users"),
    metric: text(p.metric, "prd.metric"),
    requirementsIntro: text(p.requirementsIntro ?? "", "prd.requirementsIntro"),
    requirements: p.requirements.map((r, i) => {
      const at = `prd.requirements[${i}]`;
      const o = obj(r, at);
      only(o, ["id", "text", "acceptance", "notes"], at);
      const id = text(o.id, `${at}.id`, 6);
      if (!REQUIREMENT_ID.test(id)) throw new Error(`${at}.id: must be an ID such as R1`);
      return {
        id,
        text: text(o.text, `${at}.text`, 1000),
        acceptance: text(o.acceptance, `${at}.acceptance`, 2000),
        notes: text(o.notes ?? "", `${at}.notes`),
      };
    }),
    outOfScope: text(p.outOfScope, "prd.outOfScope"),
    questions: text(p.questions, "prd.questions"),
    extra: extra.map((e, i) => {
      const o = obj(e, `prd.extra[${i}]`);
      only(o, ["heading", "body"], `prd.extra[${i}]`);
      return {
        heading: oneLine(text(o.heading, `prd.extra[${i}].heading`, 200)),
        body: text(o.body, `prd.extra[${i}].body`),
      };
    }),
  };
}
