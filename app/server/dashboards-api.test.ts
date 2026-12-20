import type { AddressInfo } from "node:net";
import { parseGrainConfig } from "@grain/core";
import { dashboardBlock, emptyTrd, renderTrd } from "@grain/core/documents";
import { parseDashboardSpec } from "@grain/core/dashboards";
import { createIssue, saveDraft, type SqlClient } from "@grain/db";
import type { SpecRepo } from "@grain/github";
import express from "express";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { registerDashboardRoutes, workspaceUrlFrom } from "./dashboards-api.ts";
import { memoryDatabase } from "./testing.ts";

const ANA = "ana@example.com";
const CONFIG = parseGrainConfig(
  `platform: databricks
analytical:
  warehouse: starter
  environments:
    dev: { catalog: workspace }
    prod: { catalog: workspace, schema: dental_claims }
engine: lakeflow
git: { provider: github, repo: acme/analytics }
secrets: { scope: grain, github_app_key: key }
paths: { dashboards: databricks }
`,
  { knownEngines: ["lakeflow"] },
);
if (!CONFIG.ok) throw new Error("bad test config");

const widget = (name: string, title: string, type: string, fields: [string, string][]) => ({
  widget: {
    name,
    queries: [
      {
        name: "main_query",
        query: { datasetName: "claims", fields: fields.map(([n, expression]) => ({ name: n, expression })) },
      },
    ],
    spec: { widgetType: type, frame: { title } },
  },
  position: { x: 0, y: 0, width: 2, height: 2 },
});
const file = (extra: unknown[]) =>
  JSON.stringify({
    datasets: [
      { name: "claims", displayName: "Claims", queryLines: ["SELECT payer_name, paid FROM fact_claim"] },
    ],
    pages: [
      {
        name: "p1",
        displayName: "Overview",
        layout: [widget("paid", "Paid by payer", "table", [["payer_name", "`payer_name`"]]), ...extra],
      },
    ],
  });
const PATH = "databricks/claims.lvdash.json";
const SPEC = parseDashboardSpec({
  name: "claims",
  title: "Claims explorer",
  widgets: [
    {
      page: "Overview",
      title: "Payer",
      change: "add",
      type: "filter-multi-select",
      dataset: "claims",
      fields: ["payer_name"],
      requirements: ["R1"],
    },
  ],
}).spec!;

let base: string;
let close: () => void;
let client: SqlClient;
let files: Map<string, string>;
let listed: { dashboard_id: string; display_name: string; lifecycle_state: string }[];
let listFails: boolean;

const repo: SpecRepo = {
  readFile: async (p, branch) => {
    const content = files.get(`${branch}:${p}`);
    return content === undefined ? null : { content, sha: "x" };
  },
  listFiles: async () => [],
  ensureBranch: async () => ({ created: false }),
  writeFile: async () => {
    throw new Error("never");
  },
};

beforeEach(async () => {
  client = (await memoryDatabase()).client;
  files = new Map();
  listed = [];
  listFails = false;
  const app = express();
  registerDashboardRoutes(app, {
    db: client,
    databaseReady: () => true,
    config: async () => ({ ok: true, config: CONFIG.config }),
    specRepo: () => repo,
    workspace: {
      call: async <T>(method: string, path: string): Promise<T> => {
        if (method === "GET" && path.startsWith("/api/2.0/lakeview/dashboards?")) {
          if (listFails) throw new Error("PERMISSION_DENIED: no");
          return { dashboards: listed } as T;
        }
        throw new Error(`unexpected ${method} ${path}`);
      },
    },
    workspaceUrl: "https://dbc-1.cloud.databricks.com",
  });
  const server = app.listen(0);
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  close = () => server.close();
  await createIssue(client, ANA, "acme/analytics", { title: "Payer filter", kind: "dashboard" });
});
afterEach(() => close());

const get = async (key = "GR-1", user: string | null = ANA) => {
  const res = await fetch(`${base}/api/issues/${key}/dashboards`, {
    headers: user ? { "x-forwarded-email": user } : {},
  });
  return { status: res.status, body: (await res.json()) as Record<string, any> };
};
const withSpec = () =>
  saveDraft(
    client,
    ANA,
    1,
    "trd",
    0,
    renderTrd(
      { ...emptyTrd(), changes: `Add a payer filter.\n\n${dashboardBlock(SPEC)}` },
      "GR-1",
      "Payer filter",
    ),
  );

describe("the dashboards on Verify", () => {
  it("makes a workspace URL from the host Databricks Apps sets", () => {
    expect(workspaceUrlFrom("dbc-1.cloud.databricks.com")).toBe("https://dbc-1.cloud.databricks.com");
    expect(workspaceUrlFrom("https://dbc-1.cloud.databricks.com/")).toBe(
      "https://dbc-1.cloud.databricks.com",
    );
    expect(workspaceUrlFrom(undefined)).toBeNull();
  });

  it("needs a signed-in user and a real issue", async () => {
    expect((await get("GR-1", null)).status).toBe(401);
    expect((await get("GR-9")).status).toBe(404);
  });

  it("is empty when the TRD has no dashboard spec", async () => {
    expect((await get()).body).toEqual({ dashboards: [], warning: null });
  });

  it("lists what the branch changes, what the spec still asks for, and links the dev dashboard", async () => {
    await withSpec();
    files.set(`main:${PATH}`, file([]));
    files.set(
      `grain/gr-1:${PATH}`,
      file([widget("payer", "Payer", "filter-multi-select", [["payer_name", "`payer_name`"]])]),
    );
    listed = [
      { dashboard_id: "01ef", display_name: "[GR-1] Claims explorer", lifecycle_state: "ACTIVE" },
      { dashboard_id: "02ef", display_name: "[GR-1] Old", lifecycle_state: "TRASHED" },
    ];
    const { status, body } = await get();
    expect(status).toBe(200);
    expect(body.warning).toBeNull();
    expect(body.dashboards).toHaveLength(1);
    const d = body.dashboards[0];
    expect(d).toMatchObject({
      name: "claims",
      title: "Claims explorer",
      path: PATH,
      onBranch: true,
      onMain: true,
      unmet: [],
      problems: [],
      dev: {
        id: "01ef",
        name: "[GR-1] Claims explorer",
        url: "https://dbc-1.cloud.databricks.com/dashboardsv3/01ef/published",
      },
    });
    expect(d.changes).toEqual([expect.objectContaining({ change: "added", what: "filter", name: "Payer" })]);
  });

  it("says what is not built yet, and still answers when the workspace cannot list dashboards", async () => {
    await withSpec();
    listFails = true;
    const { body } = await get();
    expect(body.warning).toMatch(/did not list the dev dashboards: PERMISSION_DENIED/);
    expect(body.dashboards[0]).toMatchObject({ onBranch: false, onMain: false, changes: [], dev: null });
  });
});
