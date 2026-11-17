// Model layouts inside a TRD (issues #27 and #28, decision 51). Each new or changed model's layout
// is a fenced YAML block in "Proposed changes", opened with ```yaml grain-model, so the TRD stays
// one reviewable file and the layout sits next to the prose that explains it. The block is data:
// parsed as plain YAML and validated strictly.
import { parse, stringify } from "yaml";
import { parseModelLayout, testedRequirements, type ModelLayout } from "../models/layout.ts";
import type { Criterion, Trd, TrdProblem } from "./trd.ts";

export const LAYOUT_INFO = "yaml grain-model";

export interface LayoutBlock {
  layout: ModelLayout | null;
  /** Where the block is in the section, counted from 1, for problems. */
  index: number;
  problems: string[];
}

const OPEN = /^ {0,3}(`{3,}|~{3,})\s*yaml\s+grain-model\s*$/;

/** The layout blocks in a piece of Markdown, in order. Never throws. */
export function layoutBlocks(markdown: string): LayoutBlock[] {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const blocks: LayoutBlock[] = [];
  for (let i = 0; i < lines.length; i++) {
    const open = OPEN.exec(lines[i]!);
    if (!open) continue;
    const fence = open[1]!;
    let end = i + 1;
    while (end < lines.length && !lines[end]!.trim().startsWith(fence[0]!.repeat(fence.length))) end++;
    const yaml = lines.slice(i + 1, end).join("\n");
    const index = blocks.length + 1;
    i = end;
    let raw: unknown;
    try {
      raw = parse(yaml, { maxAliasCount: 10, uniqueKeys: true, customTags: [] });
    } catch (err) {
      blocks.push({
        layout: null,
        index,
        problems: [`is not valid YAML: ${(err as Error).message.split("\n")[0]}`],
      });
      continue;
    }
    const { layout, problems } = parseModelLayout(raw);
    blocks.push({ layout, index, problems: problems.map((p) => `${p.at}: ${p.message}`) });
  }
  return blocks;
}

/** A layout as the block the TRD holds. */
export function layoutBlock(layout: ModelLayout): string {
  return ["```" + LAYOUT_INFO, stringify(layout, { lineWidth: 0 }).trimEnd(), "```"].join("\n");
}

/**
 * Problems with the TRD's model layouts: a block that does not parse, a test that names a
 * requirement the PRD does not have, two layouts for one model, and, when the PRD is known, a
 * requirement no layout tests (M2 criterion 3).
 */
export function checkLayouts(trd: Trd, prdRequirements?: readonly Criterion[]): TrdProblem[] {
  const blocks = layoutBlocks(trd.changes);
  if (blocks.length === 0) return [];
  const problems: TrdProblem[] = [];
  const names = new Set<string>();
  const tested = new Set<string>();
  for (const b of blocks) {
    for (const p of b.problems)
      problems.push({ severity: "error", at: "changes", message: `Model layout ${b.index} ${p}` });
    if (!b.layout) continue;
    if (names.has(b.layout.name)) {
      problems.push({ severity: "error", at: "changes", message: `${b.layout.name} has two model layouts.` });
    }
    names.add(b.layout.name);
    for (const id of testedRequirements(b.layout)) tested.add(id);
  }
  if (prdRequirements) {
    const ids = new Set(prdRequirements.map((r) => r.id));
    for (const id of [...tested].toSorted()) {
      if (!ids.has(id))
        problems.push({
          severity: "error",
          at: id,
          message: `A model layout tests ${id}, which is not in the PRD.`,
        });
    }
    for (const r of prdRequirements) {
      if (!tested.has(r.id)) {
        problems.push({ severity: "error", at: r.id, message: `${r.id} has no test in any model layout.` });
      }
    }
  }
  return problems;
}
