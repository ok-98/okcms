import type { EntryData, Schema } from "./schema.ts";

/** Placeholders in a `page` address: {entry}, {locale} or a top-level field. */
export const PLACEHOLDER = /\{([^{}]*)\}/g;

/** Whether a valid address points to this machine. */
export const isLocalUrl = (url: string): boolean => ["localhost", "127.0.0.1", "[::1]"].includes(new URL(url).hostname);

/** https, or http on this machine; without credentials, query, hash or whitespace. A base path is fine. */
export function isSiteUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const u = new URL(value);
  return (u.protocol === "https:" || (u.protocol === "http:" && isLocalUrl(value))) && !u.username && !u.password && !/[?#\s]/.test(value);
}

/**
 * Address of an entry's page on the site, for the live preview.
 * `undefined`: no preview is configured for it. `missing`: the placeholder that has no usable value yet.
 */
export function pageUrl(schema: Schema, collection: string, entry: string, locale: string, data: EntryData): { url: string } | { missing: string } | undefined {
  const page = schema.collections[collection]?.page;
  const path = typeof page === "string" ? page : page?.[locale];
  if (!schema.siteUrl || !path) return undefined;

  let missing: string | undefined;
  const filled = path.replace(PLACEHOLDER, (_, name: string) => {
    const value = name === "entry" ? entry : name === "locale" ? locale : data[name];
    const segments = typeof value === "string" || typeof value === "number" ? String(value).replace(/^\/+|\/+$/g, "").split("/") : [""];
    if (segments.some((s) => s === "" || s === "." || s === "..")) missing ??= name;
    return segments.map(encodeURIComponent).join("/");
  });
  // Joined as text: new URL(path, base) would drop the site's base path.
  return missing === undefined ? { url: schema.siteUrl.replace(/\/+$/, "") + filled } : { missing };
}
