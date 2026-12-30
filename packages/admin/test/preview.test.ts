import { type Field, parseSchema } from "@okcms/core";
import { describe, expect, test } from "vitest";
import { bodyHtml, dropLocale, hasMarksOf, previewChanges, readMessage, renameInPage, shownIn } from "../src/preview.ts";

describe("bodyHtml", () => {
  test("Markdown becomes HTML, code never does", () => {
    expect(bodyHtml("# Hi *you*", true)).toBe("<h1>Hi <em>you</em></h1>");
    expect(bodyHtml("| a |\n|---|\n| b |", false)).toContain("<td>b</td>");
    expect(bodyHtml("import X from './x'\n\n{process.env.SECRET}", true)).not.toMatch(/import|SECRET/);
    expect(bodyHtml("a {/* note */} b", true)).not.toMatch(/note|…/);
    expect(() => bodyHtml("<Cal", true)).toThrow();
  });

  test("raw HTML and unsafe addresses are left out", () => {
    expect(bodyHtml("<img src=x onerror=alert(1)>\n\ntext", false).trim()).toBe("<p>text</p>");
    expect(bodyHtml("a <b onclick=x>b</b>", false)).toBe("<p>a b</p>");
    expect(bodyHtml("[x](javascript:alert(1)) [y]\n\n[y]: javascript:alert(2)", false)).not.toContain("javascript:");
    expect(bodyHtml("![x](javascript:alert(1)) ![y](data:text/html,x)", false)).not.toMatch(/javascript:|data:text/);
    expect(bodyHtml("[a](/b) ![c](/uploads/c.png)", false)).toBe('<p><a href="/b">a</a> <img src="/uploads/c.png" alt="c"></p>');
    // Elements written in MDX keep their text, not their attributes.
    expect(bodyHtml('<a href="javascript:alert(1)" onClick="x">hi</a>', true)).not.toMatch(/javascript|onClick/i);
  });

  test("components are labeled boxes with their text", () => {
    const html = bodyHtml('<Callout type="info">\n\nMind the **gap**\n\n</Callout>\n\nA <Badge /> here', true);
    expect(html).toContain('data-okcms-component="Callout"');
    expect(html).toContain("<strong>gap</strong>");
    expect(html).toMatch(/<p>A <span data-okcms-component="Badge"[^>]*>Badge<\/span> here<\/p>/);
  });

  test("images the site's build resolves show their alt text", () => {
    const html = bodyHtml("![A cat](./cat.png)", false);
    expect(html).not.toContain("<img");
    expect(html).toContain("A cat");
  });
});

describe("previewChanges", () => {
  const fields: Record<string, Field> = {
    title: { type: "string" },
    date: { type: "date" },
    cover: { type: "image", library: "repo" },
    seo: { type: "object", fields: { text: { type: "text" } } },
    links: { type: "list", of: { type: "object", fields: { label: { type: "string" } } } },
    body: { type: "richtext" },
  };
  const base = { title: "Old", date: "2024-01-01", cover: "/a.png", seo: { text: "s" }, links: [{ label: "a" }, { label: "b" }], body: "Old" };
  const changes = (edit: object, sent: string[] = []) => previewChanges(fields, true, base, { ...base, ...edit }, new Set(sent));

  test("only values the page can show, and only what changed", () => {
    expect(changes({})).toEqual([]);
    expect(changes({ date: "2025-01-01" })).toEqual([]);
    expect(changes({ title: "New" })).toEqual([["title", { text: "New" }]]);
    expect(changes({ cover: "/b.png" })).toEqual([["cover", { image: "/b.png", library: "repo" }]]);
    expect(changes({ body: "*New*" })).toEqual([["body", { html: "<p><em>New</em></p>" }]]);
    expect(changes({ seo: { text: "t" } })).toEqual([["seo.text", { text: "t" }]]);
  });

  test("numbers and cleared fields are never 'undefined'", () => {
    expect(changes({ title: 2024 })).toEqual([["title", { text: "2024" }]]);
    for (const empty of [undefined, null, ""]) expect(changes({ title: empty, cover: empty, body: empty, seo: empty })).toEqual([
      ["title", { text: "" }],
      ["cover", { image: "", library: "repo" }],
      ["seo.text", { text: "" }],
      ["body", { html: "" }],
    ]);
  });

  test("a value typed back to the original is sent again", () => {
    expect(changes({}, ["title", "links.0.label"])).toEqual([["title", { text: "Old" }], ["links.0.label", { text: "a" }]]);
  });

  test("list items by position, unless items were added or removed", () => {
    expect(changes({ links: [{ label: "a" }, { label: "B" }] })).toEqual([["links.1.label", { text: "B" }]]);
    expect(changes({ links: [{ label: "B" }] })).toEqual([]);
  });

  test("a body that does not parse yet is skipped, the rest is sent", () => {
    expect(changes({ title: "New", body: "<Cal" }, ["body"])).toEqual([["title", { text: "New" }]]);
  });
});

test("messages count only from our frame, and only in the expected shape", () => {
  const frame = {};
  const read = (data: unknown, over: object = {}) => readMessage({ origin: "https://example.com", source: frame, data, ...over }, frame, "https://example.com");
  expect(read({ okcms: "ready", marks: ["title"] })).toEqual({ ready: ["title"] });
  expect(read({ okcms: "focus", mark: "posts:links.0.label" })).toEqual({ focus: "posts:links.0.label" });
  expect(read({ okcms: "ready", marks: [] }, { source: {} })).toBeUndefined();
  expect(read({ okcms: "ready", marks: [] }, { source: null })).toBeUndefined();
  expect(read({ okcms: "ready", marks: [] }, { origin: "https://www.example.com" })).toEqual({ wrongOrigin: "https://www.example.com" });
  for (const junk of [null, "ready", { okcms: "ready" }, { okcms: "ready", marks: [1] }, { okcms: "focus", mark: 1 }, { type: "other" }]) expect(read(junk), JSON.stringify(junk)).toBeUndefined();
  expect(read({ type: "other" }, { origin: "https://www.example.com" })).toBeUndefined();
});

test("page addresses follow renamed fields and removed languages", () => {
  expect(renameInPage("/{slug}/{slug_old}", "slug", "path")).toBe("/{path}/{slug_old}");
  expect(renameInPage({ en: "/{slug}", de: "/de/{slug}" }, "slug", "path")).toEqual({ en: "/{path}", de: "/de/{path}" });
  expect(renameInPage(undefined, "slug", "path")).toBeUndefined();
  // {entry} and {locale} never mean a field, even when one has that key.
  expect(renameInPage("/{locale}/{entry}", "entry", "path")).toBe("/{locale}/{entry}");

  expect(dropLocale({ en: "/a", de: "/b" }, "de")).toEqual({ en: "/a" });
  expect(dropLocale({ de: "/b" }, "de")).toBeUndefined();
  expect(dropLocale("/a", "de")).toBe("/a");
  expect(dropLocale(undefined, "de")).toBeUndefined();
});

test("opening a translation changes nothing, even when its file has its own shared values", () => {
  const posts = parseSchema({
    version: 1,
    locales: { default: "en", available: ["en", "de"] },
    media: { repo: { adapter: "git", dir: "public" } },
    collections: { posts: { kind: "folder", path: "posts", format: "md", i18n: "folder", fields: { title: { type: "string", localized: true }, cover: { type: "image", library: "repo" } } } },
  }).collections.posts!;
  const files = { en: { title: "Hi" }, de: { title: "Hallo", cover: "/de.png" } };
  const changes = (now: Record<string, object>) => previewChanges(posts.fields, false, shownIn(posts, files, "de", "en"), shownIn(posts, now as typeof files, "de", "en"), new Set());
  expect(changes(files)).toEqual([]);
  // An edit of the shared value still shows in the translation.
  expect(changes({ ...files, en: { title: "Hi", cover: "/new.png" } })).toEqual([["cover", { image: "/new.png", library: "repo" }]]);
  expect(shownIn(posts, files, "en", "en")).toEqual(files.en);
});

test("only marks of the entry's own fields make a page editable", () => {
  const fields: Record<string, Field> = { title: { type: "string" }, links: { type: "list", of: { type: "string" } } };
  const has = (...marks: string[]) => hasMarksOf(marks, "posts", fields);
  expect(has("title")).toBe(true);
  expect(has("posts:links.0")).toBe(true);
  // A "not found" page still has the site's header.
  expect(has("settings:siteName", "settings:title", "tagline")).toBe(false);
  expect(has()).toBe(false);
});
