import { describe, expect, it } from "vitest";
import type { InstallationTokens } from "./app-auth.ts";
import { githubSpecRepo } from "./spec-repo.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** A tiny fake of the GitHub endpoints spec commits use, enough to check the requests. */
function fakeGitHub() {
  const refs = new Map<string, string>([["main", "c0"]]);
  const files = new Map<string, { content: string; sha: string }>();
  const calls: { method: string; path: string; body?: Record<string, unknown> }[] = [];
  let n = 0;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const u = new URL(url);
    const path = u.pathname.replace("/repos/acme/analytics", "");
    const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
    calls.push({ method: init.method ?? "GET", path: path + u.search, body });
    if (path === "") return json({ default_branch: "main" });
    const ref = /^\/git\/ref\/heads\/(.+)$/.exec(path);
    if (ref) {
      const sha = refs.get(decodeURIComponent(ref[1]!));
      return sha ? json({ object: { sha } }) : json({ message: "Not Found" }, 404);
    }
    if (path === "/git/refs" && init.method === "POST") {
      const name = String(body!.ref).replace("refs/heads/", "");
      if (refs.has(name)) return json({ message: "Reference already exists" }, 422);
      refs.set(name, String(body!.sha));
      return json({}, 201);
    }
    const contents = /^\/contents\/(.+)$/.exec(path);
    if (contents) {
      const branch = init.method === "PUT" ? String(body!.branch) : u.searchParams.get("ref")!;
      const key = `${branch}:${decodeURIComponent(contents[1]!)}`;
      if (!refs.has(branch)) return json({ message: "No commit found for the ref" }, 404);
      const current = files.get(key);
      const inDir = [...files.keys()].filter((k) => k.startsWith(`${key}/`));
      if (init.method !== "PUT" && !current && inDir.length > 0) {
        return json(inDir.map((k) => ({ type: "file", path: k.slice(branch.length + 1) })));
      }
      if (init.method !== "PUT") {
        return current
          ? json({
              type: "file",
              encoding: "base64",
              content: Buffer.from(current.content).toString("base64"),
              sha: current.sha,
            })
          : json({ message: "Not Found" }, 404);
      }
      if (current && body!.sha === undefined) return json({ message: '"sha" wasn\'t supplied.' }, 422);
      if (current && body!.sha !== current.sha) return json({ message: "does not match" }, 409);
      const sha = `b${++n}`;
      files.set(key, { content: Buffer.from(String(body!.content), "base64").toString(), sha });
      return json(
        {
          content: { sha },
          commit: { sha: `c${n}`, html_url: `https://github.com/acme/analytics/commit/c${n}` },
        },
        current ? 200 : 201,
      );
    }
    return json({ message: "unexpected" }, 500);
  }) as typeof fetch;
  return { refs, files, calls, fetchImpl };
}

const tokens = { token: async () => "ghs_test" } as unknown as InstallationTokens;
const ANA = { name: "ana@example.com", email: "ana@example.com" };

describe("spec repo", () => {
  it("creates the issue branch from the default branch once", async () => {
    const gh = fakeGitHub();
    const repo = githubSpecRepo(tokens, "acme/analytics", gh.fetchImpl);
    expect(await repo.ensureBranch("grain/gr-1")).toEqual({ created: true });
    expect(gh.refs.get("grain/gr-1")).toBe("c0");
    expect(await repo.ensureBranch("grain/gr-1")).toEqual({ created: false });
  });

  it("commits a new file with the engineer as author, then updates it by blob", async () => {
    const gh = fakeGitHub();
    const repo = githubSpecRepo(tokens, "acme/analytics", gh.fetchImpl);
    await repo.ensureBranch("grain/gr-1");
    const first = await repo.writeFile({
      path: "specs/GR-1/prd.md",
      branch: "grain/gr-1",
      content: "# one",
      message: "m",
      author: ANA,
      sha: null,
    });
    expect(first).toMatchObject({ state: "committed", blobSha: "b1" });
    const put = gh.calls.find((c) => c.method === "PUT")!;
    expect(put.body).toMatchObject({ branch: "grain/gr-1", author: ANA, message: "m" });
    expect(put.body).not.toHaveProperty("sha");
    expect(put.body).not.toHaveProperty("committer");

    expect(await repo.readFile("specs/GR-1/prd.md", "grain/gr-1")).toEqual({ content: "# one", sha: "b1" });
    const second = await repo.writeFile({
      path: "specs/GR-1/prd.md",
      branch: "grain/gr-1",
      content: "# two",
      message: "m",
      author: ANA,
      sha: "b1",
    });
    expect(second).toMatchObject({ state: "committed", blobSha: "b2" });
  });

  it("reports a conflict when the file changed in Git since the draft began", async () => {
    const gh = fakeGitHub();
    const repo = githubSpecRepo(tokens, "acme/analytics", gh.fetchImpl);
    await repo.ensureBranch("grain/gr-1");
    await repo.writeFile({
      path: "p.md",
      branch: "grain/gr-1",
      content: "a",
      message: "m",
      author: ANA,
      sha: null,
    });
    expect(
      await repo.writeFile({
        path: "p.md",
        branch: "grain/gr-1",
        content: "b",
        message: "m",
        author: ANA,
        sha: "old",
      }),
    ).toEqual({ state: "conflict" });
    expect(
      await repo.writeFile({
        path: "p.md",
        branch: "grain/gr-1",
        content: "b",
        message: "m",
        author: ANA,
        sha: null,
      }),
    ).toEqual({ state: "conflict" });
  });

  it("lists the files in a folder, and nothing for a folder that does not exist", async () => {
    const gh = fakeGitHub();
    gh.files.set("main:pipelines/a.sql", { content: "x", sha: "1" });
    gh.files.set("main:pipelines/b.sql", { content: "y", sha: "2" });
    const repo = githubSpecRepo(tokens, "acme/analytics", gh.fetchImpl);
    expect(await repo.listFiles("pipelines", "main")).toEqual(["pipelines/a.sql", "pipelines/b.sql"]);
    expect(await repo.listFiles("nothing", "main")).toEqual([]);
  });

  it("reads nothing from a branch or file that does not exist", async () => {
    const repo = githubSpecRepo(tokens, "acme/analytics", fakeGitHub().fetchImpl);
    expect(await repo.readFile("specs/GR-1/prd.md", "grain/gr-1")).toBeNull();
  });

  it("encodes paths and never writes to a branch it was not given", async () => {
    const gh = fakeGitHub();
    const repo = githubSpecRepo(tokens, "acme/analytics", gh.fetchImpl);
    await repo.ensureBranch("grain/gr-1");
    await repo.writeFile({
      path: "my specs/GR-1/prd.md",
      branch: "grain/gr-1",
      content: "x",
      message: "m",
      author: ANA,
      sha: null,
    });
    expect(gh.calls.some((c) => c.path === "/contents/my%20specs/GR-1/prd.md")).toBe(true);
    expect(
      gh.calls
        .filter((c) => c.method !== "GET")
        .every((c) => c.path === "/git/refs" || c.body?.branch === "grain/gr-1"),
    ).toBe(true);
  });
});
