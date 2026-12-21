import { describe, expect, it } from "vitest";
import type { Api } from "./agent-jobs.ts";
import { cachedGroups, checkApprovers, scimGroups } from "./approvers.ts";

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
