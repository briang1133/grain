// Grain server entry. Hello-world for issue #4: proves AppKit serves the React
// client, knows the signed-in user, and reaches Lakebase as the app's principal.
import { createApp, lakebase, server } from "@databricks/appkit";

createApp({
  plugins: [server(), lakebase()],
  async onPluginsReady(appkit) {
    appkit.server.extend((app) => {
      app.get("/api/hello", async (req, res) => {
        let db: { ok: boolean; role?: string; error?: string };
        try {
          const { rows } = await appkit.lakebase.query("select current_user as role");
          db = { ok: true, role: String(rows[0]?.role) };
        } catch (err) {
          db = { ok: false, error: (err as Error).message };
        }
        res.json({
          app: "grain",
          user: req.header("x-forwarded-email") ?? null,
          commit: process.env.GRAIN_GIT_SHA ?? "local",
          lakebase: db,
        });
      });
    });
  },
}).catch(console.error);
