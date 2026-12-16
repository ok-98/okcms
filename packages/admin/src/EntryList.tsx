import type { Collection } from "@okcms/core";
import { useEffect, useMemo, useState } from "react";
import type { FileChange } from "./App.tsx";
import { api, type EntrySummary } from "./api.ts";
import { languageName } from "./i18n.ts";
import { go, href } from "./router.ts";

/** Title typed in "New entry", picked up by the editor when it opens the new entry. */
export const pendingTitles = new Map<string, string>();

export const titleKey = (c: Collection) => Object.keys(c.fields).find((k) => c.fields[k]!.type === "string");

export const slugify = (s: string) =>
  s
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 80);

export function EntryList({ name, collection, changed }: { name: string; collection: Collection; changed?: FileChange }) {
  const [entries, setEntries] = useState<EntrySummary[]>();
  const [query, setQuery] = useState("");
  const [creating, setCreating] = useState(false);
  useEffect(() => void api.list(name).then(setEntries), [name, changed?.at]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    return entries?.filter((e) => !q || e.entry.includes(q) || e.title?.toLowerCase().includes(q));
  }, [entries, query]);

  return (
    <div className="page">
      <header className="page-head">
        <h1 className="page-title">{collection.label ?? name}</h1>
        {!creating && (
          <button className="primary" onClick={() => setCreating(true)}>
            New entry
          </button>
        )}
      </header>

      {creating && <NewEntry name={name} collection={collection} existing={new Set(entries?.map((e) => e.entry))} onCancel={() => setCreating(false)} />}

      {entries && entries.length > 6 && <input className="search" type="search" placeholder={`Search ${(collection.label ?? name).toLowerCase()}`} value={query} onChange={(e) => setQuery(e.target.value)} />}

      {entries?.length === 0 && !creating && <p className="lede">Nothing here yet. Create the first entry to get started.</p>}

      <ul className="entries">
        {shown?.map((e) => (
          <li key={e.entry}>
            <a href={href("c", name, e.entry)}>
              <span className="entry-title">{e.title || e.entry}</span>
              <span className="entry-file">{e.entry}</span>
              {collection.i18n !== "none" && (
                <span className="entry-langs" aria-label={`Languages: ${e.locales.map(languageName).join(", ")}`}>
                  {e.locales.map((l) => (
                    <span key={l} className="lang-code">
                      {l}
                    </span>
                  ))}
                </span>
              )}
            </a>
          </li>
        ))}
      </ul>
    </div>
  );
}

function NewEntry({ name, collection, existing, onCancel }: { name: string; collection: Collection; existing: Set<string>; onCancel(): void }) {
  const [title, setTitle] = useState("");
  const [file, setFile] = useState("");
  const [fileTouched, setFileTouched] = useState(false);
  const slug = fileTouched ? file : slugify(title);
  const taken = existing.has(slug);
  const valid = /^[a-z0-9][a-z0-9._-]*$/i.test(slug) && !taken;

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const key = titleKey(collection);
    if (key && title) pendingTitles.set(`${name}/${slug}`, title);
    go("c", name, slug);
  };

  return (
    <form className="new-entry" onSubmit={create}>
      <label>
        Title
        <input autoFocus value={title} onChange={(e) => setTitle(e.target.value)} placeholder="What is it called?" />
      </label>
      <label>
        File name
        <input
          value={slug}
          onChange={(e) => {
            setFileTouched(true);
            setFile(e.target.value);
          }}
          aria-invalid={!valid && slug !== ""}
        />
        <small className="quiet">{taken ? "An entry with this file name already exists." : `Saved as ${collection.path}/…/${slug || "file-name"}.${collection.format}`}</small>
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
