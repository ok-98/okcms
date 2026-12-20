import { Document, isMap, isScalar, isSeq, type Node, Pair, parseDocument, Scalar, YAMLMap } from "yaml";
import type { EntryData, Format } from "./schema.ts";

/**
 * Parsed file, kept together with what is needed to write it back with a minimal diff.
 * `data` holds frontmatter (md/mdx) or the whole object (json); `body` is the md/mdx body.
 */
export interface ParsedFile {
  format: Format;
  data: EntryData;
  body: string;
  /** Original text, normalised to \n. */
  source: string;
  eol: "\n" | "\r\n";
  /** md/mdx: raw frontmatter block incl. fences, "" when absent. */
  frontmatter: string;
  /** md/mdx: YAML between the fences. */
  yaml?: string;
  doc?: Document;
  /** json: indent unit detected from the file. */
  indent?: string;
}

const isPlainObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isPrimitive = (v: unknown) => v === null || ["string", "number", "boolean"].includes(typeof v);

export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((x, i) => deepEqual(x, b[i]));
  if (isPlainObject(a) && isPlainObject(b)) {
    const ka = Object.keys(a);
    return ka.length === Object.keys(b).length && ka.every((k) => k in b && deepEqual(a[k], b[k]));
  }
  return false;
}

export function parseFile(format: Format, text: string): ParsedFile {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const source = text.replace(/\r\n/g, "\n");
  if (format === "json") return parseJson(source, eol);

  const lines = source.split("\n");
  const close = lines[0] === "---" ? lines.findIndex((l, i) => i > 0 && (l === "---" || l === "...")) : -1;
  if (close === -1) return { format, data: {}, body: source, source, eol, frontmatter: "" };

  const frontmatter = lines.slice(0, close + 1).join("\n") + "\n";
  const yaml = lines.slice(1, close).join("\n");
  const doc = parseDocument(yaml);
  if (doc.errors.length) throw new Error(`Invalid frontmatter: ${doc.errors[0]!.message}`);
  const data = doc.toJS() ?? {};
  if (!isPlainObject(data)) throw new Error("Frontmatter must be a YAML mapping");
  return { format, data, body: source.slice(frontmatter.length), source, eol, frontmatter, yaml, doc };
}

/** Empty file of a format, to serialize new entries through the same path as existing ones. */
export function newFile(format: Format): ParsedFile {
  return format === "json" ? { format, data: {}, body: "", source: "{}\n", eol: "\n", frontmatter: "", indent: "  " } : parseFile(format, "");
}

function parseJson(source: string, eol: ParsedFile["eol"]): ParsedFile {
  const data = JSON.parse(source);
  if (!isPlainObject(data)) throw new Error("JSON entry must be an object");
  const indent = source.match(/^[{[]\n([ \t]+)/)?.[1] ?? "  ";
  return { format: "json", data, body: "", source, eol, frontmatter: "", indent };
}

/** Writes new data/body back. Untouched parts keep their exact original text. */
export function serializeFile(file: ParsedFile, data: EntryData, body = file.body): string {
  let out: string;
  if (file.format === "json") {
    out = deepEqual(file.data, data) ? file.source : JSON.stringify(mergeOrdered(file.data, data), null, file.indent) + (file.source.endsWith("\n") ? "\n" : "");
  } else {
    out = serializeFrontmatter(file, data) + body;
  }
  return file.eol === "\r\n" ? out.replace(/\n/g, "\r\n") : out;
}

/** `original` is the text being replaced: `{ a: 1 }` padding and unindented `- ` lists are copied from it. */
const render = (node: Node | Pair, original = "") => {
  const doc = new Document(new YAMLMap());
  if (node instanceof Pair) (doc.contents as YAMLMap).items.push(node);
  else doc.contents = node;
  return doc.toString({ lineWidth: 0, flowCollectionPadding: /[[{] /.test(original), indentSeq: !/^- /m.test(original) }).replace(/\n$/, "");
};

/**
 * Text-level patch of the YAML: only lines of changed top-level keys are rewritten, so
 * comments, quoting, spacing and order of everything else stay byte-identical.
 */
function serializeFrontmatter(file: ParsedFile, data: EntryData): string {
  if (deepEqual(file.data, data)) return file.frontmatter;
  if (Object.keys(data).length === 0) return "";
  const yaml = file.yaml ?? "";
  const doc = file.doc?.clone();
  if (!doc || !isMap(doc.contents)) return `---\n${render(doc?.createNode(data) ?? new Document(data).contents!)}\n---\n`;

  const edits: { start: number; end: number; text: string }[] = [];
  const lineStart = (i: number) => yaml.lastIndexOf("\n", i - 1) + 1;
  const lineEnd = (i: number) => (yaml.indexOf("\n", i) + 1 || yaml.length + 1) - 1;

  for (const pair of doc.contents.items as Pair<Scalar, Node | null>[]) {
    const key = String(pair.key.value);
    const start = pair.key.range![0];
    let end = pair.value?.range ? pair.value.range[1] : lineEnd(start);
    while (end > start && yaml[end - 1] === "\n") end--; // block values' ranges include the line break
    if (!(key in data)) {
      const from = lineStart(start);
      const to = lineEnd(end);
      // Remove whole lines incl. one newline: the following one, or the preceding one on the last line.
      edits.push(to < yaml.length ? { start: from, end: to + 1, text: "" } : { start: Math.max(from - 1, 0), end: to, text: "" });
    } else if (!deepEqual(file.data[key], data[key])) {
      pair.key.commentBefore = undefined; // comments outside [start, end) are kept verbatim
      if (pair.value) pair.value.comment = undefined;
      pair.value = patchNode(doc, pair.value, file.data[key], data[key]);
      edits.push({ start, end, text: render(pair, yaml.slice(start, end)) });
    }
  }
  const added = Object.keys(data).filter((k) => !(k in file.data));
  if (added.length) {
    const text = added.map((k) => render(doc.createPair(k, data[k]))).join("\n");
    edits.push({ start: yaml.length, end: yaml.length, text: (yaml && !yaml.endsWith("\n") ? "\n" : "") + text });
  }

  let out = yaml;
  for (const e of edits.sort((a, b) => b.start - a.start)) out = out.slice(0, e.start) + e.text + out.slice(e.end);
  const fence = file.frontmatter.slice(4 + yaml.length).replace(/^\n/, "");
  return `---\n${out.replace(/\n$/, "")}\n${fence}`;
}

/** Updates a YAML node in place where possible, so scalar quoting and nested comments survive. */
function patchNode(doc: Document, node: Node | null, before: unknown, after: unknown): Node {
  if (isScalar(node) && isPrimitive(after) && !(node.type === "PLAIN" && typeof after === "string" && after.includes("\n"))) {
    node.value = after;
    return node;
  }
  if (isMap(node) && isPlainObject(before) && isPlainObject(after)) {
    for (const key of Object.keys(before)) if (!(key in after)) node.delete(key);
    for (const [key, value] of Object.entries(after)) {
      if (deepEqual(before[key], value)) continue;
      node.set(key, patchNode(doc, node.get(key, true) as Node | null, before[key], value));
    }
    return node;
  }
  if (isSeq(node) && Array.isArray(before) && Array.isArray(after)) {
    patchItems(doc, node.items as Node[], before, after);
    return node;
  }
  return doc.createNode(after) as Node;
}

/** Keeps the old list item nodes, so their quoting, `{ }` style and comments survive. */
function patchItems(doc: Document, items: Node[], before: unknown[], after: unknown[]) {
  const old = [...items];
  const used = new Set<number>();
  // Unchanged items first, wherever they moved to.
  const same = after.map((value) => {
    const i = before.findIndex((b, i) => !used.has(i) && deepEqual(b, value));
    if (i !== -1) used.add(i);
    return i;
  });
  const last = old.at(-1)?.clone() as Node | undefined; // cloned before any item is patched
  items.length = 0;
  for (const [j, value] of after.entries()) {
    const i = same[j]!;
    if (i !== -1) items.push(old[i]!);
    else if (j < old.length && !used.has(j)) {
      used.add(j);
      items.push(patchNode(doc, old[j]!, before[j], value)); // edited in place
    } else if (last) {
      const copy = last.clone() as Node; // new item, styled like its neighbour
      copy.comment = copy.commentBefore = copy.spaceBefore = undefined;
      items.push(patchNode(doc, copy, before.at(-1), value));
    } else items.push(doc.createNode(value) as Node);
  }
}

/** Returns `next` with keys ordered like `prev` (new keys appended), recursively. */
function mergeOrdered(prev: unknown, next: unknown): unknown {
  if (!isPlainObject(prev) || !isPlainObject(next)) return next;
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(prev)) if (k in next) out[k] = mergeOrdered(prev[k], next[k]);
  for (const k of Object.keys(next)) if (!(k in out)) out[k] = next[k];
  return out;
}
