import { describe, expect, test } from "vitest";
import { isLocalUrl, isSiteUrl, pageUrl, parseSchema } from "../src/index.ts";

const raw = {
  version: 1,
  siteUrl: "https://example.com",
  locales: { default: "en", available: ["en", "de"] },
  collections: {
    posts: {
      kind: "folder",
      path: "posts",
      format: "md",
      i18n: "folder",
      page: { en: "/blog/{entry}/", de: "/de/blog/{slug}/" } as unknown,
      fields: { title: { type: "string", localized: true }, slug: { type: "slug", localized: true } },
    },
    settings: { kind: "singleton", path: "settings.json", format: "json", page: "/" as unknown, fields: { siteName: { type: "string" } } },
  },
};
const edit = (fn: (s: any) => void) => {
  const s = structuredClone(raw) as any;
  fn(s);
  return s;
};
const schema = parseSchema(raw);
const url = (locale: string, data = {}) => pageUrl(schema, "posts", "hello", locale, data);

describe("pageUrl", () => {
  test("page addresses per language", () => {
    expect(url("en")).toEqual({ url: "https://example.com/blog/hello/" });
    expect(url("de", { slug: "hallo" })).toEqual({ url: "https://example.com/de/blog/hallo/" });
    expect(url("de")).toEqual({ missing: "slug" });
    expect(pageUrl(schema, "settings", "_", "en", {})).toEqual({ url: "https://example.com/" });
  });

  test("values cannot leave the site", () => {
    expect(url("de", { slug: "a/b" })).toEqual({ url: "https://example.com/de/blog/a/b/" });
    expect(url("de", { slug: "/a/" })).toEqual({ url: "https://example.com/de/blog/a/" });
    expect(url("de", { slug: "ä?x#y" })).toEqual({ url: "https://example.com/de/blog/%C3%A4%3Fx%23y/" });
    expect(url("de", { slug: 2024 })).toEqual({ url: "https://example.com/de/blog/2024/" });
    for (const slug of ["..", "a/../b", ".", "", "/", ["x"], null]) expect(url("de", { slug }), String(slug)).toEqual({ missing: "slug" });
  });

  test("a site below a base path, one address for all languages", () => {
    const s = parseSchema(edit((d) => ((d.siteUrl = "https://x.io/okcms/"), (d.collections.posts.page = "/{locale}/{entry}"))));
    expect(pageUrl(s, "posts", "a", "de", {})).toEqual({ url: "https://x.io/okcms/de/a" });
  });

  test("nothing to preview without an address", () => {
    expect(pageUrl(parseSchema(edit((d) => delete d.siteUrl)), "posts", "a", "en", {})).toBeUndefined();
    expect(pageUrl(parseSchema(edit((d) => delete d.collections.posts.page)), "posts", "a", "en", {})).toBeUndefined();
    expect(pageUrl(parseSchema(edit((d) => delete d.collections.posts.page.de)), "posts", "a", "de", {})).toBeUndefined();
  });
});

describe("schema", () => {
  const issues = (fn: (s: any) => void) => {
    try {
      parseSchema(edit(fn));
      return [];
    } catch (e: any) {
      return e.issues.map((i: any) => i.path.join("."));
    }
  };

  test("siteUrl is a plain https address, or http on this machine", () => {
    for (const bad of ["http://example.com", "javascript:alert(1)", "https://user:pw@example.com", "https://example.com/?a=1", "https://example.com/#x", "example.com", "", "https://example.com ", " https://example.com", "https://exam\nple.com"]) {
      expect(isSiteUrl(bad), bad).toBe(false);
      expect(issues((d) => (d.siteUrl = bad)), bad).toEqual(["siteUrl"]);
    }
    for (const ok of ["https://example.com", "https://x.io/base/", "http://localhost:3000", "http://127.0.0.1:3000"]) expect(isSiteUrl(ok), ok).toBe(true);
  });

  test("knows sites on this machine", () => {
    for (const local of ["http://localhost:3000", "https://localhost", "http://127.0.0.1:3000/x", "http://[::1]:3000"]) expect(isLocalUrl(local), local).toBe(true);
    expect(isLocalUrl("https://localhost.example.com")).toBe(false);
  });

  test("page addresses are checked", () => {
    const page = (p: unknown) => issues((d) => (d.collections.posts.page = p));
    expect(page("blog/{entry}")).toEqual(["collections.posts.page"]);
    expect(page("/{author_name}")).toEqual(["collections.posts.page"]);
    expect(page({ en: "/{nope}" })).toEqual(["collections.posts.page.en"]);
    expect(page({ fr: "/{entry}" })).toEqual(["collections.posts.page.fr"]);
    expect(issues((d) => (d.collections.settings.page = "/{entry}"))).toEqual(["collections.settings.page"]);
  });
});
