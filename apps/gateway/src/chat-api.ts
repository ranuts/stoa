import type { IncomingMessage, ServerResponse } from "node:http";
import { tellHost } from "./host.ts";
import { isCloudReady, LOCAL_UPSTREAM, router } from "./settings.ts";
import {
  abortWhenClientLeaves,
  cloudTargets,
  isAnthropicBaseUrl,
  isAnthropicUpstream,
  isRetryableStatus,
  localTarget,
  maskOutboundPayload,
  measureMessageChars,
  pipeBody,
  toChatUrl,
} from "./upstream.ts";
import { errorText, readJsonObject, sendJson } from "./util.ts";

interface ListedModel {
  id: string;
}

export async function handleModels(res: ServerResponse): Promise<void> {
  const models: ListedModel[] = [
    ...["stoa/auto", "stoa/fast", "stoa/code", "stoa/reasoning"].map((id) => ({
      id,
      object: "model",
      owned_by: "stoa-router",
    })),
    { id: "stoa-local", object: "model", owned_by: "stoa-local" } as ListedModel,
    ...(isCloudReady() ? [{ id: "stoa-cloud", object: "model", owned_by: "stoa-cloud" }] : []),
  ];
  try {
    const upstream = await fetch(`${LOCAL_UPSTREAM}/v1/models`, {
      signal: AbortSignal.timeout(3_000),
    });
    const listed = upstream.ok ? ((await upstream.json()) as { data?: Array<Partial<ListedModel>> } | null)?.data : null;
    for (const m of Array.isArray(listed) ? listed : []) {
      const { id } = m;
      if (id && !models.some((x) => x.id === id)) models.push({ ...m, id });
    }
  } catch {
    // No local model is running, so only the router's own names are listed
  }
  sendJson(res, 200, { object: "list", data: models });
}

interface ChatRequest {
  model: string;
  messages: Array<{ content?: unknown } | null>;
}

export async function handleChatCompletions(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const parsed = await readJsonObject<ChatRequest>(req);
  if (!parsed) {
    sendJson(res, 400, { error: { message: "Invalid JSON body" } });
    return;
  }

  const rawModel = String(parsed.model || "").trim();
  const lowerModel = rawModel.toLowerCase();
  const isVirtualAuto = lowerModel === "stoa/auto" || lowerModel === "auto";
  const isVirtualCloudTier = lowerModel === "stoa/code" || lowerModel === "stoa/reasoning";
  const isVirtualFast = lowerModel === "stoa/fast" || lowerModel === "stoa-local";
  const promptChars = Array.isArray(parsed.messages)
    ? parsed.messages.reduce((acc, m) => acc + measureMessageChars(m?.content), 0)
    : 0;
  const autoWantsCloud =
    (isVirtualAuto || (router.autoRoute && !isVirtualFast && !rawModel)) && promptChars > 6000;
  const isCloudPrefix =
    lowerModel.startsWith("claude-") ||
    lowerModel.startsWith("gpt-") ||
    lowerModel.startsWith("o1") ||
    lowerModel.startsWith("o3") ||
    lowerModel.startsWith("o4") ||
    lowerModel.startsWith("gemini-") ||
    lowerModel.startsWith("deepseek-") ||
    lowerModel.startsWith("kimi-") ||
    lowerModel.startsWith("glm-");
  const forceCloud =
    req.headers["x-stoa-route"] === "cloud" ||
    lowerModel === "stoa-cloud" ||
    lowerModel === "cloud" ||
    isVirtualCloudTier ||
    autoWantsCloud ||
    isCloudPrefix;
  const isAliasModel =
    !rawModel ||
    lowerModel.startsWith("stoa/") ||
    lowerModel === "stoa-cloud" ||
    lowerModel === "cloud" ||
    lowerModel === "auto" ||
    (lowerModel.startsWith("claude-") && !isAnthropicUpstream());

  const ac = abortWhenClientLeaves(res);
  const openAiCloudTargets = (model: string) =>
    cloudTargets(model).filter((t) => !isAnthropicBaseUrl(t.baseUrl));
  const forcedCloudTargets =
    forceCloud && isCloudReady()
      ? openAiCloudTargets(isAliasModel ? router.cloudModel : rawModel)
      : null;
  const targets =
    forcedCloudTargets !== null
      ? forcedCloudTargets.length > 0
        ? [...forcedCloudTargets, ...(router.autoRoute ? [localTarget("local")] : [])]
        : []
      : [
          localTarget(rawModel),
          ...(router.autoRoute && !isVirtualFast && isCloudReady()
            ? openAiCloudTargets(router.cloudModel)
            : []),
        ];
  if (targets.length === 0) {
    sendJson(res, 400, {
      error: {
        message:
          "Active cloud provider is Anthropic (/v1/messages). Use Stoa's /v1/messages endpoint or configure an OpenAI-compatible failover provider.",
      },
    });
    return;
  }

  let lastErr: unknown = null;
  for (const [i, t] of targets.entries()) {
    const isLocal = t.route === "local";
    const payload = !isLocal && t.model ? { ...parsed, model: t.model } : parsed;
    const t0 = Date.now();
    try {
      const upstream = await fetch(toChatUrl(t.baseUrl), {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(t.apiKey ? { Authorization: `Bearer ${t.apiKey}` } : {}),
        },
        body: JSON.stringify(isLocal ? payload : maskOutboundPayload(payload)),
        signal: ac.signal,
      });
      if (i < targets.length - 1 && isRetryableStatus(upstream.status)) {
        await upstream.body?.cancel().catch(() => {});
        tellHost({
          __stoa_metric: {
            baseUrl: t.baseUrl,
            route: t.route,
            ok: false,
            status: upstream.status,
            latencyMs: Date.now() - t0,
            error: `HTTP ${upstream.status}`,
          },
        });
        continue;
      }
      tellHost({
        __stoa_metric: {
          baseUrl: t.baseUrl,
          route: t.route,
          ok: upstream.ok,
          status: upstream.status,
          latencyMs: Date.now() - t0,
          ...(upstream.ok ? {} : { error: `HTTP ${upstream.status}` }),
        },
      });
      const safeHeaderModel = (t.model || "local").replace(/[\r\n]+/g, " ").slice(0, 128);
      res.writeHead(upstream.status, {
        "Content-Type": upstream.headers.get("content-type") || "application/json",
        "X-Stoa-Route": t.route,
        "X-Stoa-Model": safeHeaderModel,
      });
      await pipeBody(upstream, res);
      return;
    } catch (err) {
      lastErr = err;
      if (!ac.signal.aborted) {
        tellHost({
          __stoa_metric: {
            baseUrl: t.baseUrl,
            route: t.route,
            ok: false,
            latencyMs: Date.now() - t0,
            error: errorText(err).slice(0, 140),
          },
        });
      }
      if (res.headersSent || ac.signal.aborted) break;
    }
  }
  if (res.headersSent) res.end();
  else sendJson(res, 502, { error: { message: `Stoa gateway upstream error: ${errorText(lastErr)}` } });
}
