// Authenticate as a GitHub App installation (spike S3, decision 20).
// The private key comes from a Databricks secret scope at runtime and is never logged.
import { createSign } from "node:crypto";

export const GITHUB_API = "https://api.github.com";
export const GITHUB_API_VERSION = "2026-03-10";

export type Fetch = typeof fetch;

export interface GitHubAppCredentials {
  /** The GitHub App's client ID, used as the JWT issuer (GitHub's recommendation). */
  clientId: string;
  installationId: string;
  /** PEM private key. */
  privateKey: string;
}

/** Permissions an installation token may request; never more than the app was granted. */
export type InstallationPermissions = Partial<
  Record<"contents" | "pull_requests" | "checks" | "statuses" | "metadata", "read" | "write">
>;

const b64url = (value: string | Buffer) => Buffer.from(value).toString("base64url");

export function createAppJwt(clientId: string, privateKey: string, now = Date.now()): string {
  const seconds = Math.floor(now / 1000);
  const header = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }));
  // Issued 60 s in the past against clock drift; GitHub allows at most 10 minutes.
  const payload = b64url(JSON.stringify({ iat: seconds - 60, exp: seconds + 540, iss: clientId }));
  const signature = createSign("RSA-SHA256").update(`${header}.${payload}`).sign(privateKey);
  return `${header}.${payload}.${b64url(signature)}`;
}

export function githubHeaders(token: string): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    Authorization: `Bearer ${token}`,
    "X-GitHub-Api-Version": GITHUB_API_VERSION,
    "User-Agent": "grain",
  };
}

export class GitHubError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "GitHubError";
  }
}

/**
 * GitHub's own reason for a refused request, as " GitHub said: …", or "" when the body has none.
 * Not for token requests, whose answers are about credentials.
 * Its `message` and each validation error's `message` or `field` and `code` are short and safe to
 * show; anything else is left out.
 */
export async function githubReason(res: Response): Promise<string> {
  const body = (await res.json().catch(() => null)) as {
    message?: unknown;
    errors?: { message?: unknown; field?: unknown; code?: unknown }[];
  } | null;
  if (!body) return "";
  const parts = [
    typeof body.message === "string" ? body.message : "",
    ...(Array.isArray(body.errors) ? body.errors : []).map((e) =>
      typeof e?.message === "string"
        ? e.message
        : [e?.field, e?.code].filter((x) => typeof x === "string").join(" "),
    ),
  ].filter(Boolean);
  return parts.length ? ` GitHub said: ${parts.join("; ").slice(0, 400)}` : "";
}

/**
 * Issues installation tokens restricted to one repository and to the permissions asked for,
 * and reuses each token until five minutes before it expires.
 */
export class InstallationTokens {
  private cache = new Map<string, { token: string; expiresAt: number }>();

  constructor(
    private readonly credentials: GitHubAppCredentials,
    private readonly fetchImpl: Fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async token(repoName: string, permissions: InstallationPermissions): Promise<string> {
    const key = `${repoName}:${JSON.stringify(Object.entries(permissions).toSorted())}`;
    const cached = this.cache.get(key);
    if (cached && cached.expiresAt - 5 * 60_000 > this.now()) return cached.token;

    const { clientId, installationId, privateKey } = this.credentials;
    const res = await this.fetchImpl(`${GITHUB_API}/app/installations/${installationId}/access_tokens`, {
      method: "POST",
      headers: githubHeaders(createAppJwt(clientId, privateKey, this.now())),
      body: JSON.stringify({ repositories: [repoName], permissions }),
    });
    if (!res.ok) {
      // GitHub's answer here is about credentials: keep it out of the message.
      throw new GitHubError(res.status, `GitHub refused an installation token (HTTP ${res.status}).`);
    }
    const body = (await res.json()) as { token: string; expires_at: string };
    this.cache.set(key, { token: body.token, expiresAt: Date.parse(body.expires_at) });
    return body.token;
  }
}
