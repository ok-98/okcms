// An in-memory GitHub (REST git data, GraphQL blobs, App + OAuth endpoints) for tests and local runs.
import { createHash, createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { Hono } from "hono";

type Entry = { mode: string; sha: string };

const sha1 = (s: string | Buffer) => createHash("sha1").update(s).digest("hex");
const blobSha = (content: string) => sha1(`blob ${Buffer.byteLength(content)}\0${content}`);

export interface FakeUser {
  login: string;
  name: string | null;
  email: string;
  token: string;
  code: string;
  /** Admin of the repo on GitHub (default true). */
  repoAdmin?: boolean;
  /** Approved the app's "Email addresses" permission (default true). */
  emailAccess?: boolean;
}

export function createFakeGitHub(opts: { owner?: string; repo?: string; branch?: string; installationId?: number; files?: Record<string, string> } = {}) {
  const owner = opts.owner ?? "acme";
  const repo = opts.repo ?? "site";
  const branch = opts.branch ?? "main";
  const installationId = opts.installationId ?? 42;
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });

  const blobs = new Map<string, string>();
  const binary = new Map<string, Buffer>(); // blobs created through POST git/blobs (media)
  const trees = new Map<string, Map<string, Entry>>();
  const commits = new Map<string, { tree: string; parents: string[]; message: string }>();
  const refs = new Map<string, string>();
  const stats = { graphql: 0, requests: 0, tokens: 0 };
  const users: FakeUser[] = [];
  let n = 0;

  const putTree = (files: Map<string, Entry>) => {
    const id = sha1(`tree${n++}`);
    trees.set(id, files);
    return id;
  };
  const putCommit = (tree: string, parents: string[], message: string) => {
    const id = sha1(`commit${n++}`);
    commits.set(id, { tree, parents, message });
    return id;
  };

  const init = new Map<string, Entry>();
  for (const [path, content] of Object.entries(opts.files ?? {})) {
    const sha = blobSha(content);
    blobs.set(sha, content);
    init.set(path, { mode: "100644", sha });
  }
  refs.set(branch, putCommit(putTree(init), [], "initial"));

  const app = new Hono();
  const installToken = "ghs_installation";

  app.use(async (c, next) => {
    stats.requests++;
    await next();
  });

  // App JWT → installation token (the JWT signature is really checked).
  app.post("/app/installations/:id/access_tokens", (c) => {
    const jwt = (c.req.header("authorization") ?? "").replace(/^Bearer /, "");
    const [h, p, s] = jwt.split(".");
    const ok = h && p && s && verify("RSA-SHA256", Buffer.from(`${h}.${p}`), createPublicKey(publicKey), Buffer.from(s, "base64url"));
    if (!ok || Number(c.req.param("id")) !== installationId) return c.json({ message: "Bad credentials" }, 401);
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    if (claims.iss !== "123" || claims.exp - claims.iat > 600) return c.json({ message: "bad claims" }, 401);
    stats.tokens++;
    return c.json({ token: installToken, expires_at: new Date(Date.now() + 3600_000).toISOString() }, 201);
  });

  const repoApi = new Hono().basePath(`/repos/${owner}/${repo}`);
  repoApi.use(async (c, next) => {
    if (c.req.header("authorization") !== `Bearer ${installToken}`) return c.json({ message: "Bad credentials" }, 401);
    await next();
  });
  repoApi.get("/git/ref/heads/:branch", (c) => {
    const sha = refs.get(c.req.param("branch"));
    return sha ? c.json({ object: { sha } }) : c.json({ message: "Not Found" }, 404);
  });
  repoApi.get("/git/commits/:sha", (c) => c.json({ sha: c.req.param("sha"), tree: { sha: commits.get(c.req.param("sha"))!.tree } }));
  repoApi.get("/git/trees/:sha", (c) => {
    const files = trees.get(c.req.param("sha"))!;
    return c.json({ truncated: false, tree: [...files].map(([path, e]) => ({ path, mode: e.mode, type: "blob", sha: e.sha })) });
  });
  repoApi.get("/git/blobs/:sha", (c) => {
    const sha = c.req.param("sha");
    return c.json({ content: (binary.get(sha) ?? Buffer.from(blobs.get(sha)!)).toString("base64"), encoding: "base64" });
  });
  repoApi.post("/git/blobs", async (c) => {
    const { content } = (await c.req.json()) as { content: string; encoding: "base64" };
    const buf = Buffer.from(content, "base64");
    const sha = sha1(Buffer.concat([Buffer.from(`blob ${buf.length}\0`), buf]));
    binary.set(sha, buf);
    return c.json({ sha }, 201);
  });
  repoApi.post("/git/trees", async (c) => {
    const body = (await c.req.json()) as { base_tree: string; tree: { path: string; mode: string; sha?: string | null; content?: string }[] };
    const files = new Map(trees.get(body.base_tree)!);
    for (const e of body.tree) {
      if (e.content !== undefined) {
        const sha = blobSha(e.content);
        blobs.set(sha, e.content);
        files.set(e.path, { mode: e.mode, sha });
      } else if (e.sha === null) files.delete(e.path);
      else if (e.sha) files.set(e.path, { mode: e.mode, sha: e.sha });
    }
    return c.json({ sha: putTree(files) }, 201);
  });
  repoApi.post("/git/commits", async (c) => {
    const body = (await c.req.json()) as { message: string; tree: string; parents: string[] };
    return c.json({ sha: putCommit(body.tree, body.parents, body.message) }, 201);
  });
  repoApi.patch("/git/refs/heads/:branch", async (c) => {
    const body = (await c.req.json()) as { sha: string; force: boolean };
    const current = refs.get(c.req.param("branch"));
    if (!body.force && !commits.get(body.sha)!.parents.includes(current!)) return c.json({ message: "Update is not a fast forward" }, 422);
    refs.set(c.req.param("branch"), body.sha);
    return c.json({ object: { sha: body.sha } });
  });
  app.route("/", repoApi);

  app.post("/graphql", async (c) => {
    if (c.req.header("authorization") !== `Bearer ${installToken}`) return c.json({ message: "Bad credentials" }, 401);
    stats.graphql++;
    const { query } = (await c.req.json()) as { query: string };
    const repository: Record<string, unknown> = {};
    for (const [, alias, oid] of query.matchAll(/(b\d+): object\(oid: "([0-9a-f]+)"\)/g)) {
      const text = blobs.get(oid!);
      repository[alias!] = text === undefined ? null : { text: text.length > 100_000 ? null : text, isBinary: false };
    }
    return c.json({ data: { repository } });
  });

  // OAuth (user authorization during installation).
  app.post("/login/oauth/access_token", async (c) => {
    const { code, client_id, client_secret } = (await c.req.json()) as Record<string, string>;
    const u = users.find((x) => x.code === code);
    if (client_id !== "client" || client_secret !== "secret") return c.json({ error: "incorrect_client_credentials" });
    if (!u) return c.json({ error: "bad_verification_code" });
    return c.json({ access_token: u.token, token_type: "bearer" });
  });
  // Stand-in for github.com's approval page: the first user approves at once.
  app.get("/login/oauth/authorize", (c) => {
    const { redirect_uri, state } = c.req.query();
    return c.redirect(`${redirect_uri}?code=${users[0]!.code}&state=${state}`);
  });
  const userOf = (auth: string | undefined) => users.find((u) => `Bearer ${u.token}` === auth);
  app.get("/user", (c) => {
    const u = userOf(c.req.header("authorization"));
    return u ? c.json({ login: u.login, name: u.name }) : c.json({ message: "Bad credentials" }, 401);
  });
  app.get("/user/emails", (c) => {
    const u = userOf(c.req.header("authorization"));
    if (u?.emailAccess === false) return c.json({ message: "Resource not accessible by integration" }, 403);
    return u ? c.json([{ email: u.email, primary: true, verified: true }]) : c.json({ message: "Bad credentials" }, 401);
  });
  app.get("/user/installations/:id/repositories", (c) => {
    const u = userOf(c.req.header("authorization"));
    if (!u) return c.json({ message: "Bad credentials" }, 401);
    if (Number(c.req.param("id")) !== installationId) return c.json({ message: "Not Found" }, 404);
    return c.json({ total_count: 1, repositories: [{ id: fake.repoId, name: repo, owner: { login: owner }, default_branch: branch, permissions: { admin: u.repoAdmin !== false, push: true, pull: true } }] });
  });
  // Stand-in for github.com's install page: sends the browser straight back like GitHub does.
  app.get("/apps/:slug/installations/new", (c) => {
    const u = users[0]!;
    return c.redirect(`${fake.setupUrl}?installation_id=${installationId}&setup_action=install&code=${u.code}&state=${c.req.query("state")}`);
  });

  const fake = {
    app,
    owner,
    repo,
    branch,
    installationId,
    /** GitHub's numeric repository id (a recreated repo with the same name gets a new one). */
    repoId: 1001,
    privateKey,
    stats,
    /** Where /apps/…/installations/new redirects to (the okcms setup URL). */
    setupUrl: "http://localhost/github/setup",
    addUser(u: Omit<FakeUser, "token" | "code">) {
      const full = { ...u, token: `gho_${u.login}`, code: `code_${u.login}` };
      users.push(full);
      return full;
    },
    /** Bytes of a file on the branch head. */
    bytes(path: string) {
      const sha = trees.get(commits.get(refs.get(branch)!)!.tree)!.get(path)?.sha;
      return sha ? (binary.get(sha) ?? Buffer.from(blobs.get(sha)!)) : undefined;
    },
    /** Files on the branch head. */
    files(): Record<string, string> {
      const tree = trees.get(commits.get(refs.get(branch)!)!.tree)!;
      return Object.fromEntries([...tree].map(([p, e]) => [p, blobs.get(e.sha)!]));
    },
    head() {
      const sha = refs.get(branch)!;
      return { sha, ...commits.get(sha)! };
    },
    /** Someone else pushes to the branch. */
    push(changes: Record<string, string | null>, message = "external change") {
      const head = refs.get(branch)!;
      const files = new Map(trees.get(commits.get(head)!.tree)!);
      for (const [path, content] of Object.entries(changes)) {
        if (content === null) files.delete(path);
        else {
          const sha = blobSha(content);
          blobs.set(sha, content);
          files.set(path, { mode: "100644", sha });
        }
      }
      refs.set(branch, putCommit(putTree(files), [head], message));
    },
  };
  return fake;
}

export type FakeGitHub = ReturnType<typeof createFakeGitHub>;
