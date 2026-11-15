// Small, dependency-free helpers for Grain's spec files. Spec text comes from the analytics repo
// and from people: it is data, parsed by structure only and never executed or interpreted.

export interface Heading {
  level: number;
  text: string;
  /** Zero-based line index. */
  line: number;
}

/** ATX headings outside fenced code blocks. */
export function headings(lines: readonly string[]): Heading[] {
  const found: Heading[] = [];
  let fence: string | null = null;
  lines.forEach((raw, line) => {
    const fenceMatch = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (fenceMatch) {
      const marker = fenceMatch[1]!;
      if (fence === null) fence = marker[0]!.repeat(marker.length);
      else if (marker[0] === fence[0] && marker.length >= fence.length) fence = null;
      return;
    }
    if (fence !== null) return;
    const match = /^ {0,3}(#{1,6})[ \t]+(.*?)[ \t]*#*[ \t]*$/.exec(raw);
    if (match) found.push({ level: match[1]!.length, text: match[2]!.trim(), line });
  });
  return found;
}

/** Lines joined back, with leading and trailing blank lines removed. */
export function block(lines: readonly string[]): string {
  let start = 0;
  let end = lines.length;
  while (start < end && lines[start]!.trim() === "") start++;
  while (end > start && lines[end - 1]!.trim() === "") end--;
  return lines.slice(start, end).join("\n");
}

/** Line endings normalised to \n, without a byte order mark. */
export const normalise = (text: string) => text.replace(/^﻿/, "").replace(/\r\n?/g, "\n");

/** Single-line text for a heading: newlines folded into spaces. */
export const oneLine = (text: string) => text.replace(/\s*\n\s*/g, " ").trim();

/**
 * Headings in `text` shallower than `level` pushed down to `level`, so prose written inside a
 * section cannot start a new section of the file.
 */
export function demoteHeadings(text: string, level: number): string {
  const lines = normalise(text).split("\n");
  for (const h of headings(lines)) {
    if (h.level < level) lines[h.line] = `${"#".repeat(level)} ${h.text}`;
  }
  return lines.join("\n");
}
