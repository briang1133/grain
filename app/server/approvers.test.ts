import { describe, expect, it } from "vitest";
import type { Api } from "./agent-jobs.ts";
import { cachedGroups, checkApprovers, meGroups, scimGroups } from "./approvers.ts";

const reply = (resources: object[]) => (async () => ({ Resources: resources })) as unknown as Api;

describe("approver groups", () => {
  it("reads a person's groups from SCIM, filtered by user name", async () => {
    const paths: string[] = [];
    const api = (async (_method: string, path: string) => {
      paths.push(path);
      return {
        Resources: [
          { userName: "Ana@Example.com", groups: [{ display: "analytics-leads" }, { value: "123" }] },
        ],
      };
    }) as Api;
    expect(await scimGroups(api)("ana@example.com")).toEqual(["analytics-leads"]);
    expect(decodeURIComponent(paths[0]!.replaceAll("+", " "))).toBe(
      '/api/2.0/preview/scim/v2/Users?filter=userName eq "ana@example.com"&attributes=userName,groups',
    );
    await expect(scimGroups(api)('x" or userName pr "')).rejects.toThrow("cannot be looked up");
  });

  it("takes the one person the filter found when the reply leaves out userName", async () => {
    expect(
      await scimGroups(reply([{ groups: [{ display: "analytics-reviewers" }] }]))("ana@example.com"),
    ).toEqual(["analytics-reviewers"]);
    expect(
      await scimGroups(reply([{ groups: [{ display: "a" }] }, { groups: [] }]))("ana@example.com"),
    ).toEqual([]);
    expect(
      await scimGroups(reply([{ userName: "bo@example.com", groups: [{ display: "a" }] }]))(
        "ana@example.com",
      ),
    ).toEqual([]);
  });

  it("checks a wanted group's members when the person's record does not list it", async () => {
    const paths: string[] = [];
    const api = (async (_method: string, path: string) => {
      paths.push(decodeURIComponent(path.replaceAll("+", " ")));
      if (path.includes("/Users?"))
        return { Resources: [{ id: "42", userName: "ana@example.com", groups: [{ display: "users" }] }] };
      if (path.includes("analytics-reviewers"))
        return {
          Resources: [{ displayName: "analytics-reviewers", members: [{ value: "7" }, { value: "42" }] }],
        };
      return { Resources: [{ displayName: "leads", members: [{ value: "7" }] }] };
    }) as Api;
    expect(await scimGroups(api)("ana@example.com", ["users", "analytics-reviewers", "leads"])).toEqual([
      "users",
      "analytics-reviewers",
    ]);
    expect(paths.slice(1)).toEqual([
      '/api/2.0/preview/scim/v2/Groups?filter=displayName eq "analytics-reviewers"&attributes=displayName,members',
      '/api/2.0/preview/scim/v2/Groups?filter=displayName eq "leads"&attributes=displayName,members',
    ]);
  });

  it("does not check members for someone it could not find", async () => {
    let calls = 0;
    const api = (async () => {
      calls++;
      return { Resources: [] };
    }) as unknown as Api;
    expect(await scimGroups(api)("ana@example.com", ["analytics-reviewers"])).toEqual([]);
    expect(calls).toBe(1);
  });

  it("reads the person's own groups with their token, and only theirs", async () => {
    const me = meGroups(async () => ({
      userName: "Ana@example.com",
      groups: [{ display: "analytics-reviewers" }],
    }));
    expect(await me("t", "ana@example.com")).toEqual(["analytics-reviewers"]);
    expect(await me("t", "bo@example.com")).toBeNull();
  });

  it("lets a person in by their own groups before asking the app's lookup", async () => {
    let appAsked = false;
    const approvers = {
      groups: async () => ({ approve_design: ["analytics-reviewers"] }),
      groupsOf: async () => {
        appAsked = true;
        return [];
      },
      ownGroups: async (token: string) => (token === "t" ? ["analytics-reviewers"] : null),
    };
    expect((await checkApprovers(approvers, "ana@example.com", "t"))("approve_design")).toEqual({
      groups: ["analytics-reviewers"],
      refusal: null,
      via: "analytics-reviewers",
    });
    expect(appAsked).toBe(false);
    const without = await checkApprovers(approvers, "ana@example.com", null);
    expect(without("approve_design").refusal).toContain("Only members of analytics-reviewers");
    expect(appAsked).toBe(true);
  });

  it("falls back to the app's lookup when the person's token fails", async () => {
    const approvers = {
      groups: async () => ({ approve_design: ["analytics-reviewers"] }),
      groupsOf: async () => ["analytics-reviewers"],
      ownGroups: async () => {
        throw new Error("403");
      },
    };
    expect((await checkApprovers(approvers, "ana@example.com", "t"))("approve_design").via).toBe(
      "analytics-reviewers",
    );
  });

  it("remembers groups for a while but not a failed lookup", async () => {
    let t = 0;
    let calls = 0;
    let fail = true;
    const groups = cachedGroups(
      async () => {
        calls++;
        if (fail) throw new Error("down");
        return ["a"];
      },
      1000,
      () => t,
    );
    await expect(groups("ana")).rejects.toThrow("down");
    fail = false;
    expect(await groups("ana")).toEqual(["a"]);
    expect(await groups("ANA")).toEqual(["a"]);
    t = 2000;
    await groups("ana");
    expect(calls).toBe(3);
  });

  it("does not look anyone up when no gate names groups", async () => {
    let looked = false;
    const check = await checkApprovers(
      {
        groups: async () => ({}),
        groupsOf: async () => {
          looked = true;
          return [];
        },
      },
      "ana@example.com",
    );
    expect(check("approve_design")).toEqual({ groups: null, refusal: null, via: null });
    expect(looked).toBe(false);
  });
});
