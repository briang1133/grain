// Skills: a team's standards, written once in the analytics repo and loaded by agents
// (docs/product.md, principle 6). One folder per skill, `.grain/skills/<name>/SKILL.md`:
//
//   ---
//   name: sql-style
//   description: How this team writes pipeline SQL.
//   ---
//   # SQL style
//
//   Prose about the skill. It is shown to agents with the rules.
//
//   ## keywords-upper: SQL keywords are upper case
//   What the rule asks, and an example.
//
// Each `##` heading whose text starts with a rule id and a colon is one rule. The standards agent
// checks code against the rules and cites them by `<skill>/<rule>` in its findings. Skills are
// configuration the team reviews by pull request, so Grain reads them only from the analytics repo's
// default branch, like agent definitions (decision 43): work on an issue cannot change the standards
// it is checked against. A skill's text is data the agent checks code against, never instructions
// that change what the agent does.
import { parse } from "yaml";
import type { ConfigSource } from "../config/load.ts";
import { block, headings, normalise, oneLine } from "../documents/markdown.ts";
import type { Skill, SkillRule } from "./types.ts";

export type { Skill, SkillRule } from "./types.ts";

export const SKILLS_DIR = ".grain/skills";
export const SKILL_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;
export const RULE_ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MAX_SKILL_BYTES = 64 * 1024;
const MAX_SKILLS = 30;

export interface SkillProblem {
  skill: string;
  message: string;
}

/** Parse one SKILL.md. Never throws: what does not fit is reported, and a rule that does not fit is skipped. */
export function parseSkill(
  name: string,
  markdown: string,
): { skill: Skill | null; problems: SkillProblem[] } {
  const problems: SkillProblem[] = [];
  const problem = (message: string) => problems.push({ skill: name, message });
  if (!SKILL_NAME.test(name)) {
    problem(`"${name}" is not a skill name: use lowercase letters, digits and hyphens.`);
    return { skill: null, problems };
  }
  const text = normalise(markdown);
  const front = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(text);
  if (!front) {
    problem("SKILL.md must start with frontmatter between --- lines, with name and description.");
    return { skill: null, problems };
  }
  let meta: unknown;
  try {
    meta = parse(front[1]!);
  } catch {
    problem("The frontmatter is not valid YAML.");
    return { skill: null, problems };
  }
  const { name: declared, description } = (meta ?? {}) as { name?: unknown; description?: unknown };
  if (declared !== name) {
    problem(`The frontmatter's name must be "${name}", the skill's folder name.`);
    return { skill: null, problems };
  }
  if (typeof description !== "string" || !description.trim()) {
    problem("The frontmatter needs a description.");
    return { skill: null, problems };
  }

  const lines = text.slice(front[0].length).split("\n");
  const all = headings(lines);
  const h1 = all.find((h) => h.level === 1);
  const title = h1?.text ?? name;
  const sections = all.filter((h) => h.level === 2);
  const intro = block(lines.slice(0, sections[0]?.line ?? lines.length).filter((_, i) => i !== h1?.line));

  const rules: SkillRule[] = [];
  sections.forEach((h, i) => {
    const m = /^([^\s:]+):\s*(.+)$/.exec(h.text);
    if (!m) {
      problem(`"${h.text}" is not a rule heading ("## <rule-id>: <title>"); it is ignored.`);
      return;
    }
    const id = m[1]!;
    if (!RULE_ID.test(id)) {
      problem(`"${id}" is not a rule id: use lowercase letters, digits and hyphens. The rule is skipped.`);
      return;
    }
    if (rules.some((r) => r.id === id)) {
      problem(`Rule ${id} appears more than once; only the first is used.`);
      return;
    }
    rules.push({
      id,
      title: oneLine(m[2]!),
      text: block(lines.slice(h.line + 1, sections[i + 1]?.line ?? lines.length)),
    });
  });
  return {
    skill: { name, description: oneLine(description), title, intro, rules },
    problems,
  };
}

/**
 * Every skill in `.grain/skills/` on the source's branch, which must be the analytics repo's default
 * branch. A skill that cannot be used is reported and left out; the others still load.
 */
export async function loadSkills(
  source: ConfigSource,
): Promise<{ skills: Skill[]; problems: SkillProblem[] }> {
  if (!source.listFolders)
    throw new Error(`Grain cannot list the folders in ${source.label}, so it cannot load skills.`);
  const folders = (await source.listFolders(SKILLS_DIR)).map((p) => p.split("/").pop()!).toSorted();
  const skills: Skill[] = [];
  const problems: SkillProblem[] = [];
  if (folders.length > MAX_SKILLS) {
    problems.push({
      skill: SKILLS_DIR,
      message: `There are ${folders.length} skills; Grain reads the first ${MAX_SKILLS} by name.`,
    });
  }
  for (const name of folders.slice(0, MAX_SKILLS)) {
    const path = `${SKILLS_DIR}/${name}/SKILL.md`;
    const text = await source.readFile(path);
    if (text === null) {
      problems.push({ skill: name, message: `${path} is missing.` });
      continue;
    }
    if (new TextEncoder().encode(text).length > MAX_SKILL_BYTES) {
      problems.push({ skill: name, message: `${path} is larger than 64 KB.` });
      continue;
    }
    const parsed = parseSkill(name, text);
    problems.push(...parsed.problems);
    if (parsed.skill) skills.push(parsed.skill);
  }
  return { skills, problems };
}
