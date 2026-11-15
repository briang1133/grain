// The Databricks-hosted model provider (decision 36). Calls a Foundation Model API serving endpoint
// as the app's service principal, which the bundle grants CAN_QUERY on that one endpoint.
import { ModelError, type Completion, type CompletionRequest, type ModelProvider } from "@grain/core";

/** A raw request to the workspace, authenticated as the app. AppKit's workspace client provides it. */
export type WorkspaceRequest = (req: {
  method: string;
  path: string;
  headers?: Headers;
  body?: string;
  signal?: AbortSignal;
}) => Promise<Response>;

interface ChatResponse {
  model?: string;
  choices?: { message?: { content?: string | { type?: string; text?: string }[] } }[];
}

/** The answer's text. Reasoning models return a list of parts; only the text parts are the answer. */
export function answerText(body: ChatResponse): string {
  const content = body.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p.type === "text" && typeof p.text === "string")
      .map((p) => p.text)
      .join("");
  }
  return "";
}

const ENDPOINT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;

export function databricksModel(
  endpoint: string,
  request: WorkspaceRequest,
  timeoutMs = 60_000,
): ModelProvider {
  if (!ENDPOINT_NAME.test(endpoint)) throw new Error(`"${endpoint}" is not a serving endpoint name.`);
  return {
    id: `databricks:${endpoint}`,
    async complete(req: CompletionRequest): Promise<Completion> {
      let res: Response;
      try {
        res = await request({
          method: "POST",
          path: `/serving-endpoints/${endpoint}/invocations`,
          headers: new Headers({ "Content-Type": "application/json" }),
          body: JSON.stringify({
            messages: [
              { role: "system", content: req.system },
              { role: "user", content: req.user },
            ],
            max_tokens: req.maxTokens ?? 2000,
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch (err) {
        const status =
          (err as { statusCode?: number; status?: number }).statusCode ?? (err as { status?: number }).status;
        const timedOut = (err as Error).name === "TimeoutError";
        throw new ModelError(
          timedOut
            ? `The model ${endpoint} did not answer within ${timeoutMs / 1000} s.`
            : `The model ${endpoint} could not be reached${status ? ` (HTTP ${status})` : ""}.`,
        );
      }
      if (!res.ok) throw new ModelError(`The model ${endpoint} refused the request (HTTP ${res.status}).`);
      const body = (await res.json()) as ChatResponse;
      const text = answerText(body).trim();
      if (!text) throw new ModelError(`The model ${endpoint} returned no text.`);
      return { text, model: body.model ?? endpoint };
    },
  };
}
