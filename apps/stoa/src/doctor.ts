import { untracked } from "nsh";
import { maskSecretsForCloud } from "@stoa/core/secret-mask";
import { detectInstalledCliAgents, detectedCliAgents } from "./cli-backend";
import { listLocalDevPorts, type LocalDevPort } from "./dev-ports";
import {
  DEFAULT_GATEWAY_PORT,
  gatewayRelayStatus,
  getGatewayLanIp,
  isGatewayRunning,
} from "./gateway";
import { checkSystemPermissions } from "./harness/permissions";
import type { Locale } from "./i18n";
import { detectPlatform, isDesktopPlatform } from "./platform";
import { inspectRuntimeDependencies } from "./runtime-installer";
import { listSimulatorDevices, simulatorDevices } from "./simulator";

export type DoctorSeverity = "ok" | "warn" | "info";

export interface DoctorCheckItem {
  id: string;
  label: string;
  status: DoctorSeverity;
  detail: string;
}

export interface DoctorReport {
  checkedAt: number;
  platform: string;
  checks: DoctorCheckItem[];
  devPorts: LocalDevPort[];
}

/**
 * Runs a single-pass, non-destructive local environment health check covering
 * Local Gateway, E2EE Relay, macOS TCC permissions, runtime binaries, simulators,
 * CLI subscriptions, and active local dev servers.
 */
export async function runEnvironmentDoctor(
  locale: Locale = "en",
  workspaceDir?: string,
): Promise<DoctorReport> {
  const zh = locale === "zh";
  const plat = detectPlatform();
  const checks: DoctorCheckItem[] = [];

  if (!isDesktopPlatform()) {
    checks.push({
      id: "platform",
      label: zh ? "运行环境" : "Runtime environment",
      status: "ok",
      detail: plat,
    });
    return { checkedAt: Date.now(), platform: plat, checks, devPorts: [] };
  }

  const cachedClis = untracked(detectedCliAgents);
  const cachedSims = untracked(simulatorDevices);
  const [perms, deps, simDevices, clis, devPorts] = await Promise.all([
    checkSystemPermissions(workspaceDir || undefined).catch(() => []),
    inspectRuntimeDependencies().catch(() => []),
    cachedSims.length > 0 ? Promise.resolve(cachedSims) : listSimulatorDevices().catch(() => []),
    cachedClis !== null ? Promise.resolve(cachedClis) : detectInstalledCliAgents().catch(() => []),
    listLocalDevPorts().catch(() => []),
  ]);

  // 1. Local Gateway & Relay
  const running = isGatewayRunning();
  const lanIp = untracked(getGatewayLanIp);
  const relay = untracked(gatewayRelayStatus);
  const relayNote =
    relay?.state === "connected"
      ? zh
        ? " · 中继已连接"
        : " · relay connected"
      : relay?.state === "failed"
        ? zh
          ? ` · 中继异常 (${relay.reason})`
          : ` · relay failed (${relay.reason})`
        : "";
  checks.push({
    id: "gateway",
    label: zh ? "本地网关与手机链路" : "Local Gateway & companion link",
    status: relay?.state === "failed" ? "warn" : running ? "ok" : "info",
    detail: running
      ? zh
        ? `运行中 · :${DEFAULT_GATEWAY_PORT}${lanIp ? ` (${lanIp})` : ""}${relayNote}`
        : `Running on :${DEFAULT_GATEWAY_PORT}${lanIp ? ` (${lanIp})` : ""}${relayNote}`
      : zh
        ? "未启动（连接手机或外部 CLI 时自动开启）"
        : "Stopped (starts on demand for phone or CLI access)",
  });

  // 2. macOS Permissions (distinguish verified "granted" from unprobeable "unknown")
  if (perms.length > 0) {
    const missing = perms.filter((p) => p.status === "denied" || p.status === "needs_setup");
    const granted = perms.filter((p) => p.status === "granted");
    const unknown = perms.length - missing.length - granted.length;
    checks.push({
      id: "permissions",
      label: zh ? "系统权限 (macOS TCC)" : "System permissions (macOS TCC)",
      status: missing.length > 0 ? "warn" : unknown > 0 ? "info" : "ok",
      detail:
        missing.length > 0
          ? zh
            ? `${missing.length} 项待授权（${missing.map((m) => m.id).join(", ")}）`
            : `${missing.length} need setup (${missing.map((m) => m.id).join(", ")})`
          : unknown > 0
            ? zh
              ? `${granted.length}/${perms.length} 已确认授权（${unknown} 项待按需触发验证）`
              : `${granted.length}/${perms.length} verified granted (${unknown} checked on use)`
            : zh
              ? `${perms.length} 项核心权限正常`
              : `All ${perms.length} checked permissions ready`,
    });
  }

  // 3. Runtime binaries
  const readyDeps = deps.filter((d) => d.installed);
  const missingDeps = deps.filter((d) => !d.installed);
  checks.push({
    id: "runtime",
    label: zh ? "本地运行时与语音依赖" : "Local runtime & voice binaries",
    status: missingDeps.length === 0 ? "ok" : "warn",
    detail:
      missingDeps.length === 0
        ? zh
          ? `${readyDeps.length}/${deps.length} 已就绪`
          : `${readyDeps.length}/${deps.length} ready`
        : zh
          ? `已就绪 ${readyDeps.length}/${deps.length} · 缺少 ${missingDeps.map((d) => d.id).join(", ")}`
          : `${readyDeps.length}/${deps.length} ready · missing ${missingDeps.map((d) => d.id).join(", ")}`,
  });

  // 4. Local Simulators
  const bootedSims = simDevices.filter((d) => d.state === "booted");
  checks.push({
    id: "simulator",
    label: zh ? "本机模拟器 (iOS / Android)" : "Local simulators (iOS / Android)",
    status: simDevices.length > 0 ? "ok" : "info",
    detail:
      simDevices.length > 0
        ? zh
          ? `发现 ${simDevices.length} 台设备（${bootedSims.length} 台运行中）`
          : `${simDevices.length} detected (${bootedSims.length} booted)`
        : zh
          ? "未检测到 Xcode 模拟器或 adb 设备"
          : "No Xcode simulators or adb devices detected",
  });

  // 5. CLI Subscriptions
  const readyClis = clis.filter((c) => c.installed && c.authStatus === "ready");
  checks.push({
    id: "cli",
    label: zh ? "官方 CLI 订阅" : "CLI subscriptions",
    status: readyClis.length > 0 ? "ok" : "info",
    detail:
      readyClis.length > 0
        ? readyClis.map((c) => c.id).join(", ")
        : zh
          ? "未检测到已登录的 Claude / Codex / Antigravity CLI"
          : "No signed-in Claude / Codex / Antigravity CLI detected",
  });

  // 6. Active local dev servers
  checks.push({
    id: "dev_ports",
    label: zh ? "本地开发服务端口" : "Local dev servers",
    status: devPorts.length > 0 ? "ok" : "info",
    detail:
      devPorts.length > 0
        ? devPorts
            .slice(0, 5)
            .map((p) => `${p.process}:${p.port}`)
            .join(" · ")
        : zh
          ? "当前无正在监听的本地开发端口"
          : "No active local dev server ports detected",
  });

  return {
    checkedAt: Date.now(),
    platform: plat,
    checks,
    devPorts,
  };
}

/** Formats a safe, secret-redacted diagnostic report suitable for sharing in bug reports. */
export function formatDoctorReport(report: DoctorReport): string {
  const lines = [
    `Stoa Doctor (${report.platform}) · ${new Date(report.checkedAt).toISOString()}`,
    ...report.checks.map((c) => `[${c.status.toUpperCase()}] ${c.label}: ${c.detail}`),
  ];
  return maskSecretsForCloud(lines.join("\n")).text;
}
