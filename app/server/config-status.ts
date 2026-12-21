// /api/config: is the analytics repo's .grain/grain.yml present and valid?
import {
  loadGrainConfig,
  loadPolicy,
  type ConfigIssue,
  type ConfigSource,
  type GrainConfig,
  type PolicyResult,
} from "@grain/core";

/** Settings the deploy writes into the app's environment (see scripts/stage-app.mjs). */
export const ANALYTICS_ENV = {
  repo: "GRAIN_ANALYTICS_REPO",
  clientId: "GRAIN_GITHUB_APP_CLIENT_ID",
  installationId: "GRAIN_GITHUB_APP_INSTALLATION_ID",
  privateKey: "GITHUB_APP_PRIVATE_KEY",
} as const;

export interface AnalyticsRepoSettings {
  repo: string;
  clientId: string;
  installationId: string;
  privateKey: string;
}

export type SettingsResult = { ok: true; settings: AnalyticsRepoSettings } | { ok: false; missing: string[] };

export function readAnalyticsRepoSettings(env: Record<string, string | undefined>): SettingsResult {
  const missing = Object.values(ANALYTICS_ENV).filter((name) => !env[name]?.trim());
  if (missing.length > 0) return { ok: false, missing };
  return {
    ok: true,
    settings: {
      repo: env[ANALYTICS_ENV.repo]!.trim(),
      clientId: env[ANALYTICS_ENV.clientId]!.trim(),
      installationId: env[ANALYTICS_ENV.installationId]!.trim(),
      privateKey: env[ANALYTICS_ENV.privateKey]!,
    },
  };
}

export type ConfigStatus =
  | { state: "not_configured"; missing: string[] }
  | {
      state: "valid";
      repo: string;
      config: GrainConfig;
      /** `.grain/policy.yml`. Missing or invalid, Grain treats every issue as high risk. */
      policy: PolicyResult;
    }
  | { state: "not_found" | "invalid"; repo: string; issues: ConfigIssue[] }
  | { state: "unreachable"; repo: string; error: string };

export async function configStatus(
  settings: SettingsResult,
  source: (settings: AnalyticsRepoSettings) => ConfigSource,
  knownEngines: string[],
): Promise<ConfigStatus> {
  if (!settings.ok) return { state: "not_configured", missing: settings.missing };
  const { repo } = settings.settings;
  try {
    const files = source(settings.settings);
    const result = await loadGrainConfig(files, { knownEngines });
    if (result.ok) {
      const policy = await loadPolicy(files, result.config.policy);
      return { state: "valid", repo, config: result.config, policy };
    }
    return { state: result.reason, repo, issues: result.issues };
  } catch (err) {
    return { state: "unreachable", repo, error: (err as Error).message };
  }
}
