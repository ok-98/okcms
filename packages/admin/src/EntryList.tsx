import type { Collection } from "@okcms/core";
import { useEffect, useMemo, useState } from "react";
import type { FileChange } from "./App.tsx";
import { type ApiError, api, type EntrySummary } from "./api.ts";
import { languageName } from "./i18n.ts";
import { go, href } from "./router.ts";

/** Title typed in "New entry", picked up by the editor when it opens the new entry. */
export const pendingTitles = new Map<string, string>();

export const titleKey = (c: Collection) => Object.keys(c.fields).find((k) => c.fields[k]!.type === "string");

/** Letters that Unicode does not split into a base letter and an accent. */
const LETTERS: Record<string, string> = { ł: "l", ß: "ss", æ: "ae", œ: "oe", ø: "o", đ: "d", ð: "d", þ: "th", ı: "i" };

export const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[łßæœøđðþı]/g, (ch) => LETTERS[ch]!)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

export function EntryList({ name, collection, locales, changed, readOnly }: { name: string; collection: Collection; locales: string[]; changed?: FileChange; readOnly: boolean }) {
  const [entries, setEntries] = useState<EntrySummary[]>();
  const [error, setError] = useState<string>();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  const load = () =>
    api.list(name).then(
      (list) => {
        setEntries(list);
        setError(undefined);
      },
      (e: ApiError) => setError(e.message),
    );
  useEffect(() => void load(), [name, changed?.at]);
  const label = collection.label ?? name;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    // String(): a title can be a number in the file (title: 2024).
    return entries?.filter((e) => !q || e.entry.toLowerCase().includes(q) || String(e.title ?? "").toLowerCase().includes(q));
  }, [entries, query]);

  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">{label}</h1>
        {!creating && !readOnly && (
          <button className="primary" onClick={() => setCreating(true)}>
            New entry
          </button>
        )}
      </header>

      {creating && <NewEntry name={name} collection={collection} existing={new Set(entries?.map((e) => e.entry))} onCancel={() => setCreating(false)} />}

      {error && (
        <div className="notice notice-error" role="alert">
          <span>{error}</span>
          <button onClick={() => void load()}>Try again</button>
        </div>
      )}
      {!entries && !error && <p className="quiet">Loading…</p>}

      {entries && entries.length > 6 && (
        <div className="search">
          <input type="search" placeholder={`Search ${label.toLowerCase()}`} aria-label={`Search ${label}`} value={query} onChange={(e) => setQuery(e.target.value)} />
          <span className="quiet" role="status">
            {query.trim() ? `${shown!.length} of ${entries.length}` : `${entries.length} entries`}
          </span>
        </div>
      )}

      {entries?.length === 0 && !creating && <p className="lede">Nothing here yet.{!readOnly && " Create the first entry to get started."}</p>}
      {entries && entries.length > 0 && shown!.length === 0 && (
        <p className="lede">
          No entries match “{query.trim()}”.{" "}
          <button className="link" onClick={() => setQuery("")}>
            Clear search
          </button>
        </p>
      )}

      {shown && shown.length > 0 && (
        <ul className="entries">
          {shown.map((e) => (
            <li key={e.entry}>
              <a href={href("c", name, e.entry)}>
                <span className="entry-title">{e.title || e.entry}</span>
                <span className="entry-file">{e.entry}</span>
                {collection.i18n !== "none" && locales.length > 1 && (
                  <span className="entry-langs">
                    {locales.map((l) => {
                      const has = e.locales.includes(l);
                      const text = `${languageName(l)}${has ? "" : ": not translated"}`;
                      return (
                        <span key={l} className={`lang-code${has ? "" : " is-missing"}`} role="img" aria-label={text} title={text}>
                          {l}
                        </span>
                      );
                    })}
                  </span>
                )}
              </a>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function NewEntry({ name, collection, existing, onCancel }: { name: string; collection: Collection; existing: Set<string>; onCancel(): void }) {
  const [title, setTitle] = useState("");
  const [file, setFile] = useState("");
  const [fileTouched, setFileTouched] = useState(false);
  const slug = fileTouched ? file : slugify(title);
  const taken = existing.has(slug);
  const wellFormed = /^[a-z0-9][a-z0-9._-]*$/i.test(slug);
  const valid = wellFormed && !taken;
  // A title without Latin letters or digits gives no file name: say so instead of only disabling the button.
  const problem = taken
    ? "An entry with this file name already exists."
    : slug && !wellFormed
      ? "Use letters without accents, digits, dots, dashes and underscores, starting with a letter or digit."
      : !slug && title.trim()
        ? "Enter a file name for this entry."
        : undefined;
  const folder = collection.i18n === "folder" ? `${collection.path}/<language>` : collection.path;

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const key = titleKey(collection);
    if (key && title) pendingTitles.set(`${name}/${slug}`, title);
    go("c", name, slug);
  };

  return (
    <form className="new-entry" onSubmit={create} onKeyDown={(e) => e.key === "Escape" && onCancel()}>
      <label>
        Title
        <input className="input-text" autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is it called?" />
      </label>
      <label>
        File name
        <input
          value={slug}
          onChange={(e) => {
            setFileTouched(true);
            setFile(e.target.value);
          }}
          aria-invalid={!!problem}
          aria-describedby="new-entry-file"
        />
        <small id="new-entry-file" className={problem ? "field-error" : "quiet"} role={problem ? "alert" : undefined}>
          {problem ?? `Saved as ${folder}/${slug || "file-name"}.${collection.format}`}
        </small>
      </label>
      <div className="actions">
        <button className="primary" disabled={!valid}>
          Create entry
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}
