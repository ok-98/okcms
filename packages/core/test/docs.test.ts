// The docs site (packages/docs) is edited with okcms itself: keep it a valid okcms site.
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { expect, test } from "vitest";
import { mergeBody, parseEntryPath, parseFile, parseSchema, serializeFile, validateEntry } from "../src/index.ts";

const root = join(import.meta.dirname, "../../docs");
const schema = parseSchema(JSON.parse(readFileSync(join(root, ".okcms/schema.json"), "utf8")));
const pages = readdirSync(join(root, "src/content/docs"), { recursive: true, encoding: "utf8" })
  .filter((f) => f.endsWith(".mdx"))
  .map((f) => relative(root, join(root, "src/content/docs", f)).replaceAll("\\", "/"));

test("the docs have pages", () => expect(pages.length).toBeGreaterThan(5));

test.each(pages)("%s is an okcms entry that saves unchanged", (path) => {
  const owners = Object.values(schema.collections).filter((c) => parseEntryPath(c, path, schema.locales));
  expect(owners, "exactly one collection owns the page").toHaveLength(1);
  const collection = owners[0]!;

  const text = readFileSync(join(root, path), "utf8");
  const file = parseFile("mdx", text);
  expect(serializeFile(file, file.data)).toBe(text);
  expect(mergeBody(file.body, file.body, { mdx: true })).toBe(file.body);

  const bodyKey = Object.keys(collection.fields).find((k) => collection.fields[k]!.type === "richtext")!;
  const result = validateEntry(collection, { ...file.data, [bodyKey]: file.body });
  expect(result.success, JSON.stringify(result.error?.issues)).toBe(true);
});
