import { Clipboard, Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { SpecMode } from "../engine";
import type { ContextMode } from "../fit";
import { DEFAULT_GATEWAY_URL } from "../gateway";
import type { McpServerConnection } from "../mcp";
import type { CloudConfig, EngineBackend } from "../types";

export interface EngineDrawerProps {
  desktop: boolean;
  isMac: boolean;
  engineBackend: () => EngineBackend;
  onToggleBackend: () => void;
  contextMode: () => ContextMode;
  onCycleContextMode: () => void;
  specMode: () => SpecMode;
  onCycleSpecMode: () => void;
  ecoMode: () => boolean;
  onToggleEcoMode: () => void;
  idleUnloadMins: () => number;
  onCycleIdleUnload: () => void;
  cpuMoeOffload: () => boolean;
  onToggleCpuMoe: () => void;
  autoRoute: () => boolean;
  onToggleAutoRoute: () => void;
  localRag: () => boolean;
  onToggleLocalRag: () => void;
  toolsEnabled: () => boolean;
  onToggleTools: () => void;
  strictJson: () => boolean;
  onToggleStrictJson: () => void;
  cachePrompt: () => boolean;
  onToggleCachePrompt: () => void;
  onSaveKvSlot: () => void;
  onRestoreKvSlot: () => void;
  mcpUrl: () => string;
  onMcpUrlChange: (v: string) => void;
  mcpConn: () => McpServerConnection | null;
  onConnectMcp: () => void;
  gatewayRunning: () => boolean;
  onToggleGateway: () => void;
  baseUrl: () => string;
  onBaseUrlChange: (v: string) => void;
  cloudConfig: () => CloudConfig;
  onCloudConfigChange: (patch: Partial<CloudConfig>) => void;
  onCheckUpdates: () => void;
  onClose: () => void;
  onNotice: (msg: string) => void;
}

function TogglePill(p: { label: string; active: boolean; onPress: () => void }) {
  return (
    <View
      role="button"
      class={`px-2.5 py-1 rounded-md border ${
        p.active ? "bg-[#1F3552] border-[#3E6BA3]" : "bg-[#12151E] border-[#262C3D]"
      }`}
      onPress={p.onPress}
    >
      <Text class={`text-[11px] font-medium ${p.active ? "text-[#E5E9F0]" : "text-[#8E98AB]"}`}>
        {p.label}
      </Text>
    </View>
  );
}

const CTX_LABELS: Record<ContextMode, string> = {
  "16k": "16K",
  "32k-q8": "32K Q8",
  "32k-q8q4": "32K Q8/Q4",
  "64k-q4": "64K Q4",
};

const SPEC_LABELS: Record<SpecMode, string> = {
  ngram: "Spec: N-gram",
  draft: "Spec: Draft",
  mtp: "Spec: MTP",
};

export function EngineDrawer(props: EngineDrawerProps) {
  return (
    <View class="w-[312px] bg-[#141720] border-l border-[#232836] flex-col">
      <View class="px-4 py-3 border-b border-[#232836] flex-row items-center justify-between">
        <Text class="text-[13px] font-semibold text-[#F3F5F9]">Engine & Tuning</Text>
        <View role="button" class="px-2 py-0.5 rounded bg-[#232836]" onPress={props.onClose}>
          <Text class="text-[11px] text-[#B8C0D0]">Done</Text>
        </View>
      </View>

      <Scroll class="flex-1 px-4 py-3">
        <Text class="text-[10px] font-semibold uppercase tracking-wider text-[#6E778A] mb-2">
          Inference Runtime
        </Text>
        <View class="flex-row flex-wrap gap-1.5 mb-3">
          <If when={props.isMac}>
            <TogglePill
              label={`Engine: ${props.engineBackend()}`}
              active={props.engineBackend() === "mlx"}
              onPress={props.onToggleBackend}
            />
          </If>
          <TogglePill
            label={CTX_LABELS[props.contextMode()]}
            active={props.contextMode() !== "16k"}
            onPress={props.onCycleContextMode}
          />
          <TogglePill
            label={SPEC_LABELS[props.specMode()]}
            active={true}
            onPress={props.onCycleSpecMode}
          />
          <TogglePill
            label={`Eco: ${props.ecoMode() ? "ON" : "OFF"}`}
            active={props.ecoMode()}
            onPress={props.onToggleEcoMode}
          />
          <TogglePill
            label={`Idle: ${props.idleUnloadMins() === 0 ? "OFF" : `${props.idleUnloadMins()}m`}`}
            active={props.idleUnloadMins() > 0}
            onPress={props.onCycleIdleUnload}
          />
          <TogglePill
            label={`--cpu-moe: ${props.cpuMoeOffload() ? "ON" : "OFF"}`}
            active={props.cpuMoeOffload()}
            onPress={props.onToggleCpuMoe}
          />
        </View>

        <Text class="text-[10px] font-semibold uppercase tracking-wider text-[#6E778A] mb-2">
          Routing, RAG & Harness
        </Text>
        <View class="flex-row flex-wrap gap-1.5 mb-3">
          <TogglePill
            label={`Auto-Route: ${props.autoRoute() ? "ON" : "OFF"}`}
            active={props.autoRoute()}
            onPress={props.onToggleAutoRoute}
          />
          <TogglePill
            label={`Local RAG: ${props.localRag() ? "ON" : "OFF"}`}
            active={props.localRag()}
            onPress={props.onToggleLocalRag}
          />
          <TogglePill
            label={`KV Cache: ${props.cachePrompt() ? "ON" : "OFF"}`}
            active={props.cachePrompt()}
            onPress={props.onToggleCachePrompt}
          />
          <TogglePill
            label={`Tools: ${props.toolsEnabled() ? "ON" : "OFF"}`}
            active={props.toolsEnabled()}
            onPress={props.onToggleTools}
          />
          <TogglePill
            label={`JSON: ${props.strictJson() ? "GBNF" : "OFF"}`}
            active={props.strictJson()}
            onPress={props.onToggleStrictJson}
          />
        </View>

        {/* SSD KV Slot Actions */}
        <View class="flex-row gap-2 mb-4">
          <View
            role="button"
            class="flex-1 py-1.5 rounded-md bg-[#1D2330] border border-[#2B3345] items-center"
            onPress={props.onSaveKvSlot}
          >
            <Text class="text-[11px] text-[#D8DEE9]">Save KV</Text>
          </View>
          <View
            role="button"
            class="flex-1 py-1.5 rounded-md bg-[#1D2330] border border-[#2B3345] items-center"
            onPress={props.onRestoreKvSlot}
          >
            <Text class="text-[11px] text-[#D8DEE9]">Load KV</Text>
          </View>
        </View>

        {/* Local AI Gateway */}
        <If when={props.desktop}>
          <View class="mb-4 p-2.5 rounded-lg bg-[#10131B] border border-[#232836]">
            <View class="flex-row items-center justify-between mb-1.5">
              <Text class="text-[11px] font-semibold text-[#ECEFF4]">
                Local AI Gateway (:11435)
              </Text>
              <TogglePill
                label={props.gatewayRunning() ? "Running" : "Start"}
                active={props.gatewayRunning()}
                onPress={props.onToggleGateway}
              />
            </View>
            <Text class="text-[10px] text-[#7E8799] mb-1.5">
              Point Cursor, VS Code, or Zed to this Base URL to share Stoa routing.
            </Text>
            <View
              role="button"
              class="px-2 py-1 rounded bg-[#1B2230]"
              onPress={() => {
                void Clipboard.writeText(DEFAULT_GATEWAY_URL).then(() =>
                  props.onNotice(`Copied ${DEFAULT_GATEWAY_URL}`),
                );
              }}
            >
              <Text class="text-[10px] text-[#7AA2F7]">{DEFAULT_GATEWAY_URL} (Copy)</Text>
            </View>
          </View>
        </If>

        {/* Streamable HTTP MCP Host */}
        <View class="mb-4 p-2.5 rounded-lg bg-[#10131B] border border-[#232836]">
          <Text class="text-[11px] font-semibold text-[#ECEFF4] mb-1.5">
            MCP Host (Streamable HTTP)
          </Text>
          <View class="flex-row gap-1.5">
            <Input
              class="flex-1 px-2 py-1 rounded bg-[#161922] border border-[#262C3D] text-[11px] text-[#E5E9F0]"
              placeholder="http://127.0.0.1:3001/mcp"
              value={props.mcpUrl()}
              onChange={(e) => props.onMcpUrlChange(e.value)}
            />
            <View
              role="button"
              class="px-2.5 py-1 rounded bg-[#263248] justify-center"
              onPress={props.onConnectMcp}
            >
              <Text class="text-[11px] text-[#ECEFF4]">Connect</Text>
            </View>
          </View>
          <If when={Boolean(props.mcpConn())}>
            <Text class="text-[10px] text-[#9ECE6A] mt-1">
              Connected: {props.mcpConn()?.serverName} ({props.mcpConn()?.tools.length} tools)
            </Text>
          </If>
        </View>

        {/* Local & Cloud Endpoints */}
        <View class="mb-4 p-2.5 rounded-lg bg-[#10131B] border border-[#232836]">
          <Text class="text-[11px] font-semibold text-[#ECEFF4] mb-1.5">
            Local & Cloud Endpoints
          </Text>
          <Text class="text-[10px] text-[#7E8799] mb-1">Local Server URL</Text>
          <Input
            class="w-full px-2 py-1 mb-2 rounded bg-[#161922] border border-[#262C3D] text-[11px] text-[#E5E9F0]"
            value={props.baseUrl()}
            onChange={(e) => props.onBaseUrlChange(e.value)}
          />
          <Text class="text-[10px] text-[#7E8799] mb-1">Cloud Base URL</Text>
          <Input
            class="w-full px-2 py-1 mb-2 rounded bg-[#161922] border border-[#262C3D] text-[11px] text-[#E5E9F0]"
            value={props.cloudConfig().baseUrl}
            onChange={(e) => props.onCloudConfigChange({ baseUrl: e.value })}
          />
          <Text class="text-[10px] text-[#7E8799] mb-1">Cloud Model</Text>
          <Input
            class="w-full px-2 py-1 mb-2 rounded bg-[#161922] border border-[#262C3D] text-[11px] text-[#E5E9F0]"
            value={props.cloudConfig().model}
            onChange={(e) => props.onCloudConfigChange({ model: e.value })}
          />
          <Text class="text-[10px] text-[#7E8799] mb-1">
            Cloud API Key (stored in OS Keychain / DPAPI)
          </Text>
          <Input
            class="w-full px-2 py-1 rounded bg-[#161922] border border-[#262C3D] text-[11px] text-[#E5E9F0]"
            placeholder="sk-..."
            masked
            value={props.cloudConfig().apiKey}
            onChange={(e) => props.onCloudConfigChange({ apiKey: e.value })}
          />
        </View>

        <View
          role="button"
          class="py-2 rounded-md bg-[#1D2330] border border-[#2B3345] items-center"
          onPress={props.onCheckUpdates}
        >
          <Text class="text-[11px] text-[#D8DEE9]">Check for Stoa Updates…</Text>
        </View>
      </Scroll>
    </View>
  );
}
