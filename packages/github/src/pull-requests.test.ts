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
