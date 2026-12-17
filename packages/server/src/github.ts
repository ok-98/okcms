// GitHubBackend: content in a GitHub repo, accessed as a GitHub App installation.
// Runtime-agnostic (fetch + WebCrypto), runs on Workers and Node.
import { type Backend, ConflictError, fromBase64, toBase64 } from "./backend.ts";

export interface GitHubAppConfig {
  appId: string;
  /** PEM private key of the app ("BEGIN RSA PRIVATE KEY" as downloaded, or PKCS#8). */
  privateKey: string;
  /** https://api.github.com, or https://HOST/api/v3 for GitHub Enterprise Server. */
  apiUrl?: string;
}

export interface RepoRef {
  owner: string;
  repo: string;
  branch: string;
  installationId: number;
}

export class GitHubError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

// ---------------------------------------------------------------------------
// App authentication

const b64url = (data: ArrayBuffer | Uint8Array | string) => {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

const derLength = (n: number) => (n < 0x80 ? [n] : n < 0x100 ? [0x81, n] : [0x82, n >> 8, n & 0xff]);

/** GitHub hands out PKCS#1 keys; WebCrypto only imports PKCS#8. Wraps one in the other. */
export function pemToPkcs8(pem: string): Uint8Array<ArrayBuffer> {
  const body = pem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "");
  const der = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
  if (pem.includes("BEGIN PRIVATE KEY")) return der;
  // PrivateKeyInfo ::= SEQUENCE { version 0, AlgorithmIdentifier rsaEncryption, OCTET STRING pkcs1 }
  const alg = [0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00];
  const octet = [0x04, ...derLength(der.length)];
  const inner = [0x02, 0x01, 0x00, ...alg, ...octet];
  return new Uint8Array([0x30, ...derLength(inner.length + der.length), ...inner, ...der]);
}

const keys = new Map<string, Promise<CryptoKey>>();

/** Short-lived JWT that authenticates as the app itself. */
export async function appJwt(cfg: GitHubAppConfig, now = Date.now()) {
  let key = keys.get(cfg.privateKey);
  if (!key) {
    key = crypto.subtle.importKey("pkcs8", pemToPkcs8(cfg.privateKey), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
    keys.set(cfg.privateKey, key);
  }
  const iat = Math.floor(now / 1000) - 60; // GitHub allows 60s clock drift
  const unsigned = `${b64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${b64url(JSON.stringify({ iat, exp: iat + 9 * 60, iss: cfg.appId }))}`;
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", await key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${b64url(sig)}`;
}

const tokens = new Map<string, { token: string; expires: number }>();

/** Installation access token, cached (per isolate) until 5 minutes before it expires. */
export async function installationToken(cfg: GitHubAppConfig, installationId: number) {
  const k = `${cfg.apiUrl ?? ""}|${cfg.appId}|${installationId}`;
  const hit = tokens.get(k);
  if (hit && hit.expires - 5 * 60_000 > Date.now()) return hit.token;
  const res = await request(cfg, `/app/installations/${installationId}/access_tokens`, { method: "POST", token: await appJwt(cfg) });
  const { token, expires_at } = res as { token: string; expires_at: string };
  tokens.set(k, { token, expires: Date.parse(expires_at) });
  return token;
}

export async function request(cfg: Pick<GitHubAppConfig, "apiUrl">, path: string, init: { method?: string; token: string; body?: unknown; tokenType?: "Bearer" | "token" }) {
  const res = await fetch((cfg.apiUrl ?? "https://api.github.com") + path, {
    method: init.method ?? "GET",
    headers: {
      authorization: `${init.tokenType ?? "Bearer"} ${init.token}`,
      accept: "application/vnd.github+json",
      "x-github-api-version": "2022-11-28",
      "user-agent": "okcms",
      ...(init.body !== undefined && { "content-type": "application/json" }),
    },
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!res.ok) throw new GitHubError(res.status, `GitHub ${init.method ?? "GET"} ${path}: ${res.status} ${await res.text().catch(() => "")}`.slice(0, 500));
  return res.status === 204 ? null : res.json();
}

// ---------------------------------------------------------------------------
// Backend

interface TreeEntry {
  path: string;
  mode: string;
  type: "blob" | "tree" | "commit";
  sha: string;
}

interface Snapshot {
  head: string;
  tree: string;
  files: Map<string, TreeEntry>;
}

// Blobs are immutable, so their text can be shared between requests (and sites) of an isolate.
// ponytail: unbounded-ish cache with a crude cap; move to D1/KV if isolates hold big repos.
const blobs = new Map<string, string>();
const BLOB_CACHE_MAX = 5000;
const remember = (sha: string, text: string) => {
  if (blobs.size >= BLOB_CACHE_MAX) blobs.delete(blobs.keys().next().value!);
  blobs.set(sha, text);
};

/**
 * One instance per request: the branch head is read once (lazily) and all reads see that snapshot.
 * Commits are atomic (Git Data API) and only fast-forward the branch.
 */
export class GitHubBackend implements Backend {
  private snap?: Promise<Snapshot>;
  private queue = new Map<string, { resolve(t: string): void; reject(e: unknown): void }[]>();
  private flushing = false;
  readonly cfg: GitHubAppConfig;
  readonly ref: RepoRef;

  constructor(cfg: GitHubAppConfig, ref: RepoRef) {
    this.cfg = cfg;
    this.ref = ref;
  }

  private async api(path: string, init: { method?: string; body?: unknown } = {}) {
    return request(this.cfg, path, { ...init, token: await installationToken(this.cfg, this.ref.installationId) });
  }

  private get repoPath() {
    return `/repos/${encodeURIComponent(this.ref.owner)}/${encodeURIComponent(this.ref.repo)}`;
  }

  private async load(): Promise<Snapshot> {
    const ref = (await this.api(`${this.repoPath}/git/ref/heads/${encodeURIComponent(this.ref.branch)}`)) as { object: { sha: string } };
    const commit = (await this.api(`${this.repoPath}/git/commits/${ref.object.sha}`)) as { tree: { sha: string } };
    const tree = (await this.api(`${this.repoPath}/git/trees/${commit.tree.sha}?recursive=1`)) as { tree: TreeEntry[]; truncated: boolean };
    // ponytail: truncated trees (~100k entries) are not supported; fetch per directory if a site needs it.
    if (tree.truncated) throw new Error("Repository tree is too large for okcms (truncated by GitHub)");
    return { head: ref.object.sha, tree: commit.tree.sha, files: new Map(tree.tree.filter((e) => e.type === "blob").map((e) => [e.path, e])) };
  }

  private snapshot() {
    return (this.snap ??= this.load());
  }

  /** Blob texts requested in the same tick are fetched in one GraphQL request (Workers limit subrequests). */
  private blob(sha: string): Promise<string> {
    const hit = blobs.get(sha);
    if (hit !== undefined) return Promise.resolve(hit);
    return new Promise((resolve, reject) => {
      const waiting = this.queue.get(sha);
      if (waiting) waiting.push({ resolve, reject });
      else this.queue.set(sha, [{ resolve, reject }]);
      if (!this.flushing) {
        this.flushing = true;
        setTimeout(() => void this.flush(), 0);
      }
    });
  }

  private async flush() {
    const batch = this.queue;
    this.queue = new Map();
    this.flushing = false;
    const shas = [...batch.keys()];
    for (let i = 0; i < shas.length; i += 100) {
      const chunk = shas.slice(i, i + 100);
      try {
        const texts = await this.fetchBlobs(chunk);
        for (const sha of chunk) {
          remember(sha, texts[sha]!);
          for (const w of batch.get(sha)!) w.resolve(texts[sha]!);
        }
      } catch (e) {
        for (const sha of chunk) for (const w of batch.get(sha)!) w.reject(e);
      }
    }
  }

  private async fetchBlobs(shas: string[]): Promise<Record<string, string>> {
    const fields = shas.map((s, i) => `b${i}: object(oid: "${s}") { ... on Blob { text isBinary } }`).join("\n");
    const data = (await this.api("/graphql", { method: "POST", body: { query: `query($o: String!, $n: String!) { repository(owner: $o, name: $n) { ${fields} } }`, variables: { o: this.ref.owner, n: this.ref.repo } } })) as {
      data?: { repository: Record<string, { text: string | null; isBinary: boolean } | null> };
      errors?: { message: string }[];
    };
    if (!data.data) throw new Error(`GitHub GraphQL: ${data.errors?.map((e) => e.message).join("; ")}`);
    const out: Record<string, string> = {};
    await Promise.all(
      shas.map(async (sha, i) => {
        const b = data.data!.repository[`b${i}`];
        if (b?.text != null) out[sha] = b.text;
        else {
          // Large blobs come back without text; the REST endpoint returns them base64-encoded.
          const r = (await this.api(`${this.repoPath}/git/blobs/${sha}`)) as { content: string };
          out[sha] = new TextDecoder().decode(Uint8Array.from(atob(r.content.replace(/\s/g, "")), (c) => c.charCodeAt(0)));
        }
      }),
    );
    return out;
  }

  async readFile(path: string) {
    const entry = (await this.snapshot()).files.get(path);
    if (!entry) return null;
    return { content: await this.blob(entry.sha), sha: entry.sha };
  }

  async readBytes(path: string) {
    const entry = (await this.snapshot()).files.get(path);
    if (!entry) return null;
    const r = (await this.api(`${this.repoPath}/git/blobs/${entry.sha}`)) as { content: string };
    return fromBase64(r.content.replace(/\s/g, ""));
  }

  async listFiles(dir: string) {
    const prefix = dir.replace(/\/+$/, "") + "/";
    return [...(await this.snapshot()).files.keys()].filter((p) => p.startsWith(prefix));
  }

  async commit({ changes, message, author, baseShas }: Parameters<Backend["commit"]>[0]) {
    const trailer = author ? `\n\nCo-authored-by: ${author.name.replace(/[<>\n]/g, "")} <${author.email.replace(/[<>\n]/g, "")}>` : "";
    for (let attempt = 0; ; attempt++) {
      const snap = await this.snapshot();
      // Only the files the editor saw matter: if none of them moved, commit on top of the new head.
      const conflicts = Object.entries(baseShas)
        .filter(([path, sha]) => (snap.files.get(path)?.sha ?? null) !== sha)
        .map(([path]) => path);
      if (conflicts.length) throw new ConflictError(conflicts);

      // Binary files (media) go up as base64 blobs first; text goes inline in the tree.
      const entries = await Promise.all(
        changes.map(async ({ path, content }) => {
          const mode = snap.files.get(path)?.mode ?? "100644";
          if (content === null) return { path, mode, type: "blob", sha: null };
          if (typeof content === "string") return { path, mode, type: "blob", content };
          const blob = (await this.api(`${this.repoPath}/git/blobs`, { method: "POST", body: { content: toBase64(content), encoding: "base64" } })) as { sha: string };
          return { path, mode, type: "blob", sha: blob.sha };
        }),
      );
      const tree = (await this.api(`${this.repoPath}/git/trees`, { method: "POST", body: { base_tree: snap.tree, tree: entries } })) as { sha: string };
      const commit = (await this.api(`${this.repoPath}/git/commits`, { method: "POST", body: { message: message + trailer, tree: tree.sha, parents: [snap.head] } })) as { sha: string };
      try {
        await this.api(`${this.repoPath}/git/refs/heads/${encodeURIComponent(this.ref.branch)}`, { method: "PATCH", body: { sha: commit.sha, force: false } });
      } catch (e) {
        // 422: the branch moved since we read it. Re-read and try again (conflict check runs again).
        if (!(e instanceof GitHubError && e.status === 422) || attempt >= 2) throw e;
        this.snap = undefined;
        continue;
      }
      // Later reads in this request see the new commit.
      const files = new Map(snap.files);
      for (const { path, content } of changes) {
        if (content === null) files.delete(path);
        else {
          const sha = await gitBlobSha(content);
          if (typeof content === "string") remember(sha, content);
          files.set(path, { path, mode: files.get(path)?.mode ?? "100644", type: "blob", sha });
        }
      }
      this.snap = Promise.resolve({ head: commit.sha, tree: tree.sha, files });
      return;
    }
  }
}

/** Git's blob id: sha1("blob <size>\0<content>"). */
export async function gitBlobSha(content: string | Uint8Array) {
  const body = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const head = new TextEncoder().encode(`blob ${body.length}\0`);
  const all = new Uint8Array(head.length + body.length);
  all.set(head);
  all.set(body, head.length);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-1", all))].map((b) => b.toString(16).padStart(2, "0")).join("");
}
