import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";

const MAX_BODY_BYTES = 10 * 1024 * 1024;

/** An Error with the HTTP status the client should get. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    message: string,
  ) {
    super(message);
  }
}

export const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function safeEqualStr(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
}

export function readBody(req: IncomingMessage, maxBytes = MAX_BODY_BYTES): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    let settled = false;
    req.on("data", (c: Buffer) => {
      if (settled) return;
      total += c.length;
      if (total > maxBytes) {
        settled = true;
        req.pause();
        reject(new HttpError(413, "Request body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks));
    });
    req.on("aborted", () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, "Request aborted"));
    });
    req.on("close", () => {
      if (settled) return;
      settled = true;
      reject(new HttpError(400, "Request closed"));
    });
    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

/** The body as a JSON object, or null when it is anything else. */
export async function readJsonObject<T extends object>(
  req: IncomingMessage,
  maxBytes = MAX_BODY_BYTES,
): Promise<Partial<T> | null> {
  const raw = (await readBody(req, maxBytes)).toString("utf8");
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Partial<T>) : null;
  } catch {
    return null;
  }
}

/** Whether the request carries `token` the OpenAI or the Anthropic way. Fails closed when `token` is empty. */
export function hasToken(req: IncomingMessage, token: string): boolean {
  if (!token) return false;
  return (
    safeEqualStr(String(req.headers.authorization || ""), `Bearer ${token}`) ||
    safeEqualStr(String(req.headers["x-api-key"] || ""), token)
  );
}
