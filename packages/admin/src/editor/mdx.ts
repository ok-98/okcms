// MDX support for Milkdown: every MDX node (JSX, import/export, {expressions}) becomes an atom that
// stores its mdast and hands it back unchanged on save. Blocks render as cards that show the
// component and let you edit its source. See spikes/editor/README.md for the gotchas.
import type { Root, RootContent } from "mdast";
import { mdxToMarkdown } from "mdast-util-mdx";
import { toMarkdown } from "mdast-util-to-markdown";
import { editorViewCtx } from "@milkdown/kit/core";
import type { Ctx } from "@milkdown/kit/ctx";
import { codeBlockSchema, linkSchema } from "@milkdown/kit/preset/commonmark";
import { $node, $remark, $view } from "@milkdown/kit/utils";
import { isSafeHref } from "./href.ts";

export { isSafeHref };
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { mdxCode } from "@okcms/core";

const BLOCK_TYPES = ["mdxJsxFlowElement", "mdxjsEsm", "mdxFlowExpression"];
const INLINE_TYPES = ["mdxJsxTextElement", "mdxTextExpression"];

/** Drop positions and parser data that is not needed to print the node again. */
const strip = (n: unknown) => JSON.stringify(n, (k, v) => (k === "position" || k === "estree" ? undefined : v));

/** Milkdown's remarkLineBreak turns soft breaks into `break` nodes, also inside our subtrees: undo. */
const restoreJson = (json: string) => JSON.parse(json, (_k, v) => (v?.type === "break" && v.data?.isInline ? { type: "text", value: "\n" } : v));

export function nodeSource(json: string): string {
  const node = restoreJson(json) as RootContent;
  const isInline = INLINE_TYPES.includes(node.type);
  const tree: Root = { type: "root", children: isInline ? [{ type: "paragraph", children: [node as any] }] : [node] };
  return toMarkdown(tree, { extensions: [mdxToMarkdown()] }).trim();
}

const parser = unified().use(remarkParse).use(remarkMdx);

/** Parses MDX source into exactly one block-level MDX node (JSON), or throws a readable error. */
export function parseBlock(source: string): string {
  const children = (parser.parse(source) as Root).children;
  if (children.length !== 1 || !BLOCK_TYPES.includes(children[0]!.type)) throw new Error("Enter exactly one component, import/export or {expression}.");
  return strip(children[0]);
}

/**
 * Attributes for MDX pasted as HTML (also from other sites, so untrusted): the node is rebuilt from
 * the source its card shows, and code (import/export, {expressions}) is refused. Internal
 * copy & paste goes through here too; code blocks are moved with drag & drop or re-entered instead.
 */
export function pastedAttrs(json: string | null, inline: boolean): { node: string } | false {
  try {
    const source = nodeSource(json ?? "");
    if (mdxCode(source).size) return false;
    if (!inline) return { node: parseBlock(source) };
    // Alone on a line an element parses as a block, so parse it after some text.
    const [p, ...rest] = (parser.parse(`x ${source}`) as Root).children;
    const [text, n, ...more] = p?.type === "paragraph" ? p.children : [];
    return text?.type === "text" && text.value === "x " && n && !rest.length && !more.length && INLINE_TYPES.includes(n.type) ? { node: strip(n) } : false;
  } catch {
    return false;
  }
}

const restore = (state: any, json: string) => {
  const { type, children, value, ...props } = restoreJson(json);
  state.addNode(type, children, value, props);
};

export const mdxRemark = $remark("remarkMdx", () => remarkMdx);

export const mdxBlock = $node("mdxBlock", () => ({
  group: "block",
  atom: true,
  selectable: true,
  draggable: true,
  attrs: { node: { default: "{}" } },
  parseDOM: [{ tag: "div[data-mdx]", getAttrs: (d: HTMLElement) => pastedAttrs(d.getAttribute("data-mdx"), false) }],
  toDOM: (n) => ["div", { "data-mdx": n.attrs.node }],
  parseMarkdown: { match: (n) => BLOCK_TYPES.includes(n.type), runner: (state, n, type) => void state.addNode(type, { node: strip(n) }) },
  toMarkdown: { match: (n) => n.type.name === "mdxBlock", runner: (state, n) => restore(state, n.attrs.node) },
}));

export const mdxInline = $node("mdxInline", () => ({
  group: "inline",
  inline: true,
  atom: true,
  attrs: { node: { default: "{}" } },
  parseDOM: [{ tag: "span[data-mdx]", getAttrs: (d: HTMLElement) => pastedAttrs(d.getAttribute("data-mdx"), true) }],
  toDOM: (n) => ["span", { "data-mdx": n.attrs.node, class: "mdx-inline" }, nodeSource(n.attrs.node)],
  parseMarkdown: { match: (n) => INLINE_TYPES.includes(n.type), runner: (state, n, type) => void state.addNode(type, { node: strip(n) }) },
  toMarkdown: { match: (n) => n.type.name === "mdxInline", runner: (state, n) => restore(state, n.attrs.node) },
}));

/** Code blocks keep `meta` (```ts title="x.ts"), which the commonmark preset drops. */
export const codeWithMeta = codeBlockSchema.extendSchema((prev) => (ctx) => {
  const base = prev(ctx);
  return {
    ...base,
    attrs: { ...base.attrs, meta: { default: null } },
    parseMarkdown: {
      match: base.parseMarkdown.match,
      runner: (state, n, type) => void state.openNode(type, { language: (n.lang as string) ?? "", meta: (n.meta as string) ?? null }).addText((n.value as string) ?? "").closeNode(),
    },
    toMarkdown: {
      match: base.toMarkdown.match,
      runner: (state, n) => void state.addNode("code", undefined, n.content.firstChild?.text ?? "", { lang: n.attrs.language || null, meta: n.attrs.meta }),
    },
  };
});

function label(json: string): string {
  const n = JSON.parse(json);
  if (n.type === "mdxjsEsm") return n.value.trimStart().startsWith("import") ? "Import" : "Export";
  if (n.type === "mdxFlowExpression") return "Expression";
  return n.name ?? "Fragment";
}

/** Card view for block MDX: component name, source, and an inline source editor. */
export const mdxBlockView = $view(mdxBlock, () => (initial, view, getPos) => {
  let node = initial;
  const dom = document.createElement("div");
  dom.className = "mdx-card";
  dom.contentEditable = "false";

  const render = (editing = false, error = "") => {
    dom.replaceChildren();
    const head = document.createElement("div");
    head.className = "mdx-card-head";
    const name = document.createElement("span");
    name.className = "mdx-card-name";
    name.textContent = label(node.attrs.node);
    head.append(name);

    if (!editing) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.textContent = "Edit source";
      edit.onclick = () => render(true);
      head.append(edit);
      const pre = document.createElement("pre");
      pre.textContent = nodeSource(node.attrs.node);
      dom.append(head, pre);
      return;
    }

    const area = document.createElement("textarea");
    area.value = nodeSource(node.attrs.node);
    area.rows = Math.min(16, area.value.split("\n").length + 1);
    area.spellcheck = false;
    const apply = document.createElement("button");
    apply.type = "button";
    apply.textContent = "Apply";
    apply.className = "primary";
    apply.onclick = () => {
      try {
        const json = parseBlock(area.value);
        const pos = getPos();
        if (pos === undefined) return;
        view.dispatch(view.state.tr.setNodeMarkup(pos, undefined, { node: json }));
      } catch (e) {
        render(true, (e as Error).message.split("\n")[0]!);
        dom.querySelector("textarea")!.value = area.value;
      }
    };
    const cancel = document.createElement("button");
    cancel.type = "button";
    cancel.textContent = "Cancel";
    cancel.onclick = () => render(false);
    head.append(apply, cancel);
    dom.append(head, area);
    if (error) {
      const p = document.createElement("p");
      p.className = "mdx-card-error";
      p.textContent = error;
      dom.append(p);
    }
    area.focus();
  };
  render();

  return {
    dom,
    update: (next) => {
      if (next.type !== node.type) return false;
      node = next;
      render();
      return true;
    },
    stopEvent: (e) => e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLButtonElement,
    ignoreMutation: () => true,
  };
});

export const mdxPlugins = [mdxRemark, mdxBlock, mdxInline, mdxBlockView].flat();

/** Source for a new component from its schema definition: required-looking props pre-filled. */
export function componentTemplate(name: string, def: { props: Record<string, { type: string; options?: string[] }>; children?: boolean }): string {
  const props = Object.entries(def.props)
    .map(([k, f]) => `${k}="${f.options?.[0] ?? ""}"`)
    .join(" ");
  const open = props ? `<${name} ${props}` : `<${name}`;
  return def.children ? `${open}>\n  Text\n</${name}>` : `${open} />`;
}

export function insertBlock(ctx: Ctx, source: string) {
  const view = ctx.get(editorViewCtx);
  const type = mdxBlock.type(ctx);
  view.dispatch(view.state.tr.replaceSelectionWith(type.create({ node: parseBlock(source) })).scrollIntoView());
  view.focus();
}


/**
 * Links render with a safe href and never open in the admin itself. The stored Markdown keeps the
 * original target, so nothing is lost; it just cannot run script in the admin origin.
 */
export const safeLinks = linkSchema.extendSchema((prev) => (ctx) => {
  const base = prev(ctx);
  return {
    ...base,
    toDOM: (mark) => {
      const href = String(mark.attrs.href ?? "");
      return ["a", { href: isSafeHref(href) ? href : "#", title: mark.attrs.title || (isSafeHref(href) ? null : `Blocked link: ${href}`), target: "_blank", rel: "noopener noreferrer nofollow" }];
    },
  };
});
