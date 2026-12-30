import type { Field } from "@okcms/core";
import { useEffect, useState } from "react";
import { api, type EntrySummary } from "./api.ts";
import { humanize } from "./i18n.ts";
import { MediaInput } from "./Media.tsx";

interface Props {
  name: string;
  field: Field;
  value: unknown;
  disabled?: boolean;
  /** Accessible name where no visible label points at the control (list items). */
  label?: string;
  /** Id of the element that says what is wrong with the value. */
  errorId?: string;
  onChange(value: unknown): void;
}

/** Fields made of several controls: a <label> can't name them (and would press their first button). */
const GROUPS: Field["type"][] = ["richtext", "multiselect", "object", "list", "image", "file"];

/** Visible label of a field, tied to its control (or group of controls) `f-<name>`. */
export function FieldLabel({ name, field, className, children }: { name: string; field: Field; className?: string; children?: React.ReactNode }) {
  const content = (
    <>
      {field.label ?? humanize(name.split(".").pop()!)}
      {field.required && (
        <span className="required" title="Required" role="img" aria-label="required">
          *
        </span>
      )}
      {children}
    </>
  );
  return GROUPS.includes(field.type) ? (
    <div className={className} id={`l-${name}`}>
      {content}
    </div>
  ) : (
    <label className={className} htmlFor={`f-${name}`}>
      {content}
    </label>
  );
}

/** Form control per field type (top-level richtext is handled by the entry editor itself). */
export function FieldInput({ name, field, value, disabled, label, errorId, onChange }: Props) {
  const str = value == null ? "" : String(value);
  const common = { id: `f-${name}`, disabled, "aria-label": label, "aria-invalid": errorId ? (true as const) : undefined, "aria-describedby": errorId };
  const group = { id: common.id, role: "group", "aria-describedby": errorId, ...(label ? { "aria-label": label } : { "aria-labelledby": `l-${name}` }) };
  switch (field.type) {
    case "string":
      return <input {...common} className={name === "title" ? "input-title" : "input-text"} value={str} onChange={(e) => onChange(e.target.value)} />;
    case "text":
    case "richtext": // inside a group or list
      return <textarea {...common} className={field.type === "text" ? "input-text" : undefined} rows={field.type === "text" ? 3 : 8} value={str} onChange={(e) => onChange(e.target.value)} />;
    case "number":
      return <input {...common} type="number" step="any" min={field.min} max={field.max} value={str} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />;
    case "boolean":
      return (
        <label className="checkline">
          <input {...common} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} /> {value === true ? "Yes" : "No"}
        </label>
      );
    // A value the date pickers can't show stays visible and editable as text.
    case "date":
      return <input {...common} type={!str || /^\d{4}-\d\d-\d\d$/.test(str) ? "date" : "text"} value={str} onChange={(e) => onChange(e.target.value || undefined)} />;
    case "datetime": {
      const [, day, time = "T00:00", seconds = "", zone = ""] = /^(\d{4}-\d\d-\d\d)(?:(T\d\d:\d\d)(:\d\d(?:\.\d+)?)?(Z|[+-]\d\d:\d\d)?)?$/.exec(str) ?? [];
      if (str && !day) return <input {...common} value={str} onChange={(e) => onChange(e.target.value || undefined)} />;
      return (
        <>
          {/* Seconds and time zone are not in the picker: they are kept as written. */}
          <input {...common} type="datetime-local" value={day ? day + time : ""} onChange={(e) => onChange(e.target.value ? e.target.value.slice(0, 16) + seconds + zone : undefined)} />
          {zone && <small className="quiet">Time zone: {zone === "Z" ? "UTC" : `UTC${zone}`}</small>}
        </>
      );
    }
    case "select":
      return (
        <select {...common} value={str} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">Not set</option>
          {field.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
          {str && !field.options.includes(str) && <option value={str}>{str} (not one of the choices)</option>}
        </select>
      );
    case "multiselect": {
      const chosen = (Array.isArray(value) ? value : []).map(String);
      // Values that are no longer choices stay visible, so they can be unticked.
      const options = [...new Set([...field.options, ...chosen])];
      return (
        <div className="checks" {...group}>
          {options.map((o) => (
            <label key={o} className="chip-check">
              <input type="checkbox" disabled={disabled} checked={chosen.includes(o)} onChange={(e) => onChange(options.filter((x) => (x === o ? e.target.checked : chosen.includes(x))))} /> {o}
              {!field.options.includes(o) && " (not one of the choices)"}
            </label>
          ))}
        </div>
      );
    }
    case "object": {
      const obj = (value ?? {}) as Record<string, unknown>;
      return (
        <div className="group" {...group}>
          {Object.entries(field.fields)
            .filter(([, f]) => !f.hidden)
            .map(([k, f]) => (
              <div key={k} className="group-field">
                <FieldLabel name={`${name}.${k}`} field={f} />
                {f.help && <p className="field-help">{f.help}</p>}
                <FieldInput name={`${name}.${k}`} field={f} value={obj[k]} disabled={disabled} onChange={(v) => onChange({ ...obj, [k]: v })} />
              </div>
            ))}
        </div>
      );
    }
    case "list":
      return <ListInput group={group} name={name} field={field} value={value} disabled={disabled} onChange={onChange} />;
    case "image":
    case "file":
      return <MediaInput group={group} disabled={disabled} library={field.library} image={field.type === "image"} value={value} onChange={onChange} />;
    case "reference":
      return <ReferenceInput {...common} collection={field.collection} value={str} onChange={onChange} />;
    case "custom":
      return <JsonInput {...common} value={value} onChange={onChange} />;
    case "url":
      // Not type="url": paths like /about are valid too. Cleared means "not set", "" is not a link.
      return <input {...common} inputMode="url" value={str} placeholder="https://… or /path" onChange={(e) => onChange(e.target.value.trim() || undefined)} />;
    default:
      return <input {...common} value={str} onChange={(e) => onChange(e.target.value)} />;
  }
}

type Group = React.HTMLAttributes<HTMLDivElement>;

function ListInput({ group, name, field, value, disabled, onChange }: { group: Group; name: string; field: Extract<Field, { type: "list" }>; value: unknown; disabled?: boolean; onChange(v: unknown): void }) {
  const items = (Array.isArray(value) ? value : []) as unknown[];
  const blank = field.of.type === "object" ? {} : field.of.type === "boolean" ? false : field.of.type === "list" || field.of.type === "multiselect" ? [] : "";
  const full = field.max !== undefined && items.length >= field.max;
  const swap = (i: number) => onChange(items.toSpliced(i, 2, items[i + 1], items[i]));
  return (
    <div className="list" {...group}>
      {items.length > 0 && (
        <ol>
          {items.map((item, i) => (
            <li key={i}>
              <FieldInput name={`${name}.${i}`} label={`${field.of.label ?? "Item"} ${i + 1}`} field={field.of} value={item} disabled={disabled} onChange={(v) => onChange(items.map((x, j) => (j === i ? (v ?? blank) : x)))} />
              {!disabled && (
                <span className="row-tools">
                  <button type="button" className="icon" disabled={i === 0} aria-label={`Move item ${i + 1} up`} title="Move up" onClick={() => swap(i - 1)}>
                    ↑
                  </button>
                  <button type="button" className="icon" disabled={i === items.length - 1} aria-label={`Move item ${i + 1} down`} title="Move down" onClick={() => swap(i)}>
                    ↓
                  </button>
                  <button type="button" className="icon" aria-label={`Remove item ${i + 1}`} title="Remove" onClick={() => onChange(items.toSpliced(i, 1))}>
                    ×
                  </button>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      {disabled ? (
        !items.length && <span className="quiet">Empty</span>
      ) : full ? (
        <small className="quiet">No more than {field.max} items.</small>
      ) : (
        <button type="button" onClick={() => onChange([...items, blank])}>
          Add item
        </button>
      )}
    </div>
  );
}

/** Entries per collection, shared by the reference fields of one form; forgotten soon after, so new entries show up. */
const entryLists = new Map<string, Promise<EntrySummary[]>>();
function entriesOf(collection: string) {
  let list = entryLists.get(collection);
  if (!list) {
    list = api.list(collection);
    entryLists.set(collection, list);
    setTimeout(() => entryLists.delete(collection), 10_000);
  }
  return list;
}

function ReferenceInput({ collection, value, onChange, ...rest }: { id: string; disabled?: boolean; collection: string; value: string; onChange(v: unknown): void }) {
  const [entries, setEntries] = useState<EntrySummary[] | "failed">();
  useEffect(() => {
    let gone = false;
    entriesOf(collection).then((e) => gone || setEntries(e), () => gone || setEntries("failed"));
    return () => void (gone = true);
  }, [collection]);
  // Without the list the entry's name can still be typed.
  if (entries === "failed") return <input {...rest} value={value} onChange={(e) => onChange(e.target.value || undefined)} />;
  return (
    <select {...rest} value={value} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{entries ? "Not set" : "Loading…"}</option>
      {entries?.map((e) => (
        <option key={e.entry} value={e.entry}>
          {e.title && String(e.title) !== e.entry ? `${e.title} (${e.entry})` : e.entry}
        </option>
      ))}
      {value && !entries?.some((e) => e.entry === value) && <option value={value}>{entries ? `${value} (no such entry)` : value}</option>}
    </select>
  );
}

function JsonInput({ value, onChange, ...rest }: { id: string; disabled?: boolean; "aria-invalid"?: true; value: unknown; onChange(v: unknown): void }) {
  const [text, setText] = useState(() => (value === undefined ? "" : JSON.stringify(value, null, 2)));
  const [bad, setBad] = useState<string>();
  return (
    <>
      <textarea
        {...rest}
        className={`mono${bad ? " invalid" : ""}`}
        aria-invalid={!!bad || rest["aria-invalid"]}
        spellCheck={false}
        rows={Math.min(12, text.split("\n").length + 1)}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            onChange(e.target.value.trim() ? JSON.parse(e.target.value) : undefined);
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
