// Stage the built app for deployment (decision 24).
//
// Databricks Apps installs and builds only the folder it deploys, so Grain deploys a prebuilt
// app: the server bundle (with @grain/* packages compiled in), the built client, the agent worker
// (which the app uploads for its job, issue #24), app.yaml and a package.json that lists only
// runtime dependencies. Databricks then runs `npm install` and
// starts the app; there is no build step on the platform.
//
// Usage: npm run build && node scripts/stage-app.mjs [outDir]
// GRAIN_GIT_SHA and the analytics repo settings (see DEPLOY_SETTINGS), if set, are written into
// the staged app.yaml.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const appDir = path.join(root, "app");
const outDir = path.resolve(process.argv[2] ?? path.join(root, "bundle", "build", "app"));

const fail = (message) => {
  console.error(`stage-app: ${message}`);
  process.exit(1);
};

for (const built of ["app/dist/server.js", "app/client/dist/index.html", "worker/dist/worker.js"]) {
  if (!existsSync(path.join(root, built))) fail(`missing ${built}; run npm run build first.`);
}

const server = readFileSync(path.join(appDir, "dist/server.js"), "utf8");
if (/from\s*["']@grain\//.test(server) || /import\(["']@grain\//.test(server)) {
  fail("dist/server.js still imports @grain/* packages; they must be compiled into the bundle.");
}

const pkg = JSON.parse(readFileSync(path.join(appDir, "package.json"), "utf8"));
const runtime = pkg.grain?.runtimeDependencies ?? [];
const dependencies = {};
for (const name of runtime) {
  const version = pkg.dependencies?.[name];
  if (!version) fail(`runtime dependency ${name} is not in app/package.json dependencies.`);
  dependencies[name] = version;
}

rmSync(outDir, { recursive: true, force: true });
cpSync(path.join(appDir, "dist"), path.join(outDir, "dist"), { recursive: true });
cpSync(path.join(appDir, "client/dist"), path.join(outDir, "client/dist"), { recursive: true });
// The worker bundle carries its own dependencies; run.py is the job's entry point.
cpSync(path.join(root, "worker/dist/worker.js"), path.join(outDir, "worker/worker.js"));
cpSync(path.join(root, "worker/run.py"), path.join(outDir, "worker/run.py"));
// The starter .grain/ folder the Setup page proposes to an analytics repo that has none (decision 67).
cpSync(path.join(root, "examples/analytics-repo/.grain"), path.join(outDir, "starter/.grain"), {
  recursive: true,
});

// Deploy-time settings copied into the app's environment when set. None of them is secret:
// the GitHub App's private key reaches the app from the secret scope, never through here.
const DEPLOY_SETTINGS = {
  GRAIN_GIT_SHA: /^[0-9a-f]{7,40}$/,
  GRAIN_ANALYTICS_REPO: /^[A-Za-z0-9-]+\/[A-Za-z0-9._-]+$/,
  GRAIN_GITHUB_APP_CLIENT_ID: /^Iv[0-9A-Za-z.]{8,40}$/,
  GRAIN_GITHUB_APP_INSTALLATION_ID: /^[0-9]{1,20}$/,
  // Where the agent job reads the GitHub App key; the app itself gets it through its secret resource.
  GRAIN_SECRET_SCOPE: /^[A-Za-z0-9._-]{1,128}$/,
  GRAIN_GITHUB_APP_KEY_SECRET: /^[A-Za-z0-9._-]{1,128}$/,
};
let appYaml = readFileSync(path.join(appDir, "app.yaml"), "utf8");
const settingLines = [];
for (const [name, pattern] of Object.entries(DEPLOY_SETTINGS)) {
  const value = process.env[name]?.trim();
  if (!value) continue;
  if (!pattern.test(value)) fail(`${name} has an unexpected format.`);
  settingLines.push(`  - name: ${name}\n    value: "${value}"\n`);
}
appYaml = appYaml.replace(/^env:\n/m, `env:\n${settingLines.join("")}`);
writeFileSync(path.join(outDir, "app.yaml"), appYaml);

writeFileSync(
  path.join(outDir, "package.json"),
  JSON.stringify(
    {
      name: "grain-app",
      private: true,
      type: "module",
      main: pkg.main,
      engines: pkg.engines,
      scripts: { start: pkg.scripts.start },
      dependencies,
    },
    null,
    2,
  ) + "\n",
);

// Pin the full dependency tree so the platform install is reproducible.
execFileSync("npm", ["install", "--package-lock-only", "--ignore-scripts", "--no-audit", "--no-fund"], {
  cwd: outDir,
  stdio: "inherit",
});

console.log(`stage-app: staged ${path.relative(root, outDir)} with ${Object.keys(dependencies).join(", ")}`);
