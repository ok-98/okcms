import { entryPath, type Field, type FieldType } from "@okcms/core";
import { useEffect, useState } from "react";
import { ApiError, api, type Issue } from "./api.ts";
import { slugify } from "./EntryList.tsx";
import { humanize, languageName } from "./i18n.ts";
import { go, href } from "./router.ts";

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
  ["reference", "Entry from another collection"],
  ["object", "Group of fields"],
  ["list", "List"],
  ["custom", "Custom widget"],
];
const TYPE_KEYS = ["options", "library", "collection", "fields", "of", "min", "max", "components", "widget", "from"];

const STARTER: Raw = { version: 1, locales: { default: "en", available: ["en"] }, collections: {} };

const pathKey = (p: Issue["path"]) => (Array.isArray(p) ? p.join("/") : p);

export function SchemaBuilder({ selected, onSaved }: { selected?: string; onSaved(): void }) {
  const [raw, setRaw] = useState<Raw>();
  const [sha, setSha] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [message, setMessage] = useState<{ kind: "saved" | "error"; text: string }>();
  const [loadError, setLoadError] = useState<string>();
  const [adding, setAdding] = useState(false);

  const load = () =>
    api.rawSchema().then(
      (r) => {
        setRaw(r.schema ?? structuredClone(STARTER));
        setSha(r.sha);
        setDirty(!r.schema);
        setIssues([]);
      },
      (e: ApiError) => setLoadError(e.body.issues?.[0]?.message ?? e.message),
    );
  useEffect(() => void load(), []);

  if (loadError) return <p className="page field-error">{loadError}</p>;
  if (!raw) return <p className="page quiet">Loading…</p>;

  const update = (fn: (draft: Raw) => void) => {
    const next = structuredClone(raw);
    fn(next);
    setRaw(next);
    setDirty(true);
    setMessage(undefined);
  };

  const save = async () => {
    try {
      const { changed } = await api.saveSchema(raw, sha);
      setMessage({ kind: "saved", text: changed.length ? "Saved .okcms/schema.json." : "Nothing changed." });
      setIssues([]);
      setDirty(false);
      setSha((await api.rawSchema()).sha);
      onSaved();
    } catch (e) {
      if (!(e instanceof ApiError)) throw e;
      if (e.status === 422 && e.body.issues) {
        setIssues(e.body.issues);
        setMessage({ kind: "error", text: `The content model was not saved: ${e.body.issues.length === 1 ? "1 problem" : `${e.body.issues.length} problems`} to fix.` });
      } else if (e.status === 409) setMessage({ kind: "error", text: "schema.json was changed outside okcms. Reload to get the new version (your changes here are discarded)." });
      else setMessage({ kind: "error", text: e.message });
    }
  };

  const issuesAt = (...prefix: string[]) => issues.filter((i) => pathKey(i.path).startsWith(prefix.join("/")));
  const collections: Raw = raw.collections ?? {};
  const names = Object.keys(collections);
  const current = selected && selected in collections ? selected : undefined;
  const locales: { default: string; available: string[] } = raw.locales ?? { default: "en", available: ["en"] };

  return (
    <div className="page builder">
      <header className="page-head">
        <h1 className="page-title">Content model</h1>
        <div className="save-area">
          <span className="save-state">{dirty ? "Unsaved changes" : ""}</span>
          {message?.kind === "error" && message.text.includes("Reload") && <button onClick={load}>Reload</button>}
          <button className="primary" disabled={!dirty} onClick={save}>
            Save content model
          </button>
        </div>
      </header>
      <p className="lede">Which kinds of content the site has, which fields they use, and which languages they are written in. Saved to .okcms/schema.json in the repository.</p>

      {message && (
        <div className={`notice notice-${message.kind}`} role={message.kind === "saved" ? "status" : "alert"}>
          {message.text}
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
        <LanguageEditor locales={locales} onChange={(l) => update((d) => void (d.locales = l))} />
        <Issues list={issuesAt("locales")} />
      </section>

      <section className="builder-section builder-split">
        <nav className="builder-list" aria-label="Collections">
          <h2>Collections</h2>
          {names.map((n) => (
            <a key={n} href={href("schema", n)} aria-current={n === current ? "page" : undefined} className={issuesAt("collections", n).length ? "has-issue" : undefined}>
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
              onRename={(to) => {
                update((d) => void (d.collections = Object.fromEntries(Object.entries(d.collections).map(([k, v]) => [k === current ? to : k, v]))));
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
  const valid = /^[A-Za-z_][A-Za-z0-9_-]*$/.test(name) && !taken.has(name);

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
        {taken.has(name) && <small className="field-error">A collection with this name already exists.</small>}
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
  issuesAt(...path: string[]): Issue[];
  onChange(fn: (c: Raw) => void): void;
  onRename(to: string): void;
  onDelete(): void;
}

function CollectionEditor({ name, c, raw, issuesAt, onChange, onRename, onDelete }: CollectionProps) {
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
          <input value={c.label ?? ""} onChange={(e) => set("label", e.target.value)} placeholder={name} />
        </label>
        <label>
          Key
          <input defaultValue={name} onBlur={(e) => e.target.value !== name && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(e.target.value) && onRename(e.target.value)} />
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
              <option value="suffix">Language in file name (post.en.mdx)</option>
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

      <h3>Fields</h3>
      <Issues list={issuesAt("fields").filter((i) => pathKey(i.path).split("/").length === 3)} />
      <ol className="field-rows">
        {keys.map((k, i) => (
          <FieldRow
            key={k}
            fieldKey={k}
            f={fields[k]}
            raw={raw}
            translatable={locales.length > 1 && (c.i18n ?? "none") !== "none"}
            issues={issuesAt("fields", k)}
            onChange={(f) => setFields((es) => es.map(([kk, v]) => [kk, kk === k ? f : v]))}
            onRename={(to) => setFields((es) => es.map(([kk, v]) => [kk === k ? to : kk, v]))}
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
          if (!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(key) || key in fields || key === "_okcms") return;
          setFields((es) => [...es, [key, { type: "string" }]]);
          setNewKey("");
        }}
      >
        <input value={newKey} onChange={(e) => setNewKey(e.target.value)} placeholder="Field key, e.g. author" aria-label="New field key" />
        <button disabled={!/^[A-Za-z_][A-Za-z0-9_-]*$/.test(newKey.trim()) || newKey.trim() in fields}>Add field</button>
      </form>

      <p className="danger-zone">
        <button className="link danger" onClick={onDelete}>
          Remove this collection
        </button>
      </p>
    </div>
  );
}

interface FieldRowProps {
  fieldKey: string;
  f: Raw;
  raw: Raw;
  translatable: boolean;
  issues: Issue[];
  onChange(f: Raw): void;
  onRename(to: string): void;
  onMove(dir: -1 | 1): void;
  onDelete(): void;
}

function FieldRow({ fieldKey, f, raw, translatable, issues, onChange, onRename, onMove, onDelete }: FieldRowProps) {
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
          <button type="button" className="icon" onClick={() => onMove(-1)} aria-label={`Move ${fieldKey} up`} title="Move up">
            ↑
          </button>
          <button type="button" className="icon" onClick={() => onMove(1)} aria-label={`Move ${fieldKey} down`} title="Move down">
            ↓
          </button>
          <button type="button" className="icon" onClick={() => setOpen(!open)} aria-expanded={open} aria-label={`More settings for ${fieldKey}`} title="More settings">
            ⋯
          </button>
        </span>
      </div>

      <TypeOptions f={f} raw={raw} set={set} />

      {open && (
        <div className="field-row-more">
          <label>
            Key
            <input defaultValue={fieldKey} onBlur={(e) => e.target.value !== fieldKey && /^[A-Za-z_][A-Za-z0-9_-]*$/.test(e.target.value) && onRename(e.target.value)} />
            <small className="quiet">Name in the file. Renaming does not change existing files.</small>
          </label>
          <label>
            Help text
            <input value={f.help ?? ""} onChange={(e) => set("help", e.target.value)} placeholder="Shown under the field" />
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
            {Object.keys(raw.collections ?? {}).map((c) => (
              <option key={c}>{c}</option>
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
