import { describe, expect, test } from "vitest";
import { parseSchema, validateEntry } from "../src/index.ts";

export const blogSchema = {
  version: 1,
  locales: { default: "en", available: ["en", "de", "pl"] },
  media: { cdn: { adapter: "s3", bucket: "assets" } },
  collections: {
    posts: {
      kind: "folder",
      path: "src/content/posts",
      format: "mdx",
      i18n: "folder",
      fields: {
        title: { type: "string", localized: true, required: true },
        date: { type: "date", required: true },
        tags: { type: "multiselect", options: ["news", "guide"] },
        cover: { type: "image", library: "cdn" },
        author: { type: "reference", collection: "authors" },
        links: { type: "list", of: { type: "object", fields: { label: { type: "string" }, url: { type: "url", required: true } } } },
        body: { type: "richtext", localized: true, components: ["Callout"] },
      },
    },
    authors: { kind: "folder", path: "src/content/authors", format: "json", fields: { name: { type: "string" } } },
  },
  components: { Callout: { props: { type: { type: "select", options: ["info", "warn"] } }, children: true } },
};

describe("parseSchema", () => {
  test("accepts a valid schema and fills defaults", () => {
    const s = parseSchema(blogSchema);
    expect(s.collections.authors!.i18n).toBe("none");
    expect(s.plugins).toEqual([]);
  });

  test("reports cross-reference problems", () => {
    const bad = structuredClone(blogSchema) as any;
    bad.locales.default = "fr";
    bad.collections.posts.fields.cover.library = "nope";
    bad.collections.posts.fields.author.collection = "people";
    bad.collections.posts.fields.body.components = ["Missing"];
    bad.collections.authors.i18n = "inline";
    bad.collections.authors.format = "md";
    const messages = (() => {
      try {
        parseSchema(bad);
      } catch (e: any) {
        return e.issues.map((i: any) => i.message);
      }
    })();
    expect(messages).toEqual(
      expect.arrayContaining([
        "default locale must be in available",
        'unknown media library "nope"',
        'unknown collection "people"',
        'unknown component "Missing"',
        "inline layout needs format json",
      ]),
    );
  });

  test("rejects paths escaping the repo and nested localized fields", () => {
    const bad = structuredClone(blogSchema) as any;
    bad.collections.posts.path = "../outside";
    expect(() => parseSchema(bad)).toThrow(/relative path/);

    const nested = structuredClone(blogSchema) as any;
    nested.collections.posts.fields.links.of.fields.label.localized = true;
    expect(() => parseSchema(nested)).toThrow(/top-level/);
  });

  test("rejects unknown field options (typos)", () => {
    const bad = structuredClone(blogSchema) as any;
    bad.collections.posts.fields.title.requried = true;
    expect(() => parseSchema(bad)).toThrow();
  });
});

describe("validateEntry", () => {
  const posts = parseSchema(blogSchema).collections.posts!;

  test("valid entry, unknown keys pass through", () => {
    const r = validateEntry(posts, { title: "Hi", date: "2024-01-01", tags: ["news"], links: [{ url: "/about" }], extraSiteKey: 1 });
    expect(r.success).toBe(true);
    expect(r.data).toMatchObject({ extraSiteKey: 1 });
  });

  test("invalid values are reported by path", () => {
    const r = validateEntry(posts, { title: "", date: "01.01.2024", tags: ["other"], links: [{ url: "not a url" }] });
    expect(r.success).toBe(false);
    expect(r.error!.issues.map((i) => i.path.join("."))).toEqual(expect.arrayContaining(["title", "date", "tags.0", "links.0.url"]));
  });

  test("optional fields accept null (empty YAML value)", () => {
    expect(validateEntry(posts, { title: "Hi", date: "2024-01-01", cover: null }).success).toBe(true);
  });
});
