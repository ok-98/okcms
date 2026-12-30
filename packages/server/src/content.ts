import {
  type Collection,
  type EntryData,
  entryPath,
  fromInline,
  META_KEY,
  mergeBody,
  mdxCode,
  newFile,
  type ParsedFile,
  parseEntryPath,
  parseFile,
  parseSchema,
  type Schema,
  serializeFile,
  sourceHashes,
  toInline,
  type TranslationState,
  translationStatus,
  validateEntry,
  withSharedFields,
} from "@okcms/core";
import type { Backend } from "./backend.ts";

export const SCHEMA_PATH = ".okcms/schema.json";
/** Route placeholder for the single entry of a singleton collection. */
export const SINGLETON = "_";

export class NotFoundError extends Error {}
export class ValidationError extends Error {
  issues: { locale?: string; path: string; message: string }[];
  constructor(issues: { locale?: string; path: string; message: string }[]) {
    super(issues.map((i) => `${i.locale ? `[${i.locale}] ` : ""}${i.path}: ${i.message}`).join("; "));
    this.issues = issues;
  }
}

export interface EntrySummary {
  entry: string;
  title?: string;
  locales: string[];
}

export interface EntryView {
  entry: string;
  /** Field values per existing locale. For md/mdx the body is under the richtext field's key. */
  locales: Record<string, EntryData>;
  /** Versions the client saw, sent back on save for conflict detection. */
  shas: Record<string, string | null>;
  /** Per translation (non-default locale): state of each localized field. */
  status: Record<string, Record<string, TranslationState>>;
}

type Hashes = Record<string, string>;

const bodyKey = (c: Collection) => (c.format === "json" ? undefined : Object.keys(c.fields).find((k) => c.fields[k]!.type === "richtext"));
const isObject = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads and writes entries of one site through a Backend. Stateless apart from the schema cache. */
export class ContentService {
  private backend: Backend;
  private parsedSchema?: Promise<Schema>;
  /** One instance per request: the schema is read and parsed once. */
  constructor(backend: Backend) {
    this.backend = backend;
  }

  schema(): Promise<Schema> {
    return (this.parsedSchema ??= this.backend.readFile(SCHEMA_PATH).then((file) => {
      if (!file) throw new NotFoundError(`${SCHEMA_PATH} not found`);
      return parseSchema(this.schemaJson(file.content));
    }));
  }

  /** schema.json as written (no defaults filled in), for the schema builder. null if missing. */
  async rawSchema(): Promise<{ schema: unknown; sha: string | null }> {
    const file = await this.backend.readFile(SCHEMA_PATH);
    if (!file) return { schema: null, sha: null };
    return { schema: this.schemaJson(file.content), sha: file.sha };
  }

  private schemaJson(content: string): unknown {
    try {
      return JSON.parse(content);
    } catch (e) {
      throw new ValidationError([{ path: "", message: `${SCHEMA_PATH} is not valid JSON: ${(e as Error).message}` }]);
    }
  }

  /** Validates and writes schema.json, keeping the file's key order and indentation. */
  async saveSchema(raw: unknown, baseSha: string | null) {
    parseSchema(raw); // throws ZodError → 422 with issue paths
    const file = await this.backend.readFile(SCHEMA_PATH);
    let parsed: ParsedFile;
    try {
      parsed = file ? parseFile("json", file.content) : newFile("json");
    } catch {
      parsed = newFile("json"); // unreadable file is replaced as a whole
    }
    const content = serializeFile(parsed, raw as EntryData);
    if (file && content === file.content) return { changed: [] as string[] };
    await this.backend.commit({ changes: [{ path: SCHEMA_PATH, content }], message: "okcms: update schema", baseShas: { [SCHEMA_PATH]: baseSha } });
    this.parsedSchema = undefined;
    return { changed: [SCHEMA_PATH] };
  }

  private async collection(name: string): Promise<[Schema, Collection]> {
    const schema = await this.schema();
    const c = schema.collections[name];
    if (!c) throw new NotFoundError(`Unknown collection "${name}"`);
    return [schema, c];
  }

  // ponytail: reads every file of the collection; fine on disk, GitHub mode adds a cache (M4).
  async list(collection: string): Promise<EntrySummary[]> {
    const [schema, c] = await this.collection(collection);
    if (c.kind === "singleton") {
      const view = await this.get(collection, SINGLETON);
      return [{ entry: SINGLETON, title: c.label ?? collection, locales: Object.keys(view.locales) }];
    }
    const byEntry = new Map<string, string[]>();
    for (const path of await this.backend.listFiles(c.path)) {
      const hit = parseEntryPath(c, path, schema.locales);
      if (hit) byEntry.set(hit.entry, [...(byEntry.get(hit.entry) ?? []), hit.locale]);
    }
    const titleKey = Object.keys(c.fields).find((k) => c.fields[k]!.type === "string");
    // In parallel, so a remote backend can batch the reads.
    const out: EntrySummary[] = await Promise.all(
      [...byEntry].map(async ([entry, locales]) => {
        const view = await this.get(collection, entry);
        const data = view.locales[schema.locales.default] ?? Object.values(view.locales)[0];
        return { entry, title: titleKey ? (data?.[titleKey] as string | undefined) : undefined, locales: c.i18n === "inline" ? Object.keys(view.locales) : locales };
      }),
    );
    return out.sort((a, b) => a.entry.localeCompare(b.entry, "en", { numeric: true }));
  }

  async get(collection: string, entry: string): Promise<EntryView> {
    const [schema, c] = await this.collection(collection);
    const files = await this.readFiles(schema, c, entry);
    if (!Object.values(files.parsed).some(Boolean)) throw new NotFoundError(`Entry "${entry}" not found`);
    const view: EntryView = { entry, locales: files.data, shas: files.shas, status: {} };
    const source = files.data[schema.locales.default];
    for (const [locale, data] of Object.entries(files.data)) {
      if (locale !== schema.locales.default && source) view.status[locale] = await translationStatus(c, source, data, files.meta[locale]);
    }
    return view;
  }

  /**
   * Saves the submitted locales of an entry (creating it if new). Shared fields of the default
   * locale are copied into every existing translation in the same commit.
   */
  /** `media`: uploaded files committed with the entry (git media libraries); they must not exist yet. */
  async save(
    collection: string,
    entry: string,
    input: Record<string, EntryData>,
    baseShas: Record<string, string | null> = {},
    author?: { name: string; email: string },
    media: { path: string; content: Uint8Array }[] = [],
    /** False for editors: they may keep MDX code that is already in the entry, not add new code. */
    allowCode = true,
  ) {
    const [schema, c] = await this.collection(collection);
    const { default: def, available } = schema.locales;
    for (const locale of Object.keys(input)) if (!available.includes(locale) || (c.i18n === "none" && locale !== def)) throw new ValidationError([{ path: "", locale, message: "locale not allowed here" }]);

    const files = await this.readFiles(schema, c, entry);
    const next: Record<string, EntryData> = {};
    for (const locale of available) {
      const data = input[locale] ?? files.data[locale];
      if (data) next[locale] = data;
    }
    const source = next[def];
    if (!source) throw new ValidationError([{ locale: def, path: "", message: "the default locale must exist before translations" }]);
    for (const locale of Object.keys(next)) if (locale !== def) next[locale] = withSharedFields(c, next[locale]!, source);

    const issues: ValidationError["issues"] = [];
    for (const locale of Object.keys(input)) {
      const r = validateEntry(c, next[locale]!);
      if (!r.success) for (const i of r.error.issues) issues.push({ locale, path: i.path.join("."), message: i.message });
    }
    if (issues.length) throw new ValidationError(issues);

    // Saving a translation confirms it against the current source.
    const hashes = await sourceHashes(c, source);
    const meta: Record<string, Hashes> = {};
    for (const locale of Object.keys(next)) {
      if (locale === def) continue;
      const m = input[locale] ? hashes : files.meta[locale];
      if (m) meta[locale] = m;
    }

    const changes: { path: string; content: string }[] = [];
    const keys = Object.keys(c.fields);
    const order = (k: string) => (k === META_KEY ? Infinity : keys.includes(k) ? keys.indexOf(k) : keys.length);
    const write = (path: string, parsed: ParsedFile | undefined, data: EntryData, body?: string) => {
      const file = parsed ?? newFile(c.format);
      // New files list fields in schema order (existing files keep their own order).
      if (!parsed) data = Object.fromEntries(Object.entries(data).sort(([a], [b]) => order(a) - order(b)));
      const content = serializeFile(file, data, body);
      if (!parsed || content !== serializeFile(file, file.data)) changes.push({ path, content });
    };

    if (c.i18n === "inline") {
      const path = entryPath(c, entry, def, schema.locales);
      const data = toInline(c, next, schema.locales);
      if (Object.keys(meta).length) data[META_KEY] = { from: meta };
      write(path, files.parsed[def], data);
    } else {
      const bk = bodyKey(c);
      for (const [locale, values] of Object.entries(next)) {
        const parsed = files.parsed[locale];
        const data: EntryData = { ...values };
        // Keys the schema doesn't know about stay in the file even if the client didn't echo them.
        for (const [k, v] of Object.entries(parsed?.data ?? {})) if (!(k in c.fields) && k !== META_KEY && !(k in data)) data[k] = v;
        delete data[META_KEY];
        if (meta[locale]) data[META_KEY] = { from: meta[locale] };
        let body: string | undefined;
        if (bk) {
          const edited = typeof data[bk] === "string" ? (data[bk] as string) : "";
          delete data[bk];
          try {
            body = mergeBody(parsed?.body ?? "", edited, { mdx: c.format === "mdx" });
          } catch (e) {
            throw new ValidationError([{ locale, path: bk, message: (e as Error).message }]);
          }
          // MDX code runs when the site builds (often in CI with secrets): only admins may add it.
          // Code already in any locale of this entry stays allowed, so translations can copy it.
          // An untouched body has no new code (and one that doesn't parse can't be checked).
          if (!allowCode && c.format === "mdx" && !(parsed && body === parsed.body)) {
            const codeIn = (text = "") => {
              try {
                return [...mdxCode(text)];
              } catch {
                return []; // broken file: none of its code counts as known
              }
            };
            const known = new Set(Object.values(files.parsed).flatMap((p) => codeIn(p?.body)));
            if ([...mdxCode(body)].some((code) => !known.has(code)))
              throw new ValidationError([{ locale, path: bk, message: "Only admins can add import/export or {expressions}: they run as code when the site is built" }]);
          }
        }
        write(entryPath(c, entry, locale, schema.locales), parsed, data, body);
      }
    }

    if (!changes.length && !media.length) return { changed: [] as string[] };
    await this.backend.commit({
      changes: [...changes, ...media],
      message: `okcms: update ${collection}/${entry}`,
      author,
      baseShas: {
        ...Object.fromEntries(changes.map(({ path }) => [path, path in baseShas ? baseShas[path]! : (files.shas[path] ?? null)])),
        ...Object.fromEntries(media.map(({ path }) => [path, null])),
      },
    });
    return { changed: [...changes, ...media].map((ch) => ch.path) };
  }

  /** Deletes an entry with all its translations, or only the translation `locale`. Media files stay. */
  async remove(collection: string, entry: string, locale?: string, baseShas: Record<string, string | null> = {}, author?: { name: string; email: string }) {
    const [schema, c] = await this.collection(collection);
    const { default: def } = schema.locales;
    // The site reads a singleton's file by name, and translations can't exist without their source.
    if (!locale && c.kind === "singleton") throw new ValidationError([{ path: "", message: "a singleton cannot be deleted" }]);
    if (locale === def) throw new ValidationError([{ path: "", locale, message: "the default locale can only be deleted with the whole entry" }]);

    const files = await this.readFiles(schema, c, entry);
    const locales = Object.keys(files.data).filter((l) => !locale || l === locale);
    if (!locales.length) throw new NotFoundError(locale ? `Entry "${entry}" has no translation "${locale}"` : `Entry "${entry}" not found`);

    const changes: { path: string; content: string | null }[] = [];
    if (locale && c.i18n === "inline") {
      const parsed = files.parsed[def]!;
      const data = structuredClone(parsed.data);
      const drop = (parent: Record<string, any>, key: string) => {
        if (!isObject(parent[key])) return;
        delete parent[key][locale];
        if (!Object.keys(parent[key]).length) delete parent[key];
      };
      for (const k of Object.keys(c.fields)) if (c.fields[k]!.localized) drop(data, k);
      if (isObject(data[META_KEY])) {
        drop(data[META_KEY], "from");
        if (!Object.keys(data[META_KEY]).length) delete data[META_KEY];
      }
      changes.push({ path: entryPath(c, entry, def, schema.locales), content: serializeFile(parsed, data) });
    } else {
      // Inline locales share one file.
      for (const path of new Set(locales.map((l) => entryPath(c, entry, l, schema.locales)))) changes.push({ path, content: null });
    }

    await this.backend.commit({
      changes,
      message: locale ? `okcms: delete ${locale} translation of ${collection}/${entry}` : `okcms: delete ${collection}/${entry}`,
      author,
      baseShas: Object.fromEntries(changes.map(({ path }) => [path, path in baseShas ? baseShas[path]! : files.shas[path]!])),
    });
    return { changed: changes.map((ch) => ch.path) };
  }

  /** Loads the files of an entry for all locales, as logical per-locale data. */
  private async readFiles(schema: Schema, c: Collection, entry: string) {
    if (c.kind === "folder" && entry === SINGLETON) throw new NotFoundError("Not a singleton collection");
    const { default: def, available } = schema.locales;
    const out = {
      parsed: {} as Record<string, ParsedFile | undefined>,
      data: {} as Record<string, EntryData>,
      meta: {} as Record<string, Hashes | undefined>,
      shas: {} as Record<string, string | null>,
    };
    const load = async (path: string) => {
      const file = await this.backend.readFile(path);
      out.shas[path] = file?.sha ?? null;
      return file && parseFile(c.format, file.content);
    };

    if (c.i18n === "inline" || c.i18n === "none") {
      const parsed = await load(entryPath(c, entry, def, schema.locales));
      if (!parsed) return out;
      out.parsed[def] = parsed;
      if (c.i18n === "none") {
        out.data[def] = this.logical(c, parsed);
        return out;
      }
      const from = isObject(parsed.data[META_KEY]) ? parsed.data[META_KEY].from : undefined;
      for (const [locale, data] of Object.entries(fromInline(c, parsed.data, schema.locales))) {
        const hasValues = locale === def || Object.keys(c.fields).some((k) => c.fields[k]!.localized && data[k] !== undefined);
        if (!hasValues) continue;
        out.data[locale] = data;
        out.meta[locale] = isObject(from?.[locale]) ? from[locale] : undefined;
      }
      return out;
    }

    const paths = available.map((locale) => entryPath(c, entry, locale, schema.locales));
    for (const p of paths) out.shas[p] = null; // keys in locale order, whatever order the reads finish in
    const all = await Promise.all(paths.map(load));
    for (const [i, locale] of available.entries()) {
      const parsed = all[i];
      if (!parsed) continue;
      out.parsed[locale] = parsed;
      out.data[locale] = this.logical(c, parsed);
      const m = parsed.data[META_KEY];
      out.meta[locale] = isObject(m) && isObject(m.from) ? m.from : undefined;
    }
    return out;
  }

  /** File data → field values: drops okcms metadata, puts the md/mdx body under its field key. */
  private logical(c: Collection, parsed: ParsedFile): EntryData {
    const data = { ...parsed.data };
    delete data[META_KEY];
    const bk = bodyKey(c);
    if (bk) data[bk] = parsed.body;
    return data;
  }
}
