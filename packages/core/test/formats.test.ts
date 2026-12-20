import { readFileSync } from "node:fs";
import { describe, expect, test } from "vitest";
import { parseFile, serializeFile } from "../src/index.ts";

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");

describe("markdown frontmatter", () => {
  const text = fixture("astro-post.mdx");

  test("parses frontmatter and body", () => {
    const f = parseFile("mdx", text);
    expect(f.data).toEqual({
      title: "Hello, world",
      pubDate: "2024-03-01",
      tags: ["news", "release"],
      draft: false,
      cover: { src: "/uploads/cover.jpg", alt: "A cat" },
    });
    expect(f.body.startsWith("import Callout")).toBe(true);
  });

  test("unchanged data round-trips byte for byte", () => {
    const f = parseFile("mdx", text);
    expect(serializeFile(f, structuredClone(f.data))).toBe(text);
  });

  test("changing one value keeps comments, quoting and order of the rest", () => {
    const f = parseFile("mdx", text);
    const out = serializeFile(f, { ...f.data, draft: true, cover: { src: "/uploads/cover.jpg", alt: "A dog" } });
    expect(out).toBe(text.replace("draft: false", "draft: true").replace("alt: 'A cat'", "alt: 'A dog'"));
  });

  test("adding and removing keys", () => {
    const f = parseFile("md", "---\na: 1\nb: 2\n---\nBody\n");
    expect(serializeFile(f, { a: 1, c: "x" })).toBe("---\na: 1\nc: x\n---\nBody\n");
    expect(serializeFile(f, {})).toBe("Body\n");
  });

  test.each([
    ["remove middle key", "a: 1\nb: 2\nc: 3", { a: 1, c: 3 }, "a: 1\nc: 3"],
    ["remove first key keeps leading comment", "# top\na: 1\nb: 2", { b: 2 }, "# top\nb: 2"],
    ["fill an empty value", "a:\nb: 2", { a: "x", b: 2 }, "a: x\nb: 2"],
    ["clear a value to null", "a: x # note\nb: 2", { a: null, b: 2 }, "a: null # note\nb: 2"],
    ["block scalar stays block", "desc: |\n  line one\n  line two\nb: 2", { desc: "line one\nline three\n", b: 2 }, "desc: |\n  line one\n  line three\nb: 2"],
    ["change list item", "tags:\n  - a\n  - b\nx: 1", { tags: ["a", "c"], x: 1 }, "tags:\n  - a\n  - c\nx: 1"],
    ["flow list stays flow, comment stays", "tags: [a]   # note\nx: 1", { tags: ["a", "b"], x: 1 }, "tags: [a, b]   # note\nx: 1"],
    ["plain string becoming multi-line", "s: one\nx: 1", { s: "one\ntwo", x: 1 }, 's: |-\n  one\n  two\nx: 1'],
    [
      "edited list item keeps { } style and quotes",
      "items:\n  - { l: 'A', v: 'one' }\n  - { l: 'B', v: 'two' }\nx: 1",
      { items: [{ l: "A", v: "one" }, { l: "B", v: "2" }], x: 1 },
      "items:\n  - { l: 'A', v: 'one' }\n  - { l: 'B', v: '2' }\nx: 1",
    ],
    [
      "added, removed and moved list items keep the style and comments",
      "items:\n  # first\n  - { l: 'A' }\n  - { l: 'B' } # bee\n  - { l: 'C' }\nx: 1",
      { items: [{ l: "C" }, { l: "B" }, { l: "D" }], x: 1 },
      "items:\n  # first\n  - { l: 'C' }\n  - { l: 'B' } # bee\n  - { l: 'D' }\nx: 1",
    ],
    ["unindented list stays unindented", "tags:\n- a\nx: 1", { tags: ["a", "b"], x: 1 }, "tags:\n- a\n- b\nx: 1"],
  ])("%s", (_name, yaml, data, expected) => {
    const f = parseFile("md", `---\n${yaml}\n---\nBody\n`);
    expect(serializeFile(f, data)).toBe(`---\n${expected}\n---\nBody\n`);
  });

  test("file without frontmatter gets one when data is added", () => {
    const f = parseFile("md", "Just text\n");
    expect(f.data).toEqual({});
    expect(serializeFile(f, { title: "T" })).toBe("---\ntitle: T\n---\nJust text\n");
  });

  test("CRLF files stay CRLF", () => {
    const crlf = "---\r\ntitle: A\r\n---\r\nBody\r\n";
    const f = parseFile("md", crlf);
    expect(serializeFile(f, f.data)).toBe(crlf);
    expect(serializeFile(f, { title: "B" })).toBe("---\r\ntitle: B\r\n---\r\nBody\r\n");
  });

  test("invalid frontmatter throws", () => {
    expect(() => parseFile("md", "---\na: [1\n---\n")).toThrow(/frontmatter/i);
  });
});

describe("json", () => {
  const text = '{\n    "siteName": "OK",\n    "nav": [\n        { "label": "Home", "url": "/" }\n    ],\n    "extra": true\n}\n';

  test("unchanged data round-trips byte for byte (even with custom inline formatting)", () => {
    const f = parseFile("json", text);
    expect(serializeFile(f, structuredClone(f.data))).toBe(text);
  });

  test("keeps key order and indent, appends new keys", () => {
    const f = parseFile("json", text);
    const out = serializeFile(f, { newKey: 1, extra: false, siteName: "OK!", nav: f.data.nav });
    expect(Object.keys(JSON.parse(out))).toEqual(["siteName", "nav", "extra", "newKey"]);
    expect(out.split("\n")[1]).toBe('    "siteName": "OK!",');
    expect(out.endsWith("}\n")).toBe(true);
  });
});
