import { describe, expect, it } from "vitest";
import type { DeploymentView } from "./api.ts";
import { deploymentLine } from "./deployment.ts";

const view = (over: Partial<DeploymentView> = {}): DeploymentView => ({
  pullRequest: { number: 7, url: "https://github.com/acme/a/pull/7" },
  merged: null,
  deployment: null,
  check: "Deploy to prod",
  warning: null,
  ...over,
});
const deployment = (
  status: "waiting" | "running" | "succeeded" | "failed",
  conclusion: string | null = null,
) => ({
  pullRequest: 7,
  mergeCommit: "abcdef1234567890abcdef1234567890abcdef12",
  mergedBy: "octocat",
  mergedAt: "2026-12-19T10:00:00.000Z",
  status,
  conclusion,
  url: null,
  updatedAt: "2026-12-19T10:00:00.000Z",
});

describe("the deployment line", () => {
  it("shows nothing before there is a pull request", () => {
    expect(deploymentLine(view({ pullRequest: null }))).toBeNull();
  });

  it("waits on a person to merge", () => {
    expect(deploymentLine(view({ merged: false }))).toMatchObject({ tone: "human", pending: true });
  });

  it("says why GitHub could not be asked, and stops asking", () => {
    expect(deploymentLine(view({ warning: "GitHub did not answer: HTTP 403" }))).toEqual({
      text: "GitHub did not answer: HTTP 403",
      tone: "muted",
      pending: false,
    });
  });

  it("follows the deploy to its end", () => {
    expect(deploymentLine(view({ merged: true, deployment: deployment("waiting") }))?.text).toContain(
      'No "Deploy to prod" check',
    );
    expect(deploymentLine(view({ merged: true, deployment: deployment("running") }))).toMatchObject({
      tone: "muted",
      pending: true,
    });
    expect(deploymentLine(view({ merged: true, deployment: deployment("succeeded", "success") }))).toEqual({
      text: "Merged by octocat as abcdef1. Deployed to prod, and the models refreshed.",
      tone: "ok",
      pending: false,
    });
    expect(
      deploymentLine(view({ merged: true, deployment: deployment("failed", "cancelled") })),
    ).toMatchObject({
      tone: "fail",
      pending: false,
    });
  });
});
