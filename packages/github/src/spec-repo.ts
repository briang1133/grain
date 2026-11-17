// Read and commit spec documents in the analytics repo (issue #18).
//
// Commits go to the issue's own branch, never the default branch. The engineer is the commit's
// author; the GitHub App is its committer. Updating a file names the blob it replaces, so a file
// changed in Git since the draft was started is refused by GitHub instead of overwritten.
import { GITHUB_API, GitHubError, githubHeaders, type Fetch, type InstallationTokens } from "./app-auth.ts";

export interface SpecFile {
  content: string;
  /** The blob SHA, needed to update the file. */
  sha: string;
}

export interface Person {
  name: string;
  email: string;
}

export interface WriteRequest {
  path: string;
  branch: string;
  content: string;
  message: string;
  author: Person;
  /** The blob being replaced, or null when the file should not exist yet. */
  sha: string | null;
}

export type WriteResult =
  | { state: "committed"; commitSha: string; blobSha: string; commitUrl: string }
  | { state: "conflict" };

/** What Grain needs from the analytics repo to commit specs. Tests use an in-memory one. */
export interface SpecRepo {
  /** The file on a branch, or null when the branch or the file does not exist. */
  readFile(path: string, branch: string): Promise<SpecFile | null>;
  /** Paths of the files directly in a folder on a branch; empty when the folder does not exist. */
  listFiles(dir: string, branch: string): Promise<string[]>;
  /** Create the branch from the default branch's head unless it exists. */
  ensureBranch(branch: string): Promise<{ created: boolean }>;
  writeFile(request: WriteRequest): Promise<WriteResult>;
}

const encodePath = (path: string) => path.split("/").map(encodeURIComponent).join("/");

export function githubSpecRepo(tokens: InstallationTokens, repo: string, fetchImpl: Fetch = fetch): SpecRepo {
  const [owner, name] = repo.split("/");
  if (!owner || !name) throw new Error(`Repository must be owner/name, got "${repo}".`);
  const base = `${GITHUB_API}/repos/${owner}/${name}`;

  const call = async (method: string, path: string, body?: unknown, write = false) => {
    const token = await tokens.token(
      name,
      write ? { contents: "write", metadata: "read" } : { contents: "read", metadata: "read" },
    );
    return fetchImpl(`${base}${path}`, {
      method,
      headers: githubHeaders(token),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const fail = (res: Response, what: string): never => {
    throw new GitHubError(res.status, `Could not ${what} in ${repo} (HTTP ${res.status}).`);
  };

  return {
    async readFile(path, branch) {
      const res = await call("GET", `/contents/${encodePath(path)}?ref=${encodeURIComponent(branch)}`);
      if (res.status === 404) return null;
      if (!res.ok) return fail(res, `read ${path}`);
      const body = (await res.json()) as { type?: string; content?: string; encoding?: string; sha: string };
      if (body.type !== "file" || body.encoding !== "base64" || body.content === undefined) {
        throw new GitHubError(422, `${path} in ${repo} is not a readable file.`);
      }
      return { content: Buffer.from(body.content, "base64").toString("utf8"), sha: body.sha };
    },

    async listFiles(dir, branch) {
      const res = await call("GET", `/contents/${encodePath(dir)}?ref=${encodeURIComponent(branch)}`);
      if (res.status === 404) return [];
      if (!res.ok) return fail(res, `list ${dir}`);
      const body = (await res.json()) as { type?: string; path?: string }[] | { type?: string };
      if (!Array.isArray(body)) return [];
      return body.filter((e) => e.type === "file" && typeof e.path === "string").map((e) => e.path!);
    },

    async ensureBranch(branch) {
      const existing = await call("GET", `/git/ref/heads/${encodePath(branch)}`);
      if (existing.ok) return { created: false };
      if (existing.status !== 404) return fail(existing, `read branch ${branch}`);

      const repoRes = await call("GET", "");
      if (!repoRes.ok) return fail(repoRes, "read the repository");
      const { default_branch: defaultBranch } = (await repoRes.json()) as { default_branch: string };
      const head = await call("GET", `/git/ref/heads/${encodePath(defaultBranch)}`);
      if (!head.ok) return fail(head, `read branch ${defaultBranch}`);
      const { object } = (await head.json()) as { object: { sha: string } };

      const created = await call("POST", "/git/refs", { ref: `refs/heads/${branch}`, sha: object.sha }, true);
      if (created.ok) return { created: true };
      // Another request created it first.
      const again = await call("GET", `/git/ref/heads/${encodePath(branch)}`);
      if (again.ok) return { created: false };
      return fail(created, `create branch ${branch}`);
    },

    async writeFile(request) {
      const res = await call(
        "PUT",
        `/contents/${encodePath(request.path)}`,
        {
          message: request.message,
          content: Buffer.from(request.content, "utf8").toString("base64"),
          branch: request.branch,
          author: request.author,
          ...(request.sha ? { sha: request.sha } : {}),
        },
        true,
      );
      // 409: the named blob is not the current one. 422 with no sha: the file already exists.
      if (res.status === 409) return { state: "conflict" };
      if (res.status === 422 && request.sha === null) {
        const current = await this.readFile(request.path, request.branch);
        if (current) return { state: "conflict" };
      }
      if (!res.ok) return fail(res, `commit ${request.path}`);
      const body = (await res.json()) as {
        content: { sha: string };
        commit: { sha: string; html_url: string };
      };
      return {
        state: "committed",
        commitSha: body.commit.sha,
        blobSha: body.content.sha,
        commitUrl: body.commit.html_url,
      };
    },
  };
}
