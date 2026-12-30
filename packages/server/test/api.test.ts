import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { ContentService, createApp } from "../src/index.ts";
import { LocalBackend } from "../src/local.ts";

const schema = {
  version: 1,
  locales: { default: "en", available: ["en", "de"] },
  collections: {
    posts: {
      kind: "folder",
      path: "content/posts",
      format: "mdx",
      i18n: "folder",
      fields: {
        title: { type: "string", localized: true, required: true },
        date: { type: "date", required: true },
        body: { type: "richtext", localized: true },
      },
    },
    settings: {
      kind: "singleton",
      path: "data/settings.json",
      format: "json",
      i18n: "inline",
      fields: { siteName: { type: "string", localized: true }, email: { type: "string" } },
    },
  },
};

const HELLO_EN = `---
title: Hello   # shown in lists
date: 2024-01-01
layout: post
---

import Box from './Box.astro';

First *paragraph*.

* keep
* my bullets
`;
const HELLO_DE = `---
title: Hallo
date: 2024-01-01
---

Erster Absatz.
`;

let root: string;
let app: ReturnType<typeof createApp>;
const file = (p: string) => readFileSync(join(root, p), "utf8");
const put = (p: string, s: string) => {
  mkdirSync(dirname(join(root, p)), { recursive: true });
  writeFileSync(join(root, p), s);
};
const req = (method: string, path: string, body?: unknown) =>
  app.request(`/api/sites/local${path}`, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "okcms-"));
  put(".okcms/schema.json", JSON.stringify(schema));
  put("content/posts/en/hello.mdx", HELLO_EN);
  put("content/posts/de/hello.mdx", HELLO_DE);
  put("data/settings.json", '{\n  "siteName": { "en": "OK", "de": "OK DE" },\n  "email": "a@b.c"\n}\n');
  const backend = new LocalBackend(root);
  app = createApp({ site: (id) => (id === "local" ? { backend, content: new ContentService(backend) } : undefined) });
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("read", () => {
  test("list entries with title and locales", async () => {
    const res = await req("GET", "/c/posts");
    expect(await res.json()).toEqual([{ entry: "hello", title: "Hello", locales: ["en", "de"] }]);
  });

  test("get entry: body under its field, metadata hidden, translation status", async () => {
    const view = await (await req("GET", "/c/posts/hello")).json();
    expect(view.locales.en).toMatchObject({ title: "Hello", layout: "post", body: expect.stringContaining("First *paragraph*.") });
    expect(view.status.de).toEqual({ title: "unknown", body: "unknown" });
    expect(Object.keys(view.shas)).toEqual(["content/posts/en/hello.mdx", "content/posts/de/hello.mdx"]);
  });

  test("errors: unknown site/collection/entry, bad entry name", async () => {
    expect((await app.request("/api/sites/nope/schema")).status).toBe(404);
    expect((await req("GET", "/c/nope")).status).toBe(404);
    expect((await req("GET", "/c/posts/missing")).status).toBe(404);
    expect((await req("GET", "/c/posts/..%2F..%2Fetc")).status).toBe(400);
  });
});

describe("schema builder endpoints", () => {
  test("raw schema has no filled-in defaults; save keeps key order + indent", async () => {
    put(".okcms/schema.json", JSON.stringify(schema, null, 4) + "\n");
    const { schema: raw, sha } = await (await req("GET", "/schema/raw")).json();
    expect(raw.plugins).toBeUndefined();

    raw.collections.posts.label = "Posts";
    const res = await req("PUT", "/schema", { schema: raw, baseSha: sha });
    expect(await res.json()).toEqual({ changed: [".okcms/schema.json"] });
    const text = file(".okcms/schema.json");
    expect(text).toContain('\n    "version": 1,');
    expect(Object.keys(JSON.parse(text).collections.posts)).toEqual(["kind", "path", "format", "i18n", "fields", "label"]);
  });

  test("invalid schema is rejected with paths, file untouched", async () => {
    const before = file(".okcms/schema.json");
    const { schema: raw, sha } = await (await req("GET", "/schema/raw")).json();
    raw.locales.default = "fr";
    const res = await req("PUT", "/schema", { schema: raw, baseSha: sha });
    expect(res.status).toBe(422);
    expect((await res.json()).issues[0].path).toEqual(["locales", "default"]);
    expect(file(".okcms/schema.json")).toBe(before);
  });

  test("create schema when none exists; conflict when it appeared meanwhile", async () => {
    rmSync(join(root, ".okcms"), { recursive: true });
    expect(await (await req("GET", "/schema/raw")).json()).toEqual({ schema: null, sha: null });
    expect((await req("GET", "/schema")).status).toBe(404);

    const res = await req("PUT", "/schema", { schema: { version: 1, collections: {} }, baseSha: null });
    expect(res.status).toBe(200);
    expect(JSON.parse(file(".okcms/schema.json"))).toEqual({ version: 1, collections: {} });
    expect((await req("PUT", "/schema", { schema: { version: 1, collections: {} }, baseSha: null })).status).toBe(200); // unchanged → no write
    expect((await req("PUT", "/schema", { schema: { version: 1, collections: { a: {} } }, baseSha: null })).status).toBe(422);
  });
});

describe("save", () => {
  test("editing the title changes exactly one line on disk", async () => {
    const view = await (await req("GET", "/c/posts/hello")).json();
    const res = await req("PUT", "/c/posts/hello", { locales: { en: { ...view.locales.en, title: "Hello!" } }, baseShas: view.shas });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ changed: ["content/posts/en/hello.mdx"] });
    expect(file("content/posts/en/hello.mdx")).toBe(HELLO_EN.replace("title: Hello   #", "title: Hello!   #"));
    expect(file("content/posts/de/hello.mdx")).toBe(HELLO_DE); // nothing shared changed
  });

  test("body re-serialized in another style keeps unchanged blocks byte-identical", async () => {
    const view = await (await req("GET", "/c/posts/hello")).json();
    const body = "import Box from './Box.astro';\n\nFirst _paragraph_.\n\n- keep\n- my bullets\n\nNew paragraph.\n";
    await req("PUT", "/c/posts/hello", { locales: { en: { ...view.locales.en, body } }, baseShas: view.shas });
    expect(file("content/posts/en/hello.mdx")).toBe(HELLO_EN + "\nNew paragraph.\n");
  });

  test("shared field change syncs into translations in one save", async () => {
    const view = await (await req("GET", "/c/posts/hello")).json();
    const res = await req("PUT", "/c/posts/hello", { locales: { en: { ...view.locales.en, date: "2025-02-02" } }, baseShas: view.shas });
    expect((await res.json()).changed).toEqual(["content/posts/en/hello.mdx", "content/posts/de/hello.mdx"]);
    expect(file("content/posts/de/hello.mdx")).toBe(HELLO_DE.replace("2024-01-01", "2025-02-02"));
  });

  test("saving a translation records source hashes → outdated after source edit", async () => {
    let view = await (await req("GET", "/c/posts/hello")).json();
    await req("PUT", "/c/posts/hello", { locales: { de: { ...view.locales.de, title: "Hallo!" } }, baseShas: view.shas });
    expect(file("content/posts/de/hello.mdx")).toMatch(/_okcms:\n {2}from:\n {4}title: [0-9a-f]{8}\n {4}body: [0-9a-f]{8}\n/);

    view = await (await req("GET", "/c/posts/hello")).json();
    expect(view.status.de).toEqual({ title: "current", body: "current" });
    expect(view.locales.de._okcms).toBeUndefined();

    await req("PUT", "/c/posts/hello", { locales: { en: { ...view.locales.en, title: "Hello again" } }, baseShas: view.shas });
    view = await (await req("GET", "/c/posts/hello")).json();
    expect(view.status.de).toEqual({ title: "outdated", body: "current" });
  });

  test("create new entry and its translation", async () => {
    let res = await req("PUT", "/c/posts/new-post", { locales: { de: { title: "Neu", date: "2024-05-05" } } });
    expect(res.status).toBe(422); // default locale first

    res = await req("PUT", "/c/posts/new-post", { locales: { en: { date: "2024-05-05", body: "Hi.\n", title: "New" }, de: { body: "Hallo.\n", title: "Neu" } } });
    expect(res.status).toBe(200);
    expect(file("content/posts/en/new-post.mdx")).toBe("---\ntitle: New\ndate: 2024-05-05\n---\nHi.\n");
    expect(file("content/posts/de/new-post.mdx")).toMatch(/^---\ntitle: Neu\ndate: 2024-05-05\n_okcms:/);
  });

  test("validation errors are reported per locale and field; nothing is written", async () => {
    const res = await req("PUT", "/c/posts/hello", { locales: { en: { title: "", date: "yesterday" } } });
    expect(res.status).toBe(422);
    const { issues } = await res.json();
    expect(issues.map((i: any) => `${i.locale}:${i.path}`)).toEqual(["en:title", "en:date"]);
    expect(file("content/posts/en/hello.mdx")).toBe(HELLO_EN);
  });

  test("invalid MDX body is rejected", async () => {
    const view = await (await req("GET", "/c/posts/hello")).json();
    const res = await req("PUT", "/c/posts/hello", { locales: { en: { ...view.locales.en, body: "<Broken\n" } }, baseShas: view.shas });
    expect(res.status).toBe(422);
  });

  test("conflict when the file changed on disk after loading", async () => {
    const view = await (await req("GET", "/c/posts/hello")).json();
    put("content/posts/en/hello.mdx", HELLO_EN.replace("First", "Edited in IDE:"));
    const res = await req("PUT", "/c/posts/hello", { locales: { en: { ...view.locales.en, title: "X" } }, baseShas: view.shas });
    expect(res.status).toBe(409);
    expect(file("content/posts/en/hello.mdx")).toContain("Edited in IDE:");
  });

  test("inline singleton: per-locale view and minimal JSON write", async () => {
    const view = await (await req("GET", "/c/settings/_")).json();
    expect(view.locales).toEqual({ en: { siteName: "OK", email: "a@b.c" }, de: { siteName: "OK DE", email: "a@b.c" } });
    await req("PUT", "/c/settings/_", { locales: { de: { siteName: "Gut" } }, baseShas: view.shas });
    const saved = JSON.parse(file("data/settings.json"));
    expect(saved.siteName).toEqual({ en: "OK", de: "Gut" });
    expect(saved.email).toBe("a@b.c");
    expect(Object.keys(saved._okcms.from.de)).toEqual(["siteName"]);
  });

  test("request body size is limited", async () => {
    const res = await req("PUT", "/c/posts/hello", { locales: { en: { title: "x".repeat(41 * 1024 * 1024), date: "2024-01-01" } } });
    expect(res.status).toBe(413);
  });
});

describe("delete", () => {
  const exists = (p: string) => existsSync(join(root, p));

  test("an entry goes with all its translations; other entries stay", async () => {
    put("content/posts/en/other.mdx", HELLO_EN);
    const view = await (await req("GET", "/c/posts/hello")).json();
    const res = await req("DELETE", "/c/posts/hello", { baseShas: view.shas });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ changed: ["content/posts/en/hello.mdx", "content/posts/de/hello.mdx"] });
    expect(exists("content/posts/en/hello.mdx")).toBe(false);
    expect(exists("content/posts/de/hello.mdx")).toBe(false);
    expect(file("content/posts/en/other.mdx")).toBe(HELLO_EN);
    expect((await req("GET", "/c/posts/hello")).status).toBe(404);
  });

  test("one translation: the source file stays untouched", async () => {
    const view = await (await req("GET", "/c/posts/hello")).json();
    const res = await req("DELETE", "/c/posts/hello?locale=de", { baseShas: view.shas });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ changed: ["content/posts/de/hello.mdx"] });
    expect(exists("content/posts/de/hello.mdx")).toBe(false);
    expect(file("content/posts/en/hello.mdx")).toBe(HELLO_EN);
  });

  test("inline translation: only that locale's values and hashes leave the file", async () => {
    put("data/settings.json", JSON.stringify({ siteName: { en: "OK", de: "OK DE" }, email: "a@b.c", extra: 1, _okcms: { from: { de: { siteName: "12345678" } } } }, null, 2) + "\n");
    const view = await (await req("GET", "/c/settings/_")).json();
    const res = await req("DELETE", "/c/settings/_?locale=de", { baseShas: view.shas });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ changed: ["data/settings.json"] });
    expect(JSON.parse(file("data/settings.json"))).toEqual({ siteName: { en: "OK" }, email: "a@b.c", extra: 1 });
  });

  test("conflict when any file changed after loading: nothing is deleted", async () => {
    const view = await (await req("GET", "/c/posts/hello")).json();
    put("content/posts/de/hello.mdx", HELLO_DE.replace("Erster", "Neuer"));
    const res = await req("DELETE", "/c/posts/hello", { baseShas: view.shas });
    expect(res.status).toBe(409);
    expect(file("content/posts/en/hello.mdx")).toBe(HELLO_EN);
    expect(file("content/posts/de/hello.mdx")).toContain("Neuer");
  });

  test("conflict when a translation was added after loading", async () => {
    rmSync(join(root, "content/posts/de/hello.mdx"));
    const view = await (await req("GET", "/c/posts/hello")).json();
    put("content/posts/de/hello.mdx", HELLO_DE);
    expect((await req("DELETE", "/c/posts/hello", { baseShas: view.shas })).status).toBe(409);
    expect(exists("content/posts/en/hello.mdx")).toBe(true);
  });

  test("refused: singletons, the default locale on its own, things that don't exist, bad names", async () => {
    const status = async (path: string) => (await req("DELETE", path, { baseShas: {} })).status;
    expect(await status("/c/settings/_")).toBe(422);
    expect(await status("/c/posts/hello?locale=en")).toBe(422);
    expect(await status("/c/posts/missing")).toBe(404);
    expect(await status("/c/posts/hello?locale=fr")).toBe(404);
    expect(await status("/c/posts/..%2F..%2Fetc")).toBe(400);
    expect(file("content/posts/en/hello.mdx")).toBe(HELLO_EN);
    expect(exists("data/settings.json")).toBe(true);
  });
});

describe("MDX code from editors", () => {
  const as = (role: "editor" | "admin") => {
    const backend = new LocalBackend(root);
    const a = createApp({ site: () => ({ backend, content: new ContentService(backend), role }) });
    return async (locale: string, body: string) => {
      const view = await (await a.request("/api/sites/s/c/posts/hello")).json();
      const res = await a.request("/api/sites/s/c/posts/hello", { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify({ locales: { [locale]: { ...view.locales[locale], body } }, baseShas: view.shas }) });
      return res.status;
    };
  };
  const EN = "import Box from './Box.astro';\n\nFirst *paragraph*.\n";

  test("editors cannot add imports, exports or expressions", async () => {
    const save = as("editor");
    expect(await save("en", EN + "\n{process.env.SECRET}\n")).toBe(422);
    expect(await save("en", EN + "\nexport const x = 1;\n")).toBe(422);
    expect(await save("en", EN + "\nText {1 + 1}.\n")).toBe(422);
    expect(await save("en", EN + '\n<Box title={globalThis.x} />\n')).toBe(422);
    expect(await save("en", EN + "\n<Box {...props} />\n")).toBe(422);
    expect(file("content/posts/en/hello.mdx")).toBe(HELLO_EN);
  });

  test("editors may keep existing code, add components and translate a page with code", async () => {
    const save = as("editor");
    expect(await save("en", EN + '\nMore text.\n\n<Box title="ok" />\n')).toBe(200);
    expect(await save("de", "import Box from './Box.astro';\n\nErster Absatz.\n")).toBe(200);
  });

  test("editors may repair a body that does not parse, without adding code", async () => {
    const save = as("editor");
    const broken = "---\ntitle: Hello\ndate: 2024-01-01\n---\n<Box>\nnever closed {secret\n";
    put("content/posts/en/hello.mdx", broken);
    expect(await save("en", "<Box>\n\nclosed {secret}\n\n</Box>\n")).toBe(422);
    expect(file("content/posts/en/hello.mdx")).toBe(broken);
    expect(await save("en", "<Box>\n\nclosed\n\n</Box>\n")).toBe(200);
  });

  test("a schema.json that is not JSON is reported, not a server error", async () => {
    put(".okcms/schema.json", "{ oops");
    expect((await app.request("/api/sites/local/schema")).status).toBe(422);
  });

  test("admins may add code", async () => {
    expect(await as("admin")("en", EN + "\n{1 + 1}\n")).toBe(200);
  });
});

test("okcms dev --site-url previews another address, without touching the schema file", async () => {
  const backend = new LocalBackend(root);
  const dev = createApp({ site: () => ({ backend, content: new ContentService(backend), siteUrl: "http://localhost:3000" }) });
  const get = async (path: string) => (await dev.request(`/api/sites/local${path}`)).json();
  const before = file(".okcms/schema.json");
  expect((await get("/schema")).siteUrl).toBe("http://localhost:3000");
  expect(JSON.stringify(await get("/schema/raw"))).not.toContain("localhost:3000");
  expect(file(".okcms/schema.json")).toBe(before);
});
