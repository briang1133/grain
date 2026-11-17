import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import { describe, expect, it } from "vitest";
import { parseModelLayout } from "../models/layout.ts";
import { entryFor, joinChanges, layoutBlock, layoutEntry, splitChanges } from "./layouts.ts";

const examples = join(import.meta.dirname, "../../../../examples/sample-issue");
const layout = parseModelLayout(parse(readFileSync(join(examples, "layout.yml"), "utf8"))).layout!;

const CHANGES = `Add pipelines/mart_payer_adjudication_monthly.sql. [R1]

### Model \`mart_payer_adjudication_monthly\`

${layoutBlock(layout)}

Also update the README.

\`\`\`yaml grain-model
name: [broken
\`\`\``;

describe("Proposed changes as prose and layouts", () => {
  it("takes each layout and its heading out of the prose, and keeps invalid YAML as written", () => {
    const { prose, layouts } = splitChanges(CHANGES);
    expect(prose).toBe("Add pipelines/mart_payer_adjudication_monthly.sql. [R1]\n\nAlso update the README.");
    expect(layouts).toHaveLength(2);
    expect(layouts[0]!.layout).toEqual(layout);
    expect(layouts[1]).toMatchObject({ yaml: "name: [broken", layout: null });
    expect(layouts[1]!.problems[0]).toMatch(/^is not valid YAML/);
  });

  it("puts them back as the design agent writes them, so a second split gives the same", () => {
    const { prose, layouts } = splitChanges(CHANGES);
    const joined = joinChanges(prose, layouts);
    expect(
      joined.startsWith(
        "Add pipelines/mart_payer_adjudication_monthly.sql. [R1]\n\nAlso update the README.\n\n### Model `mart_payer_adjudication_monthly`\n\n```yaml grain-model\nname: mart_payer_adjudication_monthly",
      ),
    ).toBe(true);
    expect(joined).toContain("### Model `unnamed`\n\n```yaml grain-model\nname: [broken\n```");
    expect(splitChanges(joined)).toEqual({ prose, layouts });
  });

  it("reads YAML a person typed, and turns a form's layout into an entry", () => {
    expect(layoutEntry("")).toMatchObject({ layout: null });
    expect(layoutEntry("name: x")).toMatchObject({
      layout: null,
      problems: expect.arrayContaining([expect.stringMatching(/^description/)]),
    });
    const e = entryFor(layout);
    expect(layoutEntry(e.yaml).layout).toEqual(layout);
  });
});
