import { entryPath, type Field, type FieldType } from "@okcms/core";
import { useEffect, useRef, useState } from "react";
import { ApiError, api, type Issue } from "./api.ts";
import { slugify } from "./EntryList.tsx";
import { humanize, languageName } from "./i18n.ts";
import { dropLocale, type Page, renameInPage } from "./preview.ts";
import { go, href, useUnsavedGuard } from "./router.ts";

// The builder edits schema.json as plain JSON (no defaults filled in), so unknown keys and key
// order survive and the server writes a minimal diff.
type Raw = Record<string, any>;

const TYPES: [FieldType, string][] = [
  ["string", "Short text"],
  ["text", "Long text"],
  ["richtext", "Rich text"],
  ["number", "Number"],
  ["boolean", "Yes / no"],
  ["date", "Date"],
  ["datetime", "Date and time"],
  ["url", "Link"],
  ["slug", "URL slug"],
  ["select", "One choice"],
  ["multiselect", "Several choices"],
  ["image", "Image"],
  ["file", "File"],
  ["reference", "Linked entry"],
  ["object", "Group of fields"],
  ["list", "List"],
  ["custom", "Custom widget"],
];
const TYPE_KEYS = ["options", "library", "collection", "fields", "of", "min", "max", "components", "widget", "from"];

const STARTER: Raw = { version: 1, locales: { default: "en", available: ["en"] }, collections: {} };

const pathKey = (p: Issue["path"]) => (Array.isArray(p) ? p.join("/") : p);
const isKey = (s: string) => /^[A-Za-z_][A-Za-z0-9_-]*$/.test(s) && s !== "_okcms";

export function SchemaBuilder({ selected, onSaved }: { selected?: string; onSaved(): void }) {
  const [raw, setRaw] = useState<Raw>();
  const [sha, setSha] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [message, setMessage] = useState<{ kind: "saved" | "error" | "conflict"; text: string }>();
  const [loadError, setLoadError] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [saving, setSaving] = useState(false);
  /** Bumped on every load, to remount inputs that keep their own text (JSON, keys, choices). */
  const [generation, setGeneration] = useState(0);
  const page = useRef<HTMLDivElement>(null);
  const notice = useRef<HTMLDivElement>(null);

  const load = () => {
    setLoadError(undefined);
    return api.rawSchema().then(
      (r) => {
        setRaw(r.schema ?? structuredClone(STARTER));
        setSha(r.sha);
        setDirty(false);
        setIssues([]);
        setMessage(undefined);
        setGeneration((g) => g + 1);
      },
      (e: ApiError) => setLoadError(e.body.issues?.[0]?.message ?? e.message),
    );
  };
  useEffect(() => void load(), []);

  // Going from one collection to another keeps the edits.
  useUnsavedGuard((next) => dirty && next?.view !== "schema");
  useEffect(() => {
    if (message && message.kind !== "saved") notice.current?.scrollIntoView({ block: "nearest" });
  }, [message]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      if (raw && (dirty || sha === null)) void save();
    };
    addEventListener("keydown", onKey);
    return () => removeEventListener("keydown", onKey);
  });

  if (loadError)
    return (
      <div className="page">
        <div className="notice notice-error" role="alert">
          <span>{loadError}</span>
          <button onClick={() => void load()}>Try again</button>
        </div>
      </div>
    );
  if (!raw) return <p className="page quiet">Loading…</p>;

  const update = (fn: (draft: Raw) => void) => {
    const next = structuredClone(raw);
    fn(next);
    setRaw(next);
    setDirty(true);
    setMessage(undefined);
  };

  async function save() {
    if (saving) return;
    const invalid = page.current?.querySelector<HTMLElement>(".invalid");
    if (invalid) {
      setMessage({ kind: "error", text: "Not saved: the highlighted box holds a value that can't be used yet." });
      return invalid.focus();
    }
    setSaving(true);
    try {
      const { changed } = await api.saveSchema(raw, sha);
      setIssues([]);
      setDirty(false);
      setMessage({ kind: "saved", text: changed.length ? "Saved" : "No changes to save" });
      setSha((await api.rawSchema()).sha);
      onSaved();
    } catch (e) {
      if (e instanceof ApiError && e.status === 422 && e.body.issues) {
        setIssues(e.body.issues);
        setMessage({ kind: "error", text: `The content model was not saved: ${e.body.issues.length === 1 ? "1 problem" : `${e.body.issues.length} problems`} to fix.` });
      } else if (e instanceof ApiError && e.status === 409) setMessage({ kind: "conflict", text: "Not saved: schema.json was changed outside okcms. Loading the new version discards your changes here." });
      else setMessage({ kind: "error", text: (e as Error).message });
    } finally {
      setSaving(false);
    }
  }

  const issuesAt = (...prefix: string[]) => issues.filter((i) => `${pathKey(i.path)}/`.startsWith(`${prefix.join("/")}/`));
  const collections: Raw = raw.collections ?? {};
  const names = Object.keys(collections);
  const current = selected && selected in collections ? selected : undefined;
  const locales: { default: string; available: string[] } = raw.locales ?? { default: "en", available: ["en"] };

  return (
    <div className="page builder" ref={page} key={generation}>
      <header className="page-head builder-head">
        <h1 className="page-title">Content model</h1>
        <div className="save-area">
          <span className="save-state" role="status">
            {saving ? "Saving…" : dirty ? "Unsaved changes" : message?.kind === "saved" ? message.text : sha === null ? "Not saved yet" : ""}
          </span>
          {dirty && (
            <button className="link" disabled={saving} onClick={() => confirm("Discard your unsaved changes to the content model?") && void load()}>
              Discard
            </button>
          )}
          <button className="primary" disabled={(!dirty && sha !== null) || saving} onClick={save} title="Save (Ctrl+S)">
            Save
          </button>
        </div>
      </header>
      <p className="lede">Which kinds of content the site has, which fields they use, and which languages they are written in. Saved to .okcms/schema.json in the repository.</p>

      {message && message.kind !== "saved" && (
        <div className={`notice notice-${message.kind}`} role="alert" ref={notice}>
          <span>{message.text}</span>
          {message.kind === "conflict" && <button onClick={() => void load()}>Load the new version</button>}
          {issues.length > 0 && (
            <ul>
              {issues.map((i, n) => (
                <li key={n}>
                  <code>{pathKey(i.path) || "schema"}</code> {i.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}

      <section className="builder-section">
        <h2>Languages</h2>
        <LanguageEditor
          locales={locales}
          onChange={(l) =>
            update((d) => {
              d.locales = l;
              for (const gone of locales.available.filter((x) => !l.available.includes(x))) for (const c of Object.values((d.collections ?? {}) as Raw)) setPage(c, dropLocale(c.page, gone));
            })
          }
        />
        <Issues list={issuesAt("locales")} />
      </section>

      <section className="builder-section">
        <h2>Live preview</h2>
        <p className="field-help">Shows the site’s page next to an entry while it is edited. Each collection also needs a page address, and the site has to load the okcms preview script.</p>
        <label className="site-url">
          Site address
          <input type="url" value={raw.siteUrl ?? ""} onChange={(e) => update((d) => void (e.target.value ? (d.siteUrl = e.target.value) : delete d.siteUrl))} placeholder="https://example.com" />
          <Issues list={issuesAt("siteUrl")} />
        </label>
      </section>

      <section className="builder-section builder-split">
        <nav className="builder-list" aria-label="Collections">
          <h2>Collections</h2>
          {names.map((n) => (
            <a key={n} href={href("schema", n)} onClick={() => setAdding(false)} aria-current={n === current && !adding ? "page" : undefined} className={issuesAt("collections", n).length ? "has-issue" : undefined}>
              {collections[n].label ?? n}
              <small>{collections[n].kind === "singleton" ? "single entry" : "many entries"}</small>
            </a>
          ))}
          <button onClick={() => setAdding(true)}>Add collection</button>
        </nav>

        <div className="builder-detail">
          {adding ? (
            <NewCollection
              taken={new Set(names)}
              multilingual={locales.available.length > 1}
              onCancel={() => setAdding(false)}
              onCreate={(name, c) => {
                update((d) => void ((d.collections ??= {})[name] = c));
                setAdding(false);
                go("schema", name);
              }}
            />
          ) : current ? (
            <CollectionEditor
              key={current}
              name={current}
              c={collections[current]}
              raw={raw}
              issuesAt={(...p) => issuesAt("collections", current, ...p)}
              onChange={(fn) => update((d) => fn(d.collections[current]))}
              taken={names}
              onRename={(to) => {
                update((d) => {
                  d.collections = Object.fromEntries(Object.entries(d.collections).map(([k, v]) => [k === current ? to : k, v]));
                  // References point at the key: they move with it.
                  const follow = (f: Raw) => {
                    if (!f || typeof f !== "object") return;
                    if (f.type === "reference" && f.collection === current) f.collection = to;
                    if (f.type === "object") Object.values((f.fields ?? {}) as Raw).forEach(follow);
                    if (f.type === "list") follow(f.of);
                  };
                  for (const c of Object.values(d.collections as Raw)) Object.values((c.fields ?? {}) as Raw).forEach(follow);
                });
                go("schema", to);
              }}
              onDelete={() => {
                if (!confirm(`Remove “${collections[current].label ?? current}” from the content model? Its files stay in the repository.`)) return;
                update((d) => void delete d.collections[current]);
                go("schema");
              }}
            />
          ) : (
            <p className="lede">{names.length ? "Pick a collection to change its fields." : "Add a collection for each kind of content, for example blog posts, pages or site settings."}</p>
          )}
        </div>
      </section>

      <section className="builder-section">
        <details>
          <summary>Media libraries and components (JSON)</summary>
          <p className="field-help">Media libraries say where uploads go (git, s3 or your own upload endpoint). Components are the MDX components editors can insert.</p>
          {/* ponytail: JSON for these two until they get their own forms. */}
          {(["media", "components"] as const).map((k) => (
            <label key={k} className="json-block">
              {k === "media" ? "Media libraries" : "Components"}
              <JsonArea value={raw[k] ?? {}} onChange={(v) => update((d) => void (d[k] = v))} />
              <Issues list={issuesAt(k)} />
            </label>
          ))}
        </details>
      </section>
    </div>
  );
}

const setPage = (c: Raw, page: Page | undefined) => void (page === undefined ? delete c.page : (c.page = page));

function Issues({ list }: { list: Issue[] }) {
  return list.map((i, n) => (
    <p key={n} className="field-error">
      {i.message}
    </p>
  ));
}

function LanguageEditor({ locales, onChange }: { locales: { default: string; available: string[] }; onChange(l: { default: string; available: string[] }): void }) {
  const [code, setCode] = useState("");
  const valid = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(code) && !locales.available.includes(code);
  const add = (e: React.FormEvent) => {
    e.preventDefault();
    if (valid) onChange({ ...locales, available: [...locales.available, code] });
    setCode("");
  };
  return (
    <div className="languages">
      <ul>
        {locales.available.map((l) => (
          <li key={l}>
            <span className="lang-code">{l}</span> {languageName(l)}
            {l === locales.default ? (
              <span className="quiet">Default: translations start from this language</span>
            ) : (
              <>
                <button type="button" className="link" onClick={() => onChange({ ...locales, default: l })}>
                  Make default
                </button>
                <button type="button" className="link danger" onClick={() => onChange({ ...locales, available: locales.available.filter((x) => x !== l) })}>
                  Remove
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="inline-form">
        <input value={code} onChange={(e) => setCode(e.target.value.trim())} placeholder="Language code, e.g. fr or pt-BR" aria-label="Language code" />
        <button disabled={!valid}>Add language{valid ? ` (${languageName(code)})` : ""}</button>
      </form>
    </div>
  );
}

function NewCollection({ taken, multilingual, onCreate, onCancel }: { taken: Set<string>; multilingual: boolean; onCreate(name: string, c: Raw): void; onCancel(): void }) {
  const [label, setLabel] = useState("");
  const [kind, setKind] = useState<"folder" | "singleton">("folder");
  const [format, setFormat] = useState<"md" | "mdx" | "json">("mdx");
  const name = slugify(label).replace(/-/g, "_");
  const valid = isKey(name) && !taken.has(name);

  const create = (e: React.FormEvent) => {
    e.preventDefault();
    if (!valid) return;
    const fields: Raw = { title: { type: "string", required: true, ...(multilingual && { localized: true }) } };
    if (format !== "json") fields.body = { type: "richtext", ...(multilingual && { localized: true }) };
    onCreate(name, {
      label,
      kind,
      path: kind === "folder" ? `src/content/${name}` : `src/data/${name}.${format}`,
      format,
      i18n: !multilingual ? "none" : kind === "singleton" && format === "json" ? "inline" : "folder",
      fields,
    });
  };

  return (
    <form className="new-entry" onSubmit={create}>
      <h2>New collection</h2>
      <label>
        Name
        <input autoFocus value={label} onChange={(e) => setLabel(e.target.value)} placeholder="Blog posts, Pages, Team members…" />
        {taken.has(name) ? (
          <small className="field-error">A collection with this name already exists.</small>
        ) : label.trim() && !valid ? (
          <small className="field-error">Start the name with a letter from A to Z. You can change what editors see afterwards.</small>
        ) : null}
      </label>
      <fieldset>
        <legend>Entries</legend>
        <label className="choice">
          <input type="radio" checked={kind === "folder"} onChange={() => setKind("folder")} /> Many entries, one file each (posts, pages)
        </label>
        <label className="choice">
          <input type="radio" checked={kind === "singleton"} onChange={() => setKind("singleton")} /> One entry (site settings, homepage)
        </label>
      </fieldset>
      <fieldset>
        <legend>File format</legend>
        {(["mdx", "md", "json"] as const).map((f) => (
          <label key={f} className="choice">
            <input type="radio" checked={format === f} onChange={() => setFormat(f)} /> {f === "mdx" ? "MDX (Markdown with components)" : f === "md" ? "Markdown" : "JSON (data only, no body text)"}
          </label>
        ))}
      </fieldset>
      <div className="actions">
        <button className="primary" disabled={!valid}>
          Create collection
        </button>
        <button type="button" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

interface CollectionProps {
  name: string;
  c: Raw;
  raw: Raw;
  taken: string[];
  issuesAt(...path: string[]): Issue[];
  onChange(fn: (c: Raw) => void): void;
  onRename(to: string): void;
  onDelete(): void;
}

function CollectionEditor({ name, c, raw, taken, issuesAt, onChange, onRename, onDelete }: CollectionProps) {
  const fields: Raw = c.fields ?? {};
  const keys = Object.keys(fields);
  const [newKey, setNewKey] = useState("");
  const locales: string[] = raw.locales?.available ?? ["en"];
  const set = (k: string, v: unknown) => onChange((d) => void (v === undefined || v === "" ? delete d[k] : (d[k] = v)));

  const setFields = (fn: (entries: [string, Raw][]) => [string, Raw][]) => onChange((d) => void (d.fields = Object.fromEntries(fn(Object.entries(d.fields ?? {})))));

  let example: string;
  try {
    example = c.kind === "singleton" && c.i18n === "inline" ? c.path : entryPath({ ...c, i18n: c.i18n ?? "none" } as any, c.kind === "singleton" ? "_" : "hello-world", locales[1] ?? locales[0]!, raw.locales ?? { default: "en", available: ["en"] });
  } catch (e) {
    example = (e as Error).message;
  }

  return (
    <div className="collection-editor">
      <div className="grid-2">
        <label>
          Name shown to editors
          <input className="input-text" value={c.label ?? ""} onChange={(e) => set("label", e.target.value)} placeholder={name} />
        </label>
        <label>
          Key
          <KeyInput value={name} taken={taken} onRename={onRename} />
          <small className="quiet">Used in URLs and code. Changing it does not move files.</small>
        </label>
        <label>
          {c.kind === "singleton" ? "File" : "Folder"}
          <input value={c.path ?? ""} onChange={(e) => set("path", e.target.value)} />
          <Issues list={issuesAt("path")} />
        </label>
        <label>
          Format
          <select value={c.format} onChange={(e) => set("format", e.target.value)}>
            <option value="mdx">MDX</option>
            <option value="md">Markdown</option>
            <option value="json">JSON</option>
          </select>
        </label>
        {locales.length > 1 && (
          <label>
            Translations stored as
            <select value={c.i18n ?? "none"} onChange={(e) => set("i18n", e.target.value)}>
              <option value="folder">One folder per language (en/post.mdx)</option>
              <option value="suffix">Language in file name (post.de.mdx)</option>
              {c.format === "json" && <option value="inline">All languages in one file</option>}
              <option value="none">Not translated</option>
            </select>
            <Issues list={issuesAt("i18n")} />
          </label>
        )}
        <p className="example">
          Example file: <code>{example}</code>
        </p>
      </div>
      <PageAddress page={c.page} locales={locales} main={raw.locales?.default ?? "en"} issuesAt={(...p) => issuesAt("page", ...p)} onChange={(page) => onChange((d) => setPage(d, page))} />

      <h3>Fields</h3>
      <Issues list={issuesAt("fields").filter((i) => pathKey(i.path).split("/").length === 3)} />
      <ol className="field-rows">
        {keys.map((k, i) => (
          <FieldRow
            key={k}
            fieldKey={k}
            f={fields[k]}
            raw={raw}
            taken={keys}
            first={i === 0}
            last={i === keys.length - 1}
            translatable={locales.length > 1 && (c.i18n ?? "none") !== "none"}
            issues={issuesAt("fields", k)}
            onChange={(f) => setFields((es) => es.map(([kk, v]) => [kk, kk === k ? f : v]))}
            onRename={(to) =>
              onChange((d) => {
                d.fields = Object.fromEntries(Object.entries(d.fields as Raw).map(([kk, v]) => [kk === k ? to : kk, v]));
                setPage(d, renameInPage(d.page, k, to));
              })
            }
            onMove={(dir) =>
              setFields((es) => {
                const j = i + dir;
                if (j < 0 || j >= es.length) return es;
                [es[i], es[j]] = [es[j]!, es[i]!];
                return es;
              })
            }
            onDelete={() => setFields((es) => es.filter(([kk]) => kk !== k))}
          />
        ))}
      </ol>
      <form
        className="inline-form"
        onSubmit={(e) => {
          e.preventDefault();
          const key = newKey.trim();
          if (!isKey(key) || keys.includes(key)) return;
          setFields((es) => [...es, [key, { type: "string" }]]);
          setNewKey("");
        }}
      >
        <input value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="Field key, e.g. author" aria-label="New field key" />
        <button disabled={!isKey(newKey.trim()) || keys.includes(newKey.trim())}>Add field</button>
      </form>
      {newKey.trim() && <KeyProblem value={newKey.trim()} taken={keys} />}

      <p className="danger-zone">
        <button className="link danger" onClick={onDelete}>
          Remove this collection
        </button>
      </p>
    </div>
  );
}

function PageAddress({ page, locales, main, issuesAt, onChange }: { page: Page | undefined; locales: string[]; main: string; issuesAt(...path: string[]): Issue[]; onChange(page: Page | undefined): void }) {
  const each = typeof page === "object";
  return (
    <fieldset className="page-address">
      <legend>Page address</legend>
      <p className="field-help">For the live preview. For example /blog/{"{entry}"}/. {"{entry}"} is the file name, {"{locale}"} the language, and any field key works too.</p>
      {each ? (
        locales.map((l) => (
          <label key={l}>
            {languageName(l)}
            <input value={page[l] ?? ""} onChange={(e) => onChange(e.target.value ? { ...page, [l]: e.target.value } : (dropLocale(page, l) ?? {}))} />
            <Issues list={issuesAt(l)} />
          </label>
        ))
      ) : (
        <>
          <input value={page ?? ""} onChange={(e) => onChange(e.target.value || undefined)} aria-label="Page address" />
          <Issues list={issuesAt()} />
        </>
      )}
      {(each || locales.length > 1) && (
        <label className="checkline">
          <input type="checkbox" checked={each} onChange={() => onChange(each ? (page[main] ?? Object.values(page)[0]) : Object.fromEntries(page ? locales.map((l) => [l, page]) : []))} /> Different per language
        </label>
      )}
    </fieldset>
  );
}

/** Why a key can't be used, or nothing. */
function KeyProblem({ value, taken }: { value: string; taken: string[] }) {
  const text = !isKey(value) ? "Use letters A to Z, digits, _ or -, starting with a letter or _." : taken.includes(value) ? `“${value}” is already used.` : undefined;
  return text && <small className="field-error">{text}</small>;
}

/** Renames on blur or Enter, and only to a key that is valid and free. */
function KeyInput({ value, taken, onRename }: { value: string; taken: string[]; onRename(to: string): void }) {
  const [text, setText] = useState(value);
  const others = taken.filter((k) => k !== value);
  const ok = isKey(text) && !others.includes(text);
  const commit = () => ok && text !== value && onRename(text);
  return (
    <>
      <input
        value={text}
        className={ok ? undefined : "invalid"}
        aria-invalid={!ok}
        spellCheck={false}
        onChange={(e) => setText(e.target.value.trim())}
        onBlur={commit}
        onKeyDown={(e) => {
          // Ctrl+S too: the page's own handler runs after this one and saves the rename.
          if (e.key === "Enter" || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "s")) commit();
          if (e.key === "Escape") setText(value);
        }}
      />
      {!ok && <KeyProblem value={text} taken={others} />}
    </>
  );
}

interface FieldRowProps {
  fieldKey: string;
  f: Raw;
  raw: Raw;
  taken: string[];
  first: boolean;
  last: boolean;
  translatable: boolean;
  issues: Issue[];
  onChange(f: Raw): void;
  onRename(to: string): void;
  onMove(dir: -1 | 1): void;
  onDelete(): void;
}

function FieldRow({ fieldKey, f, raw, taken, first, last, translatable, issues, onChange, onRename, onMove, onDelete }: FieldRowProps) {
  const [open, setOpen] = useState(false);
  const set = (k: string, v: unknown) => {
    const next = { ...f };
    if (v === undefined || v === "" || v === false) delete next[k];
    else next[k] = v;
    onChange(next);
  };
  const changeType = (type: FieldType) => {
    const next: Raw = Object.fromEntries(Object.entries(f).filter(([k]) => !TYPE_KEYS.includes(k)));
    next.type = type;
    if (type === "select" || type === "multiselect") next.options = f.options ?? ["option-1"];
    if (type === "image" || type === "file") next.library = Object.keys(raw.media ?? {})[0] ?? "";
    if (type === "reference") next.collection = Object.keys(raw.collections ?? {})[0] ?? "";
    if (type === "object") next.fields = {};
    if (type === "list") next.of = { type: "string" };
    if (type === "custom") next.widget = "";
    onChange(next);
  };

  return (
    <li className={`field-row${issues.length ? " has-issue" : ""}`}>
      <div className="field-row-main">
        <input className="field-row-label" value={f.label ?? ""} placeholder={humanize(fieldKey)} onChange={(e) => set("label", e.target.value)} aria-label={`Label of ${fieldKey}`} />
        <select value={f.type} onChange={(e) => changeType(e.target.value as FieldType)} aria-label={`Type of ${fieldKey}`}>
          {TYPES.map(([t, l]) => (
            <option key={t} value={t}>
              {l}
            </option>
          ))}
        </select>
        <label className="checkline">
          <input type="checkbox" checked={!!f.required} onChange={(e) => set("required", e.target.checked)} /> Required
        </label>
        {translatable && (
          <label className="checkline" title="Off: one value shared by all languages">
            <input type="checkbox" checked={!!f.localized} onChange={(e) => set("localized", e.target.checked)} /> Translated
          </label>
        )}
        <span className="row-tools">
          <button type="button" className="icon" disabled={first} onClick={() => onMove(-1)} aria-label={`Move ${fieldKey} up`} title="Move up">
            ↑
          </button>
          <button type="button" className="icon" disabled={last} onClick={() => onMove(1)} aria-label={`Move ${fieldKey} down`} title="Move down">
            ↓
          </button>
          <button type="button" className="icon" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`More settings for ${fieldKey}`} title="More settings">
            ⋯
          </button>
        </span>
      </div>

      <TypeOptions key={f.type} f={f} raw={raw} set={set} />

      {open && (
        <div className="field-row-more">
          <label>
            Key
            <KeyInput value={fieldKey} taken={taken} onRename={onRename} />
            <small className="quiet">Name in the file. Renaming does not change existing files.</small>
          </label>
          <label>
            Help text
            <input className="input-text" value={f.help ?? ""} onChange={(e) => set("help", e.target.value)} placeholder="Shown under the field" />
          </label>
          <label className="checkline">
            <input type="checkbox" checked={!!f.hidden} onChange={(e) => set("hidden", e.target.checked)} /> Hidden from editors
          </label>
          <button type="button" className="link danger" onClick={onDelete}>
            Remove field
          </button>
        </div>
      )}
      <Issues list={issues} />
    </li>
  );
}

function TypeOptions({ f, raw, set }: { f: Raw; raw: Raw; set(k: string, v: unknown): void }) {
  switch (f.type as Field["type"]) {
    case "select":
    case "multiselect":
      return (
        <label className="type-options">
          Choices (comma-separated)
          <CommaInput value={f.options ?? []} onChange={(v) => set("options", v)} />
        </label>
      );
    case "image":
    case "file": {
      const libs = Object.keys(raw.media ?? {});
      return (
        <label className="type-options">
          Upload to
          {libs.length ? (
            <select value={f.library} onChange={(e) => set("library", e.target.value)}>
              {libs.map((l) => (
                <option key={l}>{l}</option>
              ))}
            </select>
          ) : (
            <span className="field-error">Add a media library first (below, under Media libraries).</span>
          )}
        </label>
      );
    }
    case "reference":
      return (
        <label className="type-options">
          Collection
          <select value={f.collection} onChange={(e) => set("collection", e.target.value)}>
            {Object.entries((raw.collections ?? {}) as Raw).map(([k, c]) => (
              <option key={k} value={k}>
                {c.label ?? k}
              </option>
            ))}
          </select>
        </label>
      );
    case "richtext": {
      const comps = Object.keys(raw.components ?? {});
      if (!comps.length) return null;
      const allowed: string[] | undefined = f.components;
      return (
        <fieldset className="type-options">
          <legend>Components editors can insert</legend>
          {comps.map((c) => (
            <label key={c} className="checkline">
              <input
                type="checkbox"
                checked={!allowed || allowed.includes(c)}
                onChange={(e) => {
                  const cur = allowed ?? comps;
                  const next = e.target.checked ? [...cur, c] : cur.filter((x) => x !== c);
                  set("components", next.length === comps.length ? undefined : next);
                }}
              />{" "}
              {c}
            </label>
          ))}
        </fieldset>
      );
    }
    case "number":
      return (
        <div className="type-options">
          <label>
            Min <input type="number" value={f.min ?? ""} onChange={(e) => set("min", e.target.value === "" ? undefined : Number(e.target.value))} />
          </label>
          <label>
            Max <input type="number" value={f.max ?? ""} onChange={(e) => set("max", e.target.value === "" ? undefined : Number(e.target.value))} />
          </label>
        </div>
      );
    case "object":
    case "list":
      // ponytail: nested fields edited as JSON; a nested builder when people actually need it.
      return (
        <label className="type-options json-block">
          {f.type === "object" ? "Fields in this group (JSON)" : "Each item (JSON field definition)"}
          <JsonArea value={f.type === "object" ? f.fields : f.of} onChange={(v) => set(f.type === "object" ? "fields" : "of", v)} />
        </label>
      );
    case "custom":
      return (
        <label className="type-options">
          Widget name (from a plugin)
          <input value={f.widget ?? ""} onChange={(e) => set("widget", e.target.value)} />
        </label>
      );
    default:
      return null;
  }
}

function CommaInput({ value, onChange }: { value: string[]; onChange(v: string[]): void }) {
  const [text, setText] = useState(value.join(", "));
  return (
    <input
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        onChange(
          e.target.value
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        );
      }}
    />
  );
}

function JsonArea({ value, onChange }: { value: unknown; onChange(v: unknown): void }) {
  const [text, setText] = useState(() => JSON.stringify(value, null, 2));
  const [bad, setBad] = useState<string>();
  return (
    <>
      <textarea
        className={`mono${bad ? " invalid" : ""}`}
        spellCheck={false}
        rows={Math.min(14, text.split("\n").length + 1)}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(JSON.parse(e.target.value));
            setBad(undefined);
          } catch (err) {
            setBad((err as Error).message);
          }
        }}
      />
      {bad && <small className="field-error">Not valid JSON yet: {bad}</small>}
    </>
  );
}
