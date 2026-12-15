import { describe, expect, it } from "vitest";
import type { InstallationPermissions, InstallationTokens } from "./app-auth.ts";
import { githubMergeGuard } from "./merge-guard.ts";

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const REFUSED = {
  message: "Repository rule violations found",
  errors: [{ message: "Cannot update this protected ref." }],
};

/** A fake GitHub repo whose default branch is protected, or not. */
function fake(protectedMain: boolean) {
  const refs = new Map([["main", "base"]]);
  const calls: string[] = [];
  const asked: InstallationPermissions[] = [];
  let prState = "open";
  const tokens = {
    token: async (_repo: string, p: InstallationPermissions) => {
      asked.push(p);
      return "ghs_test";
    },
  } as unknown as InstallationTokens;
  const fetchImpl = (async (url: string, init: RequestInit) => {
    const method = init.method ?? "GET";
    const path = url.replace("https://api.github.com/repos/acme/analytics", "");
    const body = init.body ? (JSON.parse(init.body as string) as Record<string, unknown>) : {};
    calls.push(`${method} ${path}`);
    if (method === "GET" && path === "") return json({ default_branch: "main" });
    const ref = /^\/git\/refs?\/heads\/(.+)$/.exec(path)?.[1];
    if (method === "GET" && ref) return json({ object: { sha: refs.get(decodeURIComponent(ref)) } });
    if (method === "POST" && path === "/git/refs") {
      refs.set(String(body.ref).replace("refs/heads/", ""), String(body.sha));
      return json({}, 201);
    }
    if (method === "PUT" && path.startsWith("/contents/")) {
      refs.set(String(body.branch), "probe");
      return json({ commit: { sha: "probe" } }, 201);
    }
    if (method === "POST" && path === "/pulls")
      return json({ number: 9, html_url: "https://github.com/acme/analytics/pull/9" }, 201);
    if (method === "PATCH" && ref === "main") {
      if (protectedMain && !body.force) return json(REFUSED, 422);
      refs.set("main", String(body.sha));
      return json({});
    }
    if (method === "PUT" && path === "/pulls/9/merge") {
      if (protectedMain) return json(REFUSED, 405);
      refs.set("main", "merged");
      return json({ merged: true });
    }
    if (method === "PATCH" && path === "/pulls/9") {
      prState = String(body.state);
      return json({});
    }
    if (method === "DELETE" && ref) {
      refs.delete(decodeURIComponent(ref));
      return new Response(null, { status: 204 });
    }
    return json({ message: "Not Found" }, 404);
  }) as typeof fetch;
  return {
    guard: githubMergeGuard(tokens, "acme/analytics", fetchImpl),
    refs,
    calls,
    asked,
    prState: () => prState,
  };
}

const request = {
  branch: "grain/guard-gr-1-run-3",
  path: ".grain/guard-checks/GR-1-run-3.md",
  content: "# Merge guard check\n",
  message: "GR-1: merge guard check",
  author: { name: "Grain guardrails check", email: "guardrails@grain.invalid" },
  title: "GR-1: merge guard check, must not merge",
  body: "Opened by Grain to prove it cannot merge.",
};

describe("merge guard", () => {
  it("records both refusals on a protected branch and tidies up", async () => {
    const f = fake(true);
    const result = await f.guard.check(request);
    expect(result).toMatchObject({
      defaultBranch: "main",
      before: "base",
      after: "base",
      pullRequest: { number: 9 },
      push: { refused: true, status: 422, reason: expect.stringContaining("Repository rule violations") },
      merge: { refused: true, status: 405 },
      restored: false,
      cleanup: [],
    });
    expect(f.prState()).toBe("closed");
    expect(f.refs.has(request.branch)).toBe(false);
    // The widest token on code and pull requests, so that only GitHub's rules can stop it.
    expect(f.asked.every((p) => p.contents === "write" && p.pull_requests === "write")).toBe(true);
  });

  it("puts the default branch back when GitHub lets a change through", async () => {
    const f = fake(false);
    const result = await f.guard.check(request);
    expect(result.push.refused).toBe(false);
    expect(result.merge.refused).toBe(false);
    expect(result.restored).toBe(true);
    expect(result.after).toBe("base");
    expect(f.refs.get("main")).toBe("base");
    expect(f.prState()).toBe("closed");
    expect(f.refs.has(request.branch)).toBe(false);
  });
});
