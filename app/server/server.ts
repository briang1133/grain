// Grain server entry. AppKit serves the React client and the API; routes are added with
// server.extend().
import { createApp, lakebase, server } from "@databricks/appkit";
import { createEngineRegistry } from "@grain/core";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import { githubFileSource, InstallationTokens } from "@grain/github";
import { configStatus, readAnalyticsRepoSettings } from "./config-status.ts";
import { MIGRATIONS, runMigrations } from "@grain/db";
import { buildHello, type DatabaseStatus, type LakebaseCheck } from "./hello.ts";

const engines = createEngineRegistry([lakeflowEngine]);
const analyticsRepo = readAnalyticsRepoSettings(process.env);
const tokens = analyticsRepo.ok ? new InstallationTokens(analyticsRepo.settings) : null;
let database: DatabaseStatus = { state: "pending" };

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

      app.get("/api/config", (_req, res, next) => {
        configStatus(
          analyticsRepo,
          (s) => githubFileSource(tokens ?? new InstallationTokens(s), { repo: s.repo }),
          engines.ids(),
        )
          .then((status) => res.json(status))
          .catch(next);
      });
    });
  },
}).catch(console.error);
