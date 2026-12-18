import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ConflictError } from "../src/backend.ts";
import { ContentService } from "../src/content.ts";
import { GitHubBackend } from "../src/github.ts";
import { createFakeGitHub, type FakeGitHub } from "./fake-github.ts";

const API = "https://gh.test";
let gh: FakeGitHub;

const schema = {
  version: 1,
  locales: { default: "en", available: ["en", "de"] },
  collections: { posts: { kind: "folder", path: "posts", format: "md", i18n: "folder", fields: { title: { type: "string", localized: true }, body: { type: "richtext", localized: true } } } },
};

beforeEach(() => {
  const files: Record<string, string> = { ".okcms/schema.json": JSON.stringify(schema), "README.md": "# site\n" };
  for (let i = 0; i < 30; i++) files[`posts/en/p${i}.md`] = `---\ntitle: Post ${i}\n---\nBody ${i}.\n`;
  gh = createFakeGitHub({ files });
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(API)) throw new Error(`unexpected fetch ${url}`);
    return gh.app.fetch(new Request(url.replace(API, "http://fake"), init));
  });
});
afterEach(() => vi.unstubAllGlobals());

// Each test has a new fake (new key), so the app JWT key cache must not leak: key on the PEM, which differs.
const backend = () => new GitHubBackend({ appId: "123", privateKey: gh.privateKey, apiUrl: API }, { owner: gh.owner, repo: gh.repo, branch: gh.branch, installationId: gh.installationId });

test("reads files of the branch head; blobs of one listing come in a single GraphQL request", async () => {
  const content = new ContentService(backend());
  const list = await content.list("posts");
  expect(list).toHaveLength(30);
  expect(list.find((e) => e.entry === "p7")?.title).toBe("Post 7");
  expect(gh.stats.graphql).toBe(2); // schema.json, then all 30 posts together
});

test("multi-file save is one commit on main, credited to the editor", async () => {
  const content = new ContentService(backend());
  const before = gh.head().sha;
  await content.save("posts", "p1", { en: { title: "Changed", body: "Body 1.\n" }, de: { title: "Geändert", body: "Text.\n" } }, {}, { name: "Cleo Client", email: "cleo@example.com" });
  const head = gh.head();
  expect(head.parents).toEqual([before]);
  expect(head.message).toBe("okcms: update posts/p1\n\nCo-authored-by: Cleo Client <cleo@example.com>");
  expect(gh.files()["posts/en/p1.md"]).toBe("---\ntitle: Changed\n---\nBody 1.\n");
  expect(gh.files()["posts/de/p1.md"]).toMatch(/^---\ntitle: Geändert\n/);
  // The same request sees its own commit.
  expect((await content.get("posts", "p1")).locales.de?.title).toBe("Geändert");
});

test("deleting an entry is one commit that removes every locale, credited to the editor", async () => {
  gh.push({ "posts/de/p1.md": "---\ntitle: Beitrag 1\n---\nText.\n" });
  const content = new ContentService(backend());
  const before = gh.head().sha;
  const { shas } = await content.get("posts", "p1");
  await content.remove("posts", "p1", undefined, shas, { name: "Cleo Client", email: "cleo@example.com" });
  expect(gh.head().parents).toEqual([before]);
  expect(gh.head().message).toBe("okcms: delete posts/p1\n\nCo-authored-by: Cleo Client <cleo@example.com>");
  expect(Object.keys(gh.files()).filter((p) => p.endsWith("/p1.md"))).toEqual([]);
  expect(gh.files()["posts/en/p2.md"]).toBeDefined();
});

test("conflict: the file changed on GitHub after the editor loaded it", async () => {
  const view = await new ContentService(backend()).get("posts", "p2");
  gh.push({ "posts/en/p2.md": "---\ntitle: Theirs\n---\nBody 2.\n" });
  const head = gh.head().sha;
  await expect(new ContentService(backend()).save("posts", "p2", { en: { title: "Mine", body: "Body 2.\n" } }, view.shas)).rejects.toBeInstanceOf(ConflictError);
  expect(gh.head().sha).toBe(head);
});

test("main moved with unrelated changes during the save: rebased automatically", async () => {
  const b = backend();
  const view = await new ContentService(b).get("posts", "p3"); // snapshot taken
  gh.push({ "README.md": "# changed elsewhere\n" });
  await new ContentService(b).save("posts", "p3", { en: { title: "Mine", body: "Body 3.\n" } }, view.shas);
  expect(gh.files()["README.md"]).toBe("# changed elsewhere\n");
  expect(gh.files()["posts/en/p3.md"]).toContain("title: Mine");
  expect(gh.head().parents).toHaveLength(1);
});

test("main moved and touched the same file during the save: conflict, nothing written", async () => {
  const b = backend();
  const view = await new ContentService(b).get("posts", "p4");
  gh.push({ "posts/en/p4.md": "---\ntitle: Theirs\n---\nBody 4.\n" });
  await expect(new ContentService(b).save("posts", "p4", { en: { title: "Mine", body: "Body 4.\n" } }, view.shas)).rejects.toBeInstanceOf(ConflictError);
  expect(gh.files()["posts/en/p4.md"]).toContain("Theirs");
});

test("installation token is reused across requests", async () => {
  const before = gh.stats.tokens;
  await backend().readFile("README.md");
  await backend().readFile("README.md");
  expect(gh.stats.tokens - before).toBeLessThanOrEqual(1);
});
