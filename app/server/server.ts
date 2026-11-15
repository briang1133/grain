// Grain server entry. AppKit serves the React client and the API; routes are added with
// server.extend().
import { createApp, createWorkspaceClient, lakebase, server } from "@databricks/appkit";
import { createEngineRegistry } from "@grain/core";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import { githubFileSource, githubSpecRepo, InstallationTokens } from "@grain/github";
import { configStatus, readAnalyticsRepoSettings } from "./config-status.ts";
import { getTheme, isTheme, MIGRATIONS, runMigrations, setTheme, type SqlClient } from "@grain/db";
import { buildHello, type DatabaseStatus, type LakebaseCheck } from "./hello.ts";
import { BodyError, requestJson, signedInUser } from "./identity.ts";
import { registerDocumentRoutes } from "./documents-api.ts";
import { registerEventRoutes } from "./events-api.ts";
import { registerGateRoutes } from "./gates-api.ts";
import { registerIssueRoutes } from "./issues-api.ts";
import { databricksModel } from "./model.ts";

const engines = createEngineRegistry([lakeflowEngine]);
const analyticsRepo = readAnalyticsRepoSettings(process.env);
const tokens = analyticsRepo.ok ? new InstallationTokens(analyticsRepo.settings) : null;
let database: DatabaseStatus = { state: "pending" };

// The model that revises sections (decision 36): a Databricks serving endpoint the bundle grants
// the app CAN_QUERY on, called as the app's service principal.
const modelEndpoint = process.env.GRAIN_MODEL_ENDPOINT?.trim();
const model = modelEndpoint
  ? databricksModel(modelEndpoint, (req) => createWorkspaceClient().request(req))
  : null;

createApp({
  plugins: [server(), lakebase()],
  async onPluginsReady(appkit) {
    // Bring the Lakebase schema up to date before serving. A failure is reported by /api/hello
    // and in the logs rather than crashing the app, so the cause stays visible.
    const connection = await appkit.lakebase.pool.connect();
    try {
      const result = await runMigrations(connection, MIGRATIONS);
      database = { state: "ready", version: result.version };
      console.log(`[grain] database at version ${result.version}; applied ${JSON.stringify(result.applied)}`);
    } catch (err) {
      database = { state: "failed", error: (err as Error).message };
      console.error("[grain] database migration failed:", err);
    } finally {
      connection.release();
    }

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

      registerIssueRoutes(app, {
        db,
        databaseReady: () => database.state === "ready",
        analyticsRepo: analyticsRepo.ok ? analyticsRepo.settings.repo : null,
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
      const documentDeps = {
        db,
        databaseReady: () => database.state === "ready",
        specsDir,
        specRepo: () => specRepo,
        model: () => model,
      };
      registerDocumentRoutes(app, documentDeps);
      registerGateRoutes(app, documentDeps);
      registerEventRoutes(app, documentDeps);

      app.get("/api/config", (_req, res, next) => {
        readConfig()
          .then((status) => res.json(status))
          .catch(next);
      });
    });
  },
}).catch(console.error);
