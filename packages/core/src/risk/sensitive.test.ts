import { describe, expect, it } from "vitest";
import {
  nameMatches,
  scanModelFile,
  sensitiveFindings,
  valueChecks,
  valueScanStatement,
} from "./sensitive.ts";

const SQL = (sensitivity: string) => `-- mart_members: members
CREATE OR REFRESH MATERIALIZED VIEW mart_members (
  member_id STRING COMMENT 'The member.',
  contact STRING COMMENT 'How to reach them.',
  paid_amount DECIMAL(18,2) COMMENT 'Paid.'
)
COMMENT 'Members.'
TBLPROPERTIES ('grain.layer' = 'mart', 'grain.sensitivity' = '${sensitivity}')
AS
SELECT 1`;
const COLUMNS = [
  { name: "member_id", type: "STRING" },
  { name: "contact", type: "STRING" },
  { name: "paid_amount", type: "DECIMAL(18,2)" },
];

describe("the sensitive data scan", () => {
  it("matches column names that suggest personal data, as whole words", () => {
    expect(nameMatches("patient_ssn").map((r) => r.id)).toEqual(["sensitive-data/ssn"]);
    expect(nameMatches("member_id").map((r) => r.id)).toEqual(["sensitive-data/person-id"]);
    expect(nameMatches("payer_organization_id")).toEqual([]);
    expect(nameMatches("lesson_count")).toEqual([]);
    expect(nameMatches("dob").map((r) => r.id)).toEqual(["sensitive-data/birth-date"]);
  });

  it("reads each column's line and the model's declared sensitivity from its file", () => {
    const model = scanModelFile("mart_members", "pipelines/mart_members.sql", SQL("internal"), COLUMNS);
    expect(model.sensitivity).toBe("internal");
    expect(model.propertiesLine).toBe(8);
    expect(model.columns[1]).toMatchObject({
      name: "contact",
      line: 4,
      quote: "contact STRING COMMENT 'How to reach them.',",
    });
  });

  it("counts matching values of text columns in the first rows, in one query", () => {
    const model = scanModelFile("mart_members", "pipelines/mart_members.sql", SQL("internal"), COLUMNS);
    const checks = valueChecks(model);
    expect(checks.map((c) => `${c.column}:${c.rule.id}`)).toEqual([
      "member_id:sensitive-data/ssn",
      "member_id:sensitive-data/email",
      "member_id:sensitive-data/phone",
      "contact:sensitive-data/ssn",
      "contact:sensitive-data/email",
      "contact:sensitive-data/phone",
    ]);
    const sql = valueScanStatement(
      { catalog: "workspace", schema: "grain_dev_gr_1", name: "mart_members" },
      checks,
    );
    expect(sql).toContain("count_if(`contact` RLIKE '^[^@ ]+@[^@ ]+\\\\.[A-Za-z]{2,}$') AS c4");
    expect(sql).toContain("FROM (SELECT * FROM `workspace`.`grain_dev_gr_1`.`mart_members` LIMIT 10000)");
  });

  it("flags names and values in a model not marked sensitive, and nothing in one that is", () => {
    const internal = scanModelFile("mart_members", "pipelines/mart_members.sql", SQL("internal"), COLUMNS);
    const checks = valueChecks(internal);
    const findings = sensitiveFindings(internal, checks, { c4: 37 }, 500);
    expect(findings.map((f) => [f.line, f.rule, f.message])).toEqual([
      [
        3,
        "sensitive-data/person-id",
        "member_id is named like an identifier of a patient or member, but mart_members's sensitivity is internal.",
      ],
      [
        4,
        "sensitive-data/email",
        "contact has 37 of 500 values scanned that look like an email address, but mart_members's sensitivity is internal.",
      ],
    ]);
    expect(findings[0]!.fix).toContain("confidential or restricted");
    const declared = scanModelFile("mart_members", "pipelines/mart_members.sql", SQL("restricted"), COLUMNS);
    expect(sensitiveFindings(declared, checks, { c4: 37 }, 500)).toEqual([]);
  });
});
