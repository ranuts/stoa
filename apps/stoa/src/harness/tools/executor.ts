import * as fs from "fs/promises";
import process, { spawn } from "process";
import { detectPlatform, safeHomedir } from "../../platform";
import { executeUnifiedWebSearch, hasAnySearchProvider } from "../../search-registry";
import { fetchWebPage, type CloudSearchConfig } from "../../web";
import {
  DEFAULT_TOOL_TIMEOUT_MS,
  isRealPathInsideWorkspace,
  isSensitivePath,
  isSpillFile,
  MAX_SHELL_TIMEOUT_SEC,
  resolveSymlinkTarget,
  resolveToolPath,
  isHiddenRunsLater,
  safeCalculate,
  shellTimeoutSec,
  withToolTimeout,
} from "./sandbox";
import {
  isSandboxPermissionDenied,
  shellCommandIn, wrapCommandWithOsSandbox,
  type SandboxExceptions,
  type OsSandboxMode,
} from "./os-sandbox";

function isInsideWorkspace(targetPath: string, workspaceDir: string): boolean {
  const norm = (p: string) => p.replaceAll("\\", "/").replace(/\/+$/, "");
  const t = norm(targetPath);
  const w = norm(workspaceDir);
  if (!t || !w) return false;
  const isWindowsDrive = /^[A-Za-z]:\//.test(t) || /^[A-Za-z]:\//.test(w);
  const caseFold = isWindowsDrive || detectPlatform() === "macos";
  const a = caseFold ? t.toLowerCase() : t;
  const b = caseFold ? w.toLowerCase() : w;
  return a === b || a.startsWith(`${b}/`);
}

const SKIP_WALK_DIRS = new Set([
  "node_modules",
  ".git",
  ".nsh",
  "dist",
  "build",
  "target",
  ".next",
  ".venv",
  "__pycache__",
  ".cache",
]);

const BINARY_EXTS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".gif",
  ".webp",
  ".ico",
  ".pdf",
  ".zip",
  ".tar",
  ".gz",
  ".dmg",
  ".gguf",
  ".woff",
  ".woff2",
  ".ttf",
  ".otf",
  ".mp3",
  ".mp4",
  ".wav",
  ".bin",
  ".dylib",
  ".so",
  ".dll",
  ".exe",
]);

/** Matches one path segment against a pattern with `*` and `?`, in linear space without RegExp. */
function matchSegment(p: string, s: string): boolean {
  let pi = 0;
  let si = 0;
  let starPi = -1;
  let starSi = -1;
  while (si < s.length) {
    if (p[pi] === "*") {
      starPi = ++pi;
      starSi = si;
    } else if (pi < p.length && (p[pi] === "?" || p[pi] === s[si])) {
      pi++;
      si++;
    } else if (starPi !== -1) {
      si = ++starSi;
      pi = starPi;
    } else {
      return false;
    }
  }
  while (p[pi] === "*") pi++;
  return pi === p.length;
}

/**
 * Case-insensitive glob over a relative path. `**` spans any number of folders,
 * including none, and a pattern without `/` matches file names at any depth.
 */
export function matchGlob(pattern: string, target: string): boolean {
  const clean = pattern.toLowerCase().replace(/^\.?\//, "");
  const segments = target.toLowerCase().split("/");
  if (!clean.includes("/") && clean !== "**") {
    return matchSegment(clean, segments[segments.length - 1]);
  }
  // reachable[i]: the pattern read so far can end right before segments[i]
  let reachable = segments.map(() => false).concat(false);
  reachable[0] = true;
  for (const part of clean.split("/")) {
    const next = reachable.map(() => false);
    if (part === "**") {
      let open = false;
      for (let i = 0; i < reachable.length; i++) {
        open = open || reachable[i];
        next[i] = open;
      }
    } else {
      for (let i = 0; i < segments.length; i++) {
        if (reachable[i] && matchSegment(part, segments[i])) next[i + 1] = true;
      }
    }
    reachable = next;
  }
  return reachable[segments.length];
}

const MAX_WALK_FILES = 5000;
const MAX_WALK_DEPTH = 12;
const WALK_LIMIT_NOTE = `Only the first ${MAX_WALK_FILES} files were scanned. Pass a narrower path to cover the rest.`;

/** `skipped` collects the folders that were left out. */
async function walkWorkspaceFiles(
  rootDir: string,
  relPrefix: string,
  out: string[],
  maxFiles: number,
  maxDepth: number,
  skipped?: string[],
  signal?: AbortSignal,
  deadlineMs?: number,
): Promise<void> {
  if (out.length >= maxFiles || maxDepth < 0 || signal?.aborted) return;
  if (deadlineMs !== undefined && Date.now() >= deadlineMs) return;
  let entries: string[];
  try {
    entries = await fs.readdir(rootDir);
  } catch {
    skipped?.push(relPrefix || ".");
    return;
  }
  const candidates: Array<{ name: string; rel: string; full: string }> = [];
  for (const name of entries) {
    const rel = relPrefix ? `${relPrefix}/${name}` : name;
    if (SKIP_WALK_DIRS.has(name)) {
      skipped?.push(rel);
      continue;
    }
    const full = `${rootDir}/${name}`;
    if (isSensitivePath(full)) continue;
    candidates.push({ name, rel, full });
  }
  // Batch lstat calls (32 at a time) to avoid serial per-entry syscall latency while preserving symlink filtering.
  const STAT_BATCH = 32;
  for (let i = 0; i < candidates.length && out.length < maxFiles; i += STAT_BATCH) {
    if (signal?.aborted || (deadlineMs !== undefined && Date.now() >= deadlineMs)) return;
    const chunk = candidates.slice(i, i + STAT_BATCH);
    const stats = await Promise.all(
      chunk.map(async (c) => {
        try {
          const st = await fs.lstat(c.full);
          if (st.isSymbolicLink()) return null;
          const isDir = st.isDirectory();
          if (!isDir && !st.isFile()) return null;
          return { ...c, isDir };
        } catch {
          return null;
        }
      }),
    );
    for (const item of stats) {
      if (!item || out.length >= maxFiles || signal?.aborted) continue;
      if (deadlineMs !== undefined && Date.now() >= deadlineMs) return;
      if (item.isDir) {
        if (maxDepth > 0) {
          await walkWorkspaceFiles(item.full, item.rel, out, maxFiles, maxDepth - 1, skipped, signal, deadlineMs);
        } else {
          skipped?.push(item.rel);
        }
      } else {
        out.push(item.rel);
      }
    }
  }
}

const MAX_READ_TEXT_FILE_BYTES = 4 * 1024 * 1024; // 4 MB
/** The tool loop cuts what the model sees and saves the rest, so a page is only bounded here. */
const MAX_PAGE_CHARS = 400_000;
const MAX_CLIPBOARD_BYTES = 256 * 1024;
const MAX_CHROME_TAB_BYTES = 32 * 1024;
const SEARCH_WORKSPACE_DEADLINE_MS = 2500;
const MAX_SEARCH_FILE_BYTES = 512 * 1024;

function someNames(names: string[]): string {
  const shown = names.slice(0, 5).join(", ");
  return names.length > 5 ? `${shown} and ${names.length - 5} more` : shown;
}

function hasNestedQuantifierRisk(pattern: string): boolean {
  // Reject nested quantifiers / quantified alternations at arbitrary paren depth,
  // e.g. (a+)+, ((a)+)+, (a+(?:b))+, ([a-z]+){2,}, (a|aa)+
  const stack: Array<{ hasQuantifierOrAlt: boolean }> = [];
  let inClass = false;
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i];
    if (ch === "\\") {
      i++;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "(") {
      stack.push({ hasQuantifierOrAlt: false });
      continue;
    }
    if (ch === ")") {
      const group = stack.pop();
      if (!group) continue;
      let j = i + 1;
      while (j < pattern.length && /\s/.test(pattern[j])) j++;
      const next = pattern[j];
      const quantified = next === "+" || next === "*" || next === "{";
      if (quantified && group.hasQuantifierOrAlt) return true;
      if (stack.length > 0 && (quantified || group.hasQuantifierOrAlt)) {
        stack[stack.length - 1].hasQuantifierOrAlt = true;
      }
      continue;
    }
    if (stack.length > 0 && (ch === "+" || ch === "*" || ch === "|" || ch === "{")) {
      stack[stack.length - 1].hasQuantifierOrAlt = true;
    }
  }
  return false;
}

async function readClipboardCrossPlatform(
  onSpawn?: (child: ReturnType<typeof spawn>) => void,
): Promise<string> {
  const plat = detectPlatform();
  const cmd =
    plat === "windows"
      ? {
          bin: "powershell.exe",
          args: [
            "-NoProfile",
            "-Command",
            "[Console]::OutputEncoding = [Text.Encoding]::UTF8; $OutputEncoding = [Text.Encoding]::UTF8; Get-Clipboard",
          ],
        }
      : plat === "linux"
        ? { bin: "sh", args: ["-c", "wl-paste 2>/dev/null || xclip -o -selection clipboard 2>/dev/null || xsel -ob 2>/dev/null"] }
        : { bin: "/usr/bin/pbpaste", args: [] };

  return new Promise<string>((resolve) => {
    let buf = "";
    try {
      const child = spawn(cmd.bin, cmd.args, { lines: true });
      onSpawn?.(child);
      child.on("stdout", (line) => {
        if (buf.length < MAX_CLIPBOARD_BYTES) {
          buf += `${line}\n`;
        }
      });
      child.on("exit", () => resolve(buf.slice(0, MAX_CLIPBOARD_BYTES).trim()));
    } catch {
      resolve("");
    }
  });
}

let atomicWriteSeq = 0;

/**
 * Writes through a sibling temp file so an interrupted write never truncates the original.
 * The runtime has no chmod, so a file with special permissions is written in place instead.
 */
async function writeFileAtomic(target: string, content: string): Promise<void> {
  const tmp = `${target}.stoa-tmp-${Date.now().toString(36)}-${++atomicWriteSeq}`;
  const mode = await fs
    .stat(target)
    .then((st) => st.mode)
    .catch(() => undefined);
  try {
    await fs.writeFile(tmp, content);
    if (mode !== undefined && (await fs.stat(tmp)).mode !== mode) {
      await fs.unlink(tmp);
      await fs.writeFile(target, content);
      return;
    }
    await fs.rename(tmp, target);
  } catch (err) {
    await fs.unlink(tmp).catch(() => undefined);
    throw err;
  }
}

export async function executeLocalTool(
  name: string,
  rawArgs: string,
  workspaceDir?: string,
  onProgress?: (partial: string) => void,
  options?: {
    sandboxMode?: OsSandboxMode;
    timeoutMs?: number;
    signal?: AbortSignal;
    /** Set by tool-loop only after explicit user HITL approval for a direct sensitive path read. */
    allowSensitiveRead?: boolean;
    /** What the user approved for this command and the sandbox otherwise blocks. */
    sandboxExceptions?: SandboxExceptions;
    /** Optional Cloud Search API config (Tavily / Brave) used by `web_search` alongside Chrome MCP. */
    cloudSearch?: CloudSearchConfig;
  },
): Promise<string> {
  let args: Record<string, unknown> = {};
  if (rawArgs.trim()) {
    try {
      args = JSON.parse(rawArgs) as Record<string, unknown>;
    } catch {
      return `Error: invalid JSON arguments: ${rawArgs.slice(0, 120)}`;
    }
  }

  try {
    switch (name) {
      case "get_system_info":
        return JSON.stringify({
          platform: process.platform,
          arch: process.arch,
          workspaceDir: workspaceDir || null,
          now: new Date().toISOString(),
          home: safeHomedir() || null,
        });

      case "calculate": {
        const expr = String(args.expression ?? "");
        const value = safeCalculate(expr);
        return JSON.stringify({ expression: expr, result: value });
      }

      case "list_directory": {
        const dirPath = resolveToolPath(String(args.path ?? workspaceDir ?? ""), workspaceDir);
        if (!dirPath) return "Error: path is required";
        const realDir = await resolveSymlinkTarget(dirPath);
        if (
          isSensitivePath(realDir) &&
          (!options?.allowSensitiveRead || (realDir !== dirPath && !isSensitivePath(dirPath)))
        ) {
          return "Error: access to sensitive directory blocked";
        }
        if (
          workspaceDir &&
          isInsideWorkspace(dirPath, workspaceDir) &&
          realDir !== dirPath &&
          !(await isRealPathInsideWorkspace(realDir, workspaceDir))
        ) {
          return "Error: symlink pointing outside bound workspace is blocked";
        }
        const entries = await fs.readdir(realDir);
        const limited = entries.slice(0, 40);
        return JSON.stringify({
          path: dirPath,
          total: entries.length,
          entries: limited,
          truncated: entries.length > limited.length,
        });
      }

      case "glob_files": {
        const pattern = String(args.pattern ?? "").trim();
        if (!pattern) return "Error: pattern is required";
        const baseDir = resolveToolPath(String(args.path ?? workspaceDir ?? ""), workspaceDir);
        if (!baseDir) return "Error: workspace directory is required";
        const realBaseDir = await resolveSymlinkTarget(baseDir);
        if (
          isSensitivePath(realBaseDir) &&
          (!options?.allowSensitiveRead || (realBaseDir !== baseDir && !isSensitivePath(baseDir)))
        ) {
          return "Error: globbing sensitive directory is blocked";
        }
        if (
          workspaceDir &&
          isInsideWorkspace(baseDir, workspaceDir) &&
          realBaseDir !== baseDir &&
          !(await isRealPathInsideWorkspace(realBaseDir, workspaceDir))
        ) {
          return `Error: symlink pointing outside bound workspace is blocked`;
        }
        const limit =
          typeof args.limit === "number" ? Math.min(100, Math.max(1, Math.floor(args.limit))) : 40;
        const allFiles: string[] = [];
        await walkWorkspaceFiles(
          realBaseDir,
          "",
          allFiles,
          MAX_WALK_FILES,
          MAX_WALK_DEPTH,
          undefined,
          options?.signal,
          Date.now() + 8000,
        );
        if (options?.signal?.aborted) return "[Aborted]";
        const hasWildcard = pattern.includes("*") || pattern.includes("?");
        const needle = pattern.toLowerCase();
        const matched = allFiles.filter((rel) =>
          hasWildcard ? matchGlob(pattern, rel) : rel.toLowerCase().includes(needle),
        );
        const matches = matched.slice(0, limit);
        return JSON.stringify({
          root: baseDir,
          pattern,
          totalMatched: matched.length,
          ...(allFiles.length >= MAX_WALK_FILES ? { note: WALK_LIMIT_NOTE } : {}),
          files: matches,
        });
      }

      case "search_workspace": {
        const query = String(args.query ?? "").trim();
        if (!query) return "Error: query is required";
        const baseDir = resolveToolPath(String(args.path ?? workspaceDir ?? ""), workspaceDir);
        if (!baseDir) return "Error: workspace directory is required";
        const realBaseDir = await resolveSymlinkTarget(baseDir);
        if (
          isSensitivePath(realBaseDir) &&
          (!options?.allowSensitiveRead || (realBaseDir !== baseDir && !isSensitivePath(baseDir)))
        ) {
          return "Error: searching sensitive directory is blocked";
        }
        if (
          workspaceDir &&
          isInsideWorkspace(baseDir, workspaceDir) &&
          realBaseDir !== baseDir &&
          !(await isRealPathInsideWorkspace(realBaseDir, workspaceDir))
        ) {
          return `Error: symlink pointing outside bound workspace is blocked`;
        }
        const limit =
          typeof args.limit === "number" ? Math.min(80, Math.max(1, Math.floor(args.limit))) : 30;
        const isRegex = Boolean(args.isRegex);
        let matcher: RegExp | null = null;
        if (isRegex) {
          if (query.length > 200) {
            return "Error: regex pattern is too long (max 200 chars)";
          }
          if (hasNestedQuantifierRisk(query)) {
            return "Error: regex pattern contains nested quantifiers that may cause excessive backtracking";
          }
          try {
            matcher = new RegExp(query, "i");
          } catch (err) {
            return `Error: invalid regex "${query}": ${err instanceof Error ? err.message : String(err)}`;
          }
        }
        const needle = query.toLowerCase();
        const allFiles: string[] = [];
        const skippedDirs: string[] = [];
        const searchDeadline = Date.now() + SEARCH_WORKSPACE_DEADLINE_MS;
        await walkWorkspaceFiles(
          realBaseDir,
          "",
          allFiles,
          MAX_WALK_FILES,
          MAX_WALK_DEPTH,
          skippedDirs,
          options?.signal,
          searchDeadline,
        );
        if (options?.signal?.aborted) return "[Aborted]";

        const hits: string[] = [];
        const tooLarge: string[] = [];
        const unreadable: string[] = [];
        const incomplete = allFiles.length >= MAX_WALK_FILES ? [WALK_LIMIT_NOTE] : [];
        let timedOut = false;
        const searchable = allFiles.filter((rel) => {
          const dotIdx = rel.lastIndexOf(".");
          const ext = dotIdx >= 0 ? rel.slice(dotIdx).toLowerCase() : "";
          return !BINARY_EXTS.has(ext);
        });
        // Bounded concurrent file reads (16 at a time) dramatically speed up large repo searches within the 2.5s budget.
        const BATCH_CONCURRENCY = 16;
        for (let offset = 0; offset < searchable.length; offset += BATCH_CONCURRENCY) {
          if (hits.length >= limit) break;
          if (Date.now() > searchDeadline) {
            timedOut = true;
            break;
          }
          const slice = searchable.slice(offset, offset + BATCH_CONCURRENCY);
          const batchResults = await Promise.all(
            slice.map(async (rel) => {
              const full = `${realBaseDir}/${rel}`;
              try {
                const st = await fs.stat(full);
                if (!st.isFile()) return { kind: "unreadable" as const, rel };
                if (st.size > MAX_SEARCH_FILE_BYTES) return { kind: "large" as const, rel };
                const text = await fs.readFile(full, "utf8");
                return { kind: "ok" as const, rel, text };
              } catch {
                return { kind: "unreadable" as const, rel };
              }
            }),
          );
          for (const item of batchResults) {
            if (hits.length >= limit) break;
            if (item.kind === "large") {
              tooLarge.push(item.rel);
              continue;
            }
            if (item.kind === "unreadable") {
              unreadable.push(item.rel);
              continue;
            }
            const lines = item.text.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
            for (let i = 0; i < lines.length; i++) {
              const line = lines[i];
              const matched = matcher ? matcher.test(line) : line.toLowerCase().includes(needle);
              if (matched) {
                hits.push(`${item.rel}:${i + 1}: ${line.trim().slice(0, 180)}`);
                if (hits.length >= limit) break;
              }
            }
          }
        }
        if (timedOut) {
          incomplete.push("The search ran out of time before every file was read. Pass a narrower path.");
        }
        const maxKb = MAX_SEARCH_FILE_BYTES / 1024;
        if (tooLarge.length > 0) incomplete.push(`Not searched, over ${maxKb} KB: ${someNames(tooLarge)}.`);
        if (unreadable.length > 0) incomplete.push(`Not searched, unreadable: ${someNames(unreadable)}.`);
        if (hits.length === 0) {
          if (skippedDirs.length > 0) incomplete.push(`Folders not searched: ${someNames(skippedDirs)}.`);
          return [`No matches found for "${query}" in ${baseDir}.`, ...incomplete].join(" ");
        }
        const note = incomplete.length > 0 ? `\n[${incomplete.join(" ")}]` : "";
        return `[Workspace Search: "${query}" · ${hits.length} match(es)]\n${hits.join("\n")}${note}`;
      }

      case "read_text_file": {
        const filePath = resolveToolPath(String(args.path ?? ""), workspaceDir);
        if (!filePath) return "Error: path is required";
        const realPath = await resolveSymlinkTarget(filePath);
        const isSpill = process.dataDir
          ? isSpillFile(realPath, await resolveSymlinkTarget(process.dataDir))
          : false;
        if (!isSpill && isSensitivePath(realPath)) {
          if (realPath !== filePath && !isSensitivePath(filePath)) {
            return "Error: reading sensitive file via symlink is blocked";
          }
          if (!options?.allowSensitiveRead) {
            return "Error: reading sensitive file requires explicit approval";
          }
        }
        if (
          !isSpill &&
          workspaceDir &&
          isInsideWorkspace(filePath, workspaceDir) &&
          realPath !== filePath &&
          !(await isRealPathInsideWorkspace(realPath, workspaceDir))
        ) {
          return "Error: symlink pointing outside bound workspace is blocked";
        }
        const fileStat = await fs.stat(realPath);
        if (!fileStat.isFile()) {
          return "Error: path is not a regular file";
        }
        if (fileStat.size > MAX_READ_TEXT_FILE_BYTES) {
          return `Error: file is too large to read directly (${Math.round(fileStat.size / (1024 * 1024))} MB > 4 MB limit). Use run_shell (head/tail/sed) or inspect a smaller file.`;
        }
        const content = await fs.readFile(realPath, "utf8");
        const startLine =
          typeof args.startLine === "number" ? Math.max(1, Math.floor(args.startLine)) : undefined;
        const endLine =
          typeof args.endLine === "number" ? Math.max(1, Math.floor(args.endLine)) : undefined;
        if (startLine !== undefined || endLine !== undefined) {
          const lines = content.replaceAll("\r\n", "\n").replaceAll("\r", "\n").split("\n");
          const from = (startLine ?? 1) - 1;
          const to = endLine ?? lines.length;
          const slice = lines
            .slice(from, to)
            .map((l, idx) => `${from + idx + 1}: ${l}`)
            .join("\n");
          return `[Lines ${from + 1}-${Math.min(to, lines.length)} of ${lines.length}]\n${slice}`;
        }
        return content;
      }

      case "read_clipboard": {
        let clipProc: ReturnType<typeof spawn> | null = null;
        const out = await withToolTimeout(
          "read_clipboard",
          options?.timeoutMs ?? 8_000,
          () => readClipboardCrossPlatform((c) => { clipProc = c; }),
          () => {
            try { clipProc?.kill(); } catch { /* ignore */ }
          }, options?.signal);
        return out || "(clipboard is empty)";
      }

      case "read_chrome_tab": {
        let chromeProc: ReturnType<typeof spawn> | null = null;
        const tabMeta = await withToolTimeout(
          "read_chrome_tab",
          options?.timeoutMs ?? 10_000,
          () =>
            new Promise<string>((resolve) => {
              let buf = "";
              const child = spawn(
                "/usr/bin/osascript",
                [
                  "-e",
                  'tell application "Google Chrome" to get (title of active tab of front window) & " ||| " & (URL of active tab of front window)',
                ],
                { lines: true },
              );
              chromeProc = child;
              child.on("stdout", (line) => {
                if (buf.length < MAX_CHROME_TAB_BYTES) {
                  buf += line;
                }
              });
              child.on("exit", () => resolve(buf.trim()));
            }),
          () => {
            try { chromeProc?.kill(); } catch { /* ignore */ }
          }, options?.signal);
        const [title, url] = tabMeta.split(" ||| ");
        if (!url || !/^https?:\/\//i.test(url)) {
          return JSON.stringify({ title: title || "(no active web tab)", url: url || "" });
        }
        let pageText = "";
        try {
          pageText = await withToolTimeout(
            "read_chrome_tab",
            options?.timeoutMs ?? 15_000,
            () => fetchWebPage(url, MAX_PAGE_CHARS),
            undefined,
            options?.signal,
          );
        } catch (err) {
          if (options?.signal?.aborted) throw err;
          pageText =
            "(could not fetch page HTML directly — connect Chrome MCP in Settings to inspect logged-in pages)";
        }
        return `Title: ${title}\nURL: ${url}\n\n${pageText}`;
      }

      case "web_search": {
        const query = String(args.query ?? "").trim();
        if (!query) return "Error: query is required";
        const limit =
          typeof args.limit === "number" ? Math.min(8, Math.max(1, Math.floor(args.limit))) : 5;
        if (!hasAnySearchProvider(options?.cloudSearch)) {
          return `Live web search is unavailable because no search provider (Chrome MCP, Tavily, or Brave) is connected. Do NOT retry web_search; tell the user they can enable Chrome MCP or configure Tavily/Brave in Settings → Integrations, or answer using local knowledge.`;
        }
        const outcome = await withToolTimeout(
          "web_search",
          options?.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
          () =>
            executeUnifiedWebSearch(query, {
              limit,
              cloudSearch: options?.cloudSearch,
              signal: options?.signal,
              filterRelevance: false,
            }),
          undefined,
          options?.signal,
        );
        if (outcome.results.length === 0) {
          const detail = outcome.diagnostic ? ` (${outcome.diagnostic})` : "";
          return `No web results found for "${query}"${detail}. Do NOT keep retrying web_search; summarize what you know or inform the user.`;
        }
        const formatted = outcome.results
          .map((h, i) => `${i + 1}. **${h.title}**\n   URL: ${h.url}\n   ${h.snippet}`)
          .join("\n\n");
        return formatted;
      }

      case "fetch_url": {
        const url = String(args.url ?? "").trim();
        if (!url) return "Error: url is required";
        const text = await withToolTimeout(
          "fetch_url",
          options?.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
          () => fetchWebPage(url, MAX_PAGE_CHARS), undefined, options?.signal);
        return text || "(empty page)";
      }

      case "run_applescript": {
        const script = String(args.script ?? "").trim();
        if (!script) return "Error: script is required";
        let appleProc: ReturnType<typeof spawn> | null = null;
        const output = await withToolTimeout(
          "run_applescript",
          options?.timeoutMs ?? DEFAULT_TOOL_TIMEOUT_MS,
          () =>
            new Promise<string>((resolve) => {
              let buf = "";
              const child = spawn("/usr/bin/osascript", ["-e", script], { lines: true });
              appleProc = child;
              child.on("stdout", (line) => {
                if (buf.length < 262_144) buf += `${line}\n`;
              });
              child.on("stderr", (line) => {
                if (buf.length < 262_144) buf += `${line}\n`;
              });
              child.on("exit", (res) => {
                resolve(`${buf.trim()}\n[exit ${res.code ?? -1}]`.trim());
              });
            }),
          () => {
            try { appleProc?.kill(); } catch { /* ignore */ }
          }, options?.signal);
        return output;
      }

      case "open_app_or_url": {
        const target = String(args.target ?? "").trim();
        if (!target) return "Error: target is required";
        const openArgs =
          /^https?:\/\//i.test(target) || target.startsWith("/") ? [target] : ["-a", target];
        let openProc: ReturnType<typeof spawn> | null = null;
        const code = await withToolTimeout(
          "open_app_or_url",
          options?.timeoutMs ?? 10_000,
          () =>
            new Promise<number | null>((resolve) => {
              const child = spawn("/usr/bin/open", openArgs, { lines: true });
              openProc = child;
              child.on("exit", (res) => resolve(res.code ?? null));
            }),
          () => {
            try { openProc?.kill(); } catch { /* ignore */ }
          }, options?.signal);
        return JSON.stringify({ ok: code === 0, target, exitCode: code });
      }

      case "write_text_file": {
        const filePath = resolveToolPath(String(args.path ?? ""), workspaceDir);
        if (!filePath) return "Error: path is required";
        const realPath = await resolveSymlinkTarget(filePath);
        if (isSensitivePath(realPath)) {
          return "Error: writing to sensitive file path is blocked";
        }
        if (isHiddenRunsLater(filePath, realPath)) {
          return "Error: the path is a link to a git or startup file; use the real path";
        }
        if (workspaceDir && !(await isRealPathInsideWorkspace(realPath, workspaceDir))) {
          return "Error: writing outside bound workspace is blocked";
        }
        const content = String(args.content ?? "");
        await writeFileAtomic(realPath, content);
        return JSON.stringify({ ok: true, path: realPath, bytes: content.length });
      }

      case "edit_file": {
        const filePath = resolveToolPath(String(args.path ?? ""), workspaceDir);
        if (!filePath) return "Error: path is required";
        const realPath = await resolveSymlinkTarget(filePath);
        if (isSensitivePath(realPath)) {
          return "Error: editing sensitive file path is blocked";
        }
        if (isHiddenRunsLater(filePath, realPath)) {
          return "Error: the path is a link to a git or startup file; use the real path";
        }
        if (workspaceDir && !(await isRealPathInsideWorkspace(realPath, workspaceDir))) {
          return "Error: editing outside bound workspace is blocked";
        }
        const oldStr = String(args.old_str ?? "");
        const newStr = String(args.new_str ?? "");
        if (!oldStr) return "Error: old_str must be non-empty";
        const st = await fs.stat(realPath);
        if (!st.isFile()) {
          return "Error: path is not a regular file";
        }
        if (st.size > MAX_READ_TEXT_FILE_BYTES) {
          return `Error: file is ${(st.size / (1024 * 1024)).toFixed(1)} MB, exceeding the 4 MB limit for edit_file`;
        }
        const current = await fs.readFile(realPath, "utf8");
        if (!current.includes(oldStr)) {
          return `Error: old_str not found in ${realPath}. Read the file first to copy exact lines.`;
        }
        const parts = current.split(oldStr);
        const count = parts.length - 1;
        if (count > 1 && !args.replace_all) {
          return `Error: old_str appears ${count} times in ${realPath}. Add surrounding lines to make it unique, or set replace_all.`;
        }
        const updated = parts.join(newStr);
        await writeFileAtomic(realPath, updated);
        return JSON.stringify({ ok: true, path: realPath, replacements: count });
      }

      case "run_shell": {
        const command = String(args.command ?? "").trim();
        if (!command) return "Error: command is required";
        const fullCmd = workspaceDir ? shellCommandIn(workspaceDir, command) : command;
        const sandboxMode: OsSandboxMode =
          options?.sandboxMode ?? (workspaceDir ? "workspace-write" : "readonly");
        const spec = await wrapCommandWithOsSandbox(
          fullCmd,
          sandboxMode,
          workspaceDir,
          undefined,
          options?.sandboxExceptions,
        );
        const timeoutSec = shellTimeoutSec(args.timeoutSec);
        const MAX_SHELL_BUF = 512 * 1024;
        let activeProc: ReturnType<typeof spawn> | null = null;
        let clearShellTimer: (() => void) | null = null;
        const output = await withToolTimeout(
          "run_shell",
          // Ends the command itself below, to keep what it printed
          0,
          () =>
            new Promise<string>((resolve) => {
              let buf = "";
              let truncated = false;
              let lastEmit = 0;
              // What a stopped command still prints must not replace its result
              let hasEnded = false;
              const appendLine = (line: string) => {
                if (buf.length < MAX_SHELL_BUF) {
                  buf += `${line}\n`;
                } else if (!truncated) {
                  truncated = true;
                  buf += "\n[output truncated at 512KB]\n";
                }
              };
              const emit = () => {
                if (!onProgress || hasEnded || options?.signal?.aborted) return;
                const now = Date.now();
                if (now - lastEmit >= 120) {
                  lastEmit = now;
                  onProgress(buf.slice(-1600));
                }
              };
              // The app's own folder is hidden from the command, and a shell complains when it starts there
              const homeCwd = safeHomedir() || undefined;
              const child = spawn(spec.bin, spec.args, { lines: true, ...(homeCwd ? { cwd: homeCwd } : {}) });
              activeProc = child;
              const timer = setTimeout(() => {
                hasEnded = true;
                child.kill();
                resolve(
                  `${buf.trim()}\n[Stopped after ${timeoutSec}s because the command had not finished. Above is what it printed until then. If it needs longer, set timeoutSec (max ${MAX_SHELL_TIMEOUT_SEC}).]`.trim(),
                );
              }, timeoutSec * 1000);
              clearShellTimer = () => {
                hasEnded = true;
                clearTimeout(timer);
              };
              child.on("stdout", (line) => {
                appendLine(line);
                emit();
              });
              child.on("stderr", (line) => {
                appendLine(line);
                emit();
              });
              child.on("exit", (res) => {
                clearTimeout(timer);
                const body = `${buf.trim()}\n[exit ${res.code ?? -1}]`.trim();
                if (spec.sandboxed && (res.code ?? 0) !== 0 && isSandboxPermissionDenied(body)) {
                  resolve(
                    `${body}\n[Sandbox (${spec.backend}:${sandboxMode}) blocked something this command needs. If the task requires it, call run_shell again with outsideSandbox: true; the user is asked first.]`,
                  );
                } else {
                  resolve(body);
                }
              });
            }),
          () => {
            clearShellTimer?.();
            try {
              activeProc?.kill();
            } catch {
              // ignore kill failure
            }
          }, options?.signal);
        return output;
      }

      default:
        return `Error: unknown tool "${name}"`;
    }
  } catch (err) {
    return `Error running ${name}: ${err instanceof Error ? err.message : String(err)}`;
  }
}
