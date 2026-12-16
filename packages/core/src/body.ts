import type { Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parsers = {
  md: unified().use(remarkParse).use(remarkGfm),
  mdx: unified().use(remarkParse).use(remarkGfm).use(remarkMdx),
};

interface Block {
  key: string;
  start: number;
  end: number;
}

/** Structural fingerprint of a node: ignores positions and parser data (e.g. MDX estree). */
function fingerprint(node: unknown): string {
  return JSON.stringify(node, (k, v) => (k === "position" || k === "data" ? undefined : v));
}

function blocks(text: string, mdx: boolean): Block[] {
  const tree = parsers[mdx ? "mdx" : "md"].parse(text) as Root;
  return tree.children.map((n: RootContent) => ({ key: fingerprint(n), start: n.position!.start.offset!, end: n.position!.end.offset! }));
}

/**
 * Merges an edited Markdown/MDX body back into the original with a minimal diff.
 *
 * Editors re-serialize the whole document in their own style (`*` vs `_`, list markers,
 * wrapping...). Top-level blocks that did not change structurally keep their exact original
 * text; only new or changed blocks take the editor's text.
 *
 * Throws if either body does not parse (e.g. invalid MDX).
 */
export function mergeBody(original: string, edited: string, opts: { mdx: boolean }): string {
  const a = blocks(original, opts.mdx);
  const b = blocks(edited, opts.mdx);
  const match = lcs(a.map((x) => x.key), b.map((x) => x.key));

  if (!b.length) return "";

  // Whitespace before the first block (e.g. blank line after frontmatter) is kept as is.
  let out = a.length ? original.slice(0, a[0]!.start) : "";
  let prevA = -1; // index in `a` of the previous emitted block if it was preserved, else -1
  b.forEach((block, j) => {
    const i = match.get(j);
    // Between two blocks that were neighbours in the original, keep the original gap.
    if (j > 0) out += i !== undefined && prevA !== -1 && i === prevA + 1 ? original.slice(a[prevA]!.end, a[i]!.start) : "\n\n";
    out += i !== undefined ? original.slice(a[i]!.start, a[i]!.end) : edited.slice(block.start, block.end);
    prevA = i ?? -1;
  });

  const lastIsOriginalLast = a.length > 0 && prevA === a.length - 1;
  return out + (lastIsOriginalLast ? original.slice(a[prevA]!.end) : original === "" || original.endsWith("\n") ? "\n" : "");
}

/** Longest common subsequence of two key lists → map from b-index to a-index. */
// ponytail: O(n·m) table, fine for documents with hundreds of top-level blocks.
function lcs(a: string[], b: string[]): Map<number, number> {
  const t = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--) t[i]![j] = a[i] === b[j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  const map = new Map<number, number>();
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) map.set(j++, i++);
    else if (t[i + 1]![j]! >= t[i]![j + 1]!) i++;
    else j++;
  }
  return map;
}
