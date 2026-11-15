// Settings for the end-to-end tests. Everything about the workspace comes from the environment,
// never from committed files (CLAUDE.md). The signed-in session lives outside the repo.
import { homedir } from "node:os";
import { join } from "node:path";

export interface E2eEnv {
  /** The deployed app, for example https://grain-1234567890.aws.databricksapps.com */
  appUrl: string;
  /** Playwright storage state holding a signed-in session, written by `npm run e2e:login`. */
  statePath: string;
  /** The app's name in the workspace, for restarting it. */
  appName: string;
  /** A Databricks CLI profile, if the CLI should not use its default. */
  profile: string | undefined;
  /** Show the browser while the test runs. */
  headed: boolean;
  /** Where the report and screenshots go. */
  resultsDir: string;
  /** Only for trying the script against a local server: skip the app restart (criterion 4 is then not checked). */
  skipRestart: boolean;
}

export function readEnv(): E2eEnv {
  const appUrl = process.env.GRAIN_E2E_APP_URL?.trim().replace(/\/+$/, "");
  if (!appUrl || !/^https?:\/\//.test(appUrl)) {
    throw new Error("Set GRAIN_E2E_APP_URL to the deployed app's URL (Compute → Apps → grain).");
  }
  return {
    appUrl,
    statePath: process.env.GRAIN_E2E_STATE?.trim() || join(homedir(), ".grain-e2e", "session.json"),
    appName: process.env.GRAIN_E2E_APP_NAME?.trim() || "grain",
    profile: process.env.DATABRICKS_CONFIG_PROFILE?.trim() || undefined,
    headed: process.env.GRAIN_E2E_HEADED === "1",
    resultsDir: process.env.GRAIN_E2E_RESULTS?.trim() || join(process.cwd(), "results"),
    skipRestart: process.env.GRAIN_E2E_SKIP_RESTART === "1",
  };
}
