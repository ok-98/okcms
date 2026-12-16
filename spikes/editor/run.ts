// Editor spike: load each fixture body into Milkdown and Tiptap (headless, jsdom), read the
// markdown back without edits, then measure what survives:
//  - "lost words": words of the original missing from the editor output (content loss)
//  - "after merge": lines still differing after mergeBody (what a save would change on disk)
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";
import { mergeBody, parseFile } from "@okcms/core";

const dom = new JSDOM("<!doctype html><html><body></body></html>", { pretendToBeVisual: true });
for (const k of ["window", "document", "navigator", "Node", "HTMLElement", "Element", "DOMParser", "MutationObserver", "getComputedStyle", "requestAnimationFrame", "cancelAnimationFrame", "KeyboardEvent", "MouseEvent", "Event", "Text", "Range", "Selection", "DocumentFragment", "ClipboardEvent", "InputEvent"])
  Object.defineProperty(globalThis, k, { value: (dom.window as any)[k], configurable: true, writable: true });
(globalThis as any).document.elementFromPoint = () => null;
(globalThis as any).Range.prototype.getClientRects = () => [];
(globalThis as any).Range.prototype.getBoundingClientRect = () => ({ top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });

const fixtures = [
  ["astro-post.mdx", true],
  ["next-docs.mdx", true],
  ["plain.md", false],
] as const;
const read = (n: string) => parseFile(n.endsWith("mdx") ? "mdx" : "md", readFileSync(new URL(`../../packages/core/test/fixtures/${n}`, import.meta.url), "utf8")).body;

const words = (s: string) => new Set(s.match(/[A-Za-z0-9]{3,}/g) ?? []);

function report(editor: string, name: string, original: string, output: string | Error, mdx: boolean) {
  if (output instanceof Error) return console.log(`${editor.padEnd(16)} ${name.padEnd(16)} FAILED: ${output.message.split("\n")[0]}`);
  const lost = [...words(original)].filter((w) => !words(output).has(w));
  let merged: string;
  try {
    merged = mergeBody(original, output, { mdx });
  } catch (e) {
    return console.log(`${editor.padEnd(16)} ${name.padEnd(16)} lost words: ${lost.length}  output is not valid ${mdx ? "MDX" : "MD"}: ${(e as Error).message.split("\n")[0]}`);
  }
  const a = original.split("\n");
  const b = merged.split("\n");
  const changed = Math.max(a.length, b.length) - a.filter((l, i) => b[i] === l).length;
  console.log(`${editor.padEnd(16)} ${name.padEnd(16)} lost words: ${String(lost.length).padEnd(3)} lines changed after merge: ${changed}${lost.length ? `  (${lost.slice(0, 8).join(", ")})` : ""}`);
}

// --- Milkdown ---------------------------------------------------------------
const { Editor: MEditor, rootCtx, defaultValueCtx } = await import("@milkdown/kit/core");
const { commonmark } = await import("@milkdown/kit/preset/commonmark");
const { gfm } = await import("@milkdown/kit/preset/gfm");
const { getMarkdown } = await import("@milkdown/kit/utils");

async function milkdown(md: string) {
  const root = document.createElement("div");
  const editor = await MEditor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, md);
    })
    .use(commonmark)
    .use(gfm)
    .create();
  const out = editor.action(getMarkdown());
  await editor.destroy();
  return out;
}

// --- Milkdown + MDX ---------------------------------------------------------
// remark-mdx in Milkdown's remark pipeline; every MDX node becomes an atom node that stores the
// mdast node as JSON and hands it back unchanged on save. Code blocks also keep `meta`.
const { $node, $remark } = await import("@milkdown/kit/utils");
const { codeBlockSchema } = await import("@milkdown/kit/preset/commonmark");
const { default: remarkMdx } = await import("remark-mdx");

const strip = (n: unknown) => JSON.parse(JSON.stringify(n, (k, v) => (k === "position" || k === "estree" ? undefined : v)));
const restore = (state: any, json: string) => {
  // Undo Milkdown's remarkLineBreak inside the raw subtree: soft breaks became `break` nodes.
  const { type, children, value, ...props } = JSON.parse(json, (_k, v) => (v?.type === "break" && v.data?.isInline ? { type: "text", value: "\n" } : v));
  state.addNode(type, children, value, props);
};

const mdxPlugin = $remark("remarkMdx", () => remarkMdx);
const mdxBlock = $node("mdxBlock", () => ({
  group: "block",
  atom: true,
  attrs: { node: { default: "{}" } },
  parseDOM: [{ tag: "div[data-mdx]", getAttrs: (d: any) => ({ node: d.getAttribute("data-mdx") }) }],
  toDOM: (n: any) => ["div", { "data-mdx": n.attrs.node }],
  parseMarkdown: {
    match: (n: any) => ["mdxJsxFlowElement", "mdxjsEsm", "mdxFlowExpression"].includes(n.type),
    runner: (state: any, n: any, type: any) => state.addNode(type, { node: JSON.stringify(strip(n)) }),
  },
  toMarkdown: { match: (n: any) => n.type.name === "mdxBlock", runner: (state: any, n: any) => restore(state, n.attrs.node) },
}));
const mdxInline = $node("mdxInline", () => ({
  group: "inline",
  inline: true,
  atom: true,
  attrs: { node: { default: "{}" } },
  parseDOM: [{ tag: "span[data-mdx]", getAttrs: (d: any) => ({ node: d.getAttribute("data-mdx") }) }],
  toDOM: (n: any) => ["span", { "data-mdx": n.attrs.node }],
  parseMarkdown: {
    match: (n: any) => ["mdxJsxTextElement", "mdxTextExpression"].includes(n.type),
    runner: (state: any, n: any, type: any) => state.addNode(type, { node: JSON.stringify(strip(n)) }),
  },
  toMarkdown: { match: (n: any) => n.type.name === "mdxInline", runner: (state: any, n: any) => restore(state, n.attrs.node) },
}));
const codeWithMeta = codeBlockSchema.extendSchema((prev: any) => (ctx: any) => {
  const base = prev(ctx);
  return {
    ...base,
    attrs: { ...base.attrs, meta: { default: null } },
    parseMarkdown: {
      match: base.parseMarkdown.match,
      runner: (state: any, n: any, type: any) => state.openNode(type, { language: n.lang ?? "", meta: n.meta ?? null }).addText(n.value ?? "").closeNode(),
    },
    toMarkdown: {
      match: base.toMarkdown.match,
      runner: (state: any, n: any) => state.addNode("code", undefined, n.content.firstChild?.text ?? "", { lang: n.attrs.language || null, meta: n.attrs.meta }),
    },
  };
});

async function milkdownMdx(md: string, mdx: boolean) {
  const root = document.createElement("div");
  let make = MEditor.make()
    .config((ctx) => {
      ctx.set(rootCtx, root);
      ctx.set(defaultValueCtx, md);
    })
    .use(commonmark)
    .use(gfm)
    .use(codeWithMeta);
  if (mdx) make = make.use(mdxPlugin).use(mdxBlock).use(mdxInline);
  const editor = await make.create();
  const out = editor.action(getMarkdown());
  await editor.destroy();
  return out;
}

// --- Tiptap -----------------------------------------------------------------
const { Editor: TEditor } = await import("@tiptap/core");
const { default: StarterKit } = await import("@tiptap/starter-kit");
const { Markdown } = await import("@tiptap/markdown");

function tiptap(md: string) {
  const editor = new TEditor({ element: document.createElement("div"), extensions: [StarterKit, Markdown], content: md, contentType: "markdown" } as any);
  const out = (editor as any).getMarkdown() as string;
  editor.destroy();
  return out;
}

for (const [name, mdx] of fixtures) {
  const body = read(name);
  for (const [editorName, run] of [["milkdown+gfm", milkdown], ["milkdown+mdx", (b: string) => milkdownMdx(b, mdx)], ["tiptap+starter", tiptap]] as const) {
    let out: string | Error;
    try {
      out = await run(body);
    } catch (e) {
      out = e as Error;
    }
    report(editorName, name, body, out, mdx);
  }
}

if (process.env.SHOW_DIFF) {
  const body = read(process.env.SHOW_DIFF);
  const merged = mergeBody(body, await milkdownMdx(body, true), { mdx: true });
  const a = body.split("\n"), b = merged.split("\n");
  for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) console.log(`line ${i + 1}\n- ${JSON.stringify(a[i])}\n+ ${JSON.stringify(b[i])}`);
}
