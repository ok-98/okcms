import { type Collection, type EntryData, type Field, isLocalUrl, pageUrl, type Schema, type TranslationState } from "@okcms/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import type { FileChange } from "./App.tsx";
import { ApiError, api, type EntryView, type Issue } from "./api.ts";
import { clearStaged, stagedMedia } from "./Media.tsx";
import { flushEditors, RichText } from "./editor/RichText.tsx";
import { pendingTitles, titleKey } from "./EntryList.tsx";
import { FieldInput, FieldLabel } from "./FieldInput.tsx";
import { humanize, languageName } from "./i18n.ts";
import { Preview } from "./Preview.tsx";
import { shownIn } from "./preview.ts";
import { href, useTitle, useUnsavedGuard } from "./router.ts";

interface Props {
  schema: Schema;
  name: string;
  collection: Collection;
  entry: string;
  locale: string;
  changed?: FileChange;
  readOnly: boolean;
  /** Online: the site shows a save only after it was rebuilt. */
  hosted: boolean;
}

const PREVIEW_KEY = "okcms.preview";

/** "saved" shows next to the Save button, the others as a notice above the fields. An "error" without a text lists the issues. */
type Message = { kind: "saved" | "error" | "conflict" | "external"; text: string; detail?: string };

const issuePath = (i: Issue) => (Array.isArray(i.path) ? i.path.map(String) : i.path.split(".").filter(Boolean));

/** Moves to a field's control, or the first one of a group. */
function focusField(key: string) {
  const el = document.getElementById(`f-${key}`);
  if (!el) return;
  el.scrollIntoView({ block: "center" });
  const controls = "input, select, textarea, [contenteditable=true], button";
  (el.matches(controls) ? el : el.querySelector<HTMLElement>(controls))?.focus({ preventScroll: true });
}

const STATE_TEXT: Record<TranslationState, string> = {
  current: "Up to date",
  outdated: "Source changed since translated",
  missing: "Not translated",
  unknown: "Not checked yet",
};

export function EntryEditor({ schema, name, collection, entry, locale, changed, readOnly, hosted }: Props) {
  const { default: def, available } = schema.locales;
  const locales = collection.i18n === "none" ? [def] : available;
  const [view, setView] = useState<EntryView>();
  const viewRef = useRef(view);
  viewRef.current = view;
  const [loadError, setLoadError] = useState<string>();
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
  const [previewOn, setPreviewOn] = useState(() => localStorage.getItem(PREVIEW_KEY) === "on");
  /** Small screens show the form or the page, not both. */
  const [showsPage, setShowsPage] = useState(false);
  const [compare, setCompare] = useState(() => !(previewOn && schema.siteUrl && collection.page));
  /** Per language, what the site's page was built with, as far as we know. */
  const baseline = useRef<Record<string, EntryData>>({});
  const notice = useRef<HTMLDivElement>(null);
  const form = useRef<HTMLFormElement>(null);

  const load = useCallback(async () => {
    setLoadError(undefined);
    try {
      const loaded = await api.get(name, entry);
      // A published site shows a save only after its next build; a dev server next to okcms dev shows it right away.
      const rebuilds = hosted || !schema.siteUrl || !isLocalUrl(schema.siteUrl);
      baseline.current = rebuilds ? { ...loaded.locales, ...baseline.current } : loaded.locales;
      setView(loaded);
      setIsNew(false);
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404)) return setLoadError((e as Error).message);
      setView({ entry, locales: {}, shas: {}, status: {} });
      setIsNew(true);
      const title = pendingTitles.get(`${name}/${entry}`);
      pendingTitles.delete(`${name}/${entry}`);
      const key = titleKey(collection);
      if (title && key && !Object.keys(draftsRef.current).length) setDrafts({ [def]: { [key]: title } });
    }
  }, [name, entry, collection, def, hosted, schema.siteUrl]);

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
    void (async () => {
      // Our own save is reported too, sometimes late: only a version we have not seen counts.
      const fresh = await api.get(name, entry).catch(() => undefined);
      const seen = viewRef.current?.shas ?? {};
      if (fresh && Object.entries(fresh.shas).every(([path, sha]) => seen[path] === sha)) return;
      flushEditors();
      if (Object.keys(draftsRef.current).length) setMessage({ kind: "external", text: `${changed.path} was changed outside okcms. Loading the new version discards your unsaved changes.` });
      else await reload();
    })();
  }, [changed]); // eslint-disable-line react-hooks/exhaustive-deps

  const dirty = Object.keys(drafts).length > 0;

  const showError = (e: unknown) => {
    if (e instanceof ApiError && e.status === 422 && e.body.issues) {
      setIssues(e.body.issues);
      setMessage({ kind: "error", text: "" });
    } else if (e instanceof ApiError && e.status === 409) {
      setMessage({ kind: "conflict", text: "Not saved: this entry was changed somewhere else since you opened it. Loading the new version discards your changes here, so copy anything you want to keep first." });
    } else setMessage({ kind: "error", text: (e as Error).message });
  };

  // The notice is at the top of the form, Save works from anywhere: bring problems into view.
  useEffect(() => {
    if (message && message.kind !== "saved") notice.current?.scrollIntoView({ block: "nearest" });
  }, [message]);

  /** `confirmed`: a translation to save as it is, which marks it as up to date with the source. */
  const save = async (confirmed?: string) => {
    flushEditors();
    const before = draftsRef.current;
    const sent = { ...before };
    if (confirmed && view?.locales[confirmed]) sent[confirmed] ??= view.locales[confirmed];
    if (!view || readOnly || saving || !Object.keys(sent).length) return;
    const invalid = form.current?.querySelector<HTMLElement>(".invalid");
    if (invalid) {
      setMessage({ kind: "error", text: "Not saved: a field does not hold valid JSON yet." });
      return invalid.focus();
    }
    // An untouched yes/no field reads "No", so that is what a required one is saved as.
    for (const l of Object.keys(sent))
      for (const [k, f] of Object.entries(collection.fields)) if (f.type === "boolean" && f.required && sent[l]![k] == null && (l === def || f.localized)) sent[l] = { ...sent[l], [k]: false };
    setSaving(true);
    setMessage(undefined);
    try {
      const media = await stagedMedia(sent);
      const { changed } = await api.save(name, entry, sent, view.shas, media);
      clearStaged(media);
      setIssues([]);
      await load();
      // Anything typed while the save was running stays a draft.
      flushEditors();
      setDrafts((d) => Object.fromEntries(Object.entries(d).filter(([l, data]) => data !== before[l])));
      setMessage({ kind: "saved", text: changed.length ? "Saved" : "No changes to save", detail: changed.join("\n") });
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
      if (!translation) {
        setDrafts({});
        return location.replace(href("c", name));
      }
      await reload();
      setMessage({ kind: "saved", text: `${languageName(locale)} deleted` });
    } catch (e) {
      showError(e);
    } finally {
      setSaving(false);
    }
  };

  // Ctrl/Cmd+S saves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        void save();
      }
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  // Switching languages keeps the drafts, everything else would lose them.
  useUnsavedGuard((next) => {
    flushEditors();
    return Object.keys(draftsRef.current).length > 0 && !(next?.view === "entry" && next.collection === name && next.entry === entry);
  });

  const source: EntryData = drafts[def] ?? view?.locales[def] ?? {};
  const tk = titleKey(collection);
  const heading = collection.kind === "singleton" ? (collection.label ?? name) : String((tk && source[tk]) || entry);
  useTitle(view && heading);

  if (loadError)
    return (
      <div className="page">
        <div className="notice notice-error" role="alert">
          <span>{loadError}</span>
          <button onClick={() => void load()}>Try again</button>
        </div>
      </div>
    );
  if (!view) return <p className="quiet page">Loading…</p>;

  const exists = (l: string) => l in view.locales || l in drafts;
  const data: EntryData = drafts[locale] ?? view.locales[locale] ?? {};
  const translating = locale !== def;
  const status = view.status[locale] ?? {};
  const unconfirmed = translating && !readOnly && !dirty && Object.values(status).some((s) => s === "outdated" || s === "unknown");

  const set = (key: string, value: unknown) => {
    setDrafts((d) => ({ ...d, [locale]: { ...(d[locale] ?? view.locales[locale] ?? {}), [key]: value } }));
    // The value changed, so what was wrong with the old one no longer applies.
    const left = issues.filter((i) => !isAbout(i, key));
    if (left.length === issues.length) return;
    setIssues(left);
    if (!left.length) setMessage((m) => (m?.kind === "error" ? undefined : m));
  };
  const saved = view.locales[locale];
  const page = pageUrl(schema, name, entry, locale, saved ?? {});
  const previewing = previewOn && !!page;
  const togglePreview = () => {
    localStorage.setItem(PREVIEW_KEY, previewOn ? "off" : "on");
    setPreviewOn(!previewOn);
    setShowsPage(!previewOn);
    if (!previewOn) setCompare(false); // three columns are too narrow to work in
  };
  const showField = (key: string) => {
    flushSync(() => setShowsPage(false)); // the form has to be visible to take the focus
    focusField(key);
  };
  const discard = () => confirm("Discard your unsaved changes to this entry?") && void reload();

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

  const isAbout = (i: Issue, key: string) => (i.locale ?? locale) === locale && issuePath(i)[0] === key;
  /** "links.0.url" → "Item 1 › Url", for problems inside a group or list. */
  const inside = (i: Issue) => issuePath(i).slice(1).map((p) => (/^\d+$/.test(p) ? `Item ${Number(p) + 1}` : humanize(p))).join(" › ");

  const fields = Object.entries(collection.fields).filter(([, f]) => !f.hidden);
  const ownFields = fields.filter(([, f]) => !translating || f.localized);
  const sharedFields = translating ? fields.filter(([, f]) => !f.localized) : [];

  /** `quoted`: the source language, shown next to its translation. */
  const renderInput = (key: string, f: Field, value: unknown, quoted = false) =>
    f.type === "richtext" ? (
      <RichText
        key={`${locale}-${key}-${generation}-${quoted ? "src" : "own"}`}
        value={typeof value === "string" ? value : ""}
        onChange={(md) => set(key, md)}
        mdx={collection.format === "mdx"}
        components={Object.fromEntries(Object.entries(schema.components).filter(([n]) => !f.components || f.components.includes(n)))}
        readOnly={quoted || readOnly}
        id={quoted ? undefined : `f-${key}`}
        label={`${f.label ?? humanize(key)}${quoted ? ` (${languageName(def)})` : ""}`}
      />
    ) : quoted ? (
      <SourceValue field={f} value={value} />
    ) : (
      <FieldInput key={`${locale}-${key}-${generation}`} name={key} field={f} value={value} disabled={readOnly} errorId={issues.some((i) => isAbout(i, key)) ? `e-${key}` : undefined} onChange={(v) => set(key, v)} />
    );

  const editor = (
    <div className={`editor${translating && compare && exists(locale) ? " comparing" : ""}`}>
      <header className="editor-head">
        <div className="crumbs">
          {collection.kind === "folder" && <a href={href("c", name)}>{collection.label ?? name}</a>}
          <h1 title={heading}>{heading}</h1>
        </div>
        <div className="save-area">
          {page && (
            <button aria-pressed={previewOn} onClick={togglePreview} title="Show the page on the site next to the form">
              Preview
            </button>
          )}
          <span className="save-state" role="status" title={message?.kind === "saved" ? message.detail : undefined}>
            {readOnly ? "Read only" : saving ? "Saving…" : dirty ? "Unsaved changes" : message?.kind === "saved" ? message.text : isNew ? "Not saved yet" : ""}
          </span>
          {dirty && !isNew && !readOnly && (
            <button className="link" disabled={saving} onClick={discard}>
              Discard
            </button>
          )}
          {!readOnly && (
            <button className="primary" disabled={!dirty || saving} onClick={() => void save()} title="Save (Ctrl+S)">
              Save
            </button>
          )}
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

      {previewing && (
        <div className="pane-switch" role="group" aria-label="Show">
          <button aria-pressed={!showsPage} onClick={() => setShowsPage(false)}>
            Edit
          </button>
          <button aria-pressed={showsPage} onClick={() => setShowsPage(true)}>
            Page
          </button>
        </div>
      )}

      {message && message.kind !== "saved" && (
        <div className={`notice notice-${message.kind}`} role="alert" ref={notice}>
          <span>{message.text || `Not saved. ${issues.length === 1 ? "One field needs" : `${issues.length} fields need`} attention:`}</span>
          {(message.kind === "conflict" || message.kind === "external") && <button onClick={reload}>Load the new version</button>}
          {!message.text && (
            <ul>
              {issues.map((i, n) => {
                const key = issuePath(i)[0] ?? "";
                const f = collection.fields[key];
                // Shared fields are edited in the source language.
                const at = f && !f.localized ? def : (i.locale ?? locale);
                const label = f ? (f.label ?? humanize(key)) : key;
                const text = at === locale ? label : `${label} (${languageName(at)})`;
                return (
                  <li key={n}>
                    {!f || f.hidden ? (
                      label
                    ) : at === locale ? (
                      <button type="button" className="link" onClick={() => showField(key)}>
                        {text}
                      </button>
                    ) : (
                      <a href={href("c", name, entry, at)}>{text}</a>
                    )}
                    {label && ": "}
                    {[inside(i), i.message].filter(Boolean).join(": ")}
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      )}

      {translating && !exists(locale) ? (
        <div className="empty-translation">
          <p className="lede">
            There is no {languageName(locale)} version of this entry yet. {isNew && !exists(def) && `Write the ${languageName(def)} version first.`}
          </p>
          {exists(def) && !readOnly && (
            <button className="primary" onClick={startTranslation}>
              Start {languageName(locale)} translation
            </button>
          )}
        </div>
      ) : (
        <form className="fields" ref={form} onSubmit={(e) => (e.preventDefault(), void save())}>
          {translating && (
            <div className="translation-bar">
              {unconfirmed && (
                <button type="button" disabled={saving} onClick={() => void save(locale)} title={`Nothing to change: this translation matches the ${languageName(def)} text`}>
                  Mark as up to date
                </button>
              )}
              <label className="compare-toggle">
                <input type="checkbox" checked={compare} onChange={(e) => setCompare(e.target.checked)} /> Show {languageName(def)} next to it
              </label>
            </div>
          )}

          {ownFields.map(([key, f]) => {
            const wrong = issues.filter((i) => isAbout(i, key));
            const st = translating ? status[key] : undefined;
            return (
              <div key={key} className={`field field-${f.type}${wrong.length ? " has-issue" : ""}`}>
                <FieldLabel name={key} field={f} className="field-label">
                  {st && st !== "current" && <span className={`field-state state-${st}`}>{STATE_TEXT[st]}</span>}
                </FieldLabel>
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
                {wrong.length > 0 && (
                  <div id={`e-${key}`}>
                    {wrong.map((i, n) => (
                      <p key={n} className="field-error">
                        {[inside(i), i.message].filter(Boolean).join(": ")}
                      </p>
                    ))}
                  </div>
                )}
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

          {!readOnly && locale in view.locales && (translating || collection.kind === "folder") && (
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
  if (!page) return editor;

  return (
    <div className={`entry-layout${previewing ? " has-preview" : ""}${showsPage ? " shows-page" : ""}`}>
      {editor}
      {previewing && (
        <aside className="preview" aria-label="Preview">
          {!saved ? (
            <p className="notice notice-external">This page exists once the entry is saved and the site is rebuilt.</p>
          ) : "missing" in page ? (
            <p className="notice notice-external">The page address needs a value for {collection.fields[page.missing]?.label ?? humanize(page.missing)}.</p>
          ) : (
            <Preview
              key={`${page.url} ${locale} ${generation}`}
              url={page.url}
              siteUrl={schema.siteUrl!}
              collection={name}
              fields={collection.fields}
              mdx={collection.format === "mdx"}
              baseline={shownIn(collection, baseline.current, locale, def)}
              current={shownIn(collection, { ...view.locales, ...drafts }, locale, def)}
              onFocus={showField}
            />
          )}
        </aside>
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
