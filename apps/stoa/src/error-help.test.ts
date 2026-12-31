import { expect, test } from "nsh/test";
import { explainDownloadError, explainError, explainStartError } from "./harness/error-help";
import { lookOnlyMode } from "./cli-backend";
import en from "../locales/en.json";

const cloud = (raw: string) => explainError(raw, { locale: "en", cloud: true, model: "M" });
const said = (raw: string) => cloud(raw)?.text.split("\n")[0];

test("an error of the service says what to do, and what the service said", () => {
  const fill = (text: string) => text.replace("{{model}}", "M");
  expect(said("Cloud HTTP 401: {}")).toBe(fill(en.errors.keyRefused));
  expect(said('Cloud HTTP 429: {"code":"insufficient_quota"}')).toBe(fill(en.errors.noCredit));
  expect(said("Cloud HTTP 429: slow down")).toBe(fill(en.errors.tooMany));
  expect(said("Anthropic API HTTP 529: Overloaded")).toBe(fill(en.errors.serviceDown));
  expect(said("maximum context length is 8192 tokens")).toBe(en.errors.tooLong);
  expect(said("Stream stalled: no data received for 90s")).toBe(fill(en.errors.timeout));
  expect(cloud("Cloud HTTP 401: {}")?.fix).toBe("settings");
  expect(cloud("Cloud HTTP 401: {}")?.text).toContain("Cloud HTTP 401: {}");
  expect(said("Cloud HTTP 429: Rate limit reached for gpt-4o")).toBe(fill(en.errors.tooMany));
  expect(said("Cloud HTTP 429: Too many tokens, please wait")).toBe(fill(en.errors.tooMany));
  expect(said("You've hit your usage limit (Run `claude login` in Terminal first)")).toBe(fill(en.errors.usageLimit));
  expect(cloud("Cloud HTTP 404: No endpoints found that support tool use")).toBe(null);
  expect(cloud("Cloud HTTP 403: unsupported_country_region_territory")).toBe(null);
  expect(cloud("something new")).toBe(null);
});

test("a program that is missing or not signed in names the command", () => {
  expect(said("Claude Code failed: not logged in (Run `claude login` in Terminal first)")).toContain("claude login");
  expect(
    said("Codex not found on this machine. Install via `npm i -g codex` and sign in with `codex login`."),
  ).toContain("npm i -g codex");
});

test("a subscription that is not signed in has no key to check", () => {
  for (const raw of ["Authentication required", "Invalid API key · Please run /login", "Failed to authenticate. API Error: 401"]) {
    const told = explainError(raw, { locale: "en", cloud: true, model: "M", cliLogin: "claude login" });
    expect({ raw, told: told?.text.split("\n")[0] }).toEqual({ raw, told: en.errors.cliLogin.replace("{{name}}", "Claude Code").replace("{{command}}", "claude login") });
  }
});

test("the local model's own errors are not taken for those of a service", () => {
  expect(explainError("Local HTTP 500: x", { locale: "en", cloud: false, model: "M" })).toBe(null);
});

test("every program has a mode in which it only looks", () => {
  expect([lookOnlyMode("claude"), lookOnlyMode("codex"), lookOnlyMode("agy")]).toEqual(["plan", "read-only", "plan"]);
});

test("a model that did not arrive says what to do, with the program's words behind it", () => {
  const told = (raw: string) => explainDownloadError(raw, "en").split("\n");
  expect(told("curl: (23) Failure writing output")).toEqual([en.errors.diskFull, "curl: (23) Failure writing output"]);
  for (const raw of ["curl exited with code 56", "curl: (6) Could not resolve host: huggingface.co", "curl: (18) transfer closed"]) {
    expect(told(raw)).toEqual([en.errors.downloadCut, raw]);
  }
  expect(told("Hugging Face did not describe the file (HTTP 404)")[0]).toBe(en.errors.fileGone);
  expect(told("Hugging Face did not describe the file (HTTP 401)")[0]).toBe(en.errors.fileGone);
  expect(told("something new")).toEqual(["something new"]);
});

test("a model that did not start says why, with the engine's words behind it", () => {
  const told = (raw: string, isEngineStopped = true) => explainStartError(raw, isEngineStopped, "en").split("\n");
  const memory = "ggml_backend_alloc: failed to allocate buffer of size 7000000000";
  expect(told(memory)).toEqual([en.errors.outOfMemory, memory]);
  expect(told("Port 8080 is already used by another server. Quit it…", false)[0]).toBe(en.errors.portTaken);
  expect(told("llama-server exited before becoming ready")[0]).toBe(en.errors.engineStopped);
  expect(told("Timed out waiting for llama-server /health", false)[0]).toBe(en.errors.startTimeout);
  expect(told("Engine launch superseded by a newer request", false).length).toBe(1);
});
