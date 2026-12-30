import { readFileSync } from "node:fs";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import remarkStringify from "remark-stringify";
import { unified } from "unified";
import { describe, expect, test } from "vitest";
import { mergeBody, parseFile } from "../src/index.ts";

const fixture = (name: string) => readFileSync(new URL(`fixtures/${name}`, import.meta.url), "utf8");

/** Simulates an editor that re-serializes everything in its own style. */
function reserialize(body: string, mdx: boolean) {
  const p = unified().use(remarkParse).use(remarkGfm);
  if (mdx) p.use(remarkMdx);
  return String(p.use(remarkStringify, { bullet: "-", emphasis: "_", strong: "*", fence: "~", rule: "-", setext: false }).processSync(body));
}

const corpus = [
  ["astro-post.mdx", true],
  ["next-docs.mdx", true],
  ["plain.md", false],
] as const;

describe("mergeBody", () => {
  test.each(corpus)("%s: editor re-serialization without edits is a no-op", (name, mdx) => {
    const { body } = parseFile(mdx ? "mdx" : "md", fixture(name));
    const edited = reserialize(body, mdx);
    expect(edited).not.toBe(body); // the editor really did change the style
    expect(mergeBody(body, edited, { mdx })).toBe(body);
  });

  test("changing one paragraph only touches that paragraph", () => {
    const { body } = parseFile("mdx", fixture("astro-post.mdx"));
    const edited = reserialize(body, true).replace("This is _the_ first post.", "This is the *best* post.");
    const merged = mergeBody(body, edited, { mdx: true });

    // The changed paragraph takes the editor's text, everything else is byte-identical.
    const before = 'This is *the* first post. It has __strong__ text, `inline code`\nand a [link](https://example.com "Example").';
    const after = 'This is the *best* post. It has **strong** text, `inline code`\nand a [link](https://example.com "Example").';
    expect(merged).toBe(body.replace(before, after));
    // Untouched blocks keep their original style
    expect(merged).toContain("* first item\n* second item\n    * nested with 4 spaces");
    expect(merged).toContain("|------|------:|");
    expect(merged).toContain("import Callout from '../../components/Callout.astro';");
  });

  test("inserting and deleting blocks keeps neighbours intact", () => {
    const original = "# Title\n\nKeep *me*.\n\nDelete me.\n\n* last\n";
    const edited = "# Title\n\nNew paragraph.\n\nKeep _me_.\n\n- last\n";
    expect(mergeBody(original, edited, { mdx: false })).toBe("# Title\n\nNew paragraph.\n\nKeep *me*.\n\n* last\n");
  });

  test("empty original and empty edit", () => {
    expect(mergeBody("", "Hello\n", { mdx: false })).toBe("Hello\n");
    expect(mergeBody("Hello\n", "", { mdx: false })).toBe("");
  });

  test("huge documents stay fast: prefix/suffix matching, bounded table", () => {
    const para = (i: number) => `Paragraph ${i}.`;
    const original = Array.from({ length: 5000 }, (_, i) => para(i)).join("\n\n") + "\n";
    const t0 = performance.now();
    // one edit in the middle → prefix/suffix keep everything else
    const edited = original.replace("Paragraph 2500.", "Changed *here*.");
    expect(mergeBody(original, edited, { mdx: false })).toBe(edited);
    // completely different 5000-block body → table would be 25M cells, skipped, edited text wins
    const other = Array.from({ length: 5000 }, (_, i) => `Other ${i}.`).join("\n\n") + "\n";
    expect(mergeBody(original, other, { mdx: false })).toBe(other);
    expect(performance.now() - t0).toBeLessThan(5000);
  });

  test("invalid MDX throws instead of corrupting content", () => {
    expect(() => mergeBody("ok\n", "<Broken\n", { mdx: true })).toThrow();
  });

  test("a body that does not parse is kept as it is, and can be repaired", () => {
    expect(mergeBody("<Broken\n", "<Broken\n", { mdx: true })).toBe("<Broken\n");
    expect(mergeBody("<Broken\n", "<Fixed />\n", { mdx: true })).toBe("<Fixed />\n");
    expect(() => mergeBody("<Broken\n", "<Still broken\n", { mdx: true })).toThrow();
  });
});
