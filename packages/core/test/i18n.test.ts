import { describe, expect, test } from "vitest";
import { type Collection, entryPath, fromInline, parseEntryPath, sourceHashes, toInline, translationStatus, withSharedFields } from "../src/index.ts";

const locales = { default: "en", available: ["en", "de", "pl"] };
const fields: Collection["fields"] = {
  title: { type: "string", localized: true },
  body: { type: "richtext", localized: true },
  date: { type: "date" },
};
const col = (i18n: Collection["i18n"], kind: Collection["kind"] = "folder", format: Collection["format"] = "mdx"): Collection => ({
  kind,
  path: kind === "folder" ? "content/posts" : "data/settings.json",
  format,
  i18n,
  fields,
});

describe("entryPath / parseEntryPath", () => {
  test.each([
    ["folder", "en", "content/posts/en/hello.mdx"],
    ["folder", "de", "content/posts/de/hello.mdx"],
    ["suffix", "en", "content/posts/hello.mdx"],
    ["suffix", "de", "content/posts/hello.de.mdx"],
    ["none", "en", "content/posts/hello.mdx"],
  ] as const)("%s layout, %s", (layout, locale, path) => {
    expect(entryPath(col(layout), "hello", locale, locales)).toBe(path);
    expect(parseEntryPath(col(layout), path, locales)).toEqual({ entry: "hello", locale });
  });

  test("singletons", () => {
    expect(entryPath(col("folder", "singleton", "json"), "", "de", locales)).toBe("data/de/settings.json");
    expect(entryPath(col("suffix", "singleton", "json"), "", "pl", locales)).toBe("data/settings.pl.json");
    expect(entryPath(col("inline", "singleton", "json"), "", "pl", locales)).toBe("data/settings.json");
  });

  test("dots in entry names are not mistaken for locales", () => {
    expect(parseEntryPath(col("suffix"), "content/posts/v1.2.mdx", locales)).toEqual({ entry: "v1.2", locale: "en" });
    expect(parseEntryPath(col("suffix"), "content/posts/v1.2.de.mdx", locales)).toEqual({ entry: "v1.2", locale: "de" });
  });

  test("rejects foreign files and path tricks", () => {
    expect(parseEntryPath(col("folder"), "content/posts/fr/hello.mdx", locales)).toBeNull();
    expect(parseEntryPath(col("folder"), "content/posts/en/a/b.mdx", locales)).toBeNull();
    expect(parseEntryPath(col("none"), "content/other/x.mdx", locales)).toBeNull();
    expect(parseEntryPath(col("none"), "content/posts/x.md", locales)).toBeNull();
    expect(() => entryPath(col("none"), "../../etc/passwd", "en", locales)).toThrow();
    expect(() => entryPath(col("none"), "x", "fr", locales)).toThrow();
  });
});

describe("shared fields", () => {
  test("translation takes shared values from source, keeps its own localized values", () => {
    const c = col("folder");
    const out = withSharedFields(c, { title: "Hallo", date: "2020-01-01", siteOnly: 1 }, { title: "Hello", date: "2024-05-05" });
    expect(out).toEqual({ title: "Hallo", date: "2024-05-05", siteOnly: 1 });
  });

  test("inline layout round-trip", () => {
    const c = col("inline", "singleton", "json");
    const file = { title: { en: "Hello", de: "Hallo" }, date: "2024-01-01", extra: true };
    const per = fromInline(c, file, locales);
    expect(per).toEqual({
      en: { title: "Hello", date: "2024-01-01", extra: true },
      de: { title: "Hallo", date: "2024-01-01", extra: true },
      pl: { date: "2024-01-01", extra: true },
    });
    expect(toInline(c, per, locales)).toEqual(file);
  });
});

describe("translation status", () => {
  const c = col("folder");
  const source = { title: "Hello", body: "Text", date: "2024-01-01" };

  test("current → outdated when source changes", async () => {
    const recorded = await sourceHashes(c, source);
    const de = { title: "Hallo", body: "Text DE" };
    expect(await translationStatus(c, source, de, recorded)).toEqual({ title: "current", body: "current" });
    expect(await translationStatus(c, { ...source, title: "Hello!" }, de, recorded)).toEqual({ title: "outdated", body: "current" });
  });

  test("missing and unknown", async () => {
    expect(await translationStatus(c, source, { title: "Hallo" }, undefined)).toEqual({ title: "unknown", body: "missing" });
    expect(await translationStatus(c, source, undefined, undefined)).toEqual({ title: "missing", body: "missing" });
  });

  test("hashes ignore key order", async () => {
    const c2: Collection = { ...c, fields: { meta: { type: "custom", widget: "x", localized: true } } };
    expect(await sourceHashes(c2, { meta: { a: 1, b: 2 } })).toEqual(await sourceHashes(c2, { meta: { b: 2, a: 1 } }));
  });
});
