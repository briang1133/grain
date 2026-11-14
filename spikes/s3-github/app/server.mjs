// Spike S3: the deployed app authenticates as a GitHub App with a private key
// held in a Databricks secret scope, then creates a branch, commits a file,
// opens a draft pull request, reads CI status, and cleans up.
// Throwaway code for spike S3, not the real Grain server.
import http from "node:http";
import { createSign } from "node:crypto";

const CLIENT_ID = process.env.GITHUB_APP_CLIENT_ID; // JWT issuer; GitHub recommends the client ID
const INSTALLATION_ID = process.env.GITHUB_APP_INSTALLATION_ID;
const REPO = process.env.GITHUB_REPO; // owner/name
const PRIVATE_KEY = process.env.GITHUB_APP_PRIVATE_KEY; // injected from the secret scope
const API = "https://api.github.com";
const API_VERSION = "2026-03-10";

const b64url = (b) => Buffer.from(b).toString("base64url");

function appJwt() {
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  const body = b64url(JSON.stringify({ iat: now - 60, exp: now + 540, iss: CLIENT_ID }));
  const sig = createSign("RSA-SHA256").update(`${head}.${body}`).sign(PRIVATE_KEY);
  return `${head}.${body}.${b64url(sig)}`;
}

async function gh(method, path, token, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: `Bearer ${token}`,
      "X-GitHub-Api-Version": API_VERSION,
      "User-Agent": "grain-spike-s3",
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : {};
  if (!res.ok) throw new Error(`${method} ${path} -> ${res.status}: ${json.message ?? text.slice(0, 200)}`);
  return json;
}

async function installationToken() {
  const [, name] = REPO.split("/");
  // Scope the token to one repository and only the permissions the spike uses.
  const t = await gh("POST", `/app/installations/${INSTALLATION_ID}/access_tokens`, appJwt(), {
    repositories: [name],
    permissions: { contents: "write", pull_requests: "write", checks: "read", statuses: "read", metadata: "read" },
  });
  return t.token;
}

let last = null;

async function run() {
  const steps = [];
  const step = async (name, fn) => {
    const t = Date.now();
    try {
      const out = await fn();
      steps.push({ name, ok: true, ms: Date.now() - t, ...out });
      return out;
    } catch (e) {
      steps.push({ name, ok: false, ms: Date.now() - t, error: String(e.message ?? e) });
      throw e;
    }
  };
  const result = { started: new Date().toISOString(), repo: REPO, steps };
  try {
    const { token } = await step("installation_token", async () => ({ token: await installationToken() }));
    // Never return the token.
    steps[steps.length - 1].token = "(redacted)";
    const repo = await step("read_repo", async () => {
      const r = await gh("GET", `/repos/${REPO}`, token);
      const ref = await gh("GET", `/repos/${REPO}/git/ref/heads/${r.default_branch}`, token);
      return { default_branch: r.default_branch, base_sha: ref.object.sha };
    });
    const branch = `grain-spike/s3-${Date.now()}`;
    await step("create_branch", async () => {
      await gh("POST", `/repos/${REPO}/git/refs`, token, { ref: `refs/heads/${branch}`, sha: repo.base_sha });
      return { branch };
    });
    const commit = await step("commit_file", async () => {
      const content = `# Grain spike S3\n\nCommitted by the grain-adlc GitHub App from a Databricks App at ${new Date().toISOString()}.\nThis branch and its draft pull request are closed and deleted by the spike.\n`;
      const r = await gh("PUT", `/repos/${REPO}/contents/.grain-spike/s3.md`, token, {
        message: "Grain spike S3: test commit from the app",
        content: Buffer.from(content).toString("base64"),
        branch,
      });
      return { commit_sha: r.commit.sha };
    });
    const pr = await step("open_draft_pr", async () => {
      const r = await gh("POST", `/repos/${REPO}/pulls`, token, {
        title: "[Grain spike S3] Test pull request, closed automatically",
        head: branch,
        base: repo.default_branch,
        draft: true,
        body: "Opened by the Grain S3 spike (briang1133/grain issue 3) to prove the app can open pull requests. It will be closed and its branch deleted.",
      });
      return { pr_number: r.number, pr_url: r.html_url };
    });
    await step("read_ci_status", async () => {
      // Give any CI a moment to register, then read both check runs and commit statuses.
      await new Promise((r) => setTimeout(r, 15000));
      const checks = await gh("GET", `/repos/${REPO}/commits/${commit.commit_sha}/check-runs`, token);
      const status = await gh("GET", `/repos/${REPO}/commits/${commit.commit_sha}/status`, token);
      return {
        check_runs: checks.check_runs.map((c) => ({ name: c.name, status: c.status, conclusion: c.conclusion })),
        combined_status: status.state,
        statuses: status.statuses.length,
      };
    });
    await step("cleanup", async () => {
      await gh("PATCH", `/repos/${REPO}/pulls/${pr.pr_number}`, token, { state: "closed" });
      await gh("DELETE", `/repos/${REPO}/git/refs/heads/${branch}`, token);
      return { closed_pr: pr.pr_number, deleted_branch: branch };
    });
    result.ok = true;
  } catch {
    result.ok = false;
  }
  result.finished = new Date().toISOString();
  return result;
}

const send = (res, code, body, type = "application/json") => {
  res.writeHead(code, { "Content-Type": type });
  res.end(type === "application/json" ? JSON.stringify(body, null, 2) : body);
};

http
  .createServer(async (req, res) => {
    try {
      if (req.method === "POST" && req.url === "/api/run") {
        last = { running: true };
        last = await run();
        return send(res, 200, last);
      }
      if (req.url === "/api/last") return send(res, 200, last ?? {});
      if (req.url === "/") {
        return send(
          res,
          200,
          `<!doctype html><meta charset="utf-8"><title>Grain S3 spike</title>
<body style="font-family:system-ui;max-width:60rem;margin:2rem auto">
<h1>Grain spike S3: GitHub from the app</h1>
<p>Creates a branch, commits a file, opens a draft pull request in ${REPO}, reads CI status, then closes the pull request and deletes the branch. Takes about 30 seconds.</p>
<button id="b" onclick="this.disabled=true;document.getElementById('out').textContent='running…';fetch('/api/run',{method:'POST'}).then(r=>r.json()).then(j=>{document.getElementById('out').textContent=JSON.stringify(j,null,2)})">Run S3</button>
<pre id="out"></pre>`,
          "text/html",
        );
      }
      send(res, 404, { error: "not found" });
    } catch (e) {
      send(res, 500, { error: String(e) });
    }
  })
  .listen(Number(process.env.DATABRICKS_APP_PORT ?? 8000));
