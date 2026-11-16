// The model provider interface (open question 1, decision 36). Grain's code talks to this, never to
// a provider directly, so another provider can be added without touching callers.

export interface CompletionRequest {
  system: string;
  user: string;
  /** Upper bound on the reply's length, in tokens. */
  maxTokens?: number;
}

export interface Completion {
  text: string;
  /** Which model answered, for the audit log. */
  model: string;
}

export interface ModelProvider {
  /** For the audit log and Setup, for example `databricks:databricks-gpt-oss-120b`. */
  id: string;
  complete(request: CompletionRequest): Promise<Completion>;
}

/** A provider failure. The message is safe to show: it never carries the provider's response. */
export class ModelError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ModelError";
  }
}

/** A chat completion answer from a Databricks Foundation Model API endpoint (decision 36). */
export interface ChatResponse {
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
