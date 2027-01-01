import { openUrl } from "nsh";
import { spawn } from "process";
import { detectPlatform, isDesktopPlatform, spawnJsRuntime } from "./platform";

export interface OAuthLoopbackReady {
  port: number;
  state: string;
  verifier: string;
  challenge: string;
}

export interface OAuthLoopbackCallback {
  params: Record<string, string>;
}

export interface OAuthLoopbackOptions {
  /** Human-readable provider name shown in the browser completion page. */
  providerName: string;
  /** Builds the browser authorization URL once the ephemeral loopback port & PKCE challenge are ready. */
  buildAuthUrl: (ready: OAuthLoopbackReady) => string;
  /** Optional status message callback. */
  onStatus?: (msg: string) => void;
  /** Optional callback timeout in ms (default 120_000). */
  timeoutMs?: number;
}

async function openBrowserUrl(url: string): Promise<void> {
  if (detectPlatform() === "macos") {
    try {
      spawn("/usr/bin/open", [url], { lines: true });
      return;
    } catch {
      // fallback
    }
  }
  await openUrl(url);
}

function buildLoopbackScript(providerName: string, timeoutMs: number): string {
  const safeName = providerName.replace(/[^A-Za-z0-9 ._-]/g, "").slice(0, 48) || "Provider";
  return `import http from "node:http";
import crypto from "node:crypto";

const verifier = crypto.randomBytes(32).toString("base64url");
const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
const state = crypto.randomBytes(16).toString("hex");
const providerName = ${JSON.stringify(safeName)};

let boundPort = 0;
const server = http.createServer((req, res) => {
  const host = String(req.headers.host || "").toLowerCase();
  if (!boundPort || (host !== "127.0.0.1:" + boundPort && host !== "localhost:" + boundPort)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden host");
    return;
  }
  if (req.method !== "GET") {
    res.writeHead(405, { "Content-Type": "text/plain; charset=utf-8", Allow: "GET" });
    res.end("Method not allowed");
    return;
  }
  const u = new URL(req.url || "/", "http://127.0.0.1");
  if (u.pathname !== "/callback") {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const gotState = u.searchParams.get("state") || "";
  const gotBuf = Buffer.from(gotState, "utf8");
  const expBuf = Buffer.from(state, "utf8");
  if (gotBuf.length !== expBuf.length || !crypto.timingSafeEqual(gotBuf, expBuf)) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    res.end("Invalid OAuth state");
    return;
  }
  const params = {};
  for (const [k, v] of u.searchParams.entries()) params[k] = v;
  const err = params.error || "";
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  res.end(
    err
      ? "<!doctype html><html><body style='font-family:-apple-system,sans-serif;padding:48px;text-align:center'><h2>" + providerName + " Sign-In Cancelled</h2><p>You can close this tab and return to Stoa.</p></body></html>"
      : "<!doctype html><html><body style='font-family:-apple-system,sans-serif;padding:48px;text-align:center'><h2>" + providerName + " Connected to Stoa</h2><p>You can close this tab and return to Stoa.</p></body></html>"
  );
  console.log(JSON.stringify({ event: "callback", params }));
  setTimeout(() => { server.close(); process.exit(0); }, 150);
});

server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  boundPort = port;
  console.log(JSON.stringify({ event: "ready", port, verifier, challenge, state }));
});

setTimeout(() => {
  console.log(JSON.stringify({ event: "timeout" }));
  server.close();
  process.exit(1);
}, ${Math.max(10_000, Math.min(300_000, Math.round(timeoutMs)))});
`;
}

/**
 * Unified ephemeral `127.0.0.1` loopback OAuth callback helper shared across
 * OpenRouter PKCE, Google Gmail OAuth, and MCP OAuth flows.
 * Enforces timing-safe `state` validation and `no-store` / `no-referrer` headers.
 */
export async function runOAuthLoopbackFlow(
  opts: OAuthLoopbackOptions,
): Promise<{ ready: OAuthLoopbackReady; callback: OAuthLoopbackCallback }> {
  if (!isDesktopPlatform()) {
    throw new Error(`${opts.providerName} browser sign-in is only available on desktop.`);
  }
  const timeoutMs = opts.timeoutMs ?? 120_000;
  const child = await spawnJsRuntime(buildLoopbackScript(opts.providerName, timeoutMs));

  return await new Promise((resolve, reject) => {
    let readyInfo: OAuthLoopbackReady | null = null;
    let callbackReceived = false;
    let settled = false;

    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      fn();
    };

    const fail = (err: Error) => {
      finish(() => {
        try {
          child.kill();
        } catch {
          // ignore
        }
        reject(err);
      });
    };

    child.on("stdout", (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith("{")) return;
      let msg: {
        event?: string;
        port?: number;
        verifier?: string;
        challenge?: string;
        state?: string;
        params?: Record<string, string>;
      };
      try {
        msg = JSON.parse(trimmed) as typeof msg;
      } catch {
        return;
      }

      if (msg.event === "ready" && msg.port && msg.verifier && msg.challenge && msg.state) {
        readyInfo = {
          port: msg.port,
          state: msg.state,
          verifier: msg.verifier,
          challenge: msg.challenge,
        };
        try {
          const authUrl = opts.buildAuthUrl(readyInfo);
          opts.onStatus?.(`Waiting for ${opts.providerName} authorization in browser…`);
          void openBrowserUrl(authUrl).catch((err) =>
            fail(err instanceof Error ? err : new Error(String(err))),
          );
        } catch (err) {
          fail(err instanceof Error ? err : new Error(String(err)));
        }
        return;
      }

      if (msg.event === "callback" && readyInfo) {
        callbackReceived = true;
        const params = msg.params ?? {};
        if (params.error) {
          fail(new Error(params.error));
          return;
        }
        const ready = readyInfo;
        finish(() => resolve({ ready, callback: { params } }));
        return;
      }

      if (msg.event === "timeout") {
        fail(new Error(`${opts.providerName} sign-in timed out after 2 minutes`));
      }
    });

    child.on("exit", (res) => {
      if (!settled && !callbackReceived) {
        fail(
          new Error(
            `${opts.providerName} OAuth helper exited unexpectedly (code ${res.code ?? -1})`,
          ),
        );
      }
    });
  });
}
