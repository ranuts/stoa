import { expect, test } from "nsh/test";
import { explainError } from "./harness/error-help";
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
