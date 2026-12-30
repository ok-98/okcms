import { z } from "zod";
import { isSiteUrl, PLACEHOLDER } from "./preview.ts";

/** Key reserved for okcms metadata inside entry files (translation hashes etc.). */
export const META_KEY = "_okcms";

interface FieldBase {
  label?: string;
  help?: string;
  required?: boolean;
  hidden?: boolean;
  /** Edited per locale. Only meaningful on top-level fields. */
  localized?: boolean;
  default?: unknown;
}

export type Field = FieldBase &
  (
    | { type: "string" | "text" | "url" | "date" | "datetime" | "boolean" }
    | { type: "slug"; from?: string }
    | { type: "number"; min?: number; max?: number }
    | { type: "select" | "multiselect"; options: string[] }
    | { type: "image" | "file"; library: string }
    | { type: "reference"; collection: string }
    | { type: "object"; fields: Record<string, Field> }
    | { type: "list"; of: Field; min?: number; max?: number }
    | { type: "richtext"; components?: string[] }
    | { type: "custom"; widget: string }
  );

export type FieldType = Field["type"];
export type Format = "md" | "mdx" | "json";
export type I18nLayout = "folder" | "suffix" | "inline" | "none";

export interface Collection {
  label?: string;
  kind: "folder" | "singleton";
  /** Directory for `folder` collections, file path (without locale parts) for singletons. */
  path: string;
  format: Format;
  i18n: I18nLayout;
  /** Path of an entry's page on the site, for the live preview: one for all languages, or one per language. */
  page?: string | Record<string, string>;
  fields: Record<string, Field>;
}

export interface Locales {
  default: string;
  available: string[];
}

export interface Schema {
  version: 1;
  /** Address of the published site, for the live preview. */
  siteUrl?: string;
  locales: Locales;
  media: Record<string, { adapter: "git" | "s3" | "http"; [option: string]: unknown }>;
  plugins: string[];
  collections: Record<string, Collection>;
  components: Record<string, { props: Record<string, Field>; children?: boolean }>;
}

// ---------------------------------------------------------------------------
// Meta-validation of .okcms/schema.json (it is edited by humans and the UI).

const name = z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]*$/, "use letters, digits, _ or -");

const base = {
  label: z.string().optional(),
  help: z.string().optional(),
  required: z.boolean().optional(),
  hidden: z.boolean().optional(),
  localized: z.boolean().optional(),
  default: z.unknown().optional(),
};

const fieldMap = (): z.ZodType<Record<string, Field>> => z.record(name, FieldDef);

export const FieldDef: z.ZodType<Field> = z.lazy(() =>
  z.union([
    z.strictObject({ ...base, type: z.enum(["string", "text", "url", "date", "datetime", "boolean"]) }),
    z.strictObject({ ...base, type: z.literal("slug"), from: z.string().optional() }),
    z.strictObject({ ...base, type: z.literal("number"), min: z.number().optional(), max: z.number().optional() }),
    z.strictObject({ ...base, type: z.enum(["select", "multiselect"]), options: z.array(z.string()).min(1) }),
    z.strictObject({ ...base, type: z.enum(["image", "file"]), library: z.string() }),
    z.strictObject({ ...base, type: z.literal("reference"), collection: z.string() }),
    z.strictObject({ ...base, type: z.literal("object"), fields: fieldMap() }),
    z.strictObject({ ...base, type: z.literal("list"), of: FieldDef, min: z.number().int().optional(), max: z.number().int().optional() }),
    z.strictObject({ ...base, type: z.literal("richtext"), components: z.array(z.string()).optional() }),
    z.strictObject({ ...base, type: z.literal("custom"), widget: z.string() }),
  ]),
);

const CollectionDef = z.strictObject({
  label: z.string().optional(),
  kind: z.enum(["folder", "singleton"]),
  path: z.string().min(1).refine((p) => !p.startsWith("/") && !p.split("/").includes(".."), "must be a relative path inside the repo"),
  format: z.enum(["md", "mdx", "json"]),
  i18n: z.enum(["folder", "suffix", "inline", "none"]).default("none"),
  page: z.union([z.string(), z.record(z.string(), z.string())]).optional(),
  fields: fieldMap(),
});

const SchemaDef = z.strictObject({
  $schema: z.string().optional(),
  version: z.literal(1),
  siteUrl: z.string().refine(isSiteUrl, "must be the site's https:// address (http:// only for localhost)").optional(),
  locales: z.strictObject({ default: z.string(), available: z.array(z.string()).min(1) }).default({ default: "en", available: ["en"] }),
  media: z.record(name, z.looseObject({ adapter: z.enum(["git", "s3", "http"]) })).default({}),
  plugins: z.array(z.string()).default([]),
  collections: z.record(name, CollectionDef),
  components: z.record(name, z.strictObject({ props: fieldMap(), children: z.boolean().optional() })).default({}),
});

/** Parses and cross-checks a schema.json value. Throws a ZodError listing every problem. */
export function parseSchema(input: unknown): Schema {
  return SchemaDef.superRefine((s, ctx) => {
    const issue = (path: (string | number)[], message: string) => ctx.addIssue({ code: "custom", path, message });

    if (!s.locales.available.includes(s.locales.default)) issue(["locales", "default"], "default locale must be in available");

    for (const [cName, c] of Object.entries(s.collections)) {
      const at = (...p: (string | number)[]) => ["collections", cName, ...p];
      if (c.i18n === "inline" && c.format !== "json") issue(at("i18n"), "inline layout needs format json");
      if (META_KEY in c.fields) issue(at("fields", META_KEY), `${META_KEY} is reserved`);

      for (const [locale, path] of typeof c.page === "string" ? [["", c.page]] : Object.entries(c.page ?? {})) {
        const here = locale ? at("page", locale!) : at("page");
        if (locale && !s.locales.available.includes(locale)) issue(here, `unknown language "${locale}"`);
        else if (!path!.startsWith("/")) issue(here, "must start with /");
        else
          for (const [, name] of path!.matchAll(PLACEHOLDER)) {
            if (c.kind === "singleton" && name === "entry") issue(here, "a single entry has no {entry}");
            else if (name !== "entry" && name !== "locale" && !Object.hasOwn(c.fields, name!)) issue(here, `{${name}} is not a field of this collection`);
          }
      }

      const richtext = Object.entries(c.fields).filter(([, f]) => f.type === "richtext");
      if (c.format !== "json" && richtext.length > 1) issue(at("fields"), "md/mdx collections can have only one richtext (body) field");

      walkFields(c.fields, (f, path) => {
        if (f.localized && path.length > 1) issue(at("fields", ...path, "localized"), "only top-level fields can be localized");
        if ((f.type === "image" || f.type === "file") && !(f.library in s.media)) issue(at("fields", ...path, "library"), `unknown media library "${f.library}"`);
        if (f.type === "reference" && !(f.collection in s.collections)) issue(at("fields", ...path, "collection"), `unknown collection "${f.collection}"`);
        if (f.type === "richtext") for (const comp of f.components ?? []) if (!(comp in s.components)) issue(at("fields", ...path, "components"), `unknown component "${comp}"`);
        if (f.type === "richtext" && c.format !== "json" && path.length > 1) issue(at("fields", ...path), "richtext body must be a top-level field");
      });
    }
  }).parse(input) as Schema;
}

function walkFields(fields: Record<string, Field>, visit: (f: Field, path: string[]) => void, prefix: string[] = []) {
  for (const [key, f] of Object.entries(fields)) {
    const path = [...prefix, key];
    visit(f, path);
    if (f.type === "object") walkFields(f.fields, visit, path);
    if (f.type === "list") walkFields({ "*": f.of }, visit, path);
  }
}

// ---------------------------------------------------------------------------
// Entry validation: one locale's field values.

const isUrl = (v: string) => v.startsWith("/") || v.startsWith("#") || URL.canParse(v);

function fieldValidator(f: Field): z.ZodType {
  let v: z.ZodType;
  switch (f.type) {
    case "string":
    case "text":
    case "slug":
    case "richtext":
    case "image":
    case "file":
    case "reference":
      v = f.required ? z.string("enter a value").min(1, "enter a value") : z.string("must be text");
      break;
    case "url":
      v = z.string("enter a link").refine(isUrl, "must be a full address (https://…) or start with / or #");
      break;
    case "date":
      v = z.iso.date("enter a date (YYYY-MM-DD)");
      break;
    case "datetime":
      v = z.iso.datetime({ offset: true, local: true, error: "enter a date and time" });
      break;
    case "number": {
      let n = z.number("enter a number");
      if (f.min !== undefined) n = n.min(f.min, `must be at least ${f.min}`);
      if (f.max !== undefined) n = n.max(f.max, `must be at most ${f.max}`);
      v = n;
      break;
    }
    case "boolean":
      v = z.boolean("must be yes or no (true or false)");
      break;
    case "select":
      v = z.enum(f.options as [string, ...string[]], `choose one of: ${f.options.join(", ")}`);
      break;
    case "multiselect":
      v = z.array(z.enum(f.options as [string, ...string[]], `choose only from: ${f.options.join(", ")}`), "make a choice");
      break;
    case "object":
      v = objectValidator(f.fields);
      break;
    case "list": {
      let a = z.array(fieldValidator(f.of), "must be a list");
      if (f.min !== undefined) a = a.min(f.min, `add at least ${f.min === 1 ? "1 item" : `${f.min} items`}`);
      if (f.max !== undefined) a = a.max(f.max, `no more than ${f.max === 1 ? "1 item" : `${f.max} items`}`);
      v = a;
      break;
    }
    case "custom":
      v = z.unknown();
      break;
  }
  return f.required ? v : v.nullish();
}

/** Unknown keys pass through untouched: files may carry data the site uses but the schema doesn't model. */
function objectValidator(fields: Record<string, Field>) {
  return z.looseObject(Object.fromEntries(Object.entries(fields).map(([k, f]) => [k, fieldValidator(f)])));
}

export type EntryData = Record<string, unknown>;

/** Validates the values of one entry in one locale. */
export function validateEntry(collection: Collection, data: EntryData) {
  return objectValidator(collection.fields).safeParse(data);
}
