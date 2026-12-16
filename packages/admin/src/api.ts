import type { EntryData, Schema, TranslationState } from "@okcms/core";

export const BASE = "/api/sites/local";

export interface EntrySummary {
  entry: string;
  title?: string;
  locales: string[];
}

export interface EntryView {
  entry: string;
  locales: Record<string, EntryData>;
  shas: Record<string, string | null>;
  status: Record<string, Record<string, TranslationState>>;
}

export interface Issue {
  locale?: string;
  /** Entry issues use "a.b", schema issues (zod) use ["a", "b"]. */
  path: string | (string | number)[];
  message: string;
}

export class ApiError extends Error {
  status: number;
  body: { error?: string; issues?: Issue[]; paths?: string[] };
  constructor(status: number, body: ApiError["body"]) {
    super(body.error ?? `HTTP ${status}`);
    this.status = status;
    this.body = body;
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(BASE + path, { ...init, headers: { "content-type": "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, body);
  return body as T;
}

export const api = {
  schema: () => call<Schema>("/schema"),
  rawSchema: () => call<{ schema: Record<string, any> | null; sha: string | null }>("/schema/raw"),
  saveSchema: (schema: unknown, baseSha: string | null) => call<{ changed: string[] }>("/schema", { method: "PUT", body: JSON.stringify({ schema, baseSha }) }),
  list: (collection: string) => call<EntrySummary[]>(`/c/${collection}`),
  get: (collection: string, entry: string) => call<EntryView>(`/c/${collection}/${encodeURIComponent(entry)}`),
  save: (collection: string, entry: string, locales: Record<string, EntryData>, baseShas: EntryView["shas"]) =>
    call<{ changed: string[] }>(`/c/${collection}/${encodeURIComponent(entry)}`, { method: "PUT", body: JSON.stringify({ locales, baseShas }) }),
};
