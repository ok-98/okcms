import type { Field } from "@okcms/core";
import { useState } from "react";

interface Props {
  name: string;
  field: Field;
  value: unknown;
  disabled?: boolean;
  onChange(value: unknown): void;
}

/** Form control per field type. Complex types use a JSON textarea until M3. */
export function FieldInput({ name, field, value, disabled, onChange }: Props) {
  const str = (value ?? "") as string;
  const common = { id: `f-${name}`, disabled };
  switch (field.type) {
    case "text":
      return <textarea {...common} rows={3} value={str} onChange={(e) => onChange(e.target.value)} />;
    case "richtext":
      return <textarea {...common} className="mono" rows={18} value={str} onChange={(e) => onChange(e.target.value)} />;
    case "number":
      return <input {...common} type="number" value={value == null ? "" : String(value)} onChange={(e) => onChange(e.target.value === "" ? undefined : Number(e.target.value))} />;
    case "boolean":
      return <input {...common} type="checkbox" checked={value === true} onChange={(e) => onChange(e.target.checked)} />;
    case "date":
      return <input {...common} type="date" value={str} onChange={(e) => onChange(e.target.value || undefined)} />;
    case "datetime":
      return <input {...common} type="datetime-local" value={str.slice(0, 16)} onChange={(e) => onChange(e.target.value || undefined)} />;
    case "select":
      return (
        <select {...common} value={str} onChange={(e) => onChange(e.target.value || undefined)}>
          <option value="">—</option>
          {field.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      );
    case "multiselect": {
      const set = new Set((value as string[] | undefined) ?? []);
      return (
        <div className="checks">
          {field.options.map((o) => (
            <label key={o}>
              <input type="checkbox" disabled={disabled} checked={set.has(o)} onChange={(e) => onChange(field.options.filter((x) => (x === o ? e.target.checked : set.has(x))))} /> {o}
            </label>
          ))}
        </div>
      );
    }
    case "object":
    case "list":
    case "custom":
      return <JsonInput {...common} value={value} onChange={onChange} />;
    default:
      return <input {...common} type={field.type === "url" ? "url" : "text"} value={str} onChange={(e) => onChange(e.target.value)} />;
  }
}

function JsonInput({ value, onChange, ...rest }: { id: string; disabled?: boolean; value: unknown; onChange(v: unknown): void }) {
  const [text, setText] = useState(() => (value === undefined ? "" : JSON.stringify(value, null, 2)));
  const [bad, setBad] = useState(false);
  return (
    <textarea
      {...rest}
      className={`mono${bad ? " invalid" : ""}`}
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
