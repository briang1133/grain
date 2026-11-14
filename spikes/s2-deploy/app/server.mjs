// Spike S2 app: shows the deployed commit, the signed-in user and a Lakebase check.
import http from "node:http";
import pg from "pg";

const HOST = `https://${process.env.DATABRICKS_HOST}`.replace("https://https://", "https://");

async function workspaceToken() {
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
  if (!res.ok) throw new Error(`token ${res.status}`);
  return (await res.json()).access_token;
}

const pool = new pg.Pool({
  max: 2,
  ssl: { rejectUnauthorized: true },
  password: async () => {
    const res = await fetch(`${HOST}/api/2.0/postgres/credentials`, {
      method: "POST",
      headers: { Authorization: `Bearer ${await workspaceToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ endpoint: process.env.GRAIN_LAKEBASE_ENDPOINT }),
    });
    if (!res.ok) throw new Error(`credential ${res.status}`);
    return (await res.json()).token;
  },
});

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

http
  .createServer(async (req, res) => {
    let db;
    try {
      const { rows } = await pool.query("select current_user as role, version() as version");
      db = `connected as ${rows[0].role}`;
    } catch (e) {
      db = `error: ${e.message}`;
    }
    const body = {
      app: "grain",
      commit: process.env.GRAIN_GIT_SHA,
      user: req.headers["x-forwarded-email"] ?? null,
      lakebase: db,
    };
    if (req.url.startsWith("/api/")) {
      res.writeHead(200, { "Content-Type": "application/json" });
      return res.end(JSON.stringify(body));
    }
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><title>Grain</title><body style="font-family:system-ui;margin:2rem">
<h1>Grain</h1><p>Signed in as ${esc(body.user ?? "unknown")}.</p>
<p>Commit ${esc(body.commit)}. Lakebase: ${esc(body.lakebase)}.</p>`);
  })
  .listen(Number(process.env.DATABRICKS_APP_PORT ?? 8000));
