import type { Collection, EntryData, Locales } from "./schema.ts";
import { META_KEY } from "./schema.ts";

// ---------------------------------------------------------------------------
// Paths

/** Invalid entry name or locale: a client error, never a server bug. */
export class PathError extends Error {}

const ENTRY_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

function assertLocale(locale: string, locales: Locales) {
  if (!locales.available.includes(locale)) throw new PathError(`Unknown locale "${locale}"`);
}

/** Splits "dir/name.ext" into ["dir", "name"]; ext is the collection format. */
function splitFile(path: string): [dir: string, name: string] {
  const slash = path.lastIndexOf("/");
  const file = path.slice(slash + 1);
  const dot = file.lastIndexOf(".");
  return [slash === -1 ? "" : path.slice(0, slash), dot === -1 ? file : file.slice(0, dot)];
}

const join = (...parts: string[]) => parts.filter(Boolean).join("/");

/**
 * Repo path of an entry in a locale.
 * For singletons `entry` is ignored and `collection.path` is the file path.
 */
export function entryPath(c: Collection, entry: string, locale: string, locales: Locales): string {
  assertLocale(locale, locales);
  let dir: string;
  let name: string;
  if (c.kind === "singleton") [dir, name] = splitFile(c.path);
  else {
    if (!ENTRY_NAME.test(entry)) throw new PathError(`Invalid entry name "${entry}"`);
    [dir, name] = [c.path, entry];
  }
  const isDefault = locale === locales.default;
  switch (c.i18n) {
    case "folder":
      return join(dir, locale, `${name}.${c.format}`);
    case "suffix":
      return join(dir, isDefault ? `${name}.${c.format}` : `${name}.${locale}.${c.format}`);
    case "inline":
    case "none":
      return join(dir, `${name}.${c.format}`);
  }
}

/** Reverse of entryPath for folder collections. Returns null if the file is not an entry of `c`. */
export function parseEntryPath(c: Collection, path: string, locales: Locales): { entry: string; locale: string } | null {
  if (c.kind !== "folder" || !path.startsWith(c.path + "/") || !path.endsWith(`.${c.format}`)) return null;
  const parts = path.slice(c.path.length + 1, -(c.format.length + 1)).split("/");

  if (c.i18n === "folder") {
    const [locale, entry, ...rest] = parts;
    if (rest.length || !locale || !entry || !locales.available.includes(locale) || !ENTRY_NAME.test(entry)) return null;
    return { entry, locale };
  }
  if (parts.length !== 1 || !ENTRY_NAME.test(parts[0]!)) return null;
  const name = parts[0]!;
  if (c.i18n === "suffix") {
    const dot = name.lastIndexOf(".");
    const suffix = dot === -1 ? "" : name.slice(dot + 1);
    if (suffix !== locales.default && locales.available.includes(suffix)) return { entry: name.slice(0, dot), locale: suffix };
  }
  return { entry: name, locale: locales.default };
}

// ---------------------------------------------------------------------------
// Shared vs localized fields

export const localizedKeys = (c: Collection) => Object.keys(c.fields).filter((k) => c.fields[k]!.localized);

/**
 * Copies shared (non-localized) values from the default-locale entry into a translation.
 * Unknown keys of the translation and its own localized values are kept.
 */
export function withSharedFields(c: Collection, translation: EntryData, source: EntryData): EntryData {
  const out = { ...translation };
  for (const [k, f] of Object.entries(c.fields)) {
    if (f.localized) continue;
    if (k in source) out[k] = source[k];
    else delete out[k];
  }
  return out;
}

/** inline layout: { title: { en, de }, date } → { en: { title, date }, de: { title, date } } */
export function fromInline(c: Collection, data: EntryData, locales: Locales): Record<string, EntryData> {
  const localized = new Set(localizedKeys(c));
  const out: Record<string, EntryData> = {};
  for (const locale of locales.available) {
    const entry: EntryData = {};
    for (const [k, v] of Object.entries(data)) {
      if (k === META_KEY) continue;
      if (!localized.has(k)) entry[k] = v;
      else if (v && typeof v === "object" && !Array.isArray(v) && locale in v) entry[k] = (v as Record<string, unknown>)[locale];
    }
    out[locale] = entry;
  }
  return out;
}

/** inline layout: inverse of fromInline. Shared values come from the default locale. */
export function toInline(c: Collection, perLocale: Record<string, EntryData>, locales: Locales): EntryData {
  const localized = new Set(localizedKeys(c));
  const out: EntryData = { ...perLocale[locales.default] };
  for (const k of localized) {
    const values: Record<string, unknown> = {};
    for (const locale of locales.available) {
      const v = perLocale[locale]?.[k];
      if (v !== undefined) values[locale] = v;
    }
    if (Object.keys(values).length) out[k] = values;
    else delete out[k];
  }
  return out;
}

// ---------------------------------------------------------------------------
// Outdated-translation tracking

const stable = (v: unknown): string =>
  JSON.stringify(v, (_k, x) => (x && typeof x === "object" && !Array.isArray(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => a.localeCompare(b))) : x));

/** Short content hash (8 hex chars of SHA-256). Runs in browsers, Node and Workers. */
export async function hashValue(value: unknown): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(stable(value)));
  return Array.from(new Uint8Array(digest).slice(0, 4), (b) => b.toString(16).padStart(2, "0")).join("");
}

/** Hashes of the source's localized values, stored in a translation when it is saved. */
export async function sourceHashes(c: Collection, source: EntryData): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const k of localizedKeys(c)) if (source[k] != null) out[k] = await hashValue(source[k]);
  return out;
}

export type TranslationState = "current" | "outdated" | "missing" | "unknown";

/**
 * Per localized field: is the translation up to date with the source?
 * `recorded` = hashes saved with the translation (see sourceHashes); "unknown" when none was recorded.
 */
export async function translationStatus(
  c: Collection,
  source: EntryData,
  translation: EntryData | undefined,
  recorded: Record<string, string> | undefined,
): Promise<Record<string, TranslationState>> {
  const now = await sourceHashes(c, source);
  const out: Record<string, TranslationState> = {};
  for (const k of localizedKeys(c)) {
    if (source[k] == null) continue;
    if (translation?.[k] == null || translation[k] === "") out[k] = "missing";
    else if (!recorded?.[k]) out[k] = "unknown";
    else out[k] = recorded[k] === now[k] ? "current" : "outdated";
  }
  return out;
}
