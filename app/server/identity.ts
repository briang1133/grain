// The signed-in user and request bodies.
//
// Databricks Apps signs people in through the workspace and forwards their identity in the
// X-Forwarded-Email header. Grain trusts only that header for identity, never the request body.
import type { IncomingMessage } from "node:http";

export function signedInUser(headers: IncomingMessage["headers"]): string | null {
  const raw = headers["x-forwarded-email"];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  if (!value || value.length > 320 || !/^[^\s@]+@[^\s@]+$/.test(value)) return null;
  return value;
}

/**
 * The signed-in person's own token, which Databricks Apps forwards in X-Forwarded-Access-Token when
 * the app uses user authorization. Grain uses it only to read that person's own groups.
 */
export function forwardedToken(headers: IncomingMessage["headers"]): string | null {
  const raw = headers["x-forwarded-access-token"];
  const value = (Array.isArray(raw) ? raw[0] : raw)?.trim();
  return value && value.length <= 8192 ? value : null;
}

export class BodyError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "BodyError";
  }
}

/** Read a small JSON body. Grain's own API never needs more than a few hundred bytes here. */
export async function readJsonBody(req: AsyncIterable<Buffer | string>, maxBytes = 1024): Promise<unknown> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    size += buf.length;
    if (size > maxBytes) throw new BodyError(413, "Request body is too large.");
    chunks.push(buf);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8") || "null");
  } catch {
    throw new BodyError(400, "Request body is not valid JSON.");
  }
}

/**
 * The JSON body of a request. AppKit's server already runs express.json() on every request with
 * a JSON content type, which consumes the stream and sets req.body; read the stream only when
 * nothing has parsed it.
 */
export async function requestJson(
  req: AsyncIterable<Buffer | string> & { body?: unknown },
  maxBytes = 1024,
): Promise<unknown> {
  if (req.body !== undefined) {
    if (JSON.stringify(req.body).length > maxBytes) throw new BodyError(413, "Request body is too large.");
    return req.body;
  }
  return readJsonBody(req, maxBytes);
}
