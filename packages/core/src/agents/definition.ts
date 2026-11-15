// Agent definitions: one Markdown file per agent in the analytics repo, `.grain/agents/<name>.md`
// (docs/architecture.md). Every agent has the same five parts, and may say who does what:
//
//   # Data diff agent
//   ## Trigger      when it runs
//   ## Input        what it reads
//   ## Action       what it does
//   ## Output       what it produces
//   ## Handoff      who or what comes next
//   ## Who does what   optional: AI does, human does, human decides
//
// Definitions are configuration the team reviews by pull request. Grain reads them only from the
// analytics repo's default branch, so work on an issue's branch can never change its own agent.
import { block, headings, normalise } from "../documents/markdown.ts";
import type { ConfigSource } from "../config/load.ts";

export const AGENT_PARTS = ["trigger", "input", "action", "output", "handoff"] as const;
export type AgentPart = (typeof AGENT_PARTS)[number];

export interface AgentDefinition {
  /** The file name without `.md`, such as `data-diff`. */
  name: string;
  /** The `#` heading, such as "Data diff agent". */
  title: string;
  trigger: string;
  input: string;
  action: string;
  output: string;
  handoff: string;
  /** "Who does what", if the file has it. */
  roles: string | null;
}

export interface AgentProblem {
  at: string;
  message: string;
}

export const AGENT_NAME = /^[a-z0-9][a-z0-9-]{0,62}$/;

/** Parse an agent file. Never throws: what does not fit is reported. */
export function parseAgentDefinition(
  name: string,
  markdown: string,
): { definition: AgentDefinition | null; problems: AgentProblem[] } {
  const problems: AgentProblem[] = [];
  if (!AGENT_NAME.test(name)) {
    return {
      definition: null,
      problems: [
        { at: "name", message: `"${name}" is not an agent name: use lowercase letters, digits and hyphens.` },
      ],
    };
  }
  const lines = normalise(markdown).split("\n");
  const all = headings(lines);
  const title = all.find((h) => h.level === 1)?.text ?? name;
  const sections = all.filter((h) => h.level === 2);
  const parts = new Map<string, string>();
  sections.forEach((h, i) => {
    const key = h.text.trim().toLowerCase();
    const body = block(lines.slice(h.line + 1, sections[i + 1]?.line ?? lines.length));
    if (parts.has(key)) problems.push({ at: key, message: `"${h.text}" appears more than once.` });
    else parts.set(key, body);
  });
  for (const part of AGENT_PARTS) {
    if (!parts.get(part)?.trim())
      problems.push({
        at: part,
        message: `The "${part[0]!.toUpperCase()}${part.slice(1)}" section is missing or empty.`,
      });
  }
  for (const key of parts.keys()) {
    if (!(AGENT_PARTS as readonly string[]).includes(key) && key !== "who does what") {
      problems.push({ at: key, message: `"${key}" is not a section of an agent definition; it is ignored.` });
    }
  }
  const missing = problems.some(
    (p) => (AGENT_PARTS as readonly string[]).includes(p.at) && p.message.includes("missing"),
  );
  if (missing) return { definition: null, problems };
  return {
    definition: {
      name,
      title,
      trigger: parts.get("trigger")!,
      input: parts.get("input")!,
      action: parts.get("action")!,
      output: parts.get("output")!,
      handoff: parts.get("handoff")!,
      roles: parts.get("who does what") ?? null,
    },
    problems,
  };
}

export type AgentLoadResult =
  | { ok: true; definition: AgentDefinition; problems: AgentProblem[] }
  | { ok: false; reason: "not_found" | "invalid"; problems: AgentProblem[] };

/**
 * Read `.grain/agents/<name>.md` from a source that reads the analytics repo's default branch.
 */
export async function loadAgentDefinition(source: ConfigSource, name: string): Promise<AgentLoadResult> {
  if (!AGENT_NAME.test(name)) {
    return {
      ok: false,
      reason: "invalid",
      problems: [{ at: "name", message: `"${name}" is not an agent name.` }],
    };
  }
  const path = `.grain/agents/${name}.md`;
  const text = await source.readFile(path);
  if (text === null)
    return {
      ok: false,
      reason: "not_found",
      problems: [{ at: "file", message: `${path} is not in the analytics repo.` }],
    };
  if (text.length > 64 * 1024)
    return {
      ok: false,
      reason: "invalid",
      problems: [{ at: "file", message: `${path} is larger than 64 KB.` }],
    };
  const { definition, problems } = parseAgentDefinition(name, text);
  return definition ? { ok: true, definition, problems } : { ok: false, reason: "invalid", problems };
}
