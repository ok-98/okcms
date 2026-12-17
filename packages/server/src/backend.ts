/** Where content lives: the working tree (local dev) or a GitHub repo (online). */
export interface Backend {
  /** null when the file does not exist. `sha` identifies the version (for conflict checks). */
  readFile(path: string): Promise<{ content: string; sha: string } | null>;
  /** Raw bytes (media). null when the file does not exist. */
  readBytes(path: string): Promise<Uint8Array | null>;
  /** Repo-relative paths of all files below `dir` (recursive). Empty if `dir` is missing. */
  listFiles(dir: string): Promise<string[]>;
  /**
   * Writes all changes atomically, or none.
   * `baseShas`: the version of each touched path the editor saw (null = must not exist yet).
   * Throws ConflictError if any of them changed in the meantime.
   */
  commit(input: {
    /** Text, bytes (media) or null to delete. */
    changes: { path: string; content: string | Uint8Array | null }[];
    message: string;
    author?: { name: string; email: string };
    baseShas: Record<string, string | null>;
  }): Promise<void>;
  /** Optional: notifies about files changed outside okcms (local dev). Returns an unsubscribe function. */
  watch?(onChange: (path: string) => void): () => void;
}

export class ConflictError extends Error {
  paths: string[];
  constructor(paths: string[]) {
    super(`Changed in the meantime: ${paths.join(", ")}`);
    this.paths = paths;
  }
}

/** Base64 without Buffer (Workers run without Node APIs). */
export function toBase64(bytes: Uint8Array) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
export const fromBase64 = (b64: string) => Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
