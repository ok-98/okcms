import { join } from "node:path";
import { type Collection, inferSchema, validateEntry } from "@okcms/core";
import { expect, test } from "vitest";
import { type Backend, ContentService, SCHEMA_PATH } from "../src/index.ts";
import { LocalBackend } from "../src/local.ts";

// An inferred schema must work on the content it came from: every entry loads, every locale validates,
// and saving the default locale (which copies shared fields into translations) changes no byte.
// (Saving a translation would add its _okcms source hashes: that is confirming it, not a schema issue.)
// Runs read-only against real sites in this repo.
const sites = [
  ["examples/blog", ["src/content", "src/data"]],
  ["packages/docs", ["src/content"]],
] as const;

test.each(sites)("schema inferred for %s re-saves every entry unchanged", async (site, dirs) => {
  const local = new LocalBackend(join(import.meta.dirname, "../../..", site));
  const files = [];
  for (const dir of dirs) for (const path of await local.listFiles(dir)) if (/\.(md|mdx|json)$/.test(path)) files.push({ path, content: (await local.readFile(path))!.content });
  const { schema } = inferSchema(files);

  const commits: unknown[] = [];
  const backend: Backend = {
    readFile: async (p) => (p === SCHEMA_PATH ? { content: JSON.stringify(schema), sha: "inferred" } : local.readFile(p)),
    readBytes: (p) => local.readBytes(p),
    listFiles: (d) => local.listFiles(d),
    commit: async (c) => void commits.push(c),
  };
  const content = new ContentService(backend);

  let entries = 0;
  for (const collection of Object.keys(schema.collections as object)) {
    for (const { entry } of await content.list(collection)) {
      const view = await content.get(collection, entry);
      for (const [locale, data] of Object.entries(view.locales)) expect(validateEntry((schema.collections as Record<string, Collection>)[collection]!, data).error, `${collection}/${entry} [${locale}]`).toBeUndefined();
      const def = (schema.locales as { default: string }).default;
      expect(await content.save(collection, entry, { [def]: view.locales[def]! }), `${collection}/${entry}`).toEqual({ changed: [] });
      entries++;
    }
  }
  expect(commits).toEqual([]);
  // Every content file belongs to an entry (inline JSON keeps its locales in one file).
  expect(entries).toBeGreaterThan(0);
  expect(entries).toBeLessThanOrEqual(files.length);
});
