import { signal } from "nsh";
import { tr, type Locale } from "./i18n";
import type { AlertKind } from "./notifications";
import { isDesktopPlatform } from "./platform";

const TIMEOUT_MS = 10_000;
/** Stands in an address for the words of the alert. */
const TEXT_MARK = "{text}";

/** Where alerts for a locked phone go, such as an address of Bark or ntfy; empty while there is none. */
export const pushAddress = signal("");

/** The address without what surrounds it, or null when nothing can be sent there. */
export function readPushAddress(raw: string): string | null {
  const address = raw.trim();
  try {
    const { protocol, hostname } = new URL(address);
    return (protocol === "https:" || protocol === "http:") && hostname ? address : null;
  } catch {
    return null;
  }
}

export const pushHost = (address: string): string => new URL(address).hostname;

export interface PushRequest {
  url: string;
  init: RequestInit;
}

/** The request that shows these words on the phone, in the form the service at that address reads. */
export function pushRequest(address: string, text: string): PushRequest {
  if (address.includes(TEXT_MARK)) {
    return { url: address.replaceAll(TEXT_MARK, encodeURIComponent(text)), init: { method: "GET" } };
  }
  const { hostname } = new URL(address);
  if (hostname === "api.day.app" || hostname.startsWith("bark.")) {
    return {
      url: address,
      init: {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify({ title: "Stoa", body: text }),
      },
    };
  }
  return { url: address, init: { method: "POST", headers: { Title: "Stoa" }, body: text } };
}

async function post(address: string, text: string): Promise<string | null> {
  const { url, init } = pushRequest(address, text);
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return res.ok ? null : `HTTP ${res.status}`;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * Tells the phone that something happened, but not what: these words pass through someone else's
 * server and show on a locked screen.
 */
export async function sendPush(locale: Locale, kind: AlertKind, hasFailed = false): Promise<void> {
  const address = pushAddress();
  if (!address || !isDesktopPlatform()) return;
  const key = kind !== "done" ? "push.waiting" : hasFailed ? "push.failed" : "push.done";
  await post(address, tr(locale, key));
}

/** Resolves with what went wrong, or null. */
export const testPush = (address: string, locale: Locale): Promise<string | null> => post(address, tr(locale, "push.test"));
