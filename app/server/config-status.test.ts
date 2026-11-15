import type { ConfigSource } from "@grain/core";
import { describe, expect, it } from "vitest";
import { configStatus, readAnalyticsRepoSettings } from "./config-status.ts";

const env = {
  GRAIN_ANALYTICS_REPO: "acme/analytics",
  GRAIN_GITHUB_APP_CLIENT_ID: "Iv23example",
  GRAIN_GITHUB_APP_INSTALLATION_ID: "42",
  GITHUB_APP_PRIVATE_KEY: "-----BEGIN RSA PRIVATE KEY-----\n...",
};

const validYaml = `platform: databricks
analytical: { warehouse: starter, environments: { dev: { catalog: dev }, prod: { catalog: prod } } }
engine: lakeflow
git: { provider: github, repo: acme/analytics }
secrets: { scope: grain, github_app_key: github-app-private-key }
`;

const sourceReturning = (text: string | null | Error) => (): ConfigSource => ({
  label: "acme/analytics",
  readFile: async () => {
    if (text instanceof Error) throw text;
    return text;
  },
});

describe("readAnalyticsRepoSettings", () => {
  it("lists every missing setting by its environment variable", () => {
    expect(readAnalyticsRepoSettings({ GRAIN_ANALYTICS_REPO: "acme/analytics" })).toEqual({
      ok: false,
      missing: ["GRAIN_GITHUB_APP_CLIENT_ID", "GRAIN_GITHUB_APP_INSTALLATION_ID", "GITHUB_APP_PRIVATE_KEY"],
    });
  });

  it("reads complete settings", () => {
    expect(readAnalyticsRepoSettings(env)).toMatchObject({ ok: true, settings: { repo: "acme/analytics" } });
  });
});

describe("configStatus", () => {
  const settings = readAnalyticsRepoSettings(env);

  it("reports a valid config", async () => {
    expect(await configStatus(settings, sourceReturning(validYaml), ["lakeflow"])).toMatchObject({
      state: "valid",
      repo: "acme/analytics",
      config: { engine: "lakeflow" },
    });
  });

  it("reports a missing file", async () => {
    expect(await configStatus(settings, sourceReturning(null), ["lakeflow"])).toMatchObject({
      state: "not_found",
    });
  });

  it("reports validation issues", async () => {
    const status = await configStatus(settings, sourceReturning("platform: snowflake\n"), ["lakeflow"]);
    expect(status.state).toBe("invalid");
  });

  it("reports an unreachable repo without throwing", async () => {
    const status = await configStatus(settings, sourceReturning(new Error("HTTP 401")), ["lakeflow"]);
    expect(status).toEqual({ state: "unreachable", repo: "acme/analytics", error: "HTTP 401" });
  });

  it("reports what is missing when the app is not configured", async () => {
    const status = await configStatus(readAnalyticsRepoSettings({}), sourceReturning(validYaml), [
      "lakeflow",
    ]);
    expect(status.state).toBe("not_configured");
  });
});
