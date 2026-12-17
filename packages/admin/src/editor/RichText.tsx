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
  toggleLinkCommand,
  toggleStrongCommand,
  wrapInBlockquoteCommand,
  wrapInBulletListCommand,
  wrapInHeadingCommand,
  wrapInOrderedListCommand,
} from "@milkdown/kit/preset/commonmark";
import { gfm } from "@milkdown/kit/preset/gfm";
import { callCommand, getMarkdown } from "@milkdown/kit/utils";
import type { Schema } from "@okcms/core";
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
  label?: string;
}

const open = new Set<() => void>();

/** Pushes pending edits of all open (editable) rich-text editors to their onChange now. */
export const flushEditors = () => open.forEach((f) => f());

export function RichText({ value, onChange, mdx, components, readOnly, label }: Props) {
  const root = useRef<HTMLDivElement>(null);
  const editor = useRef<Editor | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const [error, setError] = useState<string>();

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
    let cancelled = false;
    let instance: Editor | undefined;
    let make = Editor.make()
      .config((ctx) => {
        ctx.set(rootCtx, root.current!);
        ctx.set(defaultValueCtx, value);
        ctx.update(editorViewOptionsCtx, (prev) => ({ ...prev, editable: () => !readOnly, attributes: { "aria-label": label ?? "Content", class: "prose" } }));
        ctx.get(listenerCtx).markdownUpdated(() => flush());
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

  const run = (key: any, payload?: unknown) => editor.current?.action(callCommand(key, payload));
  const link = () => {
    const href = prompt("Link address (https://… or /path)");
    if (!href) return;
    if (!isSafeHref(href)) return alert("Links must start with https://, mailto:, / or #.");
    run(toggleLinkCommand.key, { href });
  };
  const insert = (name: string) => {
    try {
      editor.current?.action((ctx) => insertBlock(ctx, componentTemplate(name, components[name]!)));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  if (error) return <p className="field-error">This content could not be opened in the editor: {error}</p>;

  return (
    <div className={`richtext${readOnly ? " readonly" : ""}`}>
      {!readOnly && (
        <div className="toolbar" role="toolbar" aria-label="Formatting">
          <button type="button" title="Bold (Ctrl+B)" onClick={() => run(toggleStrongCommand.key)}>
            <b>B</b>
          </button>
          <button type="button" title="Italic (Ctrl+I)" onClick={() => run(toggleEmphasisCommand.key)}>
            <i>I</i>
          </button>
          <button type="button" title="Heading" onClick={() => run(wrapInHeadingCommand.key, 2)}>
            H2
          </button>
          <button type="button" title="Subheading" onClick={() => run(wrapInHeadingCommand.key, 3)}>
            H3
          </button>
          <button type="button" title="Bulleted list" onClick={() => run(wrapInBulletListCommand.key)}>
            • List
          </button>
          <button type="button" title="Numbered list" onClick={() => run(wrapInOrderedListCommand.key)}>
            1. List
          </button>
          <button type="button" title="Quote" onClick={() => run(wrapInBlockquoteCommand.key)}>
            Quote
          </button>
          <button type="button" title="Link" onClick={link}>
            Link
          </button>
          <button type="button" title="Code block" onClick={() => run(createCodeBlockCommand.key)}>
            Code
          </button>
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
