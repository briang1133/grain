import { describe, expect, it } from "vitest";
import { gitPerson, publicName } from "./index.ts";

describe("publicName", () => {
  it("keeps the part before the @", () => {
    expect(publicName("ana.lyst@example.com")).toBe("ana.lyst");
  });
  it("leaves a name without an @ as it is", () => {
    expect(publicName(" 2b3e3624-961a ")).toBe("2b3e3624-961a");
  });
  it("never returns the address", () => {
    expect(publicName("someone@example.com")).not.toContain("example.com");
  });
});

describe("gitPerson", () => {
  it("gives an address that reaches nobody", () => {
    expect(gitPerson("Ana.Lyst@example.com")).toEqual({
      name: "Ana.Lyst",
      email: "ana.lyst@people.grain.invalid",
    });
  });
  it("makes a valid local part from any name", () => {
    expect(gitPerson("a b+c@example.com").email).toBe("a-b-c@people.grain.invalid");
    expect(gitPerson("@example.com").email).toBe("example.com@people.grain.invalid");
    expect(gitPerson("+++").email).toBe("person@people.grain.invalid");
  });
});
