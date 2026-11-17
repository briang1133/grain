// Test helpers: an in-memory Lakebase (PGlite) and an in-memory analytics repo.
import { PGlite } from "@electric-sql/pglite";
import { MIGRATIONS, runMigrations, type SqlClient } from "@grain/db";
import type { SpecRepo, WriteRequest } from "@grain/github";

export async function memoryDatabase(): Promise<{ db: PGlite; client: SqlClient }> {
  const db = new PGlite();
  const client: SqlClient = {
    query: async <T>(text: string, params?: unknown[]) => {
      if (params === undefined && text.includes(";")) {
        await db.exec(text);
        return { rows: [] as T[] };
      }
      return { rows: (await db.query<T>(text, params)).rows };
    },
  };
  await runMigrations(client, MIGRATIONS);
  return { db, client };
}

/** The analytics repo in memory: branches, files with blob SHAs, and the commits made. */
export function memoryRepo() {
  const branches = new Set(["main"]);
  const files = new Map<string, { content: string; sha: string }>();
  const commits: WriteRequest[] = [];
  let n = 0;
  const sha = () => (++n).toString(16).padStart(40, "0");
  const repo: SpecRepo = {
    async readFile(path, branch) {
      return files.get(`${branch}:${path}`) ?? null;
    },
    async listFiles(dir, branch) {
      const prefix = `${branch}:${dir}/`;
      return [...files.keys()]
        .filter((k) => k.startsWith(prefix) && !k.slice(prefix.length).includes("/"))
        .map((k) => k.slice(branch.length + 1));
    },
    async ensureBranch(branch) {
      if (branches.has(branch)) return { created: false };
      branches.add(branch);
      return { created: true };
    },
    async writeFile(request) {
      const key = `${request.branch}:${request.path}`;
      if ((files.get(key)?.sha ?? null) !== request.sha) return { state: "conflict" };
      const blob = sha();
      files.set(key, { content: request.content, sha: blob });
      commits.push(request);
      return { state: "committed", commitSha: sha(), blobSha: blob, commitUrl: "https://example.com/c" };
    },
  };
  return { repo, branches, files, commits };
}
