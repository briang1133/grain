// The workspace's REST API, as the job's identity.

export interface Workspace {
  /** Call the REST API; resolves to the parsed JSON, or rejects with the status and the error code. */
  call<T>(method: string, path: string, body?: unknown): Promise<T>;
}

export class WorkspaceError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "WorkspaceError";
  }
}

export function workspaceClient(host: string, auth: string, fetchImpl: typeof fetch = fetch): Workspace {
  return {
    async call<T>(method: string, path: string, body?: unknown): Promise<T> {
      const res = await fetchImpl(`${host}${path}`, {
        method,
        headers: { Authorization: auth, "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const text = await res.text();
      const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      if (!res.ok) {
        const code = typeof data.error_code === "string" ? data.error_code : "UNKNOWN";
        // The workspace's own message names the missing privilege, which is what a person needs.
        const detail = typeof data.message === "string" ? data.message.slice(0, 300) : "";
        throw new WorkspaceError(
          res.status,
          code,
          `${method} ${path.split("?")[0]}: HTTP ${res.status} ${code}${detail ? `: ${detail}` : ""}`,
        );
      }
      return data as T;
    },
  };
}
