import { createHash } from "node:crypto";
import { watch } from "node:fs";
import { lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { dirname, relative, resolve, sep } from "node:path";
import { type Backend, ConflictError } from "./backend.ts";

const IGNORED = /(^|\/)(\.git|node_modules|dist|\.astro|\.next)(\/|$)/;

/** Working-tree backend for `okcms dev`: plain files on disk, no commits (the developer commits). */
export class LocalBackend implements Backend {
  readonly root: string;

  constructor(root: string) {
    this.root = resolve(root);
  }

  private realRoot?: Promise<string>;

  /**
   * Resolves a repo-relative path, refusing anything outside the root, also via symlinks:
   * the deepest existing ancestor (or the file itself) must really live inside the root.
   */
  private async abs(path: string) {
    const abs = resolve(this.root, path);
    const inside = (p: string, root: string) => p === root || p.startsWith(root + sep);
    if (!inside(abs, this.root)) throw new Error(`Path outside repo: ${path}`);
    const root = await (this.realRoot ??= realpath(this.root));
    for (let p = abs; ; p = dirname(p)) {
      let real: string;
      try {
        real = await realpath(p);
      } catch (e: any) {
        // A dangling symlink also reports ENOENT: writing to it would create its (outside) target.
        if (e.code === "ENOENT" && p !== this.root && !(await lstat(p).catch(() => null))?.isSymbolicLink()) continue;
        if (e.code === "ENOENT" && p !== this.root) throw new Error(`Path outside repo (symlink): ${path}`);
        throw e;
      }
      if (!inside(real, root)) throw new Error(`Path outside repo (symlink): ${path}`);
      return abs;
    }
  }

  private static sha(content: string | Uint8Array) {
    return createHash("sha1").update(content).digest("hex");
  }

  async readFile(path: string) {
    try {
      const content = await readFile(await this.abs(path), "utf8");
      return { content, sha: LocalBackend.sha(content) };
    } catch (e: any) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  }

  async readBytes(path: string) {
    try {
      return new Uint8Array(await readFile(await this.abs(path)));
    } catch (e: any) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  }

  async listFiles(dir: string) {
    try {
      const entries = await readdir(await this.abs(dir), { recursive: true, withFileTypes: true });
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
      const abs = await this.abs(path);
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
