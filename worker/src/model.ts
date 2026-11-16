// The model inside a job (decision 36): the same Databricks serving endpoint the app uses, called
// as the job's identity, the app's service principal, which the app's resource grants CAN QUERY.
import { answerText, ModelError, type ChatResponse, type ModelProvider } from "@grain/core";
import type { Workspace } from "./workspace.ts";

const ENDPOINT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,62}$/;

export function workerModel(workspace: Workspace, endpoint: string): ModelProvider {
  if (!ENDPOINT_NAME.test(endpoint)) throw new Error(`"${endpoint}" is not a serving endpoint name.`);
  return {
    id: `databricks:${endpoint}`,
    async complete(req) {
      let body: ChatResponse;
      try {
        body = await workspace.call<ChatResponse>("POST", `/serving-endpoints/${endpoint}/invocations`, {
          messages: [
            { role: "system", content: req.system },
            { role: "user", content: req.user },
          ],
          max_tokens: req.maxTokens ?? 2000,
        });
      } catch (err) {
        const status = (err as { status?: number }).status;
        throw new ModelError(
          `The model ${endpoint} could not be reached${status ? ` (HTTP ${status})` : ""}.`,
        );
      }
      const text = answerText(body).trim();
      if (!text) throw new ModelError(`The model ${endpoint} returned no text.`);
      return { text, model: body.model ?? endpoint };
    },
  };
}
