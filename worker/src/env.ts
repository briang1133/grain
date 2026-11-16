// What the job's Python wrapper (run.py) hands the worker, as environment variables. Credentials
// arrive here, never as job parameters, so they do not appear in the job's run history.

export interface WorkerEnv {
  databricksHost: string;
  /** "Bearer …" for the workspace, as the job's identity (the app's service principal). */
  databricksAuth: string;
  pg: { host: string; database: string; user: string; password: string };
  github: { repo: string; clientId: string; installationId: string; privateKey: string };
  /** The serving endpoint agents call (decision 36), or null when the app has none. */
  modelEndpoint: string | null;
}

export function readWorkerEnv(env: Record<string, string | undefined>): WorkerEnv {
  const need = (name: string) => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`The worker needs ${name}; run.py sets it.`);
    return value;
  };
  return {
    databricksHost: need("DATABRICKS_HOST").replace(/\/+$/, ""),
    databricksAuth: need("DATABRICKS_AUTH_HEADER"),
    pg: {
      host: need("PGHOST"),
      database: need("PGDATABASE"),
      user: need("PGUSER"),
      password: need("PGPASSWORD"),
    },
    github: {
      repo: need("GRAIN_ANALYTICS_REPO"),
      clientId: need("GRAIN_GITHUB_APP_CLIENT_ID"),
      installationId: need("GRAIN_GITHUB_APP_INSTALLATION_ID"),
      privateKey: need("GITHUB_APP_PRIVATE_KEY"),
    },
    modelEndpoint: env.GRAIN_MODEL_ENDPOINT?.trim() || null,
  };
}
