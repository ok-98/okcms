import type { Root, RootContent } from "mdast";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";

const parsers = {
  md: unified().use(remarkParse).use(remarkGfm),
  mdx: unified().use(remarkParse).use(remarkGfm).use(remarkMdx),
};

/** Markdown/MDX → mdast. Throws on invalid MDX. */
export const parseBody = (text: string, mdx: boolean) => parsers[mdx ? "mdx" : "md"].parse(text) as Root;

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
  const tree = parseBody(text, mdx);
  return tree.children.map((n: RootContent) => ({ key: fingerprint(n), start: n.position!.start.offset!, end: n.position!.end.offset! }));
}

/**
 * Merges an edited Markdown/MDX body back into the original with a minimal diff.
 *
 * Editors re-serialize the whole document in their own style (`*` vs `_`, list markers,
 * wrapping...). Top-level blocks that did not change structurally keep their exact original
 * text; only new or changed blocks take the editor's text.
 *
 * Throws if the edited body does not parse (e.g. invalid MDX).
 */
export function mergeBody(original: string, edited: string, opts: { mdx: boolean }): string {
  // Also lets the other fields of an entry with a broken body be saved.
  if (edited === original) return original;
  const b = blocks(edited, opts.mdx);
  let a: Block[];
  try {
    a = blocks(original, opts.mdx);
  } catch {
    return edited; // the edit repairs a body that did not parse: there are no blocks to keep
  }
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

/**
 * The parts of an MDX body that run as JavaScript when the site builds: import/export,
 * {expressions} and attribute expressions. Returned as structural fingerprints, so callers can
 * tell new code from code that was already there.
 */
export function mdxCode(text: string): Set<string> {
  const found = new Set<string>();
  const walk = (n: any) => {
    if (n.type === "mdxjsEsm" || n.type === "mdxFlowExpression" || n.type === "mdxTextExpression") found.add(fingerprint(n));
    for (const a of n.attributes ?? []) if (a.type === "mdxJsxExpressionAttribute" || (a.value && typeof a.value === "object")) found.add(fingerprint(a));
    n.children?.forEach(walk);
  };
  walk(parsers.mdx.parse(text));
  return found;
}

/** Longest common subsequence of two key lists → map from b-index to a-index. */
/** Max cells of the LCS table (4 bytes each): bounds memory/CPU for hostile or huge inputs. */
const MAX_TABLE = 1_000_000;

// Common prefix/suffix are matched first (typical edits touch a few blocks), the rest with an
// O(n·m) table. ponytail: if the changed middle exceeds MAX_TABLE, it is not matched at all —
// output is still correct, the diff is just larger. Myers diff if that ever matters.
function lcs(a: string[], b: string[]): Map<number, number> {
  const map = new Map<number, number>();
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) map.set(pre, pre++);
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) {
    map.set(b.length - 1 - suf, a.length - 1 - suf);
    suf++;
  }
  const n = a.length - pre - suf;
  const m = b.length - pre - suf;
  if (n === 0 || m === 0 || (n + 1) * (m + 1) > MAX_TABLE) return map;

  const t = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--)
    for (let j = m - 1; j >= 0; j--) t[i]![j] = a[pre + i] === b[pre + j] ? t[i + 1]![j + 1]! + 1 : Math.max(t[i + 1]![j]!, t[i]![j + 1]!);
  for (let i = 0, j = 0; i < n && j < m; ) {
    if (a[pre + i] === b[pre + j]) map.set(pre + j++, pre + i++);
    else if (t[i + 1]![j]! >= t[i]![j + 1]!) i++;
    else j++;
  }
  return map;
}
