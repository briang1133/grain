// Small typed wrappers over Grain's own API.
import type { ThemePreference } from "./theme.ts";

export interface Me {
  email: string;
  theme: ThemePreference;
  saved: boolean;
}

export interface Hello {
  user: string | null;
  commit: string;
  engines: string[];
  lakebase: { ok: boolean; role?: string; error?: string };
  database: { state: "pending" | "ready" | "failed"; version?: number; error?: string };
}

export type ConfigStatus =
  | { state: "not_configured"; missing: string[] }
  | {
      state: "valid";
      repo: string;
      config: {
        engine: string;
        analytical: {
          warehouse: string;
          environments: {
            dev: { catalog: string; schema_prefix: string };
            prod: { catalog: string; schema?: string };
          };
        };
      };
    }
  | { state: "not_found" | "invalid"; repo: string; issues: { path: string; message: string }[] }
  | { state: "unreachable"; repo: string; error: string };

async function getJson<T>(path: string): Promise<T> {
  const res = await fetch(path);
  if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

export const api = {
  me: () => getJson<Me>("/api/me"),
  hello: () => getJson<Hello>("/api/hello"),
  config: () => getJson<ConfigStatus>("/api/config"),
  async saveTheme(theme: ThemePreference): Promise<Me> {
    const res = await fetch("/api/me/theme", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ theme }),
    });
    if (!res.ok) throw new Error(`Saving the theme failed: HTTP ${res.status}`);
    return (await res.json()) as Me;
  },
};
