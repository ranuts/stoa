import { openUrl } from "nsh";
import { spawn } from "process";
import {
  buildOpenRouterAuthUrl,
  exchangeOpenRouterPkceCode,
} from "@stoa/inference/openrouter-oauth";
import { detectPlatform, isDesktopPlatform, spawnJsRuntime } from "./platform";

const OPENROUTER_LOOPBACK_SCRIPT = `import http from "node:http";
import crypto from "node:crypto";

const verifier = crypto.randomBytes(32).toString("base64url");
const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
const state = crypto.randomBytes(16).toString("hex");

const server = http.createServer((req, res) => {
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
  const code = u.searchParams.get("code") || "";
  const err = u.searchParams.get("error") || "";
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
  res.end(
    err || !code
      ? "<!doctype html><html><body style='font-family:-apple-system,sans-serif;padding:48px;text-align:center'><h2>OpenRouter Sign-In Cancelled</h2><p>You can close this tab and return to Stoa.</p></body></html>"
      : "<!doctype html><html><body style='font-family:-apple-system,sans-serif;padding:48px;text-align:center'><h2>OpenRouter Connected to Stoa</h2><p>You can close this tab and return to Stoa.</p></body></html>"
  );
  console.log(JSON.stringify({ event: "callback", code, error: err }));
  setTimeout(() => { server.close(); process.exit(0); }, 150);
});

server.listen(0, "127.0.0.1", () => {
  const addr = server.address();
  const port = typeof addr === "object" && addr ? addr.port : 0;
  console.log(JSON.stringify({ event: "ready", port, verifier, challenge, state }));
});

setTimeout(() => {
  console.log(JSON.stringify({ event: "timeout" }));
  server.close();
  process.exit(1);
}, 120000);
`;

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

/**
 * Official compliant OpenRouter OAuth PKCE browser sign-in flow.
 * Opens https://openrouter.ai/auth with an S256 PKCE code challenge and
 * exchanges the returned authorization code at /api/v1/auth/keys for the
 * user's own API key — zero manual copy/paste, 100% ToS-compliant.
 */
export async function connectOpenRouterOAuthPkce(
  onStatus?: (msg: string) => void,
): Promise<{ apiKey: string }> {
  if (!isDesktopPlatform()) {
    throw new Error("OpenRouter browser sign-in is only available on desktop.");
  }
  const child = await spawnJsRuntime(OPENROUTER_LOOPBACK_SCRIPT);

  return await new Promise<{ apiKey: string }>((resolve, reject) => {
    let verifier = "";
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
      let msg: { event?: string; port?: number; verifier?: string; challenge?: string; state?: string; code?: string; error?: string };
      try {
        msg = JSON.parse(trimmed) as typeof msg;
      } catch {
        return;
      }

      if (msg.event === "ready" && msg.port && msg.challenge && msg.verifier && msg.state) {
        verifier = msg.verifier;
        const callbackUrl = `http://127.0.0.1:${msg.port}/callback?state=${encodeURIComponent(msg.state)}`;
        const authUrl = buildOpenRouterAuthUrl(callbackUrl, msg.challenge);
        onStatus?.("Waiting for OpenRouter authorization in browser…");
        void openBrowserUrl(authUrl);
        return;
      }

      if (msg.event === "callback") {
        callbackReceived = true;
        if (msg.error || !msg.code) {
          fail(new Error(msg.error || "OpenRouter authorization cancelled"));
          return;
        }
        void (async () => {
          try {
            onStatus?.("Exchanging OpenRouter PKCE code…");
            const apiKey = await exchangeOpenRouterPkceCode(msg.code!, verifier);
            finish(() => resolve({ apiKey }));
          } catch (err) {
            fail(err instanceof Error ? err : new Error(String(err)));
          }
        })();
        return;
      }

      if (msg.event === "timeout") {
        fail(new Error("OpenRouter sign-in timed out after 2 minutes"));
      }
    });

    child.on("exit", (res) => {
      if (!settled && !callbackReceived) {
        fail(new Error(`OpenRouter OAuth helper exited unexpectedly (code ${res.code ?? -1})`));
      }
    });
  });
}
