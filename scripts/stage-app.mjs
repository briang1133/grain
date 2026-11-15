// Stage the built app for deployment (decision 24).
//
// Databricks Apps installs and builds only the folder it deploys, so Grain deploys a prebuilt
// app: the server bundle (with @grain/* packages compiled in), the built client, app.yaml and
// a package.json that lists only runtime dependencies. Databricks then runs `npm install` and
// starts the app; there is no build step on the platform.
//
// Usage: npm run build && node scripts/stage-app.mjs [outDir]
// GRAIN_GIT_SHA, if set, is written into the staged app.yaml so the app can report its commit.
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

for (const built of ["dist/server.js", "client/dist/index.html"]) {
  if (!existsSync(path.join(appDir, built))) fail(`missing app/${built}; run npm run build first.`);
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

let appYaml = readFileSync(path.join(appDir, "app.yaml"), "utf8");
const sha = process.env.GRAIN_GIT_SHA;
if (sha) {
  if (!/^[0-9a-f]{7,40}$/.test(sha)) fail("GRAIN_GIT_SHA must be a git commit hash.");
  appYaml = appYaml.replace(/^env:\n/m, `env:\n  - name: GRAIN_GIT_SHA\n    value: "${sha}"\n`);
}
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
