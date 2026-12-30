import { defaultValueCtx, Editor, editorViewCtx, editorViewOptionsCtx, rootCtx } from "@milkdown/kit/core";
import { clipboard } from "@milkdown/kit/plugin/clipboard";
import { cursor } from "@milkdown/kit/plugin/cursor";
import { trailing } from "@milkdown/kit/plugin/trailing";
import { history } from "@milkdown/kit/plugin/history";
import { listener, listenerCtx } from "@milkdown/kit/plugin/listener";
import {
  commonmark,
  createCodeBlockCommand,
  toggleEmphasisCommand,
  toggleStrongCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { lift, setBlockType } from "@milkdown/kit/prose/commands";
import { redo, undo } from "@milkdown/kit/prose/history";
import type { MarkType } from "@milkdown/kit/prose/model";
import { liftListItem } from "@milkdown/kit/prose/schema-list";
import type { Command, EditorState } from "@milkdown/kit/prose/state";
import { callCommand, getMarkdown } from "@milkdown/kit/utils";
import { mdxCode, type Schema } from "@okcms/core";
import { useEffect, useRef, useState } from "react";
import { codeWithMeta, componentTemplate, insertBlock, isSafeHref, mdxPlugins, safeLinks } from "./mdx.ts";

interface Props {
  /** Initial Markdown/MDX. Remount (key) to load a different document. */
  value: string;
  onChange(markdown: string): void;
  mdx: boolean;
  /** Components offered in the insert menu (from schema.components, filtered by the field). */
  components: Schema["components"];
  readOnly?: boolean;
  id?: string;
  label?: string;
}

/** What the toolbar shows as pressed: marks and block types at the cursor. */
type Format = "bold" | "italic" | "link" | "h2" | "h3" | "bullet" | "ordered" | "quote" | "code";

function formatsAt(state: EditorState): Set<Format> {
  const { $from, from, to, empty } = state.selection;
  const { strong, emphasis, link } = state.schema.marks as Record<string, MarkType>;
  const has = (m?: MarkType) => !!m && (empty ? !!m.isInSet(state.storedMarks ?? $from.marks()) : state.doc.rangeHasMark(from, to, m));
  const out = new Set<Format>();
  if (has(strong)) out.add("bold");
  if (has(emphasis)) out.add("italic");
  if (linkAt(state)) out.add("link");
  for (let d = $from.depth; d > 0; d--) {
    const n = $from.node(d);
    if (n.type.name === "heading" && (n.attrs.level === 2 || n.attrs.level === 3)) out.add(n.attrs.level === 2 ? "h2" : "h3");
    else if (n.type.name === "code_block") out.add("code");
    else if (n.type.name === "blockquote") out.add("quote");
    // Only the innermost list counts: that is the one the buttons change.
    else if ((n.type.name === "bullet_list" || n.type.name === "ordered_list") && !out.has("bullet") && !out.has("ordered")) out.add(n.type.name === "bullet_list" ? "bullet" : "ordered");
  }
  return out;
}

/** The link the selection starts in, with its full extent. */
function linkAt(state: EditorState) {
  const type = state.schema.marks.link!;
  const { $from, from, to } = state.selection;
  let found: { from: number; to: number; href: string } | undefined;
  let run: { from: number; to: number; href: string } | undefined;
  $from.parent.forEach((node, offset) => {
    const mark = type.isInSet(node.marks);
    const start = $from.start() + offset;
    if (!mark) return void (run = undefined);
    if (run?.href === mark.attrs.href) run!.to = start + node.nodeSize;
    else run = { from: start, to: start + node.nodeSize, href: String(mark.attrs.href) };
    if (run!.from <= from && from <= run!.to && to >= run!.from) found = run;
  });
  return found;
}

const open = new Set<() => void>();

/** Pushes pending edits of all open (editable) rich-text editors to their onChange now. */
export const flushEditors = () => open.forEach((f) => f());

export function RichText({ value, onChange, mdx, components, readOnly, id, label }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  // Milkdown never finishes starting on MDX it can't parse, so that is checked before it starts.
  const [error, setError] = useState<string | undefined>(() => {
    try {
      if (mdx) mdxCode(value);
    } catch (e) {
      return (e as Error).message;
    }
  });
  const [formats, setFormats] = useState<Set<Format>>(new Set());

  /** Last markdown reported (starts as Milkdown's own serialization of the loaded document). */
  const last = useRef<string>(undefined);
  const flush = () => {
    const md = editor.current?.action(getMarkdown());
    if (md === undefined || md === last.current) return;
    last.current = md;
    onChangeRef.current(md);
  };

  // Milkdown's listener reports changes ~200ms late; save() flushes every open editor first.
  useEffect(() => {
    if (readOnly) return;
    open.add(flush);
    return () => void open.delete(flush);
  });

  useEffect(() => {
    if (error) return;
    let cancelled = false;
    let instance: Editor | undefined;
    let make = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, root.current!);
        ctx.set(defaultValueCtx, value);
        ctx.update(editorViewOptionsCtx, (prev) => ({
          ...prev,
          editable: () => !readOnly,
          attributes: { "aria-label": label ?? "Content", class: "prose", ...(readOnly ? {} : { role: "textbox", "aria-multiline": "true" }) },
          // The box of a task list item is drawn in its left margin (style.css): a click there ticks it.
          handleClickOn: (view, _pos, node, nodePos, event) => {
            const li = event.target as HTMLElement;
            if (readOnly || node.type.name !== "list_item" || node.attrs.checked == null || li.dataset.itemType !== "task" || event.clientX > li.getBoundingClientRect().left + 24) return false;
            view.dispatch(view.state.tr.setNodeMarkup(nodePos, undefined, { ...node.attrs, checked: !node.attrs.checked }));
            return true;
          },
        }));
        ctx.get(listenerCtx).markdownUpdated(() => flush());
        if (!readOnly) ctx.get(listenerCtx).stateUpdated((_ctx, state) => setFormats(formatsAt(state)));
      })
      .use(commonmark)
      .use(gfm)
      .use(codeWithMeta)
      .use(safeLinks)
      .use(history)
      .use(clipboard)
      .use(cursor) // gap cursor between component cards
      .use(trailing) // always an empty paragraph to type into after a trailing card
      .use(listener);
    if (mdx) make = make.use(mdxPlugins);
    make.create().then(
      (e) => {
        if (cancelled) void e.destroy();
        else {
          editor.current = instance = e;
          if (!readOnly) e.action((ctx) => ctx.get(editorViewCtx).dispatch(ctx.get(editorViewCtx).state.tr)); // lets `trailing` add its paragraph
          last.current = e.action(getMarkdown());
        }
      },
      (e: Error) => setError(e.message),
    );
    return () => {
      cancelled = true;
      editor.current = null;
      void instance?.destroy();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const view = () => editor.current?.action((ctx) => ctx.get(editorViewCtx));
  /** Runs a Milkdown command and puts the cursor back into the text. */
  const run = (key: any, payload?: unknown) => {
    editor.current?.action(callCommand(key, payload));
    view()?.focus();
  };
  const runProse = (command: Command) => {
    const v = view();
    if (!v) return;
    command(v.state, v.dispatch);
    v.focus();
  };
  const toParagraph: Command = (state, dispatch) => setBlockType(state.schema.nodes.paragraph!)(state, dispatch);
  const outOfList: Command = (state, dispatch) => liftListItem(state.schema.nodes.list_item!)(state, dispatch);

  const link = () => {
    const v = view();
    if (!v) return;
    const current = linkAt(v.state);
    const answer = prompt(current ? "Link address (leave empty to remove the link)" : "Link address (https://… or /path)", current?.href ?? "");
    if (answer === null) return v.focus();
    const href = answer.trim().replace(/^www\./i, "https://www.");
    if (href && !isSafeHref(href)) return alert("Links must start with https://, mailto:, / or #.");
    const type = v.state.schema.marks.link!;
    const { from, to, empty } = v.state.selection;
    const at = current ?? { from, to };
    const tr = v.state.tr;
    if (href && !current && empty) tr.insertText(href, from).addMark(from, from + href.length, type.create({ href })); // nothing selected: the address is the text
    else {
      tr.removeMark(at.from, at.to, type);
      if (href) tr.addMark(at.from, at.to, type.create({ href }));
    }
    if (href || current) v.dispatch(tr);
    v.focus();
  };
  const insert = (name: string) => {
    try {
      editor.current?.action((ctx) => insertBlock(ctx, componentTemplate(name, components[name]!)));
    } catch (e) {
      alert(`${name} could not be inserted: ${(e as Error).message}`);
    }
  };

  // Content Milkdown can't parse (a syntax error in MDX) can still be fixed as source.
  if (error)
    return (
      <>
        <p className="field-error">This content has a syntax error, so it is shown as source: {error}</p>
        <textarea id={id} className="mono" rows={16} spellCheck={false} aria-label={label} readOnly={readOnly} defaultValue={value} onChange={(e) => onChange(e.target.value)} />
      </>
    );

  const button = (format: Format | undefined, title: string, text: React.ReactNode, onClick: () => void) => (
    <button type="button" title={title} aria-label={title} aria-pressed={format && formats.has(format)} onClick={onClick}>
      {text}
    </button>
  );
  const on = (f: Format) => formats.has(f);

  return (
    <div className={`richtext${readOnly ? " readonly" : ""}`} id={id}>
      {!readOnly && (
        // Pressing a button must not take the selection away from the text.
        <div className="toolbar" role="toolbar" aria-label="Formatting" onMouseDown={(e) => (e.target as HTMLElement).closest("button") && e.preventDefault()}>
          {button("bold", "Bold (Ctrl+B)", <b>B</b>, () => run(toggleStrongCommand.key))}
          {button("italic", "Italic (Ctrl+I)", <i>I</i>, () => run(toggleEmphasisCommand.key))}
          {button("h2", "Heading", "H2", () => (on("h2") ? runProse(toParagraph) : run(wrapInHeadingCommand.key, 2)))}
          {button("h3", "Subheading", "H3", () => (on("h3") ? runProse(toParagraph) : run(wrapInHeadingCommand.key, 3)))}
          {button("bullet", "Bulleted list", "• List", () => (on("bullet") ? runProse(outOfList) : run(wrapInBulletListCommand.key)))}
          {button("ordered", "Numbered list", "1. List", () => (on("ordered") ? runProse(outOfList) : run(wrapInOrderedListCommand.key)))}
          {button("quote", "Quote", "Quote", () => (on("quote") ? runProse(lift) : run(wrapInBlockquoteCommand.key)))}
          {button("link", "Link", "Link", link)}
          {button("code", "Code block", "Code", () => (on("code") ? runProse(toParagraph) : run(createCodeBlockCommand.key)))}
          {button(undefined, "Undo (Ctrl+Z)", "Undo", () => runProse(undo))}
          {button(undefined, "Redo (Ctrl+Y)", "Redo", () => runProse(redo))}
          {mdx && Object.keys(components).length > 0 && (
            <select
              aria-label="Insert component"
              value=""
              onChange={(e) => {
                if (e.target.value) insert(e.target.value);
              }}
            >
              <option value="">Insert component…</option>
              {Object.keys(components).map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          )}
        </div>
      )}
      <div ref={root} className="richtext-body" onInput={readOnly ? undefined : flush} />
    </div>
  );
}
