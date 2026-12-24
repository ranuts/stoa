import { Text, View } from "nsh";
import { Input } from "nsh/base";
import { CTX_LABELS, FormRow, SPEC_LABELS, SwitchRow, type SettingsModalProps } from "./shared";

export function AdvancedTab(props: SettingsModalProps) {
  const zh = () => props.locale() === "zh";

  return (
    <View class="flex-col gap-4">
      <Text class="text-[15px] font-semibold text-foreground">
        {zh() ? "高级调优" : "Advanced"}
      </Text>

      <View class="rounded-xl bg-card border border-border">
        <If when={props.isMac}>
          <FormRow
            label={zh() ? "推理后端" : "Inference Backend"}
            value={props.engineBackend()}
            active={props.engineBackend() === "mlx"}
            onPress={props.onToggleBackend}
          />
        </If>
        <FormRow
          label={zh() ? "上下文与 KV 量化" : "Context & KV Quant"}
          desc={
            zh()
              ? "默认 32K Q8：上下文翻倍且几乎无损"
              : "Default 32K Q8: 2× context with near-zero loss"
          }
          value={CTX_LABELS[props.contextMode()]}
          active={props.contextMode() !== "16k"}
          onPress={props.onCycleContextMode}
        />
        <FormRow
          label={zh() ? "投机解码策略" : "Speculative Decode"}
          desc={
            zh()
              ? "默认 N-gram：零额外显存，代码与改写提速 2–3×"
              : "Default N-gram: 0 extra RAM, 2–3× faster edits & code"
          }
          value={SPEC_LABELS[props.specMode()]}
          active
          onPress={props.onCycleSpecMode}
        />
        <SwitchRow
          label={zh() ? "MoE 专家 CPU 分流" : "MoE CPU Offload (--cpu-moe)"}
          desc={
            zh()
              ? "仅在运行稀疏 MoE 模型时自动生效，防止爆显存"
              : "Auto-applies to Sparse MoE models only to prevent swap"
          }
          checked={props.cpuMoeOffload()}
          onToggle={props.onToggleCpuMoe}
        />
        <SwitchRow
          label={zh() ? "智能路由 (Auto-Route)" : "Auto-Route"}
          checked={props.autoRoute()}
          onToggle={props.onToggleAutoRoute}
        />
        <SwitchRow
          label={zh() ? "本地文件 RAG" : "Local RAG"}
          checked={props.localRag()}
          onToggle={props.onToggleLocalRag}
        />
        <SwitchRow
          label={zh() ? "本地工具调用" : "Local Tools"}
          checked={props.toolsEnabled()}
          onToggle={props.onToggleTools}
        />
        <FormRow
          label={zh() ? "工具执行权限策略" : "Tool Permission Policy"}
          desc={
            zh()
              ? "询问：写文件/命令弹窗审批 · 只读：禁止写入 · 自动：工作区内免确认"
              : "Ask: confirm writes/shell · Read-Only: block mutations · Auto: hands-free"
          }
          value={
            props.permissionMode() === "ask"
              ? zh()
                ? "弹窗审批"
                : "Ask"
              : props.permissionMode() === "readonly"
                ? zh()
                  ? "仅只读"
                  : "Read-Only"
                : zh()
                  ? "自动放行"
                  : "Auto"
          }
          active={props.permissionMode() !== "readonly"}
          last
          onPress={props.onCyclePermissionMode}
        />
      </View>

      <Text class="text-[11.5px] font-medium text-muted-foreground px-1">
        {zh()
          ? "按需特化模式（会限速或限制格式，默认关闭）"
          : "On-Demand Modes (specialized tradeoffs, OFF by default)"}
      </Text>
      <View class="rounded-xl bg-card border border-border">
        <SwitchRow
          label={zh() ? "电池静音模式 (Eco)" : "Eco Battery Mode"}
          desc={
            zh()
              ? "降低批处理规模以省电降噪，会略微减慢长文本预填充"
              : "Reduces batch size for cooler battery use (slower long prefill)"
          }
          checked={props.ecoMode()}
          onToggle={props.onToggleEcoMode}
        />
        <SwitchRow
          label={zh() ? "严格 JSON 输出 (GBNF)" : "Strict JSON (GBNF)"}
          desc={
            zh()
              ? "强制模型每条回复仅输出合法 JSON，仅做结构化提取时开启"
              : "Constrains every reply to valid JSON for structured extraction"
          }
          checked={props.strictJson()}
          last
          onToggle={props.onToggleStrictJson}
        />
      </View>

      <View class="flex-row gap-2">
        <View
          role="button"
          class="flex-1 py-2 rounded-xl bg-card border border-border items-center"
          onPress={props.onSaveKvSlot}
        >
          <Text class="text-[11.5px] font-medium text-foreground">{props.t().saveKv}</Text>
        </View>
        <View
          role="button"
          class="flex-1 py-2 rounded-xl bg-card border border-border items-center"
          onPress={props.onRestoreKvSlot}
        >
          <Text class="text-[11.5px] font-medium text-foreground">{props.t().loadKv}</Text>
        </View>
      </View>

      <View class="rounded-xl bg-card border border-border p-4">
        <Text class="text-[11px] text-muted-foreground mb-1.5">{props.t().localServerUrl}</Text>
        <Input
          class="w-full px-3 py-1.5 rounded-lg bg-background border border-border text-[12px] text-foreground"
          value={props.baseUrl()}
          onChange={(e) => props.onBaseUrlChange(e.value)}
        />
      </View>
    </View>
  );
}
