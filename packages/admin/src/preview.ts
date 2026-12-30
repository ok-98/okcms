// Live preview, the parts without a DOM: which values the site's page should show, and as what.
import { type Collection, type EntryData, type Field, parseBody, withSharedFields } from "@okcms/core";
import { toHtml } from "hast-util-to-html";
import { toHast } from "mdast-util-to-hast";
import { isSafeHref } from "./editor/href.ts";

// ---------------------------------------------------------------------------
// Body

const box = (name: string, inline: boolean, children: any[] = []) => ({
  type: "element",
  tagName: inline ? "span" : "div",
  properties: { "data-okcms-component": name, style: `border:1px dashed;padding:${inline ? "0 .3em" : ".5em 1em"}` },
  children: [{ type: "text", value: name }, ...children],
});

/** Components become labeled boxes. HTML elements written as JSX keep only their content. */
const element = (inline: boolean) => (state: any, node: any) => {
  const name: string = node.name ?? "";
  return /^[A-Z]|\./.test(name) ? box(name, inline, state.all(node)) : state.all(node);
};
const expression = (_: unknown, node: any) => (/^\s*(\/\*[\s\S]*\*\/\s*)?$/.test(node.value) ? undefined : { type: "text", value: "{…}" });

const handlers = {
  mdxjsEsm: () => undefined,
  mdxFlowExpression: expression,
  mdxTextExpression: expression,
  mdxJsxFlowElement: element(false),
  mdxJsxTextElement: element(true),
} as any;

/** Unsafe links lose their target. Images the site's build has to resolve (./cat.png) show their description. */
function neutralize(root: any) {
  const targets = new Map<string, string>();
  const shown = (url = "") => /^(https?:\/\/|\/)/i.test(url);
  const walk = (n: any, visit: (n: any) => void) => (visit(n), n.children?.forEach((c: any) => walk(c, visit)));
  walk(root, (n) => n.type === "definition" && targets.set(n.identifier, targets.get(n.identifier) ?? n.url));
  walk(root, (n) => {
    if ((n.type === "image" && !shown(n.url)) || (n.type === "imageReference" && !shown(targets.get(n.identifier)))) Object.assign(n, { type: "text", value: `[${n.alt || "image"}]` });
    else if ((n.type === "link" || n.type === "definition") && !isSafeHref(n.url)) n.url = "";
  });
  return root;
}

/** Rendered Markdown/MDX for the preview. Never contains raw HTML or code. Throws on a syntax error. */
export const bodyHtml = (text: string, mdx: boolean): string => toHtml(toHast(neutralize(parseBody(text, mdx)), { handlers }) as any);

// ---------------------------------------------------------------------------
// Values

export type PreviewValue = { text: string } | { html: string } | { image: string; library: string };

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** An entry as its page shows it: a translation takes its shared fields from the default language, whatever its own file says. */
export function shownIn(c: Collection, files: Record<string, EntryData>, locale: string, defaultLocale: string): EntryData {
  const own = files[locale] ?? {};
  return locale === defaultLocale ? own : withSharedFields(c, own, files[defaultLocale] ?? {});
}

/**
 * Values that differ from `baseline` (what the page was built with, as far as we know), by path.
 * Paths in `sent` are included even when equal: the page still shows an earlier edit there.
 */
export function previewChanges(fields: Record<string, Field>, mdx: boolean, baseline: EntryData, current: EntryData, sent: Set<string>): [path: string, value: PreviewValue][] {
  const out: [string, PreviewValue][] = [];
  const visit = (f: Field, path: string, before: unknown, now: unknown) => {
    if (f.type === "object") {
      const [a, b] = [isObject(before) ? before : {}, isObject(now) ? now : {}];
      for (const [k, child] of Object.entries(f.fields)) visit(child, `${path}.${k}`, a[k], b[k]);
    } else if (f.type === "list") {
      // Items are matched by position, which means nothing once some were added or removed.
      if (Array.isArray(before) && Array.isArray(now) && before.length === now.length) now.forEach((item, i) => visit(f.of, `${path}.${i}`, before[i], item));
    } else if (f.type === "string" || f.type === "text" || f.type === "image" || f.type === "richtext") {
      const [a, b] = [String(before ?? ""), String(now ?? "")];
      if (a === b && !sent.has(path)) return;
      if (f.type === "image") out.push([path, { image: b, library: f.library }]);
      else if (f.type !== "richtext") out.push([path, { text: b }]);
      else
        try {
          out.push([path, { html: bodyHtml(b, mdx) }]);
        } catch {
          // Half-typed MDX: the page keeps the last version that worked.
        }
    }
  };
  for (const [k, f] of Object.entries(fields)) visit(f, k, baseline[k], current[k]);
  return out;
}

// ---------------------------------------------------------------------------
// Messages from the page (public/preview.js)

/** What a message says, or undefined for anything that is not from our frame or not from preview.js. */
export function readMessage(e: { origin: string; source: unknown; data: unknown }, frame: unknown, siteOrigin: string): { ready: string[] } | { focus: string } | { wrongOrigin: string } | undefined {
  if (!frame || e.source !== frame || !isObject(e.data)) return undefined;
  const { okcms, marks, mark } = e.data;
  const message =
    okcms === "ready" && Array.isArray(marks) && marks.every((m) => typeof m === "string") ? { ready: marks as string[] } : okcms === "focus" && typeof mark === "string" ? { focus: mark } : undefined;
  return message && e.origin !== siteOrigin ? { wrongOrigin: e.origin } : message;
}

/** Whether some mark belongs to a field of this collection. A "not found" page can have marks too, such as the site name. */
export const hasMarksOf = (marks: string[], collection: string, fields: Record<string, Field>): boolean =>
  marks.some((mark) => {
    const [owner, path] = mark.includes(":") ? mark.split(":", 2) : [collection, mark];
    return owner === collection && Object.hasOwn(fields, path!.split(".")[0]!);
  });

// ---------------------------------------------------------------------------
// Page addresses in the content model

export type Page = string | Record<string, string>;

/** Placeholders follow a renamed field. */
export function renameInPage(page: Page | undefined, from: string, to: string): Page | undefined {
  if (from === "entry" || from === "locale" || page === undefined) return page;
  const rename = (path: string) => path.replaceAll(`{${from}}`, () => `{${to}}`);
  return typeof page === "string" ? rename(page) : Object.fromEntries(Object.entries(page).map(([l, path]) => [l, rename(path)]));
}

export function dropLocale(page: Page | undefined, locale: string): Page | undefined {
  if (typeof page !== "object") return page;
  const { [locale]: _, ...rest } = page;
  return Object.keys(rest).length ? rest : undefined;
}
