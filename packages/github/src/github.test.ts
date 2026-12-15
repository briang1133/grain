import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it, vi } from "vitest";
import { createAppJwt, GITHUB_API_VERSION, GitHubError, InstallationTokens } from "./app-auth.ts";
import { githubFileSource } from "./file-source.ts";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = privateKey.export({ type: "pkcs1", format: "pem" }).toString();
const credentials = { clientId: "Iv23example", installationId: "42", privateKey: pem };
const NOW = Date.parse("2026-11-15T12:00:00Z");

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
const tokenResponse = () => json({ token: "ghs_test", expires_at: "2026-11-15T13:00:00Z" }, 201);

describe("createAppJwt", () => {
  it("signs an RS256 JWT issued by the client ID, valid for under 10 minutes", () => {
    const jwt = createAppJwt("Iv23example", pem, NOW);
    const [header, payload, signature] = jwt.split(".");
    expect(JSON.parse(Buffer.from(header!, "base64url").toString())).toEqual({ alg: "RS256", typ: "JWT" });
    const claims = JSON.parse(Buffer.from(payload!, "base64url").toString());
    expect(claims.iss).toBe("Iv23example");
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    const valid = createVerify("RSA-SHA256")
      .update(`${header}.${payload}`)
      .verify(publicKey, Buffer.from(signature!, "base64url"));
    expect(valid).toBe(true);
  });
});

describe("InstallationTokens", () => {
  it("asks for a token limited to one repository and the given permissions", async () => {
    const fetchImpl = vi.fn(async () => tokenResponse());
    const tokens = new InstallationTokens(credentials, fetchImpl as typeof fetch, () => NOW);
    expect(await tokens.token("analytics", { contents: "read" })).toBe("ghs_test");
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/app/installations/42/access_tokens");
    expect(JSON.parse(init.body as string)).toEqual({
      repositories: ["analytics"],
      permissions: { contents: "read" },
    });
    expect((init.headers as Record<string, string>)["X-GitHub-Api-Version"]).toBe(GITHUB_API_VERSION);
  });

  it("reuses a token until five minutes before it expires", async () => {
    let now = NOW;
    const fetchImpl = vi.fn(async () => tokenResponse());
    const tokens = new InstallationTokens(credentials, fetchImpl as typeof fetch, () => now);
    await tokens.token("analytics", { contents: "read" });
    now += 50 * 60_000;
    await tokens.token("analytics", { contents: "read" });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    now += 6 * 60_000;
    await tokens.token("analytics", { contents: "read" });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it("does not put GitHub's response in the error message", async () => {
    const fetchImpl = vi.fn(async () => json({ message: "Bad credentials" }, 401));
    const tokens = new InstallationTokens(credentials, fetchImpl as typeof fetch, () => NOW);
    await expect(tokens.token("analytics", { contents: "read" })).rejects.toThrow(
      new GitHubError(401, "GitHub refused an installation token (HTTP 401)."),
    );
  });
});

describe("githubFileSource", () => {
  const routes = (fileResponse: Response) =>
    vi.fn(async (url: string) => (url.includes("/access_tokens") ? tokenResponse() : fileResponse));

  it("reads a file's raw text from the default branch", async () => {
    const fetchImpl = routes(new Response("platform: databricks\n"));
    const tokens = new InstallationTokens(credentials, fetchImpl as unknown as typeof fetch, () => NOW);
    const source = githubFileSource(tokens, { repo: "acme/analytics" }, fetchImpl as unknown as typeof fetch);
    expect(await source.readFile(".grain/grain.yml")).toBe("platform: databricks\n");
    const [url, init] = fetchImpl.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/repos/acme/analytics/contents/.grain/grain.yml");
    expect((init.headers as Record<string, string>).Accept).toBe("application/vnd.github.raw+json");
  });

  it("reads from a given ref", async () => {
    const fetchImpl = routes(new Response("x"));
    const tokens = new InstallationTokens(credentials, fetchImpl as unknown as typeof fetch, () => NOW);
    await githubFileSource(
      tokens,
      { repo: "acme/analytics", ref: "feature/x" },
      fetchImpl as unknown as typeof fetch,
    ).readFile(".grain/grain.yml");
    expect(fetchImpl.mock.calls[1]![0]).toBe(
      "https://api.github.com/repos/acme/analytics/contents/.grain/grain.yml?ref=feature%2Fx",
    );
  });

  it("returns null for a missing file and throws for other failures", async () => {
    const missing = routes(new Response("", { status: 404 }));
    const tokensA = new InstallationTokens(credentials, missing as unknown as typeof fetch, () => NOW);
    expect(
      await githubFileSource(
        tokensA,
        { repo: "acme/analytics" },
        missing as unknown as typeof fetch,
      ).readFile("a"),
    ).toBeNull();

    const broken = routes(new Response("", { status: 500 }));
    const tokensB = new InstallationTokens(credentials, broken as unknown as typeof fetch, () => NOW);
    await expect(
      githubFileSource(tokensB, { repo: "acme/analytics" }, broken as unknown as typeof fetch).readFile("a"),
    ).rejects.toThrow(GitHubError);
  });

  it("lists the folders in a folder on the default branch, as the skills live in", async () => {
    const fetchImpl = routes(
      json([
        { type: "dir", path: ".grain/skills/sql-style" },
        { type: "file", path: ".grain/skills/README.md" },
        { type: "dir", path: ".grain/skills/docs" },
      ]),
    );
    const tokens = new InstallationTokens(credentials, fetchImpl as unknown as typeof fetch, () => NOW);
    const source = githubFileSource(tokens, { repo: "acme/analytics" }, fetchImpl as unknown as typeof fetch);
    expect(await source.listFolders!(".grain/skills")).toEqual([
      ".grain/skills/sql-style",
      ".grain/skills/docs",
    ]);
    const [url, init] = fetchImpl.mock.calls[1] as unknown as [string, RequestInit];
    expect(url).toBe("https://api.github.com/repos/acme/analytics/contents/.grain/skills");
    expect((init.headers as Record<string, string>).Accept).toBe("application/vnd.github+json");

    const missing = routes(new Response("", { status: 404 }));
    const tokensB = new InstallationTokens(credentials, missing as unknown as typeof fetch, () => NOW);
    expect(
      await githubFileSource(tokensB, { repo: "acme/analytics" }, missing as unknown as typeof fetch)
        .listFolders!(".grain/skills"),
    ).toEqual([]);
  });
});
