import { useEffect, useState } from "react";
import { ApiError, api, BASE, type MediaItem } from "./api.ts";

/**
 * Files for git libraries wait here until the entry is saved: they are committed together with it.
 * Keyed by the URL the field stores.
 */
const staged = new Map<string, { path: string; file: File; preview: string }>();

/** Staged files the drafts still refer to, as path → base64 for the save request. */
export async function stagedMedia(drafts: unknown) {
  const text = JSON.stringify(drafts);
  const used = [...staged].filter(([url]) => text.includes(JSON.stringify(url).slice(1, -1)));
  if (!used.length) return undefined;
  const out: Record<string, string> = {};
  for (const [, { path, file }] of used) out[path] = await toBase64(file);
  return out;
}

/** After a successful save the files are in the repository. */
export function clearStaged(media: Record<string, string> | undefined) {
  for (const [url, s] of staged) if (media && s.path in media) staged.delete(url);
}

const toBase64 = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve((r.result as string).split(",", 2)[1]!);
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });

/**
 * Uploads through the library's adapter; returns the URL to store in the field.
 * `now`: git files are committed at once (media page) instead of waiting for the entry save.
 */
async function upload(library: string, file: File, now = false): Promise<string> {
  const t = await api.createUpload(library, file);
  if (t.kind === "staged" && now) {
    await api.commitMedia(library, { [t.path]: await toBase64(file) });
    return t.url;
  }
  if (t.kind === "staged") {
    staged.set(t.url, { path: t.path, file, preview: URL.createObjectURL(file) });
    return t.url;
  }
  if (t.kind === "put") {
    const res = await fetch(t.url, { method: "PUT", headers: t.headers, body: file });
    if (!res.ok) throw new Error(`The storage refused the upload (${res.status}). Check the bucket's CORS settings.`);
    return t.publicUrl;
  }
  const form = new FormData();
  form.append("file", file);
  const res = await fetch(t.url, { method: "POST", headers: { authorization: `Bearer ${t.token}` }, body: form });
  const body = (await res.json().catch(() => ({}))) as { url?: string; error?: string };
  if (!res.ok || !body.url) throw new Error(body.error ?? `The upload endpoint answered ${res.status}.`);
  return body.url;
}

/** Where the admin can show a file: staged → local copy, absolute URLs as they are, repo files through okcms. */
const previewUrl = (library: string, url: string) =>
  staged.get(url)?.preview ?? (/^https?:\/\//.test(url) ? url : `${BASE}/media/${encodeURIComponent(library)}/file?url=${encodeURIComponent(url)}`);

const isImage = (url: string) => /\.(jpe?g|png|gif|webp|avif|svg)$/i.test(url);

export function MediaInput({ id, library, image, value, disabled, onChange }: { id: string; library: string; image: boolean; value: unknown; disabled?: boolean; onChange(v: string | undefined): void }) {
  const url = typeof value === "string" ? value : "";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [browsing, setBrowsing] = useState(false);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    setError(undefined);
    try {
      onChange(await upload(library, file));
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const drop = useDrop(disabled || busy ? undefined : (files) => void pick(files[0]));

  return (
    <div className={`media${drop.over ? " is-over" : ""}`} id={id} {...drop.props}>
      {url && (
        <div className="media-current">
          {image && isImage(url) ? <img src={previewUrl(library, url)} alt="" /> : null}
          <span className="media-url" title={url}>{url}</span>
          {staged.has(url) && <span className="field-state">Saved with the entry</span>}
        </div>
      )}
      {!disabled && (
        <div className="media-actions">
          <label className={`button${busy ? " is-busy" : ""}`}>
            {busy ? "Uploading…" : url ? "Replace" : "Upload"}
            <input type="file" hidden disabled={busy} accept={image ? "image/*" : undefined} onChange={(e) => void pick(e.target.files?.[0]).then(() => (e.target.value = ""))} />
          </label>
          <button type="button" onClick={() => setBrowsing(!browsing)} aria-expanded={browsing}>
            Choose existing
          </button>
          {url && (
            <button type="button" className="link danger" onClick={() => onChange(undefined)}>
              Remove
            </button>
          )}
        </div>
      )}
      {error && <p className="field-error">{error}</p>}
      {browsing && (
        <Library
          library={library}
          image={image}
          onPick={(u) => {
            onChange(u);
            setBrowsing(false);
          }}
        />
      )}
    </div>
  );
}

/** Drag & drop of files onto an element; `onFiles` undefined = not accepting. */
function useDrop(onFiles?: (files: File[]) => void) {
  const [over, setOver] = useState(false);
  const has = (e: React.DragEvent) => !!onFiles && e.dataTransfer.types.includes("Files");
  return {
    over,
    props: {
      onDragOver: (e: React.DragEvent) => {
        if (!has(e)) return;
        e.preventDefault();
        setOver(true);
      },
      onDragLeave: (e: React.DragEvent) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(false);
      },
      onDrop: (e: React.DragEvent) => {
        setOver(false);
        if (!has(e)) return;
        e.preventDefault();
        onFiles!([...e.dataTransfer.files]);
      },
    },
  };
}

/** Media page: all files of one library, upload by drop or picker, delete. */
export function MediaPage({ name, readOnly }: { name: string; readOnly: boolean }) {
  const [generation, setGeneration] = useState(0);
  const [status, setStatus] = useState<{ busy?: string; error?: string }>({});

  const add = async (files: File[]) => {
    for (const [i, file] of files.entries()) {
      setStatus({ busy: files.length > 1 ? `Uploading ${i + 1} of ${files.length}…` : `Uploading ${file.name}…` });
      try {
        await upload(name, file, true);
      } catch (e) {
        setStatus({ error: `${file.name}: ${(e as Error).message}` });
        setGeneration((g) => g + 1);
        return;
      }
    }
    setStatus({});
    setGeneration((g) => g + 1);
  };
  const remove = async (item: MediaItem) => {
    if (!confirm(`Delete ${item.key}? Entries that use this file will show a broken link.`)) return;
    try {
      await api.deleteMedia(name, item.key);
      setGeneration((g) => g + 1);
    } catch (e) {
      setStatus({ error: (e as Error).message });
    }
  };
  const drop = useDrop(readOnly || status.busy ? undefined : (files) => void add(files));

  return (
    <div className={`page media-page${drop.over ? " is-over" : ""}`} {...drop.props}>
      <header className="page-head">
        <h1 className="page-title">{name}</h1>
        {!readOnly && (
          <label className={`button primary${status.busy ? " is-busy" : ""}`}>
            {status.busy ?? "Upload files"}
            <input type="file" multiple hidden disabled={!!status.busy} onChange={(e) => void add([...(e.target.files ?? [])]).then(() => (e.target.value = ""))} />
          </label>
        )}
      </header>
      {!readOnly && <p className="quiet">Drop files anywhere on this page to upload them.</p>}
      {status.error && <p className="field-error">{status.error}</p>}
      <Library key={generation} library={name} image={false} onDelete={readOnly ? undefined : remove} />
    </div>
  );
}

function Library({ library, image, onPick, onDelete }: { library: string; image: boolean; onPick?(url: string): void; onDelete?(item: MediaItem): void }) {
  const [items, setItems] = useState<MediaItem[]>();
  const [cursor, setCursor] = useState<string>();
  const [error, setError] = useState<string>();
  const load = (c?: string) =>
    api.media(library, c).then(
      (r) => {
        setItems((prev) => [...(c ? (prev ?? []) : []), ...r.items]);
        setCursor(r.cursor);
      },
      (e: Error) => setError(e.message),
    );
  useEffect(() => void load(), []);

  if (error) return <p className="field-error">{error}</p>;
  if (!items) return <p className="quiet">Loading files…</p>;
  const shown = image ? items.filter((i) => isImage(i.url)) : items;
  if (!shown.length) return <p className="quiet">No files in this library yet.</p>;
  return (
    <div className="media-library">
      <ul>
        {shown.map((i) => {
          const thumb = (
            <>
              {isImage(i.url) ? <img src={previewUrl(library, i.url)} alt="" loading="lazy" /> : <span className="media-file">{i.key.split(".").pop()}</span>}
              <span>{i.key.split("/").pop()}</span>
            </>
          );
          return (
            <li key={i.key}>
              {onPick ? (
                <button type="button" onClick={() => onPick(i.url)} title={i.key}>
                  {thumb}
                </button>
              ) : (
                <a className="media-item" href={previewUrl(library, i.url)} target="_blank" rel="noreferrer" title={i.key}>
                  {thumb}
                </a>
              )}
              {onDelete && (
                <button type="button" className="link danger" onClick={() => onDelete(i)} aria-label={`Delete ${i.key}`}>
                  Delete
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {cursor && <button type="button" onClick={() => void load(cursor)}>Show more</button>}
    </div>
  );
}
