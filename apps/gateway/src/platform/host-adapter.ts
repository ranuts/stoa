import process from "node:process";
import type { DesktopHostCapabilities } from "@stoa/core/protocol";

export interface DesktopHostAdapter {
  readonly capabilities: DesktopHostCapabilities;
}

const macOsAdapter: DesktopHostAdapter = {
  capabilities: {
    screenCapture: true,
    inputControl: true,
    primaryMod: "cmd",
    platform: "darwin",
  },
};

function createUnsupportedAdapter(platform: string): DesktopHostAdapter {
  return {
    capabilities: {
      screenCapture: false,
      inputControl: false,
      primaryMod: "ctrl",
      platform,
    },
  };
}

let cachedAdapter: DesktopHostAdapter | null = null;

/** Returns the active OS host adapter for Gateway remote screen & input capabilities. */
export function getDesktopHostAdapter(): DesktopHostAdapter {
  if (!cachedAdapter) {
    cachedAdapter =
      process.platform === "darwin" ? macOsAdapter : createUnsupportedAdapter(process.platform);
  }
  return cachedAdapter;
}

export function getDesktopHostCapabilities(): DesktopHostCapabilities {
  return getDesktopHostAdapter().capabilities;
}
