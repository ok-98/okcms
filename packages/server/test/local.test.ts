import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { LocalBackend } from "../src/local.ts";

let base: string;
beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "okcms-local-"));
  mkdirSync(join(base, "repo/content"), { recursive: true });
  mkdirSync(join(base, "outside"));
  writeFileSync(join(base, "outside/secret.txt"), "secret");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const commit = (b: LocalBackend, path: string) => b.commit({ changes: [{ path, content: "x" }], message: "", baseShas: {} });

test("refuses ../ paths", async () => {
  const b = new LocalBackend(join(base, "repo"));
  await expect(b.readFile("../outside/secret.txt")).rejects.toThrow(/outside repo/);
  await expect(commit(b, "../outside/new.txt")).rejects.toThrow(/outside repo/);
});

test("refuses reads and writes through a symlinked directory pointing outside", async () => {
  // "junction" works on Windows without admin rights; ignored elsewhere.
  symlinkSync(join(base, "outside"), join(base, "repo/content/linked"), "junction");
  const b = new LocalBackend(join(base, "repo"));
  await expect(b.readFile("content/linked/secret.txt")).rejects.toThrow(/symlink/);
  await expect(commit(b, "content/linked/new.txt")).rejects.toThrow(/symlink/);
  await expect(commit(b, "content/linked/deeper/new.txt")).rejects.toThrow(/symlink/);
});

test("refuses writing through a dangling symlink", async () => {
  symlinkSync(join(base, "outside/missing-dir"), join(base, "repo/content/dangling"), "junction");
  const b = new LocalBackend(join(base, "repo"));
  await expect(commit(b, "content/dangling/new.txt")).rejects.toThrow(/symlink/);
});

test("normal files inside the repo work", async () => {
  const b = new LocalBackend(join(base, "repo"));
  await commit(b, "content/posts/new.md");
  expect((await b.readFile("content/posts/new.md"))?.content).toBe("x");
});
