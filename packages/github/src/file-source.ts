// Read files from the analytics repo through the GitHub contents API.
import type { ConfigSource } from "@grain/core";
import { GITHUB_API, GitHubError, githubHeaders, type Fetch, type InstallationTokens } from "./app-auth.ts";

export interface RepoRef {
  /** owner/name */
  repo: string;
  /** Branch, tag or commit. Omit for the repository's default branch. */
  ref?: string;
}

export function githubFileSource(
  tokens: InstallationTokens,
  target: RepoRef,
  fetchImpl: Fetch = fetch,
): ConfigSource {
  const [owner, name] = target.repo.split("/");
  if (!owner || !name) throw new Error(`Repository must be owner/name, got "${target.repo}".`);
  return {
    label: `${target.repo}${target.ref ? `@${target.ref}` : ""}`,
    async readFile(path: string) {
      const token = await tokens.token(name, { contents: "read", metadata: "read" });
      const encoded = path.split("/").map(encodeURIComponent).join("/");
      const query = target.ref ? `?ref=${encodeURIComponent(target.ref)}` : "";
      const res = await fetchImpl(`${GITHUB_API}/repos/${owner}/${name}/contents/${encoded}${query}`, {
        headers: { ...githubHeaders(token), Accept: "application/vnd.github.raw+json" },
      });
      if (res.status === 404) return null;
      if (!res.ok)
        throw new GitHubError(res.status, `Could not read ${path} from ${target.repo} (HTTP ${res.status}).`);
      return res.text();
    },
    async listFolders(dir: string) {
      const token = await tokens.token(name, { contents: "read", metadata: "read" });
      const encoded = dir.split("/").map(encodeURIComponent).join("/");
      const query = target.ref ? `?ref=${encodeURIComponent(target.ref)}` : "";
      const res = await fetchImpl(`${GITHUB_API}/repos/${owner}/${name}/contents/${encoded}${query}`, {
        headers: githubHeaders(token),
      });
      if (res.status === 404) return [];
      if (!res.ok)
        throw new GitHubError(res.status, `Could not list ${dir} in ${target.repo} (HTTP ${res.status}).`);
      const body = (await res.json()) as { type?: string; path?: string }[] | { type?: string };
      if (!Array.isArray(body)) return [];
      return body.filter((e) => e.type === "dir" && typeof e.path === "string").map((e) => e.path!);
    },
  };
}
