// Grain server entry. AppKit serves the React client and the API; routes are added with
// server.extend().
import { createApp, createWorkspaceClient, lakebase, server } from "@databricks/appkit";
import { createEngineRegistry } from "@grain/core";
import { lakeflowEngine, runStatement, warehouseId } from "@grain/engine-lakeflow";
import { githubFileSource, githubPullRequests, githubSpecRepo, InstallationTokens } from "@grain/github";
import { configStatus, readAnalyticsRepoSettings } from "./config-status.ts";
import {
  getTheme,
  isTheme,
  MIGRATIONS,
  setTheme,
  type DocType,
  GRAIN,
  type Issue,
  type SqlClient,
} from "@grain/db";
import { migrateDatabase } from "./database-startup.ts";
import { buildHello, type DatabaseStatus, type LakebaseCheck } from "./hello.ts";
import { BodyError, requestJson, signedInUser } from "./identity.ts";
import { registerDocumentRoutes } from "./documents-api.ts";
import { registerDeploymentRoutes } from "./deployment-api.ts";
import { registerEvidenceRoutes, type EvidenceApiDeps } from "./evidence-api.ts";
import { registerEventRoutes } from "./events-api.ts";
import { cachedGroups, meGroups, scimGroups, type ApproverGroups, type GateApprovers } from "./approvers.ts";
import { registerGateRoutes } from "./gates-api.ts";
import { registerIssueRoutes } from "./issues-api.ts";
import { databricksModel } from "./model.ts";
import { ensureAgentJob, readRunnerSettings, reconcileRuns, workspaceApi } from "./agent-jobs.ts";
import { registerAgentRoutes, startCleanup, startFollowUp, type RunnerState } from "./agents-api.ts";
import { registerCatalogRoutes } from "./catalog-api.ts";
import { registerDashboardRoutes, workspaceUrlFrom } from "./dashboards-api.ts";
import { advanceIssues, registerAdvanceRoutes, type AdvanceDeps } from "./advance.ts";
import { registerRiskRoutes, scoreLater, type RiskApiDeps } from "./risk-api.ts";
import { registerSqlRoutes } from "./sql-api.ts";
import { readStarterFiles, registerSetupRoutes } from "./setup-api.ts";
import { workspaceChecks } from "./setup-checks.ts";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

const engines = createEngineRegistry([lakeflowEngine]);
const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const analyticsRepo = readAnalyticsRepoSettings(process.env);
const tokens = analyticsRepo.ok ? new InstallationTokens(analyticsRepo.settings) : null;
let database: DatabaseStatus = { state: "pending" };

// The model that revises sections (decision 36): a Databricks serving endpoint the bundle grants
// the app CAN_QUERY on, called as the app's service principal.
const modelEndpoint = process.env.GRAIN_MODEL_ENDPOINT?.trim();
const model = modelEndpoint
  ? databricksModel(modelEndpoint, (req) => createWorkspaceClient().request(req))
  : null;

// The agent runner (issue #24): the worker files staged next to the server (scripts/stage-app.mjs).
const workerDir = path.resolve(process.env.GRAIN_WORKER_DIR ?? "worker");
const workspace = workspaceApi((req) => createWorkspaceClient().request(req));
let runner: RunnerState = { state: "starting" };

async function startRunner(): Promise<void> {
  const settings = readRunnerSettings(process.env);
  if (!settings.ok) {
    runner = { state: "unavailable", reason: `${settings.missing.join(", ")} not set. See docs/deploy.md.` };
    return;
  }
  const names = ["run.py", "worker.js"];
  const missing = names.filter((n) => !existsSync(path.join(workerDir, n)));
  if (missing.length > 0) {
    runner = {
      state: "unavailable",
      reason: `the worker files (${missing.join(", ")}) are not in ${workerDir}.`,
    };
    return;
  }
  const files = names.map((name) => ({ name, content: readFileSync(path.join(workerDir, name)) }));
  try {
    const { jobId, workerDir: uploaded } = await ensureAgentJob(workspace, files, settings.settings);
    runner = { state: "ready", jobId };
    console.log(`[grain] agent runner ready: job ${jobId}, worker in ${uploaded}`);
  } catch (err) {
    runner = { state: "unavailable", reason: (err as Error).message };
    console.error("[grain] agent runner setup failed:", err);
  }
}

createApp({
  plugins: [server(), lakebase()],
  async onPluginsReady(appkit) {
    // Bring the Lakebase schema up to date before serving. A failure, even not reaching Lakebase,
    // is reported by /api/hello and in the logs rather than crashing the app, and is retried below.
    const migrate = async () => {
      database = await migrateDatabase(() => appkit.lakebase.pool.connect(), MIGRATIONS);
    };
    await migrate();

    // Set up the agent runner's job without holding up the app, then watch for lost runs.
    void startRunner();
    let migrating = false;
    setInterval(() => {
      if (database.state === "failed" && !migrating) {
        // Lakebase may come back (a compute re-enabled or restarted) without the app restarting.
        migrating = true;
        void migrate().finally(() => (migrating = false));
        return;
      }
      if (runner.state !== "ready" || database.state !== "ready") return;
      const db = {
        query: async <T>(text: string, params?: unknown[]) => ({
          rows: (await appkit.lakebase.query(text, params)).rows as T[],
        }),
      };
      reconcileRuns(db, workspace)
        .then((lost) => lost.length > 0 && console.log(`[grain] runs lost by their job: ${lost.join(", ")}`))
        .catch((err) => console.error("[grain] checking agent runs failed:", err));
    }, 30_000).unref();

    const checkLakebase = async (): Promise<LakebaseCheck> => {
      try {
        const { rows } = await appkit.lakebase.query("select current_user as role");
        return { ok: true, role: String(rows[0]?.role) };
      } catch (err) {
        return { ok: false, error: (err as Error).message };
      }
    };
    appkit.server.extend((app) => {
      app.get("/api/hello", (req, res, next) => {
        checkLakebase()
          .then((lakebaseCheck) =>
            res.json(
              buildHello({
                user: req.header("x-forwarded-email"),
                commit: process.env.GRAIN_GIT_SHA,
                lakebase: lakebaseCheck,
                database,
                engines: engines.ids(),
              }),
            ),
          )
          .catch(next);
      });

      const db: SqlClient = {
        query: async <T>(text: string, params?: unknown[]) => {
          const result = await appkit.lakebase.query(text, params);
          return { rows: result.rows as T[] };
        },
      };

      // The signed-in user and their saved preferences.
      app.get("/api/me", (req, res, next) => {
        const email = signedInUser(req.headers);
        if (!email) {
          res.status(401).json({ error: "Not signed in through the workspace." });
          return;
        }
        if (database.state !== "ready") {
          res.json({ email, theme: "system", saved: false });
          return;
        }
        getTheme(db, email)
          .then((theme) => res.json({ email, theme, saved: true }))
          .catch(next);
      });

      app.put("/api/me/theme", (req, res, next) => {
        const email = signedInUser(req.headers);
        if (!email) {
          res.status(401).json({ error: "Not signed in through the workspace." });
          return;
        }
        requestJson(req)
          .then(async (body) => {
            const theme = (body as { theme?: unknown } | null)?.theme;
            if (!isTheme(theme)) {
              res.status(400).json({ error: "theme must be light, dark or system." });
              return;
            }
            await setTheme(db, email, theme);
            res.json({ email, theme, saved: true });
          })
          .catch((err) =>
            err instanceof BodyError ? res.status(err.status).json({ error: err.message }) : next(err),
          );
      });

      const agentDeps = {
        db,
        databaseReady: () => database.state === "ready",
        runner: () => runner,
        api: workspace,
      };
      registerAgentRoutes(app, agentDeps);

      registerIssueRoutes(app, {
        db,
        databaseReady: () => database.state === "ready",
        analyticsRepo: analyticsRepo.ok ? analyticsRepo.settings.repo : null,
        // Closing an issue removes its dev build (decision 64).
        onClosed: (issueId, user) => startCleanup(agentDeps, issueId, user),
      });

      const readConfig = () =>
        configStatus(
          analyticsRepo,
          (s) => githubFileSource(tokens ?? new InstallationTokens(s), { repo: s.repo }),
          engines.ids(),
        );

      // The specs folder rarely changes; read the config at most once a minute for it.
      let specs: { dir: string; at: number } | null = null;
      const specsDir = async () => {
        if (specs && Date.now() - specs.at < 60_000) return specs.dir;
        const status = await readConfig();
        const dir = status.state === "valid" ? status.config.paths.specs : "specs";
        specs = { dir, at: Date.now() };
        return dir;
      };

      const specRepo =
        analyticsRepo.ok && tokens ? githubSpecRepo(tokens, analyticsRepo.settings.repo) : null;
      const riskDeps: RiskApiDeps = {
        db,
        databaseReady: () => database.state === "ready",
        config: async () => {
          const status = await readConfig();
          return status.state === "valid"
            ? { ok: true, config: status.config }
            : { ok: false, reason: status.state.replace("_", " ") };
        },
        specRepo: () => specRepo,
        engines,
      };
      registerRiskRoutes(app, riskDeps);
      const documentDeps = {
        db,
        databaseReady: () => database.state === "ready",
        specsDir,
        specRepo: () => specRepo,
        model: () => model,
        // Committing the TRD changes what the issue changes, so its risk is scored again (M5 task 3).
        onCommitted: (issue: Issue, doc: DocType, user: string) => {
          if (doc === "trd") scoreLater(riskDeps, issue, "trd_committed", user);
        },
      };
      registerDocumentRoutes(app, documentDeps);
      // Who may give each gate: the policy's approver groups and each person's groups (M5 task 5).
      let approverPolicy: { groups: ApproverGroups; at: number } | null = null;
      const gateApproverDeps: GateApprovers = {
        groups: async () => {
          if (approverPolicy && Date.now() - approverPolicy.at < 60_000) return approverPolicy.groups;
          const status = await readConfig();
          let groups: ApproverGroups;
          if (status.state === "not_configured") groups = {};
          else if (status.state !== "valid")
            throw new Error(`The Grain config is ${status.state.replace("_", " ")}.`);
          else if (status.policy.ok) groups = status.policy.policy.approvers;
          else if (status.policy.reason === "not_found") groups = {};
          else throw new Error("The risk policy is invalid.");
          approverPolicy = { groups, at: Date.now() };
          return groups;
        },
        groupsOf: cachedGroups(scimGroups(workspace)),
        // With user authorization, the person's own token reads their groups, account groups too.
        ownGroups: meGroups(async (token) => {
          const host = workspaceUrlFrom(process.env.DATABRICKS_HOST);
          if (!host) throw new Error("DATABRICKS_HOST is not set");
          const res = await fetch(`${host}/api/2.0/preview/scim/v2/Me`, {
            headers: { Authorization: `Bearer ${token}` },
            signal: AbortSignal.timeout(15_000),
          });
          if (!res.ok) throw new Error(`GET /Me answered ${res.status}`);
          return (await res.json()) as { userName?: string; groups?: { display?: string }[] };
        }),
      };
      registerGateRoutes(app, documentDeps, gateApproverDeps);
      registerEventRoutes(app, documentDeps);

      const pullRequests =
        analyticsRepo.ok && tokens ? githubPullRequests(tokens, analyticsRepo.settings.repo) : null;
      const evidenceDeps: EvidenceApiDeps = {
        db,
        databaseReady: () => database.state === "ready",
        specsDir,
        specRepo: () => specRepo,
        pullRequests: () => pullRequests,
        onPublished: (issueId, user) => startFollowUp(agentDeps, issueId, user, "reviewer"),
        defaultBranch: async () => {
          const status = await readConfig();
          return status.state === "valid" ? status.config.git.default_branch : "main";
        },
      };
      registerEvidenceRoutes(app, evidenceDeps);

      // Grain moving issues on by itself when the policy says so (M5 task 4, decision 88).
      const advanceDeps: AdvanceDeps = {
        db,
        settings: async () => {
          const status = await readConfig();
          if (status.state !== "valid") return null;
          return {
            config: status.config,
            autoAdvance: status.policy.ok && status.policy.policy.auto_advance,
          };
        },
        specRepo: () => specRepo,
        startAgent: (issueId, agent) => startFollowUp(agentDeps, issueId, GRAIN, agent),
        documents: documentDeps,
        evidence: evidenceDeps,
        risk: riskDeps,
      };
      registerAdvanceRoutes(app, advanceDeps);
      let advancing = false;
      setInterval(() => {
        if (advancing || runner.state !== "ready" || database.state !== "ready") return;
        advancing = true;
        advanceIssues(advanceDeps)
          .catch((err: unknown) => console.error("[grain] moving issues on failed:", err))
          .finally(() => (advancing = false));
      }, 30_000).unref();

      // The prod deployment after a merge (decision 69): read from GitHub, never done by Grain.
      registerDeploymentRoutes(app, {
        db,
        databaseReady: () => database.state === "ready",
        pullRequests: () => pullRequests,
      });

      // The agents and skills catalog (M6): definitions and skills from the analytics repo's default branch.
      registerCatalogRoutes(app, () =>
        analyticsRepo.ok
          ? githubFileSource(tokens ?? new InstallationTokens(analyticsRepo.settings), {
              repo: analyticsRepo.settings.repo,
            })
          : null,
      );
      // The Verify page's SQL box (decision 65): one read-only query, as the app's service principal.
      const sqlWorkspace = { call: workspace };
      registerSqlRoutes(app, {
        db,
        databaseReady: () => database.state === "ready",
        config: async () => {
          const status = await readConfig();
          return status.state === "valid"
            ? { ok: true, config: status.config }
            : { ok: false, reason: status.state.replace("_", " ") };
        },
        run: async (warehouse, target, statement, rowLimit) => {
          const id = await warehouseId(sqlWorkspace, warehouse);
          const { columns, rows } = await runStatement(
            sqlWorkspace,
            sleep,
            id,
            target,
            statement,
            60_000,
            rowLimit,
          );
          return { columns, rows };
        },
      });

      // The issue's dashboards on Verify (M4): the change list from the branch and the dev dashboard.
      registerDashboardRoutes(app, {
        db,
        databaseReady: () => database.state === "ready",
        config: async () => {
          const status = await readConfig();
          return status.state === "valid"
            ? { ok: true, config: status.config }
            : { ok: false, reason: status.state.replace("_", " ") };
        },
        specRepo: () => specRepo,
        workspace: sqlWorkspace,
        workspaceUrl: workspaceUrlFrom(process.env.DATABRICKS_HOST),
      });

      // First-run setup (decision 67): the starter .grain/ folder, staged next to the server, or the
      // repo's example when running from a checkout.
      const starterDir = [
        process.env.GRAIN_STARTER_DIR,
        "starter",
        "examples/analytics-repo",
        "../examples/analytics-repo",
      ]
        .filter((d): d is string => Boolean(d))
        .map((d) => path.resolve(d))
        .find((d) => existsSync(path.join(d, ".grain")));
      registerSetupRoutes(app, {
        db,
        databaseReady: () => database.state === "ready",
        config: readConfig,
        specRepo: () => specRepo,
        pullRequests: () => pullRequests,
        starterFiles: () => (starterDir ? readStarterFiles(starterDir) : []),
        knownEngines: engines.ids(),
      });

      // What the agents need in the workspace, checked as the app's service principal (decision 68).
      app.get("/api/setup/checks", (req, res, next) => {
        if (!signedInUser(req.headers)) {
          res.status(401).json({ error: "Not signed in through the workspace." });
          return;
        }
        readConfig()
          .then(async (status) =>
            res.json({
              checks:
                status.state === "valid"
                  ? await workspaceChecks(workspace, status.config, modelEndpoint ?? null)
                  : [],
              runner:
                runner.state === "unavailable"
                  ? { ok: false, detail: runner.reason }
                  : {
                      ok: runner.state === "ready",
                      detail: runner.state === "ready" ? `job ${runner.jobId}` : "Starting…",
                    },
            }),
          )
          .catch(next);
      });

      app.get("/api/config", (_req, res, next) => {
        readConfig()
          .then((status) => res.json(status))
          .catch(next);
      });
    });
  },
}).catch(console.error);
