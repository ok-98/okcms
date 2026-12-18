import type { Collection, EntryData, Field, Schema, TranslationState } from "@okcms/core";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FileChange } from "./App.tsx";
import { ApiError, api, type EntryView, type Issue } from "./api.ts";
import { clearStaged, stagedMedia } from "./Media.tsx";
import { flushEditors, RichText } from "./editor/RichText.tsx";
import { pendingTitles, titleKey } from "./EntryList.tsx";
import { FieldInput } from "./FieldInput.tsx";
import { humanize, languageName } from "./i18n.ts";
import { href } from "./router.ts";

interface Props {
  schema: Schema;
  name: string;
  collection: Collection;
  entry: string;
  locale: string;
  changed?: FileChange;
  canDelete: boolean;
}

type Message = { kind: "saved" | "error" | "conflict" | "external"; text: string };

const STATE_TEXT: Record<TranslationState, string> = {
  current: "Up to date",
  outdated: "Source changed since translated",
  missing: "Not translated",
  unknown: "Not checked yet",
};

export function EntryEditor({ schema, name, collection, entry, locale, changed, canDelete }: Props) {
  const { default: def, available } = schema.locales;
  const locales = collection.i18n === "none" ? [def] : available;
  const [view, setView] = useState<EntryView>();
  const [isNew, setIsNew] = useState(false);
  const [drafts, setDraftState] = useState<Record<string, EntryData>>({});
  // Mirror of drafts that is current synchronously, so save() sees edits flushed just before it.
  const draftsRef = useRef(drafts);
  const setDrafts = (next: Record<string, EntryData> | ((d: Record<string, EntryData>) => Record<string, EntryData>)) => {
    draftsRef.current = typeof next === "function" ? next(draftsRef.current) : next;
    setDraftState(draftsRef.current);
  };
  const [issues, setIssues] = useState<Issue[]>([]);
  const [message, setMessage] = useState<Message>();
  useEffect(() => setMessage(undefined), [locale]);
  const [saving, setSaving] = useState(false);
  /** Bumped when content is (re)loaded from disk, to remount rich-text editors. */
  const [generation, setGeneration] = useState(0);
  const [compare, setCompare] = useState(true);

  const load = useCallback(async () => {
    try {
      setView(await api.get(name, entry));
      setIsNew(false);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) throw e;
      setView({ entry, locales: {}, shas: {}, status: {} });
      setIsNew(true);
      const title = pendingTitles.get(`${name}/${entry}`);
      const key = titleKey(collection);
      if (title && key) setDrafts({ [def]: { [key]: title } });
    }
  }, [name, entry, collection, def]);

  useEffect(() => void load(), [load]);

  const reload = async () => {
    setDrafts({});
    setIssues([]);
    setMessage(undefined);
    await load();
    setGeneration((g) => g + 1);
  };

  // A file of this entry changed on disk (IDE, git pull…). Unsaved edits are never replaced silently.
  useEffect(() => {
    if (!changed || !view || !(changed.path in view.shas) || saving) return;
    if (Object.keys(drafts).length) setMessage({ kind: "external", text: `${changed.path} was changed outside okcms.` });
    else void reload();
  }, [changed]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = Object.keys(drafts).length > 0;

  const showError = (e: unknown) => {
    if (!(e instanceof ApiError)) throw e;
    if (e.status === 422 && e.body.issues) {
      setIssues(e.body.issues);
      setMessage({ kind: "error", text: "Some fields need attention." });
    } else if (e.status === 409) {
      setMessage({ kind: "conflict", text: "This entry was changed somewhere else since you opened it." });
    } else setMessage({ kind: "error", text: e.message });
  };

  const save = async () => {
    flushEditors();
    const drafts = draftsRef.current;
    if (!view || !Object.keys(drafts).length || saving) return;
    setSaving(true);
    setMessage(undefined);
    try {
      const media = await stagedMedia(drafts);
      const { changed } = await api.save(name, entry, drafts, view.shas, media);
      clearStaged(media);
      pendingTitles.delete(`${name}/${entry}`);
      setDrafts({});
      setIssues([]);
      await load();
      setMessage({ kind: "saved", text: changed.length ? `Saved ${changed.length === 1 ? changed[0] : `${changed.length} files`}.` : "Nothing to save." });
    } catch (e) {
      showError(e);
    } finally {
      setSaving(false);
    }
  };

  /** Deletes the open translation, or on the source locale the whole entry. */
  const remove = async () => {
    if (!view || saving) return;
    flushEditors();
    const translation = locale !== def;
    const others = Object.keys(view.locales).filter((l) => l !== def).map(languageName);
    const what = translation ? `the ${languageName(locale)} translation of “${heading}”` : `“${heading}”${others.length ? ` and its translations (${others.join(", ")})` : ""}`;
    if (!confirm(`Delete ${what}?${Object.keys(draftsRef.current).length ? " Your unsaved changes to this entry will be lost too." : ""}`)) return;
    setSaving(true);
    setMessage(undefined);
    try {
      await api.remove(name, entry, view.shas, translation ? locale : undefined);
      // Replaces the history entry: going back must not open an editor for the deleted entry.
      if (!translation) return location.replace(href("c", name));
      await reload();
      setMessage({ kind: "saved", text: `Deleted the ${languageName(locale)} translation.` });
    } catch (e) {
      showError(e);
    } finally {
      setSaving(false);
    }
  };

  // Ctrl/Cmd+S saves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        void save();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  // Warn before closing the tab with unsaved edits.
  useEffect(() => {
    if (!dirty) return;
    const onLeave = (e: BeforeUnloadEvent) => e.preventDefault();
    addEventListener("beforeunload", onLeave);
    return () => removeEventListener("beforeunload", onLeave);
  }, [dirty]);

  if (!view) return <p className="quiet page">Loading…</p>;

  const source: EntryData = drafts[def] ?? view.locales[def] ?? {};
  const exists = (l: string) => l in view.locales || l in drafts;
  const data: EntryData = drafts[locale] ?? view.locales[locale] ?? {};
  const translating = locale !== def;
  const status = view.status[locale] ?? {};
  const tk = titleKey(collection);
  const heading = (tk && (source[tk] as string)) || (collection.kind === "singleton" ? (collection.label ?? name) : entry);

  const set = (key: string, value: unknown) => setDrafts((d) => ({ ...d, [locale]: { ...(d[locale] ?? view.locales[locale] ?? {}), [key]: value } }));

  const startTranslation = () => {
    const start: EntryData = Object.fromEntries(Object.entries(source).filter(([k]) => !collection.fields[k]?.localized));
    // MDX: a translation needs the same import/export lines as the source, or its components break the build.
    for (const [k, f] of Object.entries(collection.fields))
      if (f.type === "richtext" && collection.format === "mdx" && typeof source[k] === "string") {
        const esm = /^(?:(?:import|export)\b[^\n]*\n)+/.exec(source[k] as string)?.[0];
        if (esm) start[k] = esm + "\n";
      }
    setDrafts((d) => ({ ...d, [locale]: start }));
  };

  const issueFor = (key: string) =>
    issues.find((i) => (i.locale ?? locale) === locale && (Array.isArray(i.path) ? i.path[0] === key : i.path === key || i.path.startsWith(key + ".")));

  const fields = Object.entries(collection.fields).filter(([, f]) => !f.hidden);
  const ownFields = fields.filter(([, f]) => !translating || f.localized);
  const sharedFields = translating ? fields.filter(([, f]) => !f.localized) : [];

  const renderInput = (key: string, f: Field, value: unknown, readOnly = false) =>
    f.type === "richtext" ? (
      <RichText
        key={`${locale}-${key}-${generation}-${readOnly ? "src" : "own"}`}
        value={typeof value === "string" ? value : ""}
        onChange={(md) => set(key, md)}
        mdx={collection.format === "mdx"}
        components={Object.fromEntries(Object.entries(schema.components).filter(([n]) => !f.components || f.components.includes(n)))}
        readOnly={readOnly}
        label={f.label ?? humanize(key)}
      />
    ) : readOnly ? (
      <SourceValue field={f} value={value} />
    ) : (
      <FieldInput key={`${locale}-${key}-${generation}`} name={key} field={f} value={value} onChange={(v) => set(key, v)} />
    );

  return (
    <div className={`editor${translating && compare && exists(locale) ? " comparing" : ""}`}>
      <header className="editor-head">
        <div className="crumbs">
          {collection.kind === "folder" && <a href={href("c", name)}>{collection.label ?? name}</a>}
          <h1>{heading}</h1>
        </div>
        <div className="save-area">
          <span className="save-state" aria-live="polite">
            {saving ? "Saving…" : dirty ? "Unsaved changes" : isNew ? "Not saved yet" : ""}
          </span>
          <button className="primary" disabled={!dirty || saving} onClick={save} title="Save (Ctrl+S)">
            Save
          </button>
        </div>
      </header>

      {locales.length > 1 && (
        <nav className="lang-strip" aria-label="Languages">
          {locales.map((l) => {
            const st = Object.values(view.status[l] ?? {});
            const outdated = st.filter((s) => s === "outdated" || s === "missing").length;
            const state = l === def ? "source" : !exists(l) ? "missing" : outdated ? "outdated" : st.includes("unknown") ? "unknown" : "ok";
            const note = { source: "Source", missing: "Not translated", outdated: `${outdated} to update`, unknown: "Not checked yet", ok: "Up to date" }[state];
            return (
              <a key={l} href={href("c", name, entry, l)} aria-current={l === locale ? "page" : undefined} className={`lang lang-${state}`}>
                <span className="lang-name">{languageName(l)}</span>
                <span className="lang-note">{l in drafts ? "Edited" : note}</span>
              </a>
            );
          })}
        </nav>
      )}

      {message && (
        <div className={`notice notice-${message.kind}`} role={message.kind === "saved" ? "status" : "alert"}>
          <span>{message.text}</span>
          {(message.kind === "conflict" || message.kind === "external") && (
            <button onClick={reload} title="Your unsaved edits will be discarded">
              Load the new version
            </button>
          )}
        </div>
      )}

      {translating && !exists(locale) ? (
        <div className="empty-translation">
          <p className="lede">
            There is no {languageName(locale)} version of this entry yet. {isNew && !exists(def) && `Write the ${languageName(def)} version first.`}
          </p>
          {exists(def) && (
            <button className="primary" onClick={startTranslation}>
              Start {languageName(locale)} translation
            </button>
          )}
        </div>
      ) : (
        <form className="fields" onSubmit={(e) => (e.preventDefault(), save())}>
          {translating && (
            <label className="compare-toggle">
              <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} /> Show {languageName(def)} next to it
            </label>
          )}

          {ownFields.map(([key, f]) => {
            const issue = issueFor(key);
            const st = translating ? status[key] : undefined;
            return (
              <div key={key} className={`field field-${f.type}${issue ? " has-issue" : ""}`}>
                <label className="field-label" htmlFor={`f-${key}`}>
                  {f.label ?? humanize(key)}
                  {f.required && <span className="required" aria-label="required">*</span>}
                  {st && st !== "current" && <span className={`field-state state-${st}`}>{STATE_TEXT[st]}</span>}
                </label>
                {f.help && <p className="field-help">{f.help}</p>}
                {translating && compare ? (
                  <div className="pair">
                    <div className="pair-source" aria-label={`${languageName(def)} version`}>
                      {renderInput(key, f, source[key], true)}
                    </div>
                    <div className="pair-target">{renderInput(key, f, data[key])}</div>
                  </div>
                ) : (
                  renderInput(key, f, data[key])
                )}
                {issue && <p className="field-error">{issue.message}</p>}
              </div>
            );
          })}

          {sharedFields.length > 0 && (
            <details className="shared">
              <summary>
                Same in every language. Change these in <a href={href("c", name, entry, def)}>{languageName(def)}</a>
              </summary>
              <dl>
                {sharedFields.map(([key, f]) => (
                  <div key={key}>
                    <dt>{f.label ?? humanize(key)}</dt>
                    <dd>
                      <SourceValue field={f} value={source[key]} />
                    </dd>
                  </div>
                ))}
              </dl>
            </details>
          )}

          {canDelete && locale in view.locales && (translating || collection.kind === "folder") && (
            <p className="danger-zone">
              <button type="button" className="link danger" disabled={saving} onClick={remove}>
                {translating ? `Delete ${languageName(locale)} translation` : "Delete entry"}
              </button>
            </p>
          )}
        </form>
      )}
    </div>
  );
}

/** Read-only rendering of a value (source column, shared fields). */
function SourceValue({ field, value }: { field: Field; value: unknown }) {
  if (value == null || value === "" || (Array.isArray(value) && !value.length)) return <span className="quiet">Empty</span>;
  if (field.type === "boolean") return <span>{value ? "Yes" : "No"}</span>;
  if (Array.isArray(value) && value.every((v) => typeof v !== "object")) return <span>{value.join(", ")}</span>;
  if (typeof value === "object") return <pre className="source-json">{JSON.stringify(value, null, 2)}</pre>;
  return <span className="source-text">{String(value)}</span>;
}
