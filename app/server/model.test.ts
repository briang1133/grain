import { ModelError } from "@grain/core";
import { describe, expect, it } from "vitest";
import { answerText } from "@grain/core";
import { databricksModel, type WorkspaceRequest } from "./model.ts";

const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe("Databricks model provider", () => {
  it("sends a chat request to the endpoint's invocations path", async () => {
    let seen: { path: string; body: unknown } | null = null;
    const request: WorkspaceRequest = async (req) => {
      seen = { path: req.path, body: JSON.parse(req.body!) };
      return ok({ model: "gpt-oss-120b", choices: [{ message: { content: "Done." } }] });
    };
    const model = databricksModel("databricks-gpt-oss-120b", request);
    expect(await model.complete({ system: "s", user: "u", maxTokens: 50 })).toEqual({
      text: "Done.",
      model: "gpt-oss-120b",
    });
    expect(seen).toEqual({
      path: "/serving-endpoints/databricks-gpt-oss-120b/invocations",
      body: {
        messages: [
          { role: "system", content: "s" },
          { role: "user", content: "u" },
        ],
        max_tokens: 50,
      },
    });
    expect(model.id).toBe("databricks:databricks-gpt-oss-120b");
  });

  it("keeps only the answer from a reasoning model's parts", () => {
    expect(
      answerText({
        choices: [
          {
            message: {
              content: [
                { type: "reasoning", text: "thinking" },
                { type: "text", text: "Answer." },
              ],
            },
          },
        ],
      }),
    ).toBe("Answer.");
  });

  it("reports failures without passing on the provider's response", async () => {
    const refused = databricksModel("m", async () => new Response("secret detail", { status: 429 }));
    await expect(refused.complete({ system: "s", user: "u" })).rejects.toThrow(
      new ModelError("The model m refused the request (HTTP 429)."),
    );
    const thrown = databricksModel("m", async () => {
      throw Object.assign(new Error("PERMISSION_DENIED: detail"), { statusCode: 403 });
    });
    await expect(thrown.complete({ system: "s", user: "u" })).rejects.toThrow(
      "The model m could not be reached (HTTP 403).",
    );
    const empty = databricksModel("m", async () => ok({ choices: [{ message: { content: "" } }] }));
    await expect(empty.complete({ system: "s", user: "u" })).rejects.toThrow("returned no text");
  });

  it("refuses an endpoint name that could change the request path", () => {
    expect(() => databricksModel("../jobs", async () => ok({}))).toThrow();
  });
});
