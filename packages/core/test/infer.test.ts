import { expect, test } from "vitest";
import { inferSchema, isLocale, parseSchema } from "../src/index.ts";

const md = (fm: string, body = "Text.\n") => `---\n${fm}\n---\n${body}`;
const infer = (files: Record<string, string>) => {
  const r = inferSchema(Object.entries(files).map(([path, content]) => ({ path, content })));
  parseSchema(r.schema);
  return r as { schema: any; notes: string[] };
};

test("isLocale knows language codes, not just short names", () => {
  for (const l of ["en", "de", "pt-BR", "zh-Hans"]) expect(isLocale(l)).toBe(true);
  for (const l of ["ui", "js", "go", "api", "v2", "EN", "docs"]) expect(isLocale(l)).toBe(false);
});

test("folder layout: shared fields only with proof, everything else localized", () => {
  const { schema } = infer({
    "src/content/posts/en/a.md": md("title: A\ndate: 2024-01-02\nauthor: kim"),
    "src/content/posts/de/a.md": md("title: A (de)\ndate: 2024-01-02\nauthor: kim"),
    "src/content/posts/en/b.md": md("title: B\ndate: 2024-02-03"),
  });
  expect(schema.locales).toEqual({ default: "en", available: ["en", "de"] });
  expect(schema.collections.posts).toEqual({
    kind: "folder",
    path: "src/content/posts",
    format: "md",
    i18n: "folder",
    fields: {
      title: { type: "string", required: true, localized: true },
      date: { type: "date", required: true },
      author: { type: "string" },
      body: { type: "richtext", localized: true },
    },
  });
});

test("without a translated entry, nothing can be proven shared", () => {
  const { schema } = infer({ "content/blog/fr/a.md": md("title: A\nn: 1") });
  expect(schema.locales).toEqual({ default: "fr", available: ["fr"] });
  expect(schema.collections.blog.fields.n).toEqual({ type: "number", localized: true });
});

test("suffix layout needs a translated file next to its source", () => {
  const { schema } = infer({
    "content/pages/about.md": md("title: About"),
    "content/pages/about.de.md": md("title: Über"),
    "content/pages/v1.2.md": md("title: Old"),
    "content/notes/x.de.md": md("title: X"),
  });
  expect(schema.collections.pages).toMatchObject({ i18n: "suffix", path: "content/pages" });
  expect(schema.collections.notes).toMatchObject({ i18n: "none" });
});

test("folders with non-locale names are separate collections", () => {
  const { schema } = infer({ "src/content/docs/index.mdx": md("title: Home"), "src/content/docs/guides/a.mdx": md("title: A"), "src/content/docs/ui/b.mdx": md("title: B") });
  expect(Object.keys(schema.collections)).toEqual(["docs", "guides", "ui"]);
  expect(schema.locales.available).toEqual(["en"]);
});

test("JSON: alike files form a collection, unrelated ones are singletons, locale maps are inline", () => {
  const { schema } = infer({
    "src/data/authors/kim.json": '{ "name": "Kim", "links": ["https://a.example"] }',
    "src/data/authors/lee.json": '{ "name": "Lee" }',
    "src/data/site.json": '{ "title": { "en": "Hi", "pl": "Cześć" }, "since": 2020 }',
    "src/data/nav.json": '{ "items": [{ "label": "Home", "href": "/" }] }',
  });
  expect(schema.collections.authors).toMatchObject({ kind: "folder", i18n: "none", fields: { name: { type: "string", required: true }, links: { type: "list", of: { type: "url" } } } });
  expect(schema.collections.site).toMatchObject({ kind: "singleton", path: "src/data/site.json", i18n: "inline", fields: { title: { type: "string", localized: true, required: true }, since: { type: "number" } } });
  expect(schema.collections.nav).toMatchObject({ kind: "singleton", i18n: "none" });
  expect(schema.locales.available).toEqual(["en", "pl"]);
});

test("value types widen within strings; real conflicts and bad names are left out with a note", () => {
  const { schema, notes } = infer({
    "content/x/a.md": md("when: 2024-01-01\nmixed: 1\n'og:image': a.png\ncover: /img/a.png\nbio: |\n  two\n  lines"),
    "content/x/b.md": md("when: just a string\nmixed: one\nbio: short"),
    "content/x/c.md": "No frontmatter.\n",
  });
  const fields = schema.collections.x.fields;
  expect(fields.when).toEqual({ type: "string" });
  expect(fields.bio).toEqual({ type: "text" });
  expect(fields.mixed).toBeUndefined();
  expect(fields["og:image"]).toBeUndefined();
  expect(notes).toEqual([
    "x.mixed: values of different types (number, string), left out of the schema",
    "x.og:image: not a valid field name, left out of the schema (kept in the files)",
    "x.cover: looks like an image path; add a media library and make it an image field to get the picker",
  ]);
});

test("the body field gets another name when frontmatter uses body", () => {
  const { schema } = infer({ "content/x/a.md": md("body: summary") });
  expect(Object.keys(schema.collections.x.fields)).toEqual(["body", "content"]);
});

test("unreadable files are skipped with a note", () => {
  const { schema, notes } = infer({ "content/x/a.md": md("title: A"), "content/x/b.json": "{ nope", "content/x/c.md": "---\n: : :\n---\n" });
  expect(Object.keys(schema.collections)).toEqual(["x"]);
  expect(notes).toHaveLength(2);
});
