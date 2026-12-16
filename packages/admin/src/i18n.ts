// ponytail: admin UI is English-only for now, so language names are too.
const names = new Intl.DisplayNames(["en"], { type: "language" });

/** "de" → "German"; falls back to the code. */
export function languageName(code: string): string {
  try {
    return names.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Label for a field without one: "pubDate" → "Pub date", "cover_image" → "Cover image". */
export const humanize = (key: string) => {
  const words = key.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[_-]+/g, " ").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};
