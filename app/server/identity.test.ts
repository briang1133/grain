import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { BodyError, readJsonBody, requestJson, signedInUser } from "./identity.ts";

describe("signedInUser", () => {
  it("reads the identity Databricks Apps forwards", () => {
    expect(signedInUser({ "x-forwarded-email": " ana@example.com " })).toBe("ana@example.com");
  });

  it("returns null when there is no usable identity", () => {
    expect(signedInUser({})).toBeNull();
    expect(signedInUser({ "x-forwarded-email": "not-an-email" })).toBeNull();
    expect(signedInUser({ "x-forwarded-email": `${"a".repeat(400)}@example.com` })).toBeNull();
  });
});

describe("readJsonBody", () => {
  it("parses a small JSON body", async () => {
    expect(await readJsonBody(Readable.from([Buffer.from('{"theme":"dark"}')]))).toEqual({ theme: "dark" });
  });

  it("rejects bodies over the limit", async () => {
    await expect(readJsonBody(Readable.from([Buffer.alloc(2048, "a")]))).rejects.toEqual(
      new BodyError(413, "Request body is too large."),
    );
  });

  it("rejects invalid JSON", async () => {
    await expect(readJsonBody(Readable.from([Buffer.from("{nope")]))).rejects.toMatchObject({ status: 400 });
  });
});

describe("requestJson", () => {
  it("uses the body AppKit's express.json() already parsed", async () => {
    // The stream is already drained in this case, as it is in the deployed app.
    const req = Object.assign(Readable.from([]), { body: { theme: "dark" } });
    expect(await requestJson(req)).toEqual({ theme: "dark" });
  });

  it("reads the stream when nothing parsed the body", async () => {
    expect(await requestJson(Readable.from([Buffer.from('{"theme":"light"}')]))).toEqual({ theme: "light" });
  });

  it("still enforces the size limit on an already-parsed body", async () => {
    const req = Object.assign(Readable.from([]), { body: { theme: "x".repeat(2048) } });
    await expect(requestJson(req)).rejects.toMatchObject({ status: 413 });
  });
});
