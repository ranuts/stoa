import * as fs from "fs/promises";
import { openUrl } from "nsh";
import { spawn } from "process";
import { detectPlatform, isDesktopPlatform } from "./platform";

const OPENROUTER_AUTH_URL = "https://openrouter.ai/auth";
const OPENROUTER_EXCHANGE_URL = "https://openrouter.ai/api/v1/auth/keys";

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
  if (gotState !== state) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Invalid OAuth state");
    return;
  }
  const code = u.searchParams.get("code") || "";
  const err = u.searchParams.get("error") || "";
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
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

async function resolveNodeBinary(): Promise<string> {
  const candidates = ["/opt/homebrew/bin/bun", "/usr/local/bin/bun", "/usr/bin/bun", "/opt/homebrew/bin/node", "/usr/local/bin/node", "/usr/bin/node"];
  for (const c of candidates) {
    if (await fs.exists(c).catch(() => false)) return c;
  }
  return "bun";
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
  const nodeBin = await resolveNodeBinary();

  return await new Promise<{ apiKey: string }>((resolve, reject) => {
    const child = spawn(nodeBin, ["--input-type=module", "-e", OPENROUTER_LOOPBACK_SCRIPT], {
      lines: true,
    });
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
        const authUrl = new URL(OPENROUTER_AUTH_URL);
        authUrl.searchParams.set("callback_url", callbackUrl);
        authUrl.searchParams.set("code_challenge", msg.challenge);
        authUrl.searchParams.set("code_challenge_method", "S256");
        onStatus?.("Waiting for OpenRouter authorization in browser…");
        void openBrowserUrl(authUrl.toString());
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
            const res = await fetch(OPENROUTER_EXCHANGE_URL, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                code: msg.code,
                code_verifier: verifier,
                code_challenge_method: "S256",
              }),
            });
            if (!res.ok) {
              throw new Error(`OpenRouter key exchange failed (HTTP ${res.status})`);
            }
            const data = (await res.json()) as { key?: string };
            if (!data.key) {
              throw new Error("OpenRouter did not return an API key");
            }
            finish(() => resolve({ apiKey: data.key! }));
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
