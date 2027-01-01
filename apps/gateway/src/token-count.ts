import { estimateTokens } from "@stoa/inference";

/** What Anthropic counts for an image at its largest useful size. */
const ATTACHMENT_TOKENS = 1600;

function contentTokens(content: unknown): number {
  if (typeof content === "string") return estimateTokens(content);
  if (Array.isArray(content)) return content.reduce<number>((sum, part) => sum + contentTokens(part), 0);
  if (!content || typeof content !== "object") return 0;
  const block = content as Record<string, unknown>;
  if (block.type === "text") return contentTokens(block.text);
  if (block.type === "tool_result") return contentTokens(block.content);
  if (block.type === "image" || block.type === "document") return ATTACHMENT_TOKENS;
  return estimateTokens(JSON.stringify(block));
}

/** A local guess at the input size of an Anthropic Messages request. */
export function estimateInputTokens(request: { system?: unknown; messages?: unknown; tools?: unknown }): number {
  const messages: unknown[] = Array.isArray(request.messages) ? request.messages : [];
  const tools: unknown[] = Array.isArray(request.tools) ? request.tools : [];
  return (
    contentTokens(request.system) +
    contentTokens(messages.map((m) => (m as { content?: unknown } | null)?.content)) +
    contentTokens(tools)
  );
}
