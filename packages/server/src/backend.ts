/** Where content lives: the working tree (local dev) or a GitHub repo (online). */
export interface Backend {
  /** null when the file does not exist. `sha` identifies the version (for conflict checks). */
  readFile(path: string): Promise<{ content: string; sha: string } | null>;
  /** Repo-relative paths of all files below `dir` (recursive). Empty if `dir` is missing. */
  listFiles(dir: string): Promise<string[]>;
  /**
   * Writes all changes atomically, or none.
   * `baseShas`: the version of each touched path the editor saw (null = must not exist yet).
   * Throws ConflictError if any of them changed in the meantime.
   */
  commit(input: {
    changes: { path: string; content: string | null }[];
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
