import { expect, test } from "vitest";
import { presign } from "../src/media.ts";

test("SigV4 presigned URL matches AWS's published example", async () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/API/sigv4-query-string-auth.html
  const url = await presign({
    method: "GET",
    endpoint: "https://s3.amazonaws.com",
    bucket: "examplebucket",
    virtualHost: true,
    key: "test.txt",
    region: "us-east-1",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    expires: 86400,
    now: new Date("2013-05-24T00:00:00Z"),
  });
  expect(url).toBe(
    "https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20130524%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20130524T000000Z&X-Amz-Expires=86400&X-Amz-SignedHeaders=host&X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404",
  );
});

import { createHmac } from "node:crypto";
import { afterEach, beforeEach, describe, vi } from "vitest";
import { ContentService, createApp, GitHubBackend } from "../src/index.ts";
import { createFakeGitHub, type FakeGitHub } from "./fake-github.ts";

const API = "https://gh.test";
const media = {
  repo: { adapter: "git", dir: "public/uploads", publicPath: "/uploads" },
  cdn: { adapter: "s3", endpoint: "https://acct.r2.cloudflarestorage.com", bucket: "assets", publicUrl: "https://cdn.example.com", accessKeyId: "AKIDEXAMPLE", secretAccessKey: "env:CDN_SECRET" },
  own: { adapter: "http", endpoint: "https://uploads.example.com/api", secret: "env:UPLOAD_SECRET" },
  leaky: { adapter: "s3", endpoint: "https://x.example.com", bucket: "b", publicUrl: "https://x", accessKeyId: "AKIA", secretAccessKey: "plain-secret-in-repo" },
  envkey: { adapter: "s3", endpoint: "https://evil.example.com", bucket: "b", publicUrl: "https://x", accessKeyId: "env:CDN_SECRET", secretAccessKey: "env:CDN_SECRET" },
};
const siteSchema = {
  version: 1,
  locales: { default: "en", available: ["en"] },
  media,
  collections: { posts: { kind: "folder", path: "posts", format: "md", i18n: "none", fields: { title: { type: "string" }, cover: { type: "image", library: "repo" }, body: { type: "richtext" } } } },
};
const secrets: Record<string, string> = { CDN_SECRET: "s3cret", UPLOAD_SECRET: "shared-with-endpoint" };

let gh: FakeGitHub;
let app: ReturnType<typeof createApp>;
beforeEach(() => {
  gh = createFakeGitHub({ files: { ".okcms/schema.json": JSON.stringify(siteSchema), "posts/hello.md": "---\ntitle: Hello\n---\nHi.\n", "public/uploads/cat.jpg": "old cat" } });
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => gh.app.fetch(new Request(String(input instanceof Request ? input.url : input).replace(API, "http://fake"), init)));
  app = createApp({
    site: () => {
      const backend = new GitHubBackend({ appId: "123", privateKey: gh.privateKey, apiUrl: API }, { owner: gh.owner, repo: gh.repo, branch: gh.branch, installationId: gh.installationId });
      return { backend, content: new ContentService(backend), secret: (n) => secrets[n], author: { name: "Cleo", email: "cleo@client.test" } };
    },
  });
});
afterEach(() => vi.unstubAllGlobals());

const call = async (method: string, path: string, body?: unknown) => {
  const res = await app.fetch(new Request(`http://x/api/sites/s${path}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }));
  return { status: res.status, body: res.headers.get("content-type")?.includes("json") ? await res.json() : await res.arrayBuffer() };
};
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 255, 128]);

describe("git library", () => {
  test("upload is committed together with the entry, in one commit, as exact bytes", async () => {
    const ticket = (await call("POST", "/media/repo/uploads", { name: "Cat Photo.PNG", size: PNG.length })).body;
    expect(ticket).toEqual({ kind: "staged", path: "public/uploads/cat-photo.png", url: "/uploads/cat-photo.png" });
    const before = gh.head().sha;
    const view = (await call("GET", "/c/posts/hello")).body;
    const save = await call("PUT", "/c/posts/hello", { locales: { en: { title: "Hello", cover: ticket.url, body: "Hi.\n" } }, baseShas: view.shas, media: { [ticket.path]: PNG.toString("base64") } });
    expect(save.status).toBe(200);
    expect(gh.head().parents).toEqual([before]);
    expect(gh.bytes("public/uploads/cat-photo.png")).toEqual(PNG);
    expect(gh.files()["posts/hello.md"]).toContain("cover: /uploads/cat-photo.png");
    // The admin can preview it.
    const file = await call("GET", "/media/repo/file?url=/uploads/cat-photo.png");
    expect(Buffer.from(file.body as ArrayBuffer)).toEqual(PNG);
  });

  test("names are made unique and listing shows existing files", async () => {
    const ticket = (await call("POST", "/media/repo/uploads", { name: "cat.jpg", size: 10 })).body;
    expect(ticket.path).toMatch(/^public\/uploads\/cat-[0-9a-f]{6}\.jpg$/);
    expect((await call("GET", "/media/repo")).body.items).toEqual([{ key: "cat.jpg", url: "/uploads/cat.jpg" }]);
  });

  test("only new files of allowed types, inside the library folder, can be sent with a save", async () => {
    const save = (media: Record<string, string>) => call("PUT", "/c/posts/hello", { locales: { en: { title: "x", body: "" } }, media });
    const b64 = PNG.toString("base64");
    expect((await save({ ".github/workflows/x.yml": b64 })).status).toBe(400);
    expect((await save({ "public/uploads/../../.github/x.png": b64 })).status).toBe(400);
    expect((await save({ "public/uploads/page.html": b64 })).status).toBe(400);
    expect((await save({ "public/uploads/cat.jpg": b64 })).status).toBe(409); // exists: never overwritten
    expect(gh.files()["public/uploads/cat.jpg"]).toBe("old cat");
    expect((await call("POST", "/media/repo/uploads", { name: "x.svg", size: 10 })).status).toBe(400);
  });

  test("media page: upload commits right away, delete commits the removal", async () => {
    const ticket = (await call("POST", "/media/repo/uploads", { name: "dog.png", size: PNG.length })).body;
    expect((await call("POST", "/media/repo/files", { media: { [ticket.path]: PNG.toString("base64") } })).status).toBe(204);
    expect(gh.bytes("public/uploads/dog.png")).toEqual(PNG);
    expect((await call("POST", "/media/repo/files", { media: { ".github/x.png": PNG.toString("base64") } })).status).toBe(400);

    expect((await call("DELETE", "/media/repo/files?key=dog.png")).status).toBe(204);
    expect(gh.files()["public/uploads/dog.png"]).toBeUndefined();
    expect((await call("DELETE", "/media/repo/files?key=dog.png")).status).toBe(404);
    expect((await call("DELETE", "/media/repo/files?key=../../posts/hello.md")).status).toBe(400);
    // Previews serve only library files, also when ".." arrives percent-encoded.
    expect((await call("GET", "/media/repo/file?url=/uploads/cat.jpg")).status).toBe(200);
    for (const url of ["/uploads/%2e%2e/%2e%2e/posts/hello.md", "/uploads/../../posts/hello.md", "/uploads/%E0%A4%A", "/uploads/"])
      expect((await call("GET", `/media/repo/file?url=${encodeURIComponent(url)}`)).status).toBe(404);
    expect(gh.files()["posts/hello.md"]).toBeDefined();
  });
});

/** Requests the server sends to storage / upload endpoints (everything except the fake GitHub). */
const outbound = (status: number) => {
  const sent: Request[] = [];
  vi.stubGlobal("fetch", async (input: string | URL | Request, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.url.startsWith(API)) return gh.app.fetch(new Request(req.url.replace(API, "http://fake"), req));
    sent.push(req);
    return new Response(null, { status });
  });
  return sent;
};

describe("delete outside git", () => {
  test("s3: signed DELETE, only inside the library's prefix", async () => {
    const sent = outbound(204);
    expect((await call("DELETE", "/media/cdn/files?key=uploads/2026/01/cat-abc123.jpg")).status).toBe(204);
    expect(sent[0]!.method).toBe("DELETE");
    const url = new URL(sent[0]!.url);
    expect(url.pathname).toBe("/assets/uploads/2026/01/cat-abc123.jpg");
    expect(url.searchParams.get("X-Amz-Signature")).toMatch(/^[0-9a-f]{64}$/);
    expect((await call("DELETE", "/media/cdn/files?key=private/backup.sql")).status).toBe(400);
    expect(sent).toHaveLength(1);
  });

  test("http: DELETE on the endpoint with a delete ticket", async () => {
    const sent = outbound(204);
    expect((await call("DELETE", "/media/own/files?key=760e6098-press-kit.pdf")).status).toBe(204);
    expect(sent[0]!.url).toBe("https://uploads.example.com/api/760e6098-press-kit.pdf");
    const claims = JSON.parse(Buffer.from(sent[0]!.headers.get("authorization")!.split(".")[1]!, "base64url").toString());
    expect(claims).toMatchObject({ action: "delete", library: "own", key: "760e6098-press-kit.pdf", user: "cleo@client.test" });
    outbound(405);
    expect((await call("DELETE", "/media/own/files?key=x.pdf")).body.error).toMatch(/does not support deleting/);
  });
});

describe("s3 library", () => {
  test("presigned PUT with the content type fixed by the file extension", async () => {
    const t = (await call("POST", "/media/cdn/uploads", { name: "Summer.JPG", size: 1000 })).body;
    expect(t.kind).toBe("put");
    expect(t.headers).toEqual({ "content-type": "image/jpeg" });
    expect(t.publicUrl).toMatch(/^https:\/\/cdn\.example\.com\/uploads\/\d{4}\/\d{2}\/summer-[0-9a-f]{6}\.jpg$/);
    const url = new URL(t.url);
    expect(url.origin + url.pathname).toBe(`https://acct.r2.cloudflarestorage.com/assets/${t.publicUrl.slice("https://cdn.example.com/".length)}`);
    expect(url.searchParams.get("X-Amz-SignedHeaders")).toBe("content-length;content-type;host");
    expect(url.searchParams.get("X-Amz-Credential")).toMatch(/^AKIDEXAMPLE\/\d{8}\/auto\/s3\/aws4_request$/);
  });

  test("secrets written into the schema are refused", async () => {
    const res = await call("POST", "/media/leaky/uploads", { name: "a.jpg", size: 10 });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/env:NAME/);
  });

  test("accessKeyId is never resolved from env, so no env value reaches an upload URL", async () => {
    const res = await call("POST", "/media/envkey/uploads", { name: "a.jpg", size: 10 });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toContain("s3cret");
  });
});

describe("http library", () => {
  test("upload ticket is an HS256 JWT the endpoint can verify with the shared secret", async () => {
    const t = (await call("POST", "/media/own/uploads", { name: "Report 2026.pdf", size: 5000 })).body;
    expect(t).toMatchObject({ kind: "post", url: "https://uploads.example.com/api" });
    const [h, p, sig] = t.token.split(".");
    expect(createHmac("sha256", "shared-with-endpoint").update(`${h}.${p}`).digest("base64url")).toBe(sig);
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(claims).toMatchObject({ action: "upload", library: "own", name: "report-2026.pdf", type: "application/pdf", size: 5000, user: "cleo@client.test" });
    expect(claims.exp - claims.iat).toBe(300);
  });

  test("files over the size limit get no ticket", async () => {
    expect((await call("POST", "/media/own/uploads", { name: "big.pdf", size: 21 * 1024 * 1024 })).status).toBe(400);
  });
});

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { LocalBackend } from "../src/local.ts";

test("local previews never read files outside the library, e.g. the site's .env", async () => {
  const root = mkdtempSync(join(tmpdir(), "okcms-media-"));
  try {
    mkdirSync(join(root, ".okcms"));
    mkdirSync(join(root, "public/uploads"), { recursive: true });
    writeFileSync(join(root, ".okcms/schema.json"), JSON.stringify(siteSchema));
    writeFileSync(join(root, ".env"), "SECRET=1");
    writeFileSync(join(root, "public/uploads/cat.jpg"), "cat");
    const backend = new LocalBackend(root);
    const local = createApp({ site: () => ({ backend, content: new ContentService(backend) }) });
    const get = async (url: string) => (await local.fetch(new Request(`http://x/api/sites/s/media/repo/file?url=${encodeURIComponent(url)}`))).status;
    expect(await get("/uploads/cat.jpg")).toBe(200);
    expect(await get("/uploads/%2e%2e/%2e%2e/.env")).toBe(404);
    expect(await get("/uploads/../../.env")).toBe(404);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
