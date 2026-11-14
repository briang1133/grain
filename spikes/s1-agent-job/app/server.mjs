// S1 spike app: starts the agent job and reports latency from Lakebase rows.
// Throwaway code for spike S1, not the real Grain server.
import http from "node:http";
import pg from "pg";

const HOST = `https://${process.env.DATABRICKS_HOST}`.replace("https://https://", "https://");
const WORKER_DIR = process.env.S1_WORKER_DIR;
const PG_HOST = process.env.S1_LAKEBASE_HOST;
let JOB_ID = null;
const ENDPOINT = process.env.S1_LAKEBASE_ENDPOINT;
const PORT = Number(process.env.DATABRICKS_APP_PORT ?? 8000);

let token = { value: "", exp: 0 };
async function workspaceToken() {
  if (Date.now() < token.exp - 60_000) return token.value;
  const res = await fetch(`${HOST}/oidc/v1/token`, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      grant_type: "client_credentials",
      scope: "all-apis",
      client_id: process.env.DATABRICKS_CLIENT_ID,
      client_secret: process.env.DATABRICKS_CLIENT_SECRET,
    }),
  });
  if (!res.ok) throw new Error(`token ${res.status} ${await res.text()}`);
  const j = await res.json();
  token = { value: j.access_token, exp: Date.now() + j.expires_in * 1000 };
  return token.value;
}

async function api(method, path, body) {
  const res = await fetch(`${HOST}${path}`, {
    method,
    headers: { Authorization: `Bearer ${await workspaceToken()}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${text.slice(0, 300)}`);
  return text ? JSON.parse(text) : {};
}

const pool = new pg.Pool({
  max: 4,
  ssl: { rejectUnauthorized: true },
  password: async () => (await api("POST", "/api/2.0/postgres/credentials", { endpoint: ENDPOINT })).token,
});

// The app creates its own job, so the job is owned by and runs as the app's
// service principal without a servicePrincipal.user role binding.
async function ensureJob() {
  const name = "grain-s1-agent-run";
  const list = await api("GET", `/api/2.2/jobs/list?name=${encodeURIComponent(name)}`);
  if (list.jobs?.length) return list.jobs[0].job_id;
  const created = await api("POST", "/api/2.2/jobs/create", {
    name,
    description: "Grain spike S1 (temporary): agent loop as a job",
    max_concurrent_runs: 5,
    queue: { enabled: true },
    parameters: [{ name: "run_key", default: "manual" }],
    environments: [{ environment_key: "default", spec: { environment_version: "4" } }],
    tasks: [{
      task_key: "agent",
      environment_key: "default",
      spark_python_task: {
        python_file: `${WORKER_DIR}/run.py`,
        parameters: ["{{job.parameters.run_key}}", ENDPOINT, PG_HOST, process.env.PGDATABASE],
      },
    }],
  });
  return created.job_id;
}

async function setup() {
  JOB_ID = await ensureJob();
  console.log(`job ${JOB_ID}`);
  await pool.query(`create schema if not exists spike_s1`);
  await pool.query(`create table if not exists spike_s1.event (
    id bigserial primary key,
    run_key text not null,
    step text not null,
    at timestamptz not null default clock_timestamp(),
    detail jsonb not null default '{}'
  )`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let busy = false;

async function startRun(label) {
  const runKey = `${label}-${Date.now()}`;
  await pool.query(`insert into spike_s1.event (run_key, step, detail) values ($1, 'requested', $2)`, [
    runKey,
    JSON.stringify({ label }),
  ]);
  const t = Date.now();
  const r = await api("POST", "/api/2.2/jobs/run-now", { job_id: Number(JOB_ID), job_parameters: { run_key: runKey } });
  await pool.query(`insert into spike_s1.event (run_key, step, detail) values ($1, 'job_submitted', $2)`, [
    runKey,
    JSON.stringify({ job_run_id: r.run_id, run_now_ms: Date.now() - t }),
  ]);
  return runKey;
}

async function waitFor(runKey, timeoutMs = 15 * 60_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const { rows } = await pool.query(
      `select 1 from spike_s1.event where run_key = $1 and step in ('done','failed')`,
      [runKey],
    );
    if (rows.length) return;
    await sleep(2000);
  }
}

// One experiment: a cold run, then `warm` runs each started as soon as the previous finished.
async function experiment(warm) {
  busy = true;
  try {
    const cold = await startRun("cold");
    await waitFor(cold);
    for (let i = 1; i <= warm; i++) {
      const k = await startRun(`warm${i}`);
      await waitFor(k);
    }
  } catch (e) {
    console.error("experiment failed", e);
  } finally {
    busy = false;
  }
}

async function results() {
  const { rows } = await pool.query(`
    select run_key,
      min(at) filter (where step = 'requested') as requested_at,
      extract(epoch from min(at) filter (where step = 'worker_started') - min(at) filter (where step = 'requested')) as to_first_progress_s,
      extract(epoch from min(at) filter (where step in ('done','failed')) - min(at) filter (where step = 'requested')) as to_done_s,
      max(step) filter (where step in ('done','failed')) as outcome,
      jsonb_object_agg(step, detail) as details
    from spike_s1.event group by run_key order by min(at)`);
  return rows;
}

const send = (res, code, body, type = "application/json") => {
  res.writeHead(code, { "Content-Type": type });
  res.end(type === "application/json" ? JSON.stringify(body, null, 2) : body);
};

http
  .createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://x");
      if (req.method === "POST" && url.pathname === "/api/experiment") {
        if (busy) return send(res, 409, { error: "an experiment is already running" });
        const warm = Math.min(Number(url.searchParams.get("warm") ?? 3), 5);
        experiment(warm);
        return send(res, 202, { started: true, warm });
      }
      if (url.pathname === "/api/results") return send(res, 200, { busy, runs: await results() });
      if (url.pathname === "/") {
        return send(
          res,
          200,
          `<!doctype html><meta charset="utf-8"><title>Grain S1 spike</title>
<body style="font-family:system-ui;max-width:60rem;margin:2rem auto">
<h1>Grain spike S1: agent run as a job</h1>
<p>Starts one cold run, then three warm runs back to back. Takes about 5 to 10 minutes.</p>
<button onclick="fetch('/api/experiment?warm=3',{method:'POST'}).then(r=>r.json()).then(j=>alert(JSON.stringify(j)))">Run experiment</button>
<pre id="out">loading…</pre>
<script>
async function load(){const j=await (await fetch('/api/results')).json();
document.getElementById('out').textContent=(j.busy?'RUNNING\\n':'idle\\n')+j.runs.map(r=>[r.run_key,'first progress '+(r.to_first_progress_s??'-')+' s','done '+(r.to_done_s??'-')+' s',r.outcome??''].join('  |  ')).join('\\n');}
load();setInterval(load,5000);
</script>`,
          "text/html",
        );
      }
      send(res, 404, { error: "not found" });
    } catch (e) {
      console.error(e);
      send(res, 500, { error: String(e) });
    }
  })
  .listen(PORT, async () => {
    console.log(`listening on ${PORT}`);
    try {
      await setup();
      console.log("schema ready");
    } catch (e) {
      console.error("setup failed", e);
    }
  });
