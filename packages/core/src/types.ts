export type Role = "user" | "assistant";
export type RouteTarget = "local" | "cloud";
export type EngineBackend = "llama.cpp" | "mlx" | "fermion";
export type ReasoningEffort = "none" | "low" | "medium" | "high" | "xhigh";

export type ProviderProtocol = "openai" | "anthropic" | "cli";
export type ProviderAuthScheme = "bearer" | "anthropic-key" | "cli-session" | "none";
export type ProviderBillingModel = "per-token" | "subscription" | "local";
export type StructuredFinishReason =
  | "stop"
  | "length"
  | "refusal"
  | "repetition_loop"
  | "tool_calls"
  | "incomplete";

export interface ProviderSttCapabilities {
  endpointPath: string;
  model: string;
}

export interface ProviderCapabilities {
  protocol: ProviderProtocol;
  authScheme: ProviderAuthScheme;
  billingModel: ProviderBillingModel;
  /** Whether the provider supports direct browser CORS calls in Stoa Web. */
  browserDirect?: boolean;
  browserCorsNoteZh?: string;
  browserCorsNoteEn?: string;
  supportsOAuth?: boolean;
  supportsPromptCache?: boolean;
  /** Provider expects prior assistant `reasoning_content` echoed back during tool loops. */
  requiresReasoningReplay?: boolean;
  /** Provider accepts Anthropic-style `cache_control` markers on OpenAI-format messages (e.g. OpenRouter for Claude). */
  supportsOpenAiCacheControl?: boolean;
  /** Optional extra headers merged into outbound requests (e.g. direct-browser CORS header). */
  extraHeaders?: Record<string, string>;
  /** Optional audio transcription endpoint metadata. */
  stt?: ProviderSttCapabilities;
}

export interface ModelCapabilities {
  id: string;
  name?: string;
  modalities?: readonly ("text" | "vision" | "audio")[];
  maxContextTokens?: number;
  supportsReasoning?: boolean;
  supportsTools?: boolean;
  ramGb?: number;
}

export interface DeliverableFile {
  path: string;
  action: "created" | "edited";
  toolCallId: string;
  timestamp: number;
  /** Everything the reply wrote into it was taken back. */
  undone?: boolean;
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

/** One place in a file that a step changed. Both texts are empty where only the path is known. */
export interface FileEdit {
  path: string;
  before: string;
  after: string;
}

export interface ToolCallRecord {
  id: string;
  name: string;
  args: string;
  result?: string;
  status?: "running" | "done" | "error";
  /** What a step of a subscription program changed, as the program reported it. */
  edits?: FileEdit[];
  /** The user took back what this step wrote. */
  undone?: boolean;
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
  files: Array<{
    path: string;
    diff: string;
    isClipped?: boolean;
    /** Of the whole change; left out when it is not known what the file held before. */
    lines?: { added: number; removed: number };
  }>;
  /** Content is null when it is too long to send to a phone. */
  artifacts: Array<Omit<ArtifactItem, "content" | "versions"> & { content: string | null }>;
}

export interface TurnMetrics {
  /** Of the last request to the model. */
  wallMs: number;
  /** Of the whole reply, with every step it took. */
  turnMs?: number;
  promptMs?: number;
  promptN?: number;
  cacheN?: number;
  predictedN?: number;
  predTps?: number;
  draftN?: number;
  draftAccepted?: number;
}

export interface PlanStep {
  id?: string;
  title: string;
  status: "pending" | "in_progress" | "done";
}

/** Said while a reply was being written, and read by the model before it went on. */
export interface Supplement {
  id: string;
  text: string;
}

export interface MessageVersion {
  /** When this try was begun. Missing in those of older releases. */
  startedAt?: number;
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
  /** Missing in failed versions of older releases, whose content then starts with "Error: ". */
  error?: string;
  errorFix?: "settings";
  filesElsewhere?: ChatMessage["filesElsewhere"];
}

export interface ChatMessage {
  id: string;
  role: Role;
  content: string;
  /** When a reply was begun. */
  startedAt?: number;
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
  /** The model declined to answer, so the same request is not sent again by itself. */
  refused?: boolean;
  /** Where the person can put the error right. */
  errorFix?: "settings";
  /** Why the files this reply changed are not in the conversation's folder. */
  filesElsewhere?: "discarded" | "original";
  /** What this reply changed was committed from its result. */
  commit?: CommitDone;
}

export interface CommitDone {
  hash: string;
  branch: string;
  prUrl?: string;
  /** Why there is no pull request although one was asked for. */
  prError?: string;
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

/** A git working copy in which one conversation changes files apart from the others. */
export interface WorkCopy {
  /** The folder of the copy. */
  root: string;
  /** The folder the conversation belongs to, as the user chose it. */
  project: string;
  /** The root of the project it was made from. */
  repo: string;
  /** Where the conversation's folder lies within the project ("" or ending in "/"). */
  prefix: string;
  /** The commit that holds the project as it was when the copy was made or last brought up to date. */
  base: string;
  /** Files that both sides changed; they hold conflict marks until someone resolves them. */
  conflicts?: string[];
  /** Those of `conflicts` that cannot hold marks, such as pictures: merging takes the conversation's version. */
  unmarked?: string[];
  /** What git ignores and only the copy has: merging leaves it there. */
  ignored?: string[];
  /** When the work began that only the copy has: at its making, or at the last merge. */
  since?: number;
  /** How many files differ from the project, as of the end of the last reply; missing while that is not known. */
  changed?: number;
}

export interface Session {
  id: string;
  title: string;
  messages: ChatMessage[];
  updatedAt?: number;
  pinned?: boolean;
  workspaceDir?: string;
  /** Set while the conversation works in a copy of `workspaceDir`. */
  workCopy?: WorkCopy;
  unread?: boolean;
  messagesLoaded?: boolean;
  /** While the messages are not loaded: the newest reply ended in an error. */
  failed?: boolean;
  /** The thread file exists but could not be read; it must never be overwritten. */
  loadError?: boolean;
  /** Up to this message the model gets a digest instead of the text. Absent or unknown: all of it. */
  compactedThroughId?: string;
  forkOriginCount?: number;
  cliSessionIds?: Partial<Record<string, string>>;
  /** The last message each CLI session has seen; anything after it makes the session stale. */
  cliSyncedIds?: Partial<Record<string, string>>;
}

export interface OpenAIToolDef {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}
