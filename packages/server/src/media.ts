// Media libraries: git (files committed with the entry), s3 (presigned uploads), http (your own endpoint).
import type { Schema } from "@okcms/core";
import { type Backend, fromBase64, toBase64 } from "./backend.ts";
import { NotFoundError } from "./content.ts";

export interface MediaItem {
  key: string;
  url: string;
  size?: number;
  modified?: string;
}

/** What the browser does with a file. */
export type UploadTicket =
  /** git: keep the file and send it with the next save (one commit, no orphan files). */
  | { kind: "staged"; path: string; url: string }
  /** s3: PUT the bytes to `url` with exactly these headers. */
  | { kind: "put"; url: string; headers: Record<string, string>; publicUrl: string }
  /** http: POST multipart `file` to `url` with `Authorization: Bearer <token>`; it answers { url }. */
  | { kind: "post"; url: string; token: string };

export class MediaError extends Error {}

/** Files a browser could run as a page (html, svg, js…) are refused unless a library lists them. */
const TYPES: Record<string, string> = {
  jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", gif: "image/gif", webp: "image/webp", avif: "image/avif",
  pdf: "application/pdf", mp4: "video/mp4", webm: "video/webm", mp3: "audio/mpeg", wav: "audio/wav", txt: "text/plain",
  csv: "text/csv", zip: "application/zip", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", svg: "image/svg+xml",
};
const DEFAULT_EXTENSIONS = Object.keys(TYPES).filter((e) => e !== "svg");
const MAX_SIZE = 20 * 1024 * 1024;

type Library = Schema["media"][string];
const str = (lib: Library, key: string) => (typeof lib[key] === "string" ? (lib[key] as string) : undefined);
const trim = (s: string) => s.replace(/^\/+|\/+$/g, "");
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
const rand = () => hex(crypto.getRandomValues(new Uint8Array(3)).buffer);

export class MediaService {
  private media: Schema["media"];
  private backend: Backend;
  private secret: (name: string) => string | undefined;

  /** `secret` resolves "env:NAME" references from the schema (local: process env; online: per-site Worker secrets). */
  constructor(schema: Schema, backend: Backend, secret: (name: string) => string | undefined) {
    this.media = schema.media;
    this.backend = backend;
    this.secret = secret;
  }

  private lib(name: string) {
    const lib = this.media[name];
    if (!lib) throw new NotFoundError(`No media library "${name}"`);
    return lib;
  }

  /** Secrets must be references, never values in the repository. */
  private env(lib: Library, key: string) {
    const ref = str(lib, key);
    if (!ref?.startsWith("env:")) throw new MediaError(`Media setting "${key}" must be "env:NAME" (secrets do not belong in the repository)`);
    const value = this.secret(ref.slice(4));
    if (!value) throw new MediaError(`Secret ${ref.slice(4)} is not set on the server`);
    return value;
  }

  /** "Cat Photo.JPG" → "cat-photo.jpg", or an error for types the library does not take. */
  private fileName(lib: Library, name: string) {
    const m = /^(.*?)(?:\.([A-Za-z0-9]+))?$/.exec(name.split(/[\\/]/).pop()!)!;
    const ext = (m[2] ?? "").toLowerCase();
    const allowed = Array.isArray(lib.extensions) ? (lib.extensions as string[]) : DEFAULT_EXTENSIONS;
    if (!allowed.includes(ext)) throw new MediaError(`.${ext || "?"} files cannot be uploaded here. Allowed: ${allowed.join(", ")}`);
    const base = m[1]!.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 60) || "file";
    return { base, ext, type: TYPES[ext] ?? "application/octet-stream" };
  }

  async list(name: string, opts: { prefix?: string; cursor?: string } = {}): Promise<{ items: MediaItem[]; cursor?: string }> {
    const lib = this.lib(name);
    if (lib.adapter === "git") {
      const dir = trim(str(lib, "dir") ?? "public/uploads");
      const paths = await this.backend.listFiles(dir);
      return { items: paths.map((p) => p.slice(dir.length + 1)).filter((k) => k.startsWith(opts.prefix ?? "")).map((key) => ({ key, url: this.gitUrl(lib, key) })) };
    }
    if (lib.adapter === "s3") {
      const s3 = this.s3(lib);
      const query: Record<string, string> = { "list-type": "2", prefix: s3.prefix + (opts.prefix ?? ""), "max-keys": "200" };
      if (opts.cursor) query["continuation-token"] = opts.cursor;
      const url = await presign({ ...s3, method: "GET", key: "", query, expires: 60 });
      const res = await fetch(url);
      if (!res.ok) throw new MediaError(`Listing ${name} failed: ${res.status}`);
      const xml = await res.text();
      const tag = (s: string, t: string) => new RegExp(`<${t}>([^<]*)</${t}>`).exec(s)?.[1];
      const items = [...xml.matchAll(/<Contents>([\s\S]*?)<\/Contents>/g)].map(([, c]) => {
        const key = xmlText(tag(c!, "Key")!);
        return { key, url: `${s3.publicUrl}/${key}`, size: Number(tag(c!, "Size")), modified: tag(c!, "LastModified") ?? undefined };
      });
      const next = tag(xml, "NextContinuationToken");
      return { items, cursor: next ? xmlText(next) : undefined };
    }
    // http: optional GET on the endpoint.
    const endpoint = this.httpEndpoint(lib);
    const u = new URL(endpoint);
    if (opts.prefix) u.searchParams.set("prefix", opts.prefix);
    if (opts.cursor) u.searchParams.set("cursor", opts.cursor);
    const res = await fetch(u, { headers: { authorization: `Bearer ${await this.ticket(lib, name, { action: "list" })}` } });
    if (res.status === 404 || res.status === 405) return { items: [] };
    if (!res.ok) throw new MediaError(`Listing ${name} failed: ${res.status}`);
    return (await res.json()) as { items: MediaItem[]; cursor?: string };
  }

  async createUpload(name: string, file: { name: string; size: number }, user: string): Promise<UploadTicket> {
    const lib = this.lib(name);
    const max = typeof lib.maxSize === "number" ? lib.maxSize : MAX_SIZE;
    if (!(file.size > 0) || file.size > max) throw new MediaError(`Files can be at most ${Math.round(max / 1024 / 1024)} MB`);
    const { base, ext, type } = this.fileName(lib, file.name);

    if (lib.adapter === "git") {
      const dir = trim(str(lib, "dir") ?? "public/uploads");
      const taken = new Set(await this.backend.listFiles(dir));
      let key = `${base}.${ext}`;
      while (taken.has(`${dir}/${key}`)) key = `${base}-${rand()}.${ext}`;
      return { kind: "staged", path: `${dir}/${key}`, url: this.gitUrl(lib, key) };
    }
    if (lib.adapter === "s3") {
      const s3 = this.s3(lib);
      const d = new Date();
      // Random part: keys are never overwritten (no existence check needed).
      const key = `${s3.prefix}${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, "0")}/${base}-${rand()}.${ext}`;
      const headers = { "content-type": type };
      // content-length is signed so the bucket rejects a body of any other size; the browser sets it itself.
      const url = await presign({ ...s3, method: "PUT", key, headers: { ...headers, "content-length": String(file.size) }, expires: 600 });
      return { kind: "put", url, headers, publicUrl: `${s3.publicUrl}/${key}` };
    }
    return { kind: "post", url: this.httpEndpoint(lib), token: await this.ticket(lib, name, { action: "upload", user, name: `${base}.${ext}`, type, size: file.size }) };
  }

  /**
   * Files sent with an entry save (git libraries): only new files directly inside a git library's
   * folder, with an allowed type and size. Returns commit changes; their base sha is null (must not exist).
   */
  staged(files: Record<string, string> | undefined) {
    const out: { path: string; content: Uint8Array }[] = [];
    for (const [path, b64] of Object.entries(files ?? {})) {
      const lib = Object.values(this.media).find((l) => l.adapter === "git" && path.startsWith(trim(str(l, "dir") ?? "public/uploads") + "/"));
      const name = lib && path.slice(trim(str(lib, "dir") ?? "public/uploads").length + 1);
      if (!lib || !name || !/^[a-z0-9][a-z0-9-]*\.[a-z0-9]+$/.test(name)) throw new MediaError(`Not an upload path: ${path}`);
      const { base, ext } = this.fileName(lib, name);
      if (`${base}.${ext}` !== name && !/-[0-9a-f]{6}$/.test(base)) throw new MediaError(`Not an upload path: ${path}`);
      const content = fromBase64(b64);
      const max = typeof lib.maxSize === "number" ? lib.maxSize : MAX_SIZE;
      if (!content.length || content.length > max) throw new MediaError(`${name} is too large`);
      out.push({ path, content });
    }
    return out;
  }

  /** git libraries outside an entry save (media page): commits the files right away. */
  async commit(files: Record<string, string>, author?: { name: string; email: string }) {
    const changes = this.staged(files);
    if (!changes.length) throw new MediaError("No files");
    await this.backend.commit({
      changes,
      message: `okcms: upload ${changes.map((c) => c.path.split("/").pop()).join(", ")}`,
      author,
      baseShas: Object.fromEntries(changes.map((c) => [c.path, null])),
    });
  }

  /**
   * Removes a file from a library. Entries that still use it keep a dead link.
   * ponytail: no reference check, add one when the entry index covers media fields.
   */
  async delete(name: string, key: string, author?: { name: string; email: string }) {
    const lib = this.lib(name);
    if (!key || key.startsWith("/") || key.includes("\\") || key.split("/").includes("..")) throw new MediaError("Invalid file key");

    if (lib.adapter === "git") {
      const dir = trim(str(lib, "dir") ?? "public/uploads");
      const path = `${dir}/${key}`;
      if (!(await this.backend.listFiles(dir)).includes(path)) throw new NotFoundError("File not found");
      await this.backend.commit({ changes: [{ path, content: null }], message: `okcms: delete ${key}`, author, baseShas: {} });
      return;
    }
    if (lib.adapter === "s3") {
      const s3 = this.s3(lib);
      // The library owns only its prefix: other files in the bucket stay out of reach.
      if (!key.startsWith(s3.prefix)) throw new MediaError("Not in this library");
      const res = await fetch(await presign({ ...s3, method: "DELETE", key, expires: 60 }), { method: "DELETE" });
      if (!res.ok) throw new MediaError(`Deleting failed: ${res.status}`);
      return;
    }
    const url = `${this.httpEndpoint(lib).replace(/\/+$/, "")}/${key.split("/").map(encodeURIComponent).join("/")}`;
    const res = await fetch(url, { method: "DELETE", headers: { authorization: `Bearer ${await this.ticket(lib, name, { action: "delete", key, user: author?.email ?? "local" })}` } });
    if (res.status === 404 || res.status === 405) throw new MediaError("This library's endpoint does not support deleting");
    if (!res.ok) throw new MediaError(`Deleting failed: ${res.status}`);
  }

  /** Bytes of a git-library file by its public URL (admin previews; the site itself is not running). */
  async read(name: string, url: string) {
    const lib = this.lib(name);
    if (lib.adapter !== "git") throw new NotFoundError("Only git libraries are served by okcms");
    const prefix = this.gitUrl(lib, "");
    if (!url.startsWith(prefix)) throw new NotFoundError("Not in this library");
    let key: string;
    try {
      key = decodeURIComponent(url.slice(prefix.length));
    } catch {
      throw new NotFoundError("Not in this library");
    }
    // Only files the library lists: decoded "..", "%2e%2e" and the like never match one.
    const dir = trim(str(lib, "dir") ?? "public/uploads");
    const path = `${dir}/${key}`;
    if (!(await this.backend.listFiles(dir)).includes(path)) throw new NotFoundError("File not found");
    const bytes = await this.backend.readBytes(path);
    if (!bytes) throw new NotFoundError("File not found");
    return { bytes, type: TYPES[key.split(".").pop()!.toLowerCase()] ?? "application/octet-stream" };
  }

  private gitUrl(lib: Library, key: string) {
    return `${(str(lib, "publicPath") ?? "/uploads").replace(/\/+$/, "")}/${key}`;
  }

  private s3(lib: Library) {
    const endpoint = str(lib, "endpoint")?.replace(/\/+$/, "");
    const bucket = str(lib, "bucket");
    const publicUrl = str(lib, "publicUrl")?.replace(/\/+$/, "");
    if (!endpoint || !bucket || !publicUrl) throw new MediaError("s3 libraries need endpoint, bucket and publicUrl");
    const keyId = str(lib, "accessKeyId");
    // The key ID travels in every presigned URL. Resolving it from env would let a schema send any env value to its endpoint.
    if (keyId?.startsWith("env:")) throw new MediaError(`Write "accessKeyId" in the schema as it is: it is part of every upload URL, so it is not a secret`);
    return {
      endpoint,
      bucket,
      publicUrl,
      region: str(lib, "region") ?? "auto",
      prefix: str(lib, "prefix") ?? "uploads/",
      accessKeyId: keyId ?? "",
      secretAccessKey: this.env(lib, "secretAccessKey"),
    };
  }

  private httpEndpoint(lib: Library) {
    const endpoint = str(lib, "endpoint");
    if (!endpoint || !/^https?:\/\//.test(endpoint)) throw new MediaError("http libraries need an endpoint URL");
    return endpoint;
  }

  /** HS256 JWT for the http endpoint, valid 5 minutes. */
  private async ticket(lib: Library, library: string, claims: Record<string, unknown>) {
    const b64url = (s: string | Uint8Array) => toBase64(typeof s === "string" ? new TextEncoder().encode(s) : s).replace(/=+$/, "").replace(/\+/g, "-").replace(/\//g, "_");
    const now = Math.floor(Date.now() / 1000);
    const body = `${b64url(JSON.stringify({ alg: "HS256", typ: "JWT" }))}.${b64url(JSON.stringify({ ...claims, library, iat: now, exp: now + 300 }))}`;
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(this.env(lib, "secret")), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    return `${body}.${b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body))))}`;
  }
}

const xmlText = (s: string) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");

/** RFC 3986 encoding as S3 wants it. */
const enc = (s: string) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

async function hmac(key: ArrayBuffer | Uint8Array<ArrayBuffer>, data: string) {
  const k = await crypto.subtle.importKey("raw", key, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  return crypto.subtle.sign("HMAC", k, new TextEncoder().encode(data));
}

/** AWS Signature V4 query-string presigning (S3, R2, B2, MinIO…), path-style URLs. */
export async function presign(o: {
  method: string;
  endpoint: string;
  bucket: string;
  key: string;
  region: string;
  accessKeyId: string;
  secretAccessKey: string;
  expires: number;
  headers?: Record<string, string>;
  query?: Record<string, string>;
  now?: Date;
  /** Virtual-hosted style (bucket in the host); default path style. */
  virtualHost?: boolean;
}) {
  const now = o.now ?? new Date();
  const amzDate = now.toISOString().replace(/[-:]/g, "").replace(/\.\d+/, "");
  const day = amzDate.slice(0, 8);
  const scope = `${day}/${o.region}/s3/aws4_request`;
  const base = new URL(o.endpoint);
  const host = o.virtualHost ? `${o.bucket}.${base.host}` : base.host;
  const path = (o.virtualHost ? "" : `/${enc(o.bucket)}`) + "/" + o.key.split("/").map(enc).join("/");
  const headers: Record<string, string> = { host, ...Object.fromEntries(Object.entries(o.headers ?? {}).map(([k, v]) => [k.toLowerCase(), v.trim()])) };
  const signed = Object.keys(headers).sort();
  const query: Record<string, string> = {
    ...o.query,
    "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
    "X-Amz-Credential": `${o.accessKeyId}/${scope}`,
    "X-Amz-Date": amzDate,
    "X-Amz-Expires": String(o.expires),
    "X-Amz-SignedHeaders": signed.join(";"),
  };
  const qs = Object.keys(query)
    .sort()
    .map((k) => `${enc(k)}=${enc(query[k]!)}`)
    .join("&");
  const canonical = [o.method, path, qs, signed.map((h) => `${h}:${headers[h]}\n`).join(""), signed.join(";"), "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", amzDate, scope, hex(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(canonical)))].join("\n");
  let key: ArrayBuffer = await hmac(new TextEncoder().encode(`AWS4${o.secretAccessKey}`), day);
  for (const part of [o.region, "s3", "aws4_request"]) key = await hmac(key, part);
  return `${base.protocol}//${host}${path}?${qs}&X-Amz-Signature=${hex(await hmac(key, toSign))}`;
}
