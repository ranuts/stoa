import { resolveToolPath } from "../../harness";

/** The path as seen from the workspace folder; a file outside it keeps its whole path. */
export function pathInWorkspace(path: string, rootDir: string): string {
  const root = rootDir && resolveToolPath(rootDir);
  const full = resolveToolPath(path, rootDir || undefined);
  return root && full.startsWith(`${root}/`) ? full.slice(root.length + 1) : full;
}
