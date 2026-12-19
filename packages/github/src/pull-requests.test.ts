import { describe, expect, it } from "vitest";
import type { InstallationPermissions, InstallationTokens } from "./app-auth.ts";
import { githubPullRequests } from "./pull-requests.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const raw = (number: number, title: string) => ({
  number,
  html_url: `https://github.com/acme/analytics/pull/${number}`,
  state: "open",
  merged_at: null,
  title,
  head: { ref: "grain/gr-14" },
  base: { ref: "main" },
});

function fake() {
  const calls: { method: string; url: string; body?: Record<string, unknown> }[] = [];
  const asked: InstallationPermissions[] = [];
  const tokens = {
    token: async (_repo: string, p: InstallationPermissions) => {
      asked.push(p);
      return "ghs_test";
    },
  } as unknown as InstallationTokens;
  let open: ReturnType<typeof raw> | null = null;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
    calls.push({ method: init.method ?? "GET", url, body });
    if (init.method === "GET") return json(open ? [open] : []);
    if (init.method === "POST") return json((open = raw(7, String(body!.title))), 201);
    if (init.method === "PATCH") return json({ ...open!, title: body!.title ?? open!.title });
    return json({}, 404);
  }) as typeof fetch;
  return { pulls: githubPullRequests(tokens, "acme/analytics", fetchImpl), calls, asked };
}

describe("pull requests", () => {
  it("finds the open pull request from a branch, opens one, and updates its description", async () => {
    const { pulls, calls, asked } = fake();
    expect(await pulls.findOpen("grain/gr-14")).toBeNull();
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: "https://api.github.com/repos/acme/analytics/pulls?state=open&head=acme%3Agrain%2Fgr-14",
    });
    const opened = await pulls.open({
      head: "grain/gr-14",
      base: "main",
      title: "GR-14: fix",
      body: "# Evidence",
    });
    expect(opened).toEqual({
      number: 7,
      url: "https://github.com/acme/analytics/pull/7",
      state: "open",
      merged: false,
      head: "grain/gr-14",
      base: "main",
      title: "GR-14: fix",
    });
    expect(calls[1]).toMatchObject({
      method: "POST",
      url: "https://api.github.com/repos/acme/analytics/pulls",
      body: { head: "grain/gr-14", base: "main", title: "GR-14: fix", body: "# Evidence" },
    });
    expect((await pulls.findOpen("grain/gr-14"))?.number).toBe(7);
    await pulls.update(7, { body: "# Evidence, again" });
    expect(calls[3]).toMatchObject({
      method: "PATCH",
      url: "https://api.github.com/repos/acme/analytics/pulls/7",
      body: { body: "# Evidence, again" },
    });
    // Contents read resolves the branches; writing asks for pull requests only, never contents write.
    expect(asked).toEqual([
      { contents: "read", pull_requests: "read", metadata: "read" },
      { contents: "read", pull_requests: "write", metadata: "read" },
      { contents: "read", pull_requests: "read", metadata: "read" },
      { contents: "read", pull_requests: "write", metadata: "read" },
    ]);
  });

  it("says what GitHub said when it refuses a pull request", async () => {
    const tokens = { token: async () => "ghs_test" } as unknown as InstallationTokens;
    const fetchImpl = (async () =>
      json(
        {
          message: "Validation Failed",
          errors: [{ resource: "PullRequest", field: "head", code: "invalid" }],
          documentation_url: "https://docs.github.com/rest",
        },
        422,
      )) as typeof fetch;
    const pulls = githubPullRequests(tokens, "acme/analytics", fetchImpl);
    await expect(pulls.open({ head: "grain/gr-17", base: "main", title: "t", body: "b" })).rejects.toThrow(
      "Could not open a pull request from grain/gr-17 in acme/analytics (HTTP 422). GitHub said: Validation Failed; head invalid",
    );
  });
});

describe("reviews", () => {
  const tokens = { token: async () => "ghs_test" } as unknown as InstallationTokens;

  it("lists changed files across pages and comments without ever approving", async () => {
    const calls: { url: string; body?: Record<string, unknown> }[] = [];
    const fetchImpl = (async (url: string, init: RequestInit) => {
      const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : undefined;
      calls.push({ url, body });
      if (url.includes("/files?")) {
        const page = Number(new URL(url).searchParams.get("page"));
        const n = page === 1 ? 100 : 2;
        return json(
          Array.from({ length: n }, (_, i) => ({
            filename: `f${page}-${i}.sql`,
            status: "added",
            ...(i ? { patch: "@@" } : {}),
          })),
        );
      }
      return json({ id: 9, html_url: "https://github.com/acme/analytics/pull/7#pullrequestreview-9" });
    }) as typeof fetch;
    const pulls = githubPullRequests(tokens, "acme/analytics", fetchImpl);
    const files = await pulls.files(7);
    expect(files).toHaveLength(102);
    expect(files[0]).toEqual({ path: "f1-0.sql", status: "added", patch: null });
    const made = await pulls.comment(7, {
      body: "First look.",
      comments: [{ path: "a.sql", line: 3, body: "Check." }],
    });
    expect(made).toEqual({
      id: 9,
      url: "https://github.com/acme/analytics/pull/7#pullrequestreview-9",
      inline: true,
    });
    expect(calls.at(-1)!.body).toEqual({
      event: "COMMENT",
      body: "First look.",
      comments: [{ path: "a.sql", line: 3, side: "RIGHT", body: "Check." }],
    });
  });

  it("puts the comments in the body when GitHub refuses them inline", async () => {
    const bodies: Record<string, unknown>[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string) as Record<string, unknown>;
      bodies.push(body);
      return body.comments
        ? json({ message: "Line could not be resolved" }, 422)
        : json({ id: 3, html_url: "u" });
    }) as typeof fetch;
    const made = await githubPullRequests(tokens, "acme/analytics", fetchImpl).comment(7, {
      body: "First look.",
      comments: [{ path: "a.sql", line: 3, body: "Check." }],
    });
    expect(made.inline).toBe(false);
    expect(bodies[1]).toEqual({ event: "COMMENT", body: "First look.\n\n**a.sql:3**: Check." });
    expect(bodies.every((b) => b.event === "COMMENT")).toBe(true);
  });
});

const checkRun = (name: string, started: string, conclusion: string | null) => ({
  name,
  status: conclusion ? "completed" : "in_progress",
  conclusion,
  html_url: `https://github.com/acme/analytics/runs/${started}`,
  started_at: started,
  completed_at: conclusion ? started : null,
});

describe("merges and deploy checks", () => {
  const SHA = "a".repeat(40);
  function fakeMerged(pr: Record<string, unknown>, runs: unknown[]) {
    const calls: string[] = [];
    const asked: InstallationPermissions[] = [];
    const tokens = {
      token: async (_repo: string, p: InstallationPermissions) => {
        asked.push(p);
        return "ghs_test";
      },
    } as unknown as InstallationTokens;
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      return url.includes("/check-runs") ? json({ total_count: runs.length, check_runs: runs }) : json(pr);
    }) as typeof fetch;
    return { pulls: githubPullRequests(tokens, "acme/analytics", fetchImpl), calls, asked };
  }

  it("reads the merge commit and who merged", async () => {
    const { pulls, calls } = fakeMerged(
      {
        ...raw(7, "GR-14"),
        state: "closed",
        merged_at: "2026-12-19T10:00:00Z",
        merge_commit_sha: SHA,
        merged_by: { login: "octocat" },
      },
      [],
    );
    expect(await pulls.merge(7)).toEqual({
      merged: true,
      commit: SHA,
      by: "octocat",
      at: "2026-12-19T10:00:00Z",
    });
    expect(calls[0]).toBe("https://api.github.com/repos/acme/analytics/pulls/7");
  });

  it("gives no merge commit for an open pull request", async () => {
    const { pulls } = fakeMerged({ ...raw(7, "GR-14"), merge_commit_sha: "b".repeat(40) }, []);
    expect(await pulls.merge(7)).toEqual({ merged: false, commit: null, by: null, at: null });
  });

  it("finds the newest check run with the deploy job's name, with Checks read only", async () => {
    const { pulls, calls, asked } = fakeMerged({}, [
      checkRun("Deploy to prod", "2026-12-19T10:01:00Z", "failure"),
      checkRun("Deploy to prod", "2026-12-19T10:05:00Z", null),
      checkRun("lint", "2026-12-19T10:09:00Z", "success"),
    ]);
    expect(await pulls.checkRun(SHA, "Deploy to prod")).toMatchObject({
      status: "in_progress",
      conclusion: null,
      url: "https://github.com/acme/analytics/runs/2026-12-19T10:05:00Z",
    });
    expect(calls[0]).toBe(
      `https://api.github.com/repos/acme/analytics/commits/${SHA}/check-runs?check_name=Deploy%20to%20prod&filter=latest&per_page=10`,
    );
    expect(asked).toEqual([{ checks: "read", metadata: "read" }]);
    await expect(pulls.checkRun("main", "Deploy to prod")).rejects.toThrow("is not a commit SHA");
  });

  it("gives null when the commit has no such check", async () => {
    const { pulls } = fakeMerged({}, []);
    expect(await pulls.checkRun(SHA, "Deploy to prod")).toBeNull();
  });
});
