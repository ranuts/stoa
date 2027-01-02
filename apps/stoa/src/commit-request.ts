export interface CommitRequest {
  message: string;
  /** The branch the user was shown. */
  branch: string;
  opensPr: boolean;
  /** Atomic repository index fingerprint captured at review time (`CommitOffer.indexToken`). */
  indexToken?: string;
}

const MAX_SUGGESTED_CHARS = 72;

/** A first commit message: what the user asked for, in one line. */
export function suggestedMessage(request: string | undefined): string {
  const line = (request ?? "").trim().split("\n")[0].trim();
  return line.length > MAX_SUGGESTED_CHARS ? `${line.slice(0, MAX_SUGGESTED_CHARS - 1)}…` : line;
}
