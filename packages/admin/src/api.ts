import type { EntryData, Schema, TranslationState } from "@okcms/core";

/** API root of the site being edited ("local" under okcms dev). */
export let BASE = "/api/sites/local";
export const selectSite = (id: string) => void (BASE = `/api/sites/${encodeURIComponent(id)}`);

export type Role = "admin" | "editor" | "reviewer";
export interface SiteInfo {
  id: string;
  name: string;
  owner: string;
  repo: string;
  branch: string;
  role: Role;
}
export interface Me {
  user: { id: string; email: string; name: string | null };
  sites: SiteInfo[];
}
export interface Member {
  id: string;
  email: string;
  name: string | null;
  role: Role;
}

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

export interface MediaItem {
  key: string;
  url: string;
  size?: number;
}

export type UploadTicket =
  | { kind: "staged"; path: string; url: string }
  | { kind: "put"; url: string; headers: Record<string, string>; publicUrl: string }
  | { kind: "post"; url: string; token: string };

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
    super(errorText(status, body.error));
    this.status = status;
    this.body = body;
  }
}

/** Readable text for answers that carry none of their own. `status` 0: no answer at all. */
function errorText(status: number, error?: string) {
  if (status === 0) return "Could not reach okcms. Check your connection, and that the server is still running, then try again.";
  if (status === 401) return "You are signed out. Sign in again in another tab, then come back and retry.";
  if (status === 413) return "This is too large to send at once. Try smaller files.";
  if (status >= 500) return `Something went wrong on the server (${status}). Try again in a moment.`;
  return error ?? `The server answered ${status}.`;
}

/** Every failure, a dropped connection included, is an ApiError with a message that can be shown. */
async function call<T>(path: string, init?: RequestInit, root = BASE): Promise<T> {
  const res = await fetch(root + path, { ...init, headers: { "content-type": "application/json" } }).catch(() => {
    throw new ApiError(0, {});
  });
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
  save: (collection: string, entry: string, locales: Record<string, EntryData>, baseShas: EntryView["shas"], media?: Record<string, string>) =>
    call<{ changed: string[] }>(`/c/${collection}/${encodeURIComponent(entry)}`, { method: "PUT", body: JSON.stringify({ locales, baseShas, media }) }),
  /** Without `locale`: the entry with all its translations. */
  remove: (collection: string, entry: string, baseShas: EntryView["shas"], locale?: string) =>
    call<{ changed: string[] }>(`/c/${collection}/${encodeURIComponent(entry)}${locale ? `?locale=${encodeURIComponent(locale)}` : ""}`, { method: "DELETE", body: JSON.stringify({ baseShas }) }),
  media: (library: string, cursor?: string) => call<{ items: MediaItem[]; cursor?: string }>(`/media/${encodeURIComponent(library)}${cursor ? `?cursor=${encodeURIComponent(cursor)}` : ""}`),
  createUpload: (library: string, file: File) =>
    call<UploadTicket>(`/media/${encodeURIComponent(library)}/uploads`, { method: "POST", body: JSON.stringify({ name: file.name, size: file.size }) }),
  commitMedia: (library: string, media: Record<string, string>) => call<void>(`/media/${encodeURIComponent(library)}/files`, { method: "POST", body: JSON.stringify({ media }) }),
  deleteMedia: (library: string, key: string) => call<void>(`/media/${encodeURIComponent(library)}/files?key=${encodeURIComponent(key)}`, { method: "DELETE" }),
};

export const account = {
  /** null: signed out; "local": okcms dev, no accounts. */
  me: async (): Promise<Me | null | "local"> => {
    const res = await fetch("/api/me").catch(() => {
      throw new ApiError(0, {});
    });
    if (res.status === 404) return "local";
    if (res.status === 401) return null;
    if (!res.ok) throw new ApiError(res.status, await res.json().catch(() => ({})));
    return res.json();
  },
  login: (email: string) => call<{ ok: true }>("/auth/login", { method: "POST", body: JSON.stringify({ email }) }, ""),
  logout: () => call<{ ok: true }>("/auth/logout", { method: "POST" }, ""),
  members: () => call<Member[]>("/members"),
  invite: (email: string, role: Role) => call<Member & { invited: boolean }>("/members", { method: "POST", body: JSON.stringify({ email, role }) }),
  remove: (id: string) => call<{ ok: true }>(`/members/${encodeURIComponent(id)}`, { method: "DELETE" }),
};
