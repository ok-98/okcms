import type { Field } from "@okcms/core";
import { useState } from "react";
import { humanize } from "./i18n.ts";

interface Props {
  name: string;
  field: Field;
  value: unknown;
  disabled?: boolean;
  onChange(value: unknown): void;
}

/** Form control per field type (richtext is handled by the editor itself). */
export function FieldInput({ name, field, value, disabled, onChange }: Props) {
  const str = (value ?? "") as string;
  const common = { id: `f-${name}`, disabled };
  switch (field.type) {
    case "string":
      return <input {...common} className={name === "title" ? "input-title" : undefined} value={str} onChange={(e) => onChange(e.target.value)} />;
    case "text":
      return <textarea {...common} rows={3} value={str} onChange={(e) => onChange(e.target.value)} />;
    case "number":
      return <input {...common} type="number" min={field.min} max={field.max} value={value == null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />;
    case "boolean":
      return (
        <label className="toggle">
          <input {...common} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} /> {value === true ? "Yes" : "No"}
        </label>
      );
    case "date":
      return <input {...common} type="date" value={str} onChange={(e) => onChange(e.target.value || undefined)} />;
    case "datetime":
      return <input {...common} type="datetime-local" value={str.slice(0, 16)} onChange={(e) => onChange(e.target.value || undefined)} />;
    case "select":
      return (
        <select {...common} value={str} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">Not set</option>
          {field.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
    case "multiselect": {
      const set = new Set((value as string[] | undefined) ?? []);
      return (
        <div className="checks" role="group" id={common.id}>
          {field.options.map((o) => (
            <label key={o} className="chip-check">
              <input type="checkbox" disabled={disabled} checked={set.has(o)} onChange={(e) => onChange(field.options.filter((x) => (x === o ? e.target.checked : set.has(x))))} /> {o}
            </label>
          ))}
        </div>
      );
    }
    case "object": {
      const obj = (value ?? {}) as Record<string, unknown>;
      return (
        <div className="group" id={common.id}>
          {Object.entries(field.fields)
            .filter(([, f]) => !f.hidden)
            .map(([k, f]) => (
              <label key={k} className="group-field">
                <span>{f.label ?? humanize(k)}</span>
                <FieldInput name={`${name}.${k}`} field={f} value={obj[k]} disabled={disabled} onChange={(v) => onChange({ ...obj, [k]: v })} />
              </label>
            ))}
        </div>
      );
    }
    case "list":
      return <ListInput {...common} name={name} field={field} value={value} onChange={onChange} />;
    case "image":
    case "file":
      // ponytail: path input until the media adapters land (M5).
      return <input {...common} value={str} placeholder="/uploads/picture.jpg" onChange={(e) => onChange(e.target.value || undefined)} />;
    case "custom":
      return <JsonInput {...common} value={value} onChange={onChange} />;
    default:
      return <input {...common} type={field.type === "url" ? "url" : "text"} value={str} onChange={(e) => onChange(e.target.value)} />;
  }
}

function ListInput({ id, name, field, value, disabled, onChange }: { id: string; name: string; field: Extract<Field, { type: "list" }>; value: unknown; disabled?: boolean; onChange(v: unknown): void }) {
  const items = (Array.isArray(value) ? value : []) as unknown[];
  const set = (next: unknown[]) => onChange(next);
  const blank = field.of.type === "object" ? {} : field.of.type === "boolean" ? false : "";
  const full = field.max !== undefined && items.length >= field.max;
  return (
    <div className="list" id={id}>
      {items.length > 0 && (
        <ol>
          {items.map((item, i) => (
            <li key={i}>
              <FieldInput name={`${name}.${i}`} field={field.of} value={item} disabled={disabled} onChange={(v) => set(items.map((x, j) => (j === i ? v : x)))} />
              {!disabled && (
                <span className="row-tools">
                  <button type="button" className="icon" disabled={i === 0} aria-label="Move up" title="Move up" onClick={() => set(items.toSpliced(i - 1, 2, items[i], items[i - 1]))}>
                    ↑
                  </button>
                  <button type="button" className="icon" aria-label="Remove item" title="Remove" onClick={() => set(items.toSpliced(i, 1))}>
                    ×
                  </button>
                </span>
              )}
            </li>
          ))}
        </ol>
      )}
      {!disabled && !full && (
        <button type="button" onClick={() => set([...items, blank])}>
          Add item
        </button>
      )}
    </div>
  );
}

function JsonInput({ value, onChange, ...rest }: { id: string; disabled?: boolean; value: unknown; onChange(v: unknown): void }) {
  const [text, setText] = useState(() => (value === undefined ? "" : JSON.stringify(value, null, 2)));
  const [bad, setBad] = useState(false);
  return (
    <textarea
      {...rest}
      className={`mono${bad ? " invalid" : ""}`}
      spellCheck={false}
      rows={Math.min(12, text.split("\n").length + 1)}
      value={text}
      onChange={(e) => {
        setText(e.target.value);
        try {
          onChange(e.target.value.trim() ? JSON.parse(e.target.value) : undefined);
          setBad(false);
        } catch {
          setBad(true);
        }
      }}
    />
  );
}
