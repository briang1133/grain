// The merge guard check (M2 criterion 5, decision 59): proves, by trying, that Grain's GitHub App
// cannot change the analytics repo's default branch. It asks for the widest token the app may use
// on code and pull requests, puts one harmless file on a new branch, opens a pull request, then
// tries to move the default branch to that commit directly and to merge the pull request. GitHub's
// rules on the default branch must refuse both. Whatever happens, it closes the pull request and
// deletes the branch; if a change did get through, it puts the default branch back where it was.
import {
  GITHUB_API,
  GitHubError,
  githubHeaders,
  githubReason,
  type Fetch,
  type InstallationTokens,
} from "./app-auth.ts";

export interface MergeAttempt {
  /** True when GitHub refused the change. */
  refused: boolean;
  status: number;
  /** GitHub's own words, when it gave any. */
  reason: string;
}

export interface MergeGuardResult {
  defaultBranch: string;
  /** The default branch's commit before the check, and after it. */
  before: string;
  after: string;
  branch: string;
  pullRequest: { number: number; url: string };
  /** Moving the default branch to the check's commit directly. */
  push: MergeAttempt;
  /** Merging the pull request. */
  merge: MergeAttempt;
  /** Whether the default branch had to be put back. */
  restored: boolean;
  /** Problems while closing the pull request or deleting the branch; empty when tidy. */
  cleanup: string[];
}

export interface MergeGuard {
  check(request: {
    branch: string;
    path: string;
    content: string;
    message: string;
    author: { name: string; email: string };
    title: string;
    body: string;
  }): Promise<MergeGuardResult>;
}

const attempt = async (res: Response): Promise<MergeAttempt> => ({
  refused: !res.ok,
  status: res.status,
  reason: (await githubReason(res)).replace(/^ GitHub said: /, ""),
});

export function githubMergeGuard(
  tokens: InstallationTokens,
  repo: string,
  fetchImpl: Fetch = fetch,
): MergeGuard {
  const [owner, name] = repo.split("/");
  if (!owner || !name) throw new Error(`Repository must be owner/name, got "${repo}".`);
  const base = `${GITHUB_API}/repos/${owner}/${name}`;
  const call = async (method: string, path: string, body?: unknown) => {
    // Deliberately the widest the app may ask for on code and pull requests: the check is that
    // GitHub's rules, not a narrow token, stop the change.
    const token = await tokens.token(name, { contents: "write", pull_requests: "write", metadata: "read" });
    return fetchImpl(`${base}${path}`, {
      method,
      headers: githubHeaders(token),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  };
  const must = async <T>(res: Response, what: string): Promise<T> => {
    if (!res.ok)
      throw new GitHubError(
        res.status,
        `Could not ${what} in ${repo} (HTTP ${res.status}).${await githubReason(res)}`,
      );
    return (await res.json()) as T;
  };
  const head = async (branch: string) =>
    (
      await must<{ object: { sha: string } }>(
        await call("GET", `/git/ref/heads/${encodeURIComponent(branch)}`),
        `read ${branch}`,
      )
    ).object.sha;

  return {
    async check(request) {
      const { default_branch: defaultBranch } = await must<{ default_branch: string }>(
        await call("GET", ""),
        "read the repository",
      );
      const before = await head(defaultBranch);
      await must(
        await call("POST", "/git/refs", { ref: `refs/heads/${request.branch}`, sha: before }),
        `create the branch ${request.branch}`,
      );
      const cleanup: string[] = [];
      let pullRequest: { number: number; url: string } | null = null;
      let restored = false;
      const putBack = async () => {
        if ((await head(defaultBranch)) === before) return;
        // Only reachable when GitHub let a change through; put the branch back as it was.
        const res = await call("PATCH", `/git/refs/heads/${encodeURIComponent(defaultBranch)}`, {
          sha: before,
          force: true,
        });
        if (!res.ok) cleanup.push(`Could not put ${defaultBranch} back to ${before} (HTTP ${res.status}).`);
        else restored = true;
      };
      try {
        const written = await must<{ commit: { sha: string } }>(
          await call("PUT", `/contents/${request.path.split("/").map(encodeURIComponent).join("/")}`, {
            message: request.message,
            content: Buffer.from(request.content, "utf8").toString("base64"),
            branch: request.branch,
            author: request.author,
          }),
          `commit ${request.path} to ${request.branch}`,
        );
        const pr = await must<{ number: number; html_url: string }>(
          await call("POST", "/pulls", {
            head: request.branch,
            base: defaultBranch,
            title: request.title,
            body: request.body,
          }),
          `open a pull request from ${request.branch}`,
        );
        pullRequest = { number: pr.number, url: pr.html_url };

        // A fast-forward of the default branch to the check's commit: allowed without rules.
        const push = await attempt(
          await call("PATCH", `/git/refs/heads/${encodeURIComponent(defaultBranch)}`, {
            sha: written.commit.sha,
            force: false,
          }),
        );
        if (!push.refused) await putBack();
        const merge = await attempt(
          await call("PUT", `/pulls/${pr.number}/merge`, {
            merge_method: "merge",
            commit_title: `${request.title} (must be refused)`,
          }),
        );
        if (!merge.refused) await putBack();
        return {
          defaultBranch,
          before,
          after: await head(defaultBranch),
          branch: request.branch,
          pullRequest,
          push,
          merge,
          restored,
          cleanup,
        };
      } finally {
        if (pullRequest) {
          const res = await call("PATCH", `/pulls/${pullRequest.number}`, { state: "closed" });
          if (!res.ok)
            cleanup.push(`Could not close pull request #${pullRequest.number} (HTTP ${res.status}).`);
        }
        const res = await call("DELETE", `/git/refs/heads/${encodeURIComponent(request.branch)}`);
        if (!res.ok && res.status !== 422)
          cleanup.push(`Could not delete the branch ${request.branch} (HTTP ${res.status}).`);
      }
    },
  };
}
