export type Role = "user" | "assistant";
export type RouteTarget = "local" | "cloud";
export type EngineBackend = "llama.cpp" | "mlx" | "fermion";
export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh";

export interface DeliverableFile {
  path: string;
  action: "created" | "edited";
  toolCallId: string;
  timestamp: number;
}

export interface CloudConfig {
  baseUrl: string;
  apiKey: string;
  model: string;
}

export interface ImageAttachment {
  id: string;
  name: string;
  mimeType: string;
  dataUrl: string;
}

export interface ToolCallRecord {
  id: string;
  name: string;
  args: string;
  result?: string;
}

export interface WebSource {
  title: string;
  url: string;
  snippet?: string;
}

export interface MemoryItem {
  id: string;
  content: string;
  enabled: boolean;
  createdAt: number;
  scope?: string;
}

export interface ScheduledTask {
  id: string;
  title: string;
  prompt: string;
  intervalMins: number;
  enabled: boolean;
  lastRunAt?: number;
  createdAt?: number;
  /** Minutes after local midnight; without it the task repeats every `intervalMins`. */
  dailyAtMin?: number;
  /** 0 is Sunday; only with `dailyAtMin`. */
  weekday?: number;
  workspaceDir?: string;
}

export interface ArtifactVersion {
  version: number;
  content: string;
  createdAt: number;
}

export interface ArtifactItem {
  id?: string;
  title: string;
  lang: string;
  content: string;
  version?: number;
  versions?: ArtifactVersion[];
}

/** What a reply changed and made, in full. */
export interface MessageWork {
  files: Array<{ path: string; diff: string; isClipped?: boolean }>;
  /** Content is null when it is too long to send to a phone. */
  artifacts: Array<Omit<ArtifactItem, "content" | "versions"> & { content: string | null }>;
}

export interface TurnMetrics {
  wallMs: number;
  promptMs?: number;
  promptN?: number;
  cacheN?: number;
  predictedN?: number;
  predTps?: number;
  draftN?: number;
  draftAccepted?: number;
}

export interface PlanStep {
  title: string;
  status: "pending" | "in_progress" | "done";
}

/** Said while a reply was being written, and read by the model before it went on. */
export interface Supplement {
  id: string;
  text: string;
}

export interface MessageVersion {
  supplements?: Supplement[];
  content: string;
  reasoning?: string;
  toolCalls?: ToolCallRecord[];
  deliverables?: DeliverableFile[];
  artifacts?: ArtifactItem[];
  sources?: WebSource[];
  recalledMemories?: string[];
  ragExcerpts?: Array<{ source: string; snippet: string }>;
  suggestWebSearchRetry?: string;
  metrics?: TurnMetrics;
  plan?: PlanStep[];
  modelName?: string;
  routeReason?: string;
  failoverFrom?: string;
  interrupted?: boolean;
  truncated?: boolean;
}

export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  images?: ImageAttachment[];
  /** Only on replies. */
  supplements?: Supplement[];
  reasoning?: string;
  toolCalls?: ToolCallRecord[];
  deliverables?: DeliverableFile[];
  artifacts?: ArtifactItem[];
  /** Only on a phone, for the replies whose work it opened; its artifacts above have no content. */
  work?: MessageWork;
  sources?: WebSource[];
  recalledMemories?: string[];
  ragExcerpts?: Array<{ source: string; snippet: string }>;
  suggestWebSearchRetry?: string;
  metrics?: TurnMetrics;
  plan?: PlanStep[];
  modelName?: string;
  routeReason?: string;
  failoverFrom?: string;
  versions?: MessageVersion[];
  activeVersionIndex?: number;
  interrupted?: boolean;
  truncated?: boolean;
  error?: string;
}

export interface PresetProfile {
  id: string;
  label: string;
  subtitle: string;
  enableThinking: boolean;
  reasoningEffort?: ReasoningEffort;
  cachePrompt: boolean;
  maxTokens: number;
  temperature: number;
  minP?: number;
  repeatPenalty?: number;
  presencePenalty?: number;
  systemPrompt: string;
}

export interface ServerStatus {
  state: "checking" | "online" | "offline";
  modelName: string;
  detail: string;
}

export interface Session {
  id: string;
  title: string;
  messages: ChatMessage[];
  updatedAt?: number;
  pinned?: boolean;
  workspaceDir?: string;
  unread?: boolean;
  messagesLoaded?: boolean;
  /** While the messages are not loaded: the newest reply ended in an error. */
  failed?: boolean;
  /** The thread file exists but could not be read; it must never be overwritten. */
  loadError?: boolean;
  searchSnippet?: string;
  /** Up to this message the model gets a digest instead of the text. Absent or unknown: all of it. */
  compactedThroughId?: string;
  forkOriginCount?: number;
  cliSessionIds?: Partial<Record<"claude" | "codex" | "gemini", string>>;
  /** The last message each CLI session has seen; anything after it makes the session stale. */
  cliSyncedIds?: Partial<Record<"claude" | "codex" | "gemini", string>>;
}

export interface OpenAIToolDef {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}
