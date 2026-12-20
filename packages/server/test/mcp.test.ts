import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, test } from "vitest";
import { ContentService, mcpHandler, type Role } from "../src/index.ts";
import { LocalBackend } from "../src/local.ts";

let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "okcms-mcp-"));
  mkdirSync(join(root, ".okcms"));
  writeFileSync(
    join(root, ".okcms/schema.json"),
    JSON.stringify({
      version: 1,
      collections: { posts: { kind: "folder", path: "posts", format: "mdx", fields: { title: { type: "string", required: true }, body: { type: "richtext" } } } },
    }),
  );
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const server = (opts: { role?: Role; allowCode?: boolean } = {}) => {
  const backend = new LocalBackend(root);
  const handle = mcpHandler(() => ({ backend, content: new ContentService(backend), role: opts.role }), opts);
  let id = 0;
  const call = async (name: string, args: object) => {
    const res = (await handle({ jsonrpc: "2.0", id: ++id, method: "tools/call", params: { name, arguments: args } })) as any;
    return { error: res.result.isError === true, text: res.result.content[0].text as string };
  };
  return { handle, call };
};

test("speaks the protocol: initialize, notifications, tools/list, unknown methods", async () => {
  const { handle } = server();
  expect(await handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26" } })).toMatchObject({ id: 1, result: { protocolVersion: "2025-03-26", capabilities: { tools: {} } } });
  expect(await handle({ jsonrpc: "2.0", method: "notifications/initialized" })).toBeUndefined();
  const list = (await handle({ jsonrpc: "2.0", id: 2, method: "tools/list" })) as any;
  expect(list.result.tools.map((t: any) => t.name)).toEqual(["get_schema", "list_entries", "get_entry", "save_entry", "delete_entry", "list_media"]);
  expect(await handle({ jsonrpc: "2.0", id: 3, method: "nope" })).toMatchObject({ id: 3, error: { code: -32601 } });
});

test("saves, reads and deletes entries through ContentService", async () => {
  const { call } = server();
  expect(await call("save_entry", { collection: "posts", entry: "hello", locales: { en: { title: "Hi", body: "Some *text*.\n" } } })).toEqual({ error: false, text: '{"changed":["posts/hello.mdx"]}' });
  expect(readFileSync(join(root, "posts/hello.mdx"), "utf8")).toContain("title: Hi");
  const entry = JSON.parse((await call("get_entry", { collection: "posts", entry: "hello" })).text);
  expect(entry.locales.en).toEqual({ title: "Hi", body: "Some *text*.\n" });
  expect(JSON.parse((await call("list_entries", { collection: "posts" })).text)).toEqual([{ entry: "hello", title: "Hi", locales: ["en"] }]);
  await call("delete_entry", { collection: "posts", entry: "hello" });
  expect((await call("get_entry", { collection: "posts", entry: "hello" })).error).toBe(true);
});

test("sees schema changes made while it runs", async () => {
  const { call } = server();
  expect((await call("list_entries", { collection: "pages" })).error).toBe(true);
  const schema = JSON.parse(readFileSync(join(root, ".okcms/schema.json"), "utf8"));
  schema.collections.pages = { ...schema.collections.posts, path: "pages" };
  writeFileSync(join(root, ".okcms/schema.json"), JSON.stringify(schema));
  expect((await call("list_entries", { collection: "pages" })).text).toBe("[]");
});

test("returns validation errors and conflicts to the agent as tool errors", async () => {
  const { call } = server();
  expect(await call("save_entry", { collection: "posts", entry: "x", locales: { en: { title: "" } } })).toMatchObject({ error: true, text: expect.stringContaining("title") });
  expect((await call("save_entry", { collection: "posts", entry: "x", locales: "nope" })).error).toBe(true);
  await call("save_entry", { collection: "posts", entry: "x", locales: { en: { title: "One" } } });
  expect(await call("save_entry", { collection: "posts", entry: "x", locales: { en: { title: "Two" } }, shas: { "posts/x.mdx": null } })).toMatchObject({ error: true, text: expect.stringContaining("Changed in the meantime") });
});

test("refuses new MDX code unless allowed", async () => {
  const code = { collection: "posts", entry: "x", locales: { en: { title: "T", body: "import X from './x'\n\n<X />\n" } } };
  expect(await server({ allowCode: false }).call("save_entry", code)).toMatchObject({ error: true, text: expect.stringContaining("Only admins") });
  expect((await server({ allowCode: true }).call("save_entry", code)).error).toBe(false);
});

test("respects roles when a site has one", async () => {
  const { call } = server({ role: "reviewer" });
  expect((await call("list_entries", { collection: "posts" })).error).toBe(false);
  expect(await call("save_entry", { collection: "posts", entry: "x", locales: { en: { title: "T" } } })).toEqual({ error: true, text: "your role does not allow this" });
});
