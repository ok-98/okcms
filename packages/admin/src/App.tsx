import type { Collection, EntryData, Schema } from "@okcms/core";
import { useCallback, useEffect, useState } from "react";
import { ApiError, api, BASE, type EntrySummary, type EntryView, type Issue } from "./api.ts";
import { FieldInput } from "./FieldInput.tsx";

/** Hash routes: #/<collection>[/<entry>[/<locale>]] */
function useRoute() {
  const parse = () => location.hash.replace(/^#\/?/, "").split("/").map(decodeURIComponent);
  const [route, setRoute] = useState(parse);
  useEffect(() => {
    const on = () => setRoute(parse());
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route as [string?, string?, string?];
}
const go = (...parts: string[]) => (location.hash = "/" + parts.map(encodeURIComponent).join("/"));

/** Paths changed on disk (local dev), pushed by the server. */
function useFileChanges(onChange: (path: string) => void) {
  useEffect(() => {
    const es = new EventSource(`${BASE}/events`);
    es.addEventListener("change", (e) => onChange((e as MessageEvent).data));
    return () => es.close();
  }, [onChange]);
}

export function App() {
  const [schema, setSchema] = useState<Schema>();
  const [error, setError] = useState<string>();
  const [changed, setChanged] = useState<{ path: string; at: number }>();
  const [collection, entry, locale] = useRoute();

  const loadSchema = useCallback(() => api.schema().then(setSchema, (e: ApiError) => setError(e.body.issues ? JSON.stringify(e.body.issues, null, 2) : e.message)), []);
  useEffect(() => void loadSchema(), [loadSchema]);
  useFileChanges(
    useCallback(
      (path: string) => {
        if (path === ".okcms/schema.json") loadSchema();
        setChanged({ path, at: Date.now() });
      },
      [loadSchema],
    ),
  );

  if (error) return <pre className="error">Schema error:{"\n" + error}</pre>;
  if (!schema) return <p className="muted pad">Loading…</p>;
  const c = collection ? schema.collections[collection] : undefined;

  return (
    <div className="layout">
      <nav>
        <h1>okcms</h1>
        {Object.entries(schema.collections).map(([name, col]) => (
          <a key={name} href={`#/${name}${col.kind === "singleton" ? "/_" : ""}`} className={name === collection ? "active" : ""}>
            {col.label ?? name}
          </a>
        ))}
      </nav>
      <main>
        {!c && <p className="muted">Pick a collection.</p>}
        {c && collection && !entry && <EntryList name={collection} collection={c} changed={changed} />}
        {c && collection && entry && <EntryEditor key={`${collection}/${entry}`} schema={schema} name={collection} collection={c} entry={entry} locale={locale ?? schema.locales.default} changed={changed} />}
      </main>
    </div>
  );
}

function EntryList({ name, collection, changed }: { name: string; collection: Collection; changed?: { at: number } }) {
  const [entries, setEntries] = useState<EntrySummary[]>();
  useEffect(() => void api.list(name).then(setEntries), [name, changed?.at]);
  const create = () => {
    const slug = prompt("Entry name (used as file name), e.g. my-first-post")?.trim();
    if (slug) go(name, slug);
  };
  return (
    <>
      <header>
        <h2>{collection.label ?? name}</h2>
        <button onClick={create}>New entry</button>
      </header>
      <table>
        <tbody>
          {entries?.map((e) => (
            <tr key={e.entry} onClick={() => go(name, e.entry)}>
              <td>{e.title ?? <span className="muted">{e.entry}</span>}</td>
              <td className="muted">{e.entry}</td>
              <td>
                {e.locales.map((l) => (
                  <span key={l} className="chip">
                    {l}
                  </span>
                ))}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      {entries?.length === 0 && <p className="muted">No entries yet.</p>}
    </>
  );
}

interface EditorProps {
  schema: Schema;
  name: string;
  collection: Collection;
  entry: string;
  locale: string;
  changed?: { path: string; at: number };
}

function EntryEditor({ schema, name, collection, entry, locale, changed }: EditorProps) {
  const { default: def, available } = schema.locales;
  const [view, setView] = useState<EntryView>();
  const [drafts, setDrafts] = useState<Record<string, EntryData>>({});
  const [issues, setIssues] = useState<Issue[]>([]);
  const [message, setMessage] = useState<{ kind: "ok" | "error" | "warn"; text: string }>();

  const load = useCallback(async () => {
    try {
      setView(await api.get(name, entry));
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) setView({ entry, locales: {}, shas: {}, status: {} }); // new entry
      else throw e;
    }
    setDrafts({});
    setIssues([]);
  }, [name, entry]);
  useEffect(() => void load(), [load]);

  // Someone edited one of this entry's files on disk.
  useEffect(() => {
    if (changed && view && changed.path in view.shas) setMessage({ kind: "warn", text: `${changed.path} changed on disk.` });
  }, [changed]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!view) return <p className="muted">Loading…</p>;
  const locales = collection.i18n === "none" ? [def] : available;
  const exists = locale in view.locales || locale in drafts;
  const data = drafts[locale] ?? view.locales[locale] ?? {};
  const dirty = Object.keys(drafts).length > 0;
  const source = drafts[def] ?? view.locales[def] ?? {};

  const set = (key: string, value: unknown) => setDrafts((d) => ({ ...d, [locale]: { ...data, [key]: value } }));
  const startTranslation = () => {
    const shared = Object.fromEntries(Object.entries(source).filter(([k]) => !collection.fields[k]?.localized));
    setDrafts((d) => ({ ...d, [locale]: shared }));
  };

  const save = async () => {
    setMessage(undefined);
    try {
      const { changed } = await api.save(name, entry, drafts, view.shas);
      setMessage({ kind: "ok", text: changed.length ? `Saved ${changed.join(", ")}` : "No changes." });
      await load();
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.status === 422 && e.body.issues) setIssues(e.body.issues);
      setMessage({ kind: e.status === 409 ? "warn" : "error", text: e.status === 409 ? `Conflict: ${e.body.paths?.join(", ")} changed since you opened it. Reload to see the new version (your edits will be lost).` : e.message });
    }
  };

  const issueFor = (key: string) => issues.find((i) => (i.locale ?? locale) === locale && (i.path === key || i.path.startsWith(key + ".")));
  const status = view.status[locale] ?? {};

  return (
    <>
      <header>
        <h2>
          <a href={`#/${name}`} className="muted">
            {collection.label ?? name}
          </a>{" "}
          / {collection.kind === "singleton" ? (collection.label ?? name) : entry}
        </h2>
        <button disabled={!dirty} onClick={save}>
          Save
        </button>
      </header>

      {locales.length > 1 && (
        <div className="tabs">
          {locales.map((l) => (
            <a key={l} href={`#/${name}/${entry}/${l}`} className={l === locale ? "active" : ""}>
              {l}
              {l === def && " (source)"}
              {!(l in view.locales) && !(l in drafts) && <span className="muted"> · missing</span>}
              {l in drafts && " •"}
            </a>
          ))}
        </div>
      )}

      {message && (
        <p className={`banner ${message.kind}`}>
          {message.text} {message.kind === "warn" && <button onClick={() => (setMessage(undefined), load())}>Reload</button>}
        </p>
      )}

      {!exists && locale !== def ? (
        <p>
          No {locale} translation yet. <button onClick={startTranslation}>Create {locale} translation</button>
        </p>
      ) : (
        <form onSubmit={(e) => (e.preventDefault(), save())}>
          {Object.entries(collection.fields)
            .filter(([, f]) => !f.hidden)
            .map(([key, f]) => {
              const shared = locale !== def && !f.localized;
              const issue = issueFor(key);
              return (
                <div key={key} className="field">
                  <label htmlFor={`f-${key}`}>
                    {f.label ?? key}
                    {f.required && " *"}
                    {shared && <span className="muted"> · shared, edit in {def}</span>}
                    {status[key] && status[key] !== "current" && <span className={`chip ${status[key]}`}>{status[key]}</span>}
                  </label>
                  <FieldInput key={`${locale}-${key}`} name={key} field={f} value={data[key]} disabled={shared} onChange={(v) => set(key, v)} />
                  {f.help && <small className="muted">{f.help}</small>}
                  {issue && <small className="error">{issue.message}</small>}
                </div>
              );
            })}
        </form>
      )}
    </>
  );
}
