import { Clipboard, Scroll, Text, View } from "nsh";
import { Input } from "nsh/base";
import type { DiscoveredGguf, LocalModelPaths } from "../engine";
import { evaluateModelFit, wiredLimitCommand, type ContextMode, type HardwareProfile } from "../fit";
import { MODELS, type ModelSpec } from "../models";
import { filterSessions } from "../session-utils";
import type { RouteTarget, ServerStatus, Session } from "../types";

export interface SidebarProps {
  desktop: boolean;
  isMac: boolean;
  platformName: string;
  sessions: () => Session[];
  activeSessionId: () => string;
  searchQuery: () => string;
  onSearchChange: (q: string) => void;
  onNewThread: () => void;
  onSelectSession: (id: string) => void;
  onDeleteSession: (id: string) => void;
  routeTarget: () => RouteTarget;
  onSetRouteTarget: (target: RouteTarget) => void;
  hardware: () => HardwareProfile;
  contextMode: () => ContextMode;
  cachedModels: () => Record<string, LocalModelPaths>;
  externalGgufs: () => DiscoveredGguf[];
  onScanExternalGgufs: () => void;
  runningModelId: () => string | null;
  busyModelId: () => string | null;
  engineLog: () => string;
  status: () => ServerStatus;
  onStartModel: (model: ModelSpec) => void;
  onStopEngine: () => void;
  onDownloadModel: (model: ModelSpec) => void;
  onCopyHint: (label: string) => void;
}

export function Sidebar(props: SidebarProps) {
  const filtered = () => filterSessions(props.sessions(), props.searchQuery());

  return (
    <View class="w-[268px] bg-[#161922] border-r border-[#232836] flex-col">
      {/* Brand + New Thread */}
      <View class="px-4 py-3.5 border-b border-[#232836] flex-row items-center justify-between">
        <View class="flex-col">
          <Text class="text-[15px] font-bold text-[#F3F5F9]">Stoa</Text>
          <Text class="text-[11px] text-[#7E8799]">
            {props.platformName} · {props.hardware().totalRamGb} GB RAM
          </Text>
        </View>
        <View
          role="button"
          class="px-2.5 py-1 rounded-md bg-[#2A3142]"
          onPress={props.onNewThread}
        >
          <Text class="text-[12px] font-medium text-[#E5E9F0]">+ New</Text>
        </View>
      </View>

      {/* Route Switcher */}
      <View class="px-3 pt-2.5 pb-2 flex-row gap-1.5 border-b border-[#232836]">
        <View
          role="button"
          class={`flex-1 py-1 rounded-md items-center ${
            props.routeTarget() === "local" ? "bg-[#2C466B]" : "bg-[#1D2230]"
          }`}
          onPress={() => props.onSetRouteTarget("local")}
        >
          <Text class="text-[11px] font-medium text-[#E5E9F0]">Local</Text>
        </View>
        <View
          role="button"
          class={`flex-1 py-1 rounded-md items-center ${
            props.routeTarget() === "cloud" ? "bg-[#4A3566]" : "bg-[#1D2230]"
          }`}
          onPress={() => props.onSetRouteTarget("cloud")}
        >
          <Text class="text-[11px] font-medium text-[#E5E9F0]">Cloud API</Text>
        </View>
      </View>

      {/* Thread Search */}
      <View class="px-3 pt-2.5 pb-1.5">
        <Input
          class="w-full px-2.5 py-1.5 rounded-md bg-[#0F1117] border border-[#252B3B] text-[12px] text-[#E5E9F0]"
          placeholder="Search threads…"
          value={props.searchQuery()}
          onChange={(e) => props.onSearchChange(e.value)}
        />
      </View>

      {/* Scrollable Threads + Local Models */}
      <Scroll class="flex-1 px-2.5 py-1.5">
        <Text class="px-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-[#6E778A]">
          Threads ({filtered().length})
        </Text>

        <Each of={filtered()}>
          {(s) => (
            <View
              role="button"
              class={`px-2.5 py-1.5 mb-1 rounded-md flex-row items-center justify-between ${
                props.activeSessionId() === s().id ? "bg-[#232A3A]" : ""
              }`}
              onPress={() => props.onSelectSession(s().id)}
            >
              <Text class="flex-1 text-[12px] text-[#D8DEE9]" style={{ numberOfLines: 1 }}>
                {s().title}
              </Text>
              <If when={props.sessions().length > 1}>
                <View role="button" class="pl-2" onPress={() => props.onDeleteSession(s().id)}>
                  <Text class="text-[11px] text-[#6E778A]">×</Text>
                </View>
              </If>
            </View>
          )}
        </Each>

        {/* Local Models Section */}
        <View class="mt-3 pt-2.5 border-t border-[#232836]">
          <View class="px-1.5 pb-1.5 flex-row items-center justify-between">
            <Text class="text-[10px] font-semibold uppercase tracking-wider text-[#6E778A]">
              Local Models
            </Text>
            <If when={props.desktop}>
              <View role="button" onPress={props.onScanExternalGgufs}>
                <Text class="text-[10px] text-[#7AA2F7]">
                  Scan GGUFs ({props.externalGgufs().length})
                </Text>
              </View>
            </If>
          </View>

          <Each of={MODELS}>
            {(m) => {
              const fit = () =>
                evaluateModelFit(m().rssGb, props.contextMode(), props.hardware().usableBudgetGb);
              const cached = () => Boolean(props.cachedModels()[m().id]);
              const active = () => props.runningModelId() === m().id;
              const busy = () => props.busyModelId() === m().id;

              return (
                <View
                  class={`p-2 mb-1.5 rounded-lg border ${
                    active()
                      ? "bg-[#1C283B] border-[#3B6998]"
                      : "bg-[#12151D] border-[#212635]"
                  }`}
                >
                  <View class="flex-row items-center justify-between">
                    <Text class="text-[12px] font-semibold text-[#ECEFF4]">{m().name}</Text>
                    <Text
                      class={`text-[10px] font-medium ${
                        fit().status === "fits"
                          ? "text-[#9ECE6A]"
                          : fit().status === "tight"
                            ? "text-[#E0AF68]"
                            : "text-[#F7768E]"
                      }`}
                    >
                      {m().quant} · {m().sizeLabel}
                    </Text>
                  </View>
                  <Text class="text-[10px] text-[#838D9F] mt-0.5" style={{ numberOfLines: 1 }}>
                    {m().description}
                  </Text>
                  <View class="flex-row items-center justify-between mt-1.5 gap-1.5">
                    <Text class="text-[10px] text-[#6E778A]">
                      {active() ? "Running" : cached() ? "Cached locally" : "Not cached"}
                    </Text>
                    <If when={props.desktop}>
                      <View class="flex-row gap-1">
                        <If when={!cached() && !active()}>
                          <View
                            role="button"
                            class="px-2 py-0.5 rounded bg-[#1F2533]"
                            onPress={() => props.onDownloadModel(m())}
                          >
                            <Text class="text-[10px] text-[#9ECE6A]">Resume DL</Text>
                          </View>
                        </If>
                        <View
                          role="button"
                          class={`px-2 py-0.5 rounded ${
                            active() ? "bg-[#4A2530]" : "bg-[#263248]"
                          }`}
                          onPress={() =>
                            active() ? props.onStopEngine() : props.onStartModel(m())
                          }
                        >
                          <Text class="text-[10px] font-medium text-[#ECEFF4]">
                            {busy() ? "Starting…" : active() ? "Stop" : "Start"}
                          </Text>
                        </View>
                      </View>
                    </If>
                  </View>
                </View>
              );
            }}
          </Each>

          <If when={Boolean(props.engineLog())}>
            <View class="mt-1 px-2 py-1.5 rounded bg-[#0F1117] border border-[#232836]">
              <Text class="text-[10px] text-[#9AA5B8]" style={{ numberOfLines: 2 }}>
                {props.engineLog()}
              </Text>
            </View>
          </If>

          <If when={props.isMac && props.hardware().totalRamGb <= 24}>
            <View
              role="button"
              class="mt-2 px-2 py-1.5 rounded bg-[#1B2230] border border-[#2A3548]"
              onPress={() => {
                void Clipboard.writeText(wiredLimitCommand(props.hardware())).then(() =>
                  props.onCopyHint("Copied macOS wired_limit_mb command"),
                );
              }}
            >
              <Text class="text-[10px] text-[#7AA2F7]">
                Copy macOS iogpu.wired_limit_mb cmd ↗
              </Text>
            </View>
          </If>
        </View>
      </Scroll>
    </View>
  );
}
