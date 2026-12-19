// Spike S4 (M4; docs/findings/m4-dashboard-docs.md, "Still open"): three things the dashboard docs
// do not settle, tried on the real workspace, as you, through the Databricks CLI.
//
// 1. Does a metric view dataset (`config.source`) with an unqualified name follow the dashboard's
//    dataset_catalog and dataset_schema?
// 2. Does a view in a dev schema stand in for a prod table of the same name in an unqualified SQL
//    dataset?
// 3. Which links open a dashboard's draft and its published version?
//
// It creates the schema `<catalog>.grain_m4_spike` with two objects whose names match prod's but
// which return no rows: a view `fact_claim` and a copy of the metric view `claims_trend_metrics`
// with `filter: 1 = 0`. It then creates two dashboards from one file, the same except for
// dataset_schema: one on the spike schema, one on prod. Each has a counter on the metric view and
// one on `fact_claim`. If the dev dashboard shows 0 and 0 and the prod one shows the real counts,
// both kinds of dataset follow the defaults. It publishes both and opens each link in a browser.
//
// Nothing in prod changes. `--clean` trashes the two dashboards and drops the spike schema.
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { promisify } from "node:util";
import { layoutFromMetricView, metricViewYaml } from "@grain/core/metric-views";
import { chromium } from "playwright";
import { homedir } from "node:os";
import { parse } from "yaml";

const run = promisify(execFile);
// Like env.ts, without the app: the spike talks to the workspace only.
const env = {
  statePath: process.env.GRAIN_E2E_STATE?.trim() || join(homedir(), ".grain-e2e", "session.json"),
  profile: process.env.DATABRICKS_CONFIG_PROFILE?.trim() || undefined,
  headed: process.env.GRAIN_E2E_HEADED === "1",
  resultsDir: process.env.GRAIN_E2E_RESULTS?.trim() || join(process.cwd(), "results"),
};
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const out = join(env.resultsDir, `m4-spike-${stamp}`);
mkdirSync(out, { recursive: true });
const profile = env.profile ? ["--profile", env.profile] : [];
const clean = process.argv.includes("--clean");
const SPIKE = "grain_m4_spike";
const VIEW = "claims_trend_metrics";
const TITLE = "Grain M4 spike";

interface Check {
  check: string;
  result: string;
  detail: string;
}
const checks: Check[] = [];
const record = (check: string, result: string, detail: string) => {
  checks.push({ check, result, detail });
  console.log(`${result.padEnd(7)} ${check}: ${detail}`);
};

/** A counter widget showing one field of a dataset. */
const counter = (name: string, dataset: string, expression: string, title: string, x: number) => ({
  position: { x, y: 0, width: 3, height: 3 },
  widget: {
    name,
    queries: [
      {
        name: "main_query",
        query: { datasetName: dataset, disaggregated: false, fields: [{ name: "value", expression }] },
      },
    ],
    spec: {
      version: 2,
      widgetType: "counter",
      encodings: { value: { fieldName: "value" } },
      frame: { showTitle: true, title },
    },
  },
});

async function cli<T>(args: string[], body?: unknown): Promise<T> {
  const full = body === undefined ? args : [...args, "--json", JSON.stringify(body)];
  const { stdout } = await run("databricks", [...full, ...profile], {
    timeout: 120_000,
    maxBuffer: 32 * 1024 * 1024,
  });
  return (stdout.trim() ? JSON.parse(stdout) : {}) as T;
}

async function host(): Promise<string> {
  const fromEnv = process.env.DATABRICKS_HOST?.trim();
  if (fromEnv) return fromEnv.replace(/\/+$/, "");
  const r = await cli<{ env?: Record<string, string> } & Record<string, string>>(["auth", "env"]);
  const h = r.env?.DATABRICKS_HOST ?? r.DATABRICKS_HOST;
  if (!h) throw new Error("Could not read the workspace URL; set DATABRICKS_HOST.");
  return (h.startsWith("http") ? h : `https://${h}`).replace(/\/+$/, "");
}

async function githubFile(repo: string, path: string): Promise<string> {
  let token = process.env.GITHUB_TOKEN?.trim();
  if (!token) token = (await run("gh", ["auth", "token"]).catch(() => ({ stdout: "" }))).stdout.trim();
  const res = await fetch(`https://api.github.com/repos/${repo}/contents/${path}?ref=main`, {
    headers: {
      Accept: "application/vnd.github.raw+json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (!res.ok) throw new Error(`GET ${repo}/${path}: HTTP ${res.status}`);
  return res.text();
}

async function main() {
  const repo = process.env.GRAIN_E2E_ANALYTICS_REPO?.trim();
  if (!repo) throw new Error("Set GRAIN_E2E_ANALYTICS_REPO to the analytics repo, as owner/name.");
  const config = parse(await githubFile(repo, ".grain/grain.yml")) as {
    analytical: { warehouse: string; environments: { prod: { catalog: string; schema: string } } };
    paths?: { metric_views?: string };
  };
  const { catalog, schema: prod } = config.analytical.environments.prod;
  const warehouses =
    (await cli<{ warehouses?: { id: string; name: string }[] }>(["api", "get", "/api/2.0/sql/warehouses"]))
      .warehouses ?? [];
  const warehouse =
    warehouses.find((w) => w.name.toLowerCase() === config.analytical.warehouse.toLowerCase())?.id ??
    warehouses[0]?.id;
  if (!warehouse) throw new Error("No SQL warehouse is visible to you.");
  const me = (await cli<{ userName: string }>(["current-user", "me"])).userName;
  const workspace = await host();

  const sql = async (statement: string) => {
    const r = await cli<{
      status: { state: string; error?: { message?: string } };
      result?: { data_array?: string[][] };
    }>(["api", "post", "/api/2.0/sql/statements"], {
      warehouse_id: warehouse,
      statement,
      wait_timeout: "50s",
    });
    if (r.status.state !== "SUCCEEDED")
      throw new Error(`${statement.split("\n")[0]}: ${r.status.state} ${r.status.error?.message ?? ""}`);
    return r.result?.data_array ?? [];
  };

  const existing =
    (
      await cli<{ dashboards?: { dashboard_id: string; display_name?: string }[] }>([
        "api",
        "get",
        "/api/2.0/lakeview/dashboards?page_size=200",
      ])
    ).dashboards?.filter((d) => d.display_name?.startsWith(TITLE)) ?? [];
  if (clean) {
    for (const d of existing) await cli(["api", "delete", `/api/2.0/lakeview/dashboards/${d.dashboard_id}`]);
    await sql(`DROP SCHEMA IF EXISTS \`${catalog}\`.\`${SPIKE}\` CASCADE`);
    console.log(`Trashed ${existing.length} spike dashboards and dropped ${catalog}.${SPIKE}.`);
    return;
  }

  // Objects named as in prod, returning no rows.
  const viewYaml = await githubFile(repo, `${config.paths?.metric_views ?? "metric_views"}/${VIEW}.yml`);
  const view = layoutFromMetricView(VIEW, viewYaml).layout;
  if (!view) throw new Error(`Grain cannot read ${VIEW}.yml on main.`);
  await sql(`CREATE SCHEMA IF NOT EXISTS \`${catalog}\`.\`${SPIKE}\``);
  await sql(
    `CREATE OR REPLACE VIEW \`${catalog}\`.\`${SPIKE}\`.fact_claim AS SELECT * FROM \`${catalog}\`.\`${prod}\`.fact_claim WHERE 1 = 0`,
  );
  await sql(
    `CREATE OR REPLACE VIEW \`${catalog}\`.\`${SPIKE}\`.\`${VIEW}\`\nWITH METRICS\nLANGUAGE YAML\nAS $$\n${metricViewYaml({ ...view, filter: "1 = 0" })}\n$$`,
  );
  const direct = await sql(`SELECT MEASURE(claim_count) FROM \`${catalog}\`.\`${SPIKE}\`.\`${VIEW}\``);
  record(
    "The spike schema's copies return no rows",
    "INFO",
    `${catalog}.${SPIKE}.${VIEW} claim_count = ${direct[0]?.[0]}`,
  );
  const [[prodCount] = []] = await sql(`SELECT COUNT(*) FROM \`${catalog}\`.\`${prod}\`.fact_claim`);

  // One file, two dashboards.
  const file = {
    datasets: [
      {
        name: "mv",
        displayName: "Metric view, unqualified source",
        config: {
          version: "1.1",
          source: VIEW,
          dimensions: [{ name: "payer_name", expr: "payer_name" }],
          measures: [{ name: "claim_count", expr: "MEASURE(claim_count)" }],
        },
      },
      { name: "sq", displayName: "SQL, unqualified table", queryLines: ["SELECT claim_id FROM fact_claim"] },
    ],
    pages: [
      {
        name: "spike",
        displayName: "Spike",
        pageType: "PAGE_TYPE_CANVAS",
        layout: [
          counter("mv_count", "mv", "MEASURE(`claim_count`)", "Metric view claims", 0),
          counter("sq_count", "sq", "COUNT(`claim_id`)", "SQL claims", 3),
        ],
      },
    ],
  };
  writeFileSync(join(out, "spike.lvdash.json"), JSON.stringify(file, null, 2));
  for (const d of existing) await cli(["api", "delete", `/api/2.0/lakeview/dashboards/${d.dashboard_id}`]);
  const made: { side: string; id: string; schema: string }[] = [];
  for (const [side, schema] of [
    ["dev", SPIKE],
    ["prod", prod],
  ] as const) {
    const d = await cli<{ dashboard_id: string }>(
      [
        "api",
        "post",
        `/api/2.0/lakeview/dashboards?dataset_catalog=${encodeURIComponent(catalog)}&dataset_schema=${encodeURIComponent(schema)}`,
      ],
      {
        display_name: `${TITLE} (${side}, ${schema})`,
        warehouse_id: warehouse,
        parent_path: `/Users/${me}`,
        serialized_dashboard: JSON.stringify(file),
      },
    );
    await cli(["api", "post", `/api/2.0/lakeview/dashboards/${d.dashboard_id}/published`], {
      embed_credentials: false,
      warehouse_id: warehouse,
    });
    const back = await cli<{ serialized_dashboard?: string }>([
      "api",
      "get",
      `/api/2.0/lakeview/dashboards/${d.dashboard_id}`,
    ]);
    writeFileSync(join(out, `${side}-as-stored.lvdash.json`), back.serialized_dashboard ?? "");
    made.push({ side, id: d.dashboard_id, schema });
  }
  record(
    "Created and published two dashboards from one file",
    "INFO",
    made.map((m) => `${m.side} ${m.id}`).join(", "),
  );

  // Open each link; read the two counters.
  const browser = await chromium.launch({ headless: !env.headed });
  const state = existsSync(env.statePath) ? { storageState: env.statePath } : {};
  const page = await (await browser.newContext(state)).newPage();
  const seen: Record<string, string[]> = {};
  try {
    for (const m of made) {
      for (const [kind, path] of [
        ["draft", `/dashboardsv3/${m.id}`],
        ["published", `/dashboardsv3/${m.id}/published`],
      ] as const) {
        const link = `${workspace}${path}`;
        await page.goto(link, { waitUntil: "domcontentloaded", timeout: 60_000 }).catch(() => undefined);
        await page.waitForTimeout(env.headed ? 30_000 : 20_000);
        const text = await page
          .locator("body")
          .innerText()
          .catch(() => "");
        await page.screenshot({ path: join(out, `${m.side}-${kind}.png`), fullPage: true });
        const signIn = /sign in|log in|continue with/i.test(text) && !text.includes("Metric view claims");
        const opened = text.includes("Metric view claims") && text.includes("SQL claims");
        record(
          `The ${kind} link opens the ${m.side} dashboard`,
          opened ? "PASS" : signIn ? "SIGN-IN" : "FAIL",
          `${link}${signIn ? " asked to sign in: run again with GRAIN_E2E_HEADED=1 and sign in" : ""}`,
        );
        if (opened && kind === "published") {
          seen[m.side] = [...text.matchAll(/^\s*([\d,]+)\s*$/gm)].map((x) => x[1]!.replace(/,/g, ""));
        }
      }
    }
  } finally {
    await browser.close();
  }
  const dev = seen.dev ?? [];
  const prodSeen = seen.prod ?? [];
  record(
    "The prod dashboard shows the real counts",
    prodSeen.includes(String(prodCount)) ? "PASS" : "CHECK",
    `numbers on the page: ${prodSeen.join(", ") || "none read"}; fact_claim has ${prodCount} rows`,
  );
  record(
    "In dev, both datasets read the spike schema (both counters 0)",
    dev.length >= 2 && dev.every((n) => n === "0")
      ? "PASS"
      : dev.includes(String(prodCount))
        ? "FAIL"
        : "CHECK",
    `numbers on the page: ${dev.join(", ") || "none read"}; 0 means the dataset followed dataset_schema, ${prodCount} means it read prod`,
  );

  writeFileSync(
    join(out, "report.md"),
    [
      `# Spike S4 (M4), ${stamp}`,
      "",
      `Workspace: ${workspace}. Spike schema: ${catalog}.${SPIKE}. Prod schema: ${catalog}.${prod}.`,
      "",
      "| Check | Result | Detail |",
      "|---|---|---|",
      ...checks.map((c) => `| ${c.check} | ${c.result} | ${c.detail.replace(/\|/g, "\\|")} |`),
      "",
      "CHECK means the script could not read the numbers: look at dev-published.png and prod-published.png next to this report. In dev, the left counter is the metric view dataset and the right one is the SQL dataset.",
      "",
      "Clean up with `npm run e2e:m4-spike -- --clean`.",
      "",
    ].join("\n"),
  );
  console.log(`\nReport and screenshots: ${out}`);
}

await main().catch((err: Error) => {
  console.error(`Spike failed: ${err.message}`);
  process.exitCode = 1;
});
