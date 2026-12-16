import { createHash } from "node:crypto";
import { watch } from "node:fs";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { type Backend, ConflictError } from "./backend.ts";

const IGNORED = /(^|\/)(\.git|node_modules|dist|\.astro|\.next)(\/|$)/;

/** Working-tree backend for `okcms dev`: plain files on disk, no commits (the developer commits). */
export class LocalBackend implements Backend {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  /** Resolves a repo-relative path, refusing anything outside the root. */
  private abs(path: string) {
    const abs = resolve(this.root, path);
    if (abs !== this.root && !abs.startsWith(this.root + sep)) throw new Error(`Path outside repo: ${path}`);
    return abs;
  }

  private static sha(content: string) {
    return createHash("sha1").update(content).digest("hex");
  }

  async readFile(path: string) {
    try {
      const content = await readFile(this.abs(path), "utf8");
      return { content, sha: LocalBackend.sha(content) };
    } catch (e: any) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  }

  async listFiles(dir: string) {
    try {
      const entries = await readdir(this.abs(dir), { recursive: true, withFileTypes: true });
      return entries
        .filter((e) => e.isFile())
        .map((e) => relative(this.root, resolve(e.parentPath, e.name)).split(sep).join("/"))
        .filter((p) => !IGNORED.test(p));
    } catch (e: any) {
      if (e.code === "ENOENT") return [];
      throw e;
    }
  }

  // ponytail: check-then-write is not atomic across processes; fine for one dev on one machine.
  async commit({ changes, baseShas }: Parameters<Backend["commit"]>[0]) {
    const conflicts: string[] = [];
    for (const { path } of changes) {
      const current = (await this.readFile(path))?.sha ?? null;
      if (path in baseShas && baseShas[path] !== current) conflicts.push(path);
    }
    if (conflicts.length) throw new ConflictError(conflicts);

    for (const { path, content } of changes) {
      const abs = this.abs(path);
      if (content === null) await rm(abs, { force: true });
      else {
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, content);
      }
    }
  }

  watch(onChange: (path: string) => void) {
    const watcher = watch(this.root, { recursive: true }, (_event, file) => {
      if (!file) return;
      const path = file.toString().split(sep).join("/");
      if (!IGNORED.test(path)) onChange(path);
    });
    return () => watcher.close();
  }
}
