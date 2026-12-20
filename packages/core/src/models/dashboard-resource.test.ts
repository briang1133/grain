import { describe, expect, it } from "vitest";
import { parse } from "yaml";
import { dashboardResource, existingDashboardResource, warehouseVariable } from "./dashboard-resource.ts";

describe("the prod resource for a dashboard", () => {
  it("finds the resource that already deploys a file", () => {
    const files = [
      {
        path: "resources/a.yml",
        content: "resources:\n  dashboards:\n    a:\n      file_path: ../databricks/a.lvdash.json\n",
      },
      { path: "resources/b.yml", content: "resources:\n  pipelines: {}\n" },
    ];
    expect(existingDashboardResource(files, "databricks/a.lvdash.json")).toBe("resources/a.yml");
    expect(existingDashboardResource(files, "databricks/ab.lvdash.json")).toBeNull();
  });

  it("uses the bundle's warehouse lookup variable when there is one", () => {
    const yml = "variables:\n  warehouse_id:\n    lookup:\n      warehouse: Serverless Starter Warehouse\n";
    expect(warehouseVariable(yml, "serverless starter warehouse")).toBe("warehouse_id");
    expect(warehouseVariable(yml, "other")).toBeNull();
    expect(warehouseVariable(": [", "x")).toBeNull();
  });

  it("declares the dashboard for the prod target only, on prod's catalog and schema", () => {
    const text = dashboardResource({
      name: "payer_scorecard",
      title: 'Payer "scorecard"',
      resourcesDir: "resources",
      dashboardFile: "databricks/payer_scorecard.lvdash.json",
      prod: { catalog: "workspace", schema: "dental_claims" },
      warehouse: { variable: "warehouse_id" },
    });
    expect(parse(text)).toEqual({
      targets: {
        prod: {
          resources: {
            dashboards: {
              payer_scorecard: {
                display_name: 'Payer "scorecard"',
                file_path: "../databricks/payer_scorecard.lvdash.json",
                warehouse_id: "${var.warehouse_id}",
                dataset_catalog: "workspace",
                dataset_schema: "dental_claims",
                embed_credentials: false,
              },
            },
          },
        },
      },
    });
  });
});
