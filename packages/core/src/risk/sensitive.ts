// The sensitive data scan (M5 task 7, decision 91): a Verify gate that looks for personal data in
// each changed model a layout does not declare as sensitive. Two checks, both plain rules, no model:
// a column's name, and the values the built model holds in the issue's dev schema. A model whose
// `grain.sensitivity` is confidential or restricted has declared what it holds, so it is not flagged.
import type { Finding } from "../documents/standards.ts";

export interface SensitiveRule {
  /** `sensitive-data/<id>`, the rule a finding cites. */
  id: string;
  /** What the data is, as in "looks like <label>". */
  label: string;
  /** A column name that suggests the data. Names are lowercase with underscores. */
  name: RegExp;
  /** A Databricks RLIKE pattern that matches a value of the data, for STRING columns. */
  value?: string;
}

/** Whole words in a snake_case name: `(^|_)word($|_)`. */
const word = (alternatives: string) => new RegExp(`(^|_)(${alternatives})($|_)`);

export const SENSITIVE_RULES: readonly SensitiveRule[] = [
  {
    id: "sensitive-data/ssn",
    label: "a social security or tax id number",
    name: word("ssn|social_security|social_security_number|tax_id|tin"),
    value: "^[0-9]{3}-?[0-9]{2}-?[0-9]{4}$",
  },
  {
    id: "sensitive-data/email",
    label: "an email address",
    name: word("email|e_mail|email_address"),
    value: "^[^@ ]+@[^@ ]+\\.[A-Za-z]{2,}$",
  },
  {
    id: "sensitive-data/phone",
    label: "a phone number",
    name: word("phone|phone_number|mobile|telephone|fax"),
    value: "^\\+?1?[ .-]?\\(?[0-9]{3}\\)?[ .-]?[0-9]{3}[ .-]?[0-9]{4}$",
  },
  {
    id: "sensitive-data/birth-date",
    label: "a date of birth",
    name: word("dob|birth_date|birthdate|date_of_birth|birthday"),
  },
  {
    id: "sensitive-data/person-name",
    label: "a person's name",
    name: word("first_name|last_name|middle_name|full_name|patient_name|member_name|subscriber_name"),
  },
  {
    id: "sensitive-data/address",
    label: "a street address",
    name: word("street|street_address|address_line_1|address_line_2|address_1|address_2|home_address"),
  },
  {
    id: "sensitive-data/person-id",
    label: "an identifier of a patient or member",
    name: /(^|_)(patient|member|subscriber|beneficiary)_(id|number|key)$|(^|_)(mrn|medical_record_number)($|_)/,
  },
];

export const SENSITIVE_LEVELS = new Set(["confidential", "restricted"]);

/** At most this many rows of each model are read for the value check. */
export const SCAN_ROWS = 10_000;

export interface ScannedColumn {
  name: string;
  type: string;
}

/** The model file as the scan reads it: its columns with their lines, and its declared sensitivity. */
export interface ScannedModel {
  name: string;
  path: string;
  columns: (ScannedColumn & { line: number; quote: string })[];
  /** `grain.sensitivity` from the TBLPROPERTIES, or null when the file has none. */
  sensitivity: string | null;
  /** The line of the TBLPROPERTIES, where the fix goes; null when there is none. */
  propertiesLine: number | null;
}

/** Read the columns and sensitivity from a pipeline file Grain generated (or one written like it). */
export function scanModelFile(
  name: string,
  path: string,
  sql: string,
  columns: ScannedColumn[],
): ScannedModel {
  const lines = sql.split("\n");
  const located = columns.map((c) => {
    const at = lines.findIndex((l) => new RegExp(`^\\s*\`?${c.name}\`?\\s+`, "i").test(l));
    return { ...c, line: at === -1 ? 0 : at + 1, quote: at === -1 ? c.name : lines[at]!.trim() };
  });
  const propertiesAt = lines.findIndex((l) => /^\s*TBLPROPERTIES\b/i.test(l));
  const sensitivity = /'grain\.sensitivity'\s*=\s*'([a-z]+)'/i.exec(sql)?.[1]?.toLowerCase() ?? null;
  return {
    name,
    path,
    columns: located,
    sensitivity,
    propertiesLine: propertiesAt === -1 ? null : propertiesAt + 1,
  };
}

/** The rules a column's name matches. */
export const nameMatches = (column: string): SensitiveRule[] =>
  SENSITIVE_RULES.filter((r) => r.name.test(column.toLowerCase()));

/** The value checks to run: one per STRING column and rule with a value pattern. */
export function valueChecks(model: ScannedModel): { column: string; rule: SensitiveRule; alias: string }[] {
  const out: { column: string; rule: SensitiveRule; alias: string }[] = [];
  for (const c of model.columns) {
    if (c.type.toUpperCase() !== "STRING") continue;
    for (const rule of SENSITIVE_RULES) {
      if (!rule.value) continue;
      out.push({ column: c.name, rule, alias: `c${out.length}` });
    }
  }
  return out;
}

const sqlString = (s: string) => `'${s.replaceAll("\\", "\\\\").replaceAll("'", "\\'")}'`;
const quoteName = (s: string) => `\`${s.replaceAll("`", "``")}\``;

/** One query that counts, in the first SCAN_ROWS rows, the values each check matches. */
export function valueScanStatement(
  table: { catalog: string; schema: string; name: string },
  checks: { column: string; rule: SensitiveRule; alias: string }[],
): string {
  const counts = checks.map(
    (c) => `count_if(${quoteName(c.column)} RLIKE ${sqlString(c.rule.value!)}) AS ${c.alias}`,
  );
  const from = [table.catalog, table.schema, table.name].map(quoteName).join(".");
  return `SELECT count(*) AS scanned, ${counts.join(", ")} FROM (SELECT * FROM ${from} LIMIT ${SCAN_ROWS})`;
}

/**
 * The findings for one model: each column whose name or values look like personal data, when the
 * model does not declare itself confidential or restricted. `hits` maps a value check's alias to its count.
 */
export function sensitiveFindings(
  model: ScannedModel,
  checks: { column: string; rule: SensitiveRule; alias: string }[],
  hits: Record<string, number>,
  scanned: number,
): Finding[] {
  if (model.sensitivity && SENSITIVE_LEVELS.has(model.sensitivity)) return [];
  const declared = model.sensitivity ?? "not set";
  const fix = `Mark the model confidential or restricted ('grain.sensitivity' in its TBLPROPERTIES and in the TRD's layout), or leave the column out.`;
  const findings: Finding[] = [];
  const seen = new Set<string>();
  const add = (column: (typeof model.columns)[number], rule: SensitiveRule, why: string) => {
    const key = `${column.name}|${rule.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({
      path: model.path,
      line: column.line,
      rule: rule.id,
      quote: column.quote,
      message: `${column.name} ${why} ${rule.label}, but ${model.name}'s sensitivity is ${declared}.`,
      fix,
    });
  };
  for (const column of model.columns) {
    for (const rule of nameMatches(column.name)) add(column, rule, "is named like");
    for (const check of checks.filter((c) => c.column === column.name)) {
      const n = hits[check.alias] ?? 0;
      if (n > 0)
        add(
          column,
          check.rule,
          `has ${n.toLocaleString("en-US")} of ${scanned.toLocaleString("en-US")} values scanned that look like`,
        );
    }
  }
  return findings;
}
