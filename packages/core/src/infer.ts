import { z } from "zod";
import { deepEqual, type ParsedFile, parseFile } from "./formats.ts";
import { type EntryData, type Field, type Format, META_KEY } from "./schema.ts";

// Guesses .okcms/schema.json from a site's existing content files (`okcms init`).
// Every guess errs towards what can't lose data: unsure fields are localized (shared fields get
// overwritten from the default locale), fields with mixed types are left out (unknown keys stay
// in the files untouched), nothing is required unless every entry has it.

const languages = new Intl.DisplayNames(["en"], { type: "language", fallback: "none" });
/** A real language code (en, de, pt-BR, zh-Hans), not just any short folder name (ui, js). */
export function isLocale(s: string) {
  if (!/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(s)) return false;
  try {
    return languages.of(s) !== undefined;
  } catch {
    return false;
  }
}

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_-]*$/;
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isDatetime = (v: string) => z.iso.datetime({ offset: true, local: true }).safeParse(v).success;
const STRINGS = ["string", "text", "url", "date", "datetime"];

interface Doc {
  path: string;
  entry: string;
  locale?: string;
  file: ParsedFile;
}

/** Field for all values a key has across entries (undefined = missing). null when the values don't agree on a type. */
function shape(values: unknown[], at: string, notes: string[]): Field | null {
  const present = values.filter((v) => v !== undefined && v !== null);
  const required = values.length >= 2 && values.every((v) => v !== undefined && v !== null && v !== "") ? { required: true } : {};
  const kinds = new Set(present.map((v) => (Array.isArray(v) ? "array" : typeof v)));
  if (kinds.size > 1) {
    notes.push(`${at}: values of different types (${[...kinds].join(", ")}), left out of the schema`);
    return null;
  }
  const kind = [...kinds][0] ?? "string";
  if (kind === "boolean" || kind === "number") return { type: kind, ...required };
  if (kind === "string") {
    const types = new Set(
      (present as string[]).map((v) => (v.includes("\n") ? "text" : /^\d{4}-\d{2}-\d{2}$/.test(v) ? "date" : /^\d{4}-\d{2}-\d{2}T/.test(v) && isDatetime(v) ? "datetime" : /^https?:\/\/\S+$/.test(v) ? "url" : "string")),
    );
    const type = types.size === 1 ? [...types][0]! : types.has("text") ? "text" : "string";
    if ((present as string[]).some((v) => /\.(png|jpe?g|gif|webp|avif|svg)$/i.test(v))) notes.push(`${at}: looks like an image path; add a media library and make it an image field to get the picker`);
    return { type: type as "string", ...required };
  }
  if (kind === "array") {
    const of = shape((present as unknown[][]).flat(), `${at}[]`, notes);
    if (!of) return null;
    delete of.required;
    return { type: "list", of, ...required };
  }
  if (kind === "object") {
    const fields = objectFields(present as Record<string, unknown>[], at, notes);
    return { type: "object", fields, ...required };
  }
  notes.push(`${at}: unsupported value, left out of the schema`);
  return null;
}

function objectFields(objects: Record<string, unknown>[], at: string, notes: string[], skip = new Set<string>()) {
  const fields: Record<string, Field> = {};
  const keys = [...new Set(objects.flatMap(Object.keys))];
  for (const k of keys) {
    if (k === META_KEY || skip.has(k)) continue;
    if (!FIELD_NAME.test(k)) {
      notes.push(`${at}.${k}: not a valid field name, left out of the schema (kept in the files)`);
      continue;
    }
    const f = shape(objects.map((o) => o[k]), `${at}.${k}`, notes);
    if (f) fields[k] = f;
  }
  return fields;
}

/** "src/content/posts" → "posts"; unique against `taken`. */
function collectionName(path: string, taken: Set<string>) {
  const parts = path.split("/").map((p) => p.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9_-]/g, "-").replace(/^(?=[0-9-])/, "_"));
  let name = parts.at(-1)!;
  for (let i = parts.length - 2; taken.has(name) && i >= 0; i--) name = `${parts[i]}-${name}`;
  for (let n = 2; taken.has(name); n++) name = `${parts.at(-1)}-${n}`;
  taken.add(name);
  return name;
}

const dirOf = (p: string) => p.slice(0, Math.max(0, p.lastIndexOf("/")));
const baseOf = (p: string) => p.slice(p.lastIndexOf("/") + 1);

/**
 * Infers a schema from content files (repo-relative paths, md/mdx/json; other files are ignored).
 * Returns the schema as JSON plus notes on what was guessed or left out.
 */
export function inferSchema(files: { path: string; content: string }[]): { schema: Record<string, unknown>; notes: string[] } {
  const notes: string[] = [];
  // dir → format → parsed files directly in it
  const byDir = new Map<string, Map<Format, { path: string; name: string; file: ParsedFile }[]>>();
  for (const { path, content } of files) {
    const m = path.match(/\.(md|mdx|json)$/);
    if (!m) continue;
    const format = m[1] as Format;
    let file: ParsedFile;
    try {
      file = parseFile(format, content);
    } catch (e) {
      notes.push(`${path}: skipped (${(e as Error).message})`);
      continue;
    }
    const dir = dirOf(path);
    const formats = byDir.get(dir) ?? byDir.set(dir, new Map()).get(dir)!;
    const list = formats.get(format) ?? formats.set(format, []).get(format)!;
    list.push({ path, name: baseOf(path).slice(0, -(format.length + 1)), file });
  }

  // Group into collections. `folder` layout: <path>/<locale>/<entry>, where every subfolder holding
  // files of that format is a locale and <path> itself holds none.
  const groups = new Map<string, { path: string; format: Format; layout: "folder" | "plain"; docs: Doc[] }>();
  const localeFolder = (dir: string, format: Format) => {
    const parent = dirOf(dir);
    if (!dir.includes("/") || !isLocale(baseOf(dir)) || byDir.get(parent)?.has(format)) return false;
    const siblings = [...byDir].filter(([d, f]) => dirOf(d) === parent && d !== parent && f.has(format));
    return siblings.every(([d]) => isLocale(baseOf(d)));
  };
  for (const [dir, formats] of byDir) {
    for (const [format, list] of formats) {
      const folder = localeFolder(dir, format);
      const path = folder ? dirOf(dir) : dir;
      if (!path) {
        notes.push(`${list.map((f) => f.path).join(", ")}: content files must be in a folder, skipped`);
        continue;
      }
      const key = `${path}\0${format}`;
      const g = groups.get(key) ?? groups.set(key, { path, format, layout: folder ? "folder" : "plain", docs: [] }).get(key)!;
      for (const f of list) g.docs.push({ path: f.path, entry: f.name, locale: folder ? baseOf(dir) : undefined, file: f.file });
    }
  }

  // Suffix layout: entry.<locale>.<ext> next to entry.<ext>.
  const suffixed = new Set<string>();
  for (const g of groups.values()) {
    if (g.layout !== "plain") continue;
    const names = new Set(g.docs.map((d) => d.entry));
    const split = (d: Doc) => {
      const dot = d.entry.lastIndexOf(".");
      return dot > 0 && isLocale(d.entry.slice(dot + 1)) && names.has(d.entry.slice(0, dot)) ? ([d.entry.slice(0, dot), d.entry.slice(dot + 1)] as const) : null;
    };
    if (!g.docs.some(split)) continue;
    suffixed.add(`${g.path}\0${g.format}`);
    for (const d of g.docs) {
      const s = split(d);
      if (s) [d.entry, d.locale] = s;
    }
  }

  // Inline layout: JSON keys whose values are { <locale>: value } maps.
  const localeMap = (v: unknown) => isObject(v) && Object.keys(v).length > 0 && Object.keys(v).every(isLocale);
  const inlineKeys = (format: Format, docs: Doc[]) => {
    if (format !== "json") return new Set<string>();
    const keys = new Set(docs.flatMap((d) => Object.keys(d.file.data)));
    return new Set([...keys].filter((k) => docs.some((d) => localeMap(d.file.data[k])) && docs.every((d) => d.file.data[k] == null || localeMap(d.file.data[k]))));
  };

  // Locales: every one seen; the default is "en" if present, else the most used.
  const counts = new Map<string, number>();
  const count = (l: string) => counts.set(l, (counts.get(l) ?? 0) + 1);
  for (const g of groups.values()) {
    for (const d of g.docs) if (d.locale) count(d.locale);
    for (const k of inlineKeys(g.format, g.docs)) for (const d of g.docs) if (isObject(d.file.data[k])) Object.keys(d.file.data[k]).forEach(count);
  }
  const ranked = [...counts].sort((a, b) => b[1] - a[1]).map(([l]) => l);
  const def = counts.has("en") || !ranked.length ? "en" : ranked[0]!;
  if (suffixed.size && def !== "en") notes.push(`default locale guessed as "${def}": files without a locale suffix are in that language`);
  for (const g of groups.values()) for (const d of g.docs) d.locale ??= def;
  const available = [def, ...ranked.filter((l) => l !== def).sort()];

  const collections: Record<string, unknown> = {};
  const taken = new Set<string>();
  for (const [key, g] of [...groups].sort(([a], [b]) => (a < b ? -1 : 1))) {
    // JSON files of one folder are one collection only if they look alike (share a key); otherwise each is a singleton.
    const common = g.docs.map((d) => new Set(Object.keys(d.file.data))).reduce((a, b) => new Set([...a].filter((k) => b.has(k))));
    const singletons = g.format === "json" && g.layout === "plain" && !suffixed.has(key) && (g.docs.length === 1 || common.size === 0);
    const parts = singletons ? g.docs.map((d) => ({ path: d.path, docs: [d], kind: "singleton" })) : [{ path: g.path, docs: g.docs, kind: "folder" }];

    for (const part of parts) {
      const name = collectionName(part.path, taken);
      const inline = inlineKeys(g.format, part.docs);
      const i18n = g.layout === "folder" ? "folder" : suffixed.has(key) ? "suffix" : inline.size ? "inline" : "none";
      // inline: one object per locale that has values, as the editor sees the entry
      const data = part.docs.flatMap((d) =>
        !inline.size
          ? [d.file.data]
          : available
              .filter((l) => l === def || [...inline].some((k) => isObject(d.file.data[k]) && l in d.file.data[k]))
              .map((l) => Object.fromEntries(Object.entries(d.file.data).map(([k, v]) => [k, inline.has(k) ? (isObject(v) ? v[l] : undefined) : v]))),
      );
      const fields = objectFields(data, name, notes);

      if (i18n === "inline") for (const k of inline) if (fields[k]) fields[k].localized = true;
      if (i18n === "folder" || i18n === "suffix") {
        // Shared only with proof: equal in every entry that has more than one locale.
        const byEntry = new Map<string, Doc[]>();
        for (const d of part.docs) byEntry.set(d.entry, [...(byEntry.get(d.entry) ?? []), d]);
        const multi = [...byEntry.values()].filter((ds) => ds.length > 1);
        for (const k of Object.keys(fields)) {
          const shared = multi.length > 0 && multi.every((ds) => ds.every((d) => deepEqual(d.file.data[k], ds[0]!.file.data[k])));
          if (!shared) fields[k]!.localized = true;
        }
      }
      if (g.format !== "json") {
        const body = ["body", "content", "markdown"].find((k) => !(k in fields))!;
        fields[body] = { type: "richtext", ...(i18n === "none" ? {} : { localized: true }) };
      }
      collections[name] = { kind: part.kind, path: part.path, format: g.format, i18n, fields };
    }
  }

  return { schema: { version: 1, locales: { default: def, available }, collections }, notes };
}
