import type { AddressInfo } from "node:net";
import { parseGrainConfig } from "@grain/core";
import { dashboardBlock, emptyTrd, renderTrd } from "@grain/core/documents";
import { parseDashboardSpec } from "@grain/core/dashboards";
import { createIssue, listEvents, saveDraft, type SqlClient } from "@grain/db";
import type { SpecRepo, WriteRequest } from "@grain/github";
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
/** The dev dashboard's draft as the workspace returns it, by ID. */
let drafts: Map<string, string>;
let writes: WriteRequest[];

const repo: SpecRepo = {
  readFile: async (p, branch) => {
    const content = files.get(`${branch}:${p}`);
    return content === undefined ? null : { content, sha: "x" };
  },
  listFiles: async () => [],
  ensureBranch: async () => ({ created: false }),
  writeFile: async (w) => {
    writes.push(w);
    if (w.sha !== "x") return { state: "conflict" };
    files.set(`${w.branch}:${w.path}`, w.content);
    return {
      state: "committed",
      commitSha: "c1",
      blobSha: "b1",
      commitUrl: "https://github.com/acme/analytics/commit/c1",
    };
  },
};

beforeEach(async () => {
  client = (await memoryDatabase()).client;
  files = new Map();
  listed = [];
  listFails = false;
  drafts = new Map();
  writes = [];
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
        const draft = /^\/api\/2\.0\/lakeview\/dashboards\/([^/?]+)$/.exec(path);
        if (method === "GET" && draft) return { serialized_dashboard: drafts.get(draft[1]!) } as T;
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
    drafts.set("01ef", files.get(`grain/gr-1:${PATH}`)!);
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
      edited: [],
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
  describe("pulling an edit made in the editor", () => {
    const branchFile = () =>
      file([widget("payer", "Payer", "filter-multi-select", [["payer_name", "`payer_name`"]])]);
    /** The editor's save: the payer filter plus a new table, and the catalog and schema the API adds. */
    const editorFile = (
      extraWidget = widget("top", "Top payers", "table", [["payer_name", "`payer_name`"]]),
    ) => {
      const doc = JSON.parse(
        file([
          widget("payer", "Payer", "filter-multi-select", [["payer_name", "`payer_name`"]]),
          extraWidget,
        ]),
      );
      doc.datasets[0].catalog = "workspace";
      doc.datasets[0].schema = "grain_dev_gr_1";
      return JSON.stringify(doc);
    };
    const pull = async (name = "claims", user: string | null = ANA) => {
      const res = await fetch(`${base}/api/issues/GR-1/dashboards/${name}/pull`, {
        method: "POST",
        headers: user ? { "x-forwarded-email": user } : {},
      });
      return { status: res.status, body: (await res.json()) as Record<string, any> };
    };
    beforeEach(async () => {
      await withSpec();
      files.set(`main:${PATH}`, file([]));
      files.set(`grain/gr-1:${PATH}`, branchFile());
      listed = [{ dashboard_id: "01ef", display_name: "[GR-1] Claims explorer", lifecycle_state: "ACTIVE" }];
    });

    it("lists what the editor changed, ignoring the catalog and schema the API writes", async () => {
      drafts.set("01ef", editorFile());
      const d = (await get()).body.dashboards[0];
      expect(d.edited).toEqual([
        expect.objectContaining({ change: "added", what: "widget", name: "Top payers" }),
      ]);
    });

    it("commits the cleaned file to the issue branch in the person's name and logs the decision", async () => {
      drafts.set("01ef", editorFile());
      const { status, body } = await pull();
      expect(status).toBe(200);
      expect(body).toMatchObject({
        commit: "c1",
        changes: [expect.objectContaining({ name: "Top payers" })],
      });
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({ path: PATH, branch: "grain/gr-1", sha: "x" });
      expect(writes[0]!.message).toMatch(
        /^GR-1: pull the dev dashboard edits into databricks\/claims\.lvdash\.json/,
      );
      const written = JSON.parse(writes[0]!.content);
      expect(written.datasets[0]).not.toHaveProperty("catalog");
      expect(written.datasets[0]).not.toHaveProperty("schema");
      const { events } = await listEvents(client, 1);
      expect(events.find((e) => e.type === "dashboard.pulled")).toMatchObject({
        actorType: "user",
        actor: ANA,
        payload: { dashboard: "claims", path: PATH, dashboardId: "01ef", commit: "c1" },
      });
      // Now the branch matches the editor, so there is nothing left to pull.
      expect((await get()).body.dashboards[0].edited).toEqual([]);
      expect((await pull()).status).toBe(409);
    });

    it("refuses an edit that would read the same place in dev and prod", async () => {
      const doc = JSON.parse(editorFile());
      doc.datasets[0].queryLines = ["SELECT payer_name, paid FROM workspace.dental_claims.fact_claim"];
      drafts.set("01ef", JSON.stringify(doc));
      const { status, body } = await pull();
      expect(status).toBe(422);
      expect(body.problems).toEqual([
        "dataset Claims reads workspace.dental_claims.fact_claim; name the table without catalog or schema",
      ]);
      expect(writes).toEqual([]);
    });

    it("needs a signed-in user, a dashboard the TRD names and a dev dashboard", async () => {
      expect((await pull("claims", null)).status).toBe(401);
      expect((await pull("nope")).status).toBe(404);
      listed = [];
      expect((await pull()).body.error).toMatch(/no dev dashboard \[GR-1\] Claims explorer/);
    });
  });
});
