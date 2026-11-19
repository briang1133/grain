// A data diff in plain language (issue #31, decision 56): one sentence per model, what changed first.
import type { DiffResult } from "../engine.ts";

const n = (v: number) => v.toLocaleString("en-US");
/** A total for reading: whole numbers as they are, others to two places. */
const total = (v: number | null) =>
  v === null ? "none" : Number.isInteger(v) ? n(v) : v.toLocaleString("en-US", { maximumFractionDigits: 2 });
const signed = (v: number) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${total(Math.abs(v))}`;
const rows = (v: number | null) => (v === null ? "no" : n(v)) + (v === 1 ? " row" : " rows");

/** The columns whose values changed, with how their totals moved when they have totals. */
function changedColumns(d: DiffResult): string[] {
  const changed = d.columns.filter((c) => (c.changed ?? 0) > 0);
  return changed.map((c) => {
    const delta =
      c.baseTotal !== null && c.issueTotal !== null && c.baseTotal !== c.issueTotal
        ? `, total ${total(c.baseTotal)} → ${total(c.issueTotal)} (${signed(c.issueTotal - c.baseTotal)})`
        : "";
    // With one changed column, every changed row is in it: say the count once.
    return changed.length === 1 ? `${c.name}${delta}` : `${c.name} in ${rows(c.changed)}${delta}`;
  });
}

export function describeDiff(d: DiffResult): string {
  const name = d.asset.name;
  if (d.status === "failed") return `${name}: the comparison failed. ${d.detail ?? ""}`.trim();
  if (d.status === "new") return `${name} is new: ${rows(d.issueRows)}, nothing on main to compare with.`;
  if (d.status === "duplicate_keys")
    return `${name}: ${d.detail ?? "keys are not unique"} ${rows(d.baseRows)} on main, ${rows(d.issueRows)} in the issue.`;

  const size =
    d.baseRows === d.issueRows
      ? `${rows(d.issueRows)} on both sides`
      : `${rows(d.baseRows)} on main, ${rows(d.issueRows)} in the issue`;
  const moved = [
    d.added > 0 ? `${n(d.added)} added` : "",
    d.removed > 0 ? `${n(d.removed)} removed` : "",
  ].filter(Boolean);
  const columns = changedColumns(d);
  const structure = [
    ...d.columns.filter((c) => c.on === "issue").map((c) => `new column ${c.name}`),
    ...d.columns.filter((c) => c.on === "base").map((c) => `column ${c.name} removed`),
  ];
  if (moved.length === 0 && d.changed === 0 && structure.length === 0)
    return `${name}: no difference from main's version (${size}).`;
  const parts = [`${name}: ${size}`];
  if (moved.length > 0) parts.push(moved.join(", "));
  if (d.changed > 0)
    parts.push(
      `${n(d.changed)} changed${columns.length === 1 ? `, all in ${columns[0]}` : columns.length > 1 ? `: ${columns.join("; ")}` : ""}`,
    );
  if (structure.length > 0) parts.push(structure.join(", "));
  return `${parts.join("; ")}.`;
}

/** Whether a person should look: anything other than "no difference". */
export const diffChangesNumbers = (d: DiffResult) =>
  d.status !== "compared" ||
  d.added > 0 ||
  d.removed > 0 ||
  d.changed > 0 ||
  d.columns.some((c) => c.on !== "both");
