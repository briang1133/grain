// The issue's pull request in the analytics repo (issue #34). Grain opens it from the issue's branch
// into the default branch with the evidence pack as its description, and updates the description
// when the evidence changes. It never merges: the GitHub App has no permission to, and branch
// protection asks for a person's approval (M2 criterion 5).
import {
  GITHUB_API,
  GitHubError,
  githubHeaders,
  githubReason,
  type Fetch,
  type InstallationTokens,
} from "./app-auth.ts";

export interface PullRequest {
  number: number;
  url: string;
  state: "open" | "closed";
  merged: boolean;
  head: string;
  base: string;
  title: string;
}

export interface PullRequests {
  /** The open pull request from a branch of this repository, or null. */
  findOpen(head: string): Promise<PullRequest | null>;
  open(request: { head: string; base: string; title: string; body: string }): Promise<PullRequest>;
  update(number: number, changes: { title?: string; body?: string }): Promise<PullRequest>;
}

interface Raw {
  number: number;
  html_url: string;
  state: "open" | "closed";
  merged_at?: string | null;
  title: string;
  head: { ref: string };
  base: { ref: string };
}

const toPullRequest = (p: Raw): PullRequest => ({
  number: p.number,
  url: p.html_url,
  state: p.state,
  merged: Boolean(p.merged_at),
  head: p.head.ref,
  base: p.base.ref,
  title: p.title,
});

export function githubPullRequests(
  tokens: InstallationTokens,
  repo: string,
  fetchImpl: Fetch = fetch,
): PullRequests {
  const [owner, name] = repo.split("/");
  if (!owner || !name) throw new Error(`Repository must be owner/name, got "${repo}".`);
  const base = `${GITHUB_API}/repos/${owner}/${name}/pulls`;
  const call = async (method: string, path: string, body?: unknown, write = false) => {
    // Contents read lets the token resolve the branches a pull request names: without it GitHub
    // answers a new pull request with 422 (GR-17, 2 December 2026). Never contents write.
    const token = await tokens.token(
      name,
      write
        ? { contents: "read", pull_requests: "write", metadata: "read" }
        : { contents: "read", pull_requests: "read", metadata: "read" },
    );
    return fetchImpl(`${base}${path}`, {
      method,
      headers: githubHeaders(token),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const fail = async (res: Response, what: string): Promise<never> => {
    throw new GitHubError(
      res.status,
      `Could not ${what} in ${repo} (HTTP ${res.status}).${await githubReason(res)}`,
    );
  };

  return {
    async findOpen(head) {
      const res = await call("GET", `?state=open&head=${encodeURIComponent(`${owner}:${head}`)}`);
      if (!res.ok) return await fail(res, `look up the pull request from ${head}`);
      const list = (await res.json()) as Raw[];
      return list[0] ? toPullRequest(list[0]) : null;
    },
    async open(request) {
      const res = await call("POST", "", request, true);
      if (!res.ok) return await fail(res, `open a pull request from ${request.head}`);
      return toPullRequest((await res.json()) as Raw);
    },
    async update(number, changes) {
      const res = await call("PATCH", `/${number}`, changes, true);
      if (!res.ok) return await fail(res, `update pull request #${number}`);
      return toPullRequest((await res.json()) as Raw);
    },
  };
}
