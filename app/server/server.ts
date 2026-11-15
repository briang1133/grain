// Grain server entry. AppKit serves the React client and the API; routes are added with
// server.extend().
import { createApp, lakebase, server } from "@databricks/appkit";
import { createEngineRegistry } from "@grain/core";
import { lakeflowEngine } from "@grain/engine-lakeflow";
import { buildHello, type LakebaseCheck } from "./hello.ts";

const engines = createEngineRegistry([lakeflowEngine]);

createApp({
  plugins: [server(), lakebase()],
  async onPluginsReady(appkit) {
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
                engines: engines.ids(),
              }),
            ),
          )
          .catch(next);
      });
    });
  },
}).catch(console.error);
