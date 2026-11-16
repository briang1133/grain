// Writing SQL from layout data. Names are checked against the layout's patterns before they get
// here; text goes only into string literals, escaped, and into comments, kept on one line.
import { SOURCE_NAME, SQL_NAME } from "@grain/core";

/** A Databricks SQL string literal. Backslash is the escape character. */
export const literal = (text: string) =>
  `'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\r?\n/g, " ")}'`;

/** Text safe inside a `--` comment: one line. */
export const commentText = (text: string) => text.replace(/\s*\r?\n\s*/g, " ").trim();

export function ident(name: string): string {
  if (!SQL_NAME.test(name)) throw new Error(`"${name}" is not a name Grain writes into SQL.`);
  return name;
}

export function tableName(name: string): string {
  if (!SOURCE_NAME.test(name)) throw new Error(`"${name}" is not a table name Grain writes into SQL.`);
  return name;
}

/** A number for SQL, refusing anything that is not a finite number. */
export function numberLiteral(n: number): string {
  if (!Number.isFinite(n)) throw new Error(`${n} is not a finite number.`);
  return String(n);
}
