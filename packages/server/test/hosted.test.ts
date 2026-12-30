import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createHostedApp, type HostedEnv, type Mail } from "../src/hosted.ts";
import { createTestDB } from "./d1.ts";
import { createFakeGitHub, type FakeGitHub } from "./fake-github.ts";

const ORIGIN = "http://localhost:8787";
const GH = "https://gh.test";

const schema = {
  version: 1,
  locales: { default: "en", available: ["en", "de"] },
  media: {
    own: { adapter: "http", endpoint: "https://up.example.com", secret: "env:UPLOAD_SECRET" },
    steal: { adapter: "http", endpoint: "https://evil.example.com", secret: "env:GITHUB_PRIVATE_KEY" },
    // Would be MEDIA_SITE_OTHER_UPLOAD_SECRET with a single "_": site "site-other"'s secret.
    neighbour: { adapter: "http", endpoint: "https://evil.example.com", secret: "env:OTHER_UPLOAD_SECRET" },
    neighbour2: { adapter: "http", endpoint: "https://evil.example.com", secret: "env:_OTHER__UPLOAD_SECRET" },
  },
  collections: { posts: { kind: "folder", path: "posts", format: "md", i18n: "folder", fields: { title: { type: "string", localized: true }, body: { type: "richtext", localized: true } } } },
};

let gh: FakeGitHub;
let db: ReturnType<typeof createTestDB>;
let mails: Mail[];
let clock: number;
let app: ReturnType<typeof createHostedApp>;
let env: HostedEnv;

beforeEach(() => {
  gh = createFakeGitHub({ files: { ".okcms/schema.json": JSON.stringify(schema), "posts/en/hello.md": "---\ntitle: Hello\n---\nHi.\n" } });
  gh.setupUrl = `${ORIGIN}/github/setup`;
  gh.addUser({ login: "dev", name: "Dana Dev", email: "dana@agency.test" });
  vi.stubGlobal("fetch", (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.startsWith(GH)) throw new Error(`unexpected fetch ${url}`);
    return gh.app.fetch(new Request(url.replace(GH, "http://fake"), init));
  });
  db = createTestDB();
  mails = [];
  clock = Date.parse("2026-12-16T10:00:00Z");
  env = {
    DB: db,
    PUBLIC_URL: ORIGIN,
    GITHUB_APP_ID: "123",
    GITHUB_PRIVATE_KEY: gh.privateKey,
    GITHUB_CLIENT_ID: "client",
    GITHUB_CLIENT_SECRET: "secret",
    GITHUB_APP_SLUG: "okcms-test",
    GITHUB_API_URL: GH,
    GITHUB_WEB_URL: GH,
    ...({ MEDIA_SITE__UPLOAD_SECRET: "site-secret", MEDIA_SITE_OTHER__UPLOAD_SECRET: "other-site", MEDIA_SITE_OTHER_UPLOAD_SECRET: "x", MEDIA_SITE___OTHER__UPLOAD_SECRET: "x" } as object),
  };
  app = createHostedApp(env, { sendMail: async (m) => void mails.push(m), now: () => clock });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** A browser: keeps cookies, sends our Origin on writes. */
function browser() {
  const jar = new Map<string, string>();
  const send = async (method: string, path: string, body?: unknown, opts: { form?: boolean; origin?: string | null } = {}) => {
    const headers: Record<string, string> = { cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") };
    if (method !== "GET" && opts.origin !== null) headers.origin = opts.origin ?? ORIGIN;
    let payload: string | undefined;
    if (body !== undefined) {
      headers["content-type"] = opts.form ? "application/x-www-form-urlencoded" : "application/json";
      payload = opts.form ? new URLSearchParams(body as Record<string, string>).toString() : JSON.stringify(body);
    }
    const res = await app.fetch(new Request(ORIGIN + path, { method, headers, body: payload, redirect: "manual" }));
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(";");
      const [k, v] = pair!.split("=");
      if (/Max-Age=0/i.test(c) || v === "") jar.delete(k!);
      else jar.set(k!, v!);
    }
    return res;
  };
  return { send, jar };
}

/** The developer installs the GitHub App and becomes admin of the site. */
async function setupSite(code = "code_dev") {
  const dev = browser();
  const install = await dev.send("GET", "/github/install");
  expect(install.status).toBe(302);
  const state = new URL(install.headers.get("location")!).searchParams.get("state")!;
  const setup = await dev.send("GET", `/github/setup?installation_id=${gh.installationId}&setup_action=install&code=${code}&state=${state}`);
  expect(setup.status).toBe(200);
  const token = /name="token" value="([0-9a-f]+)"/.exec(await setup.text())![1]!;
  const done = await dev.send("POST", "/github/setup", { token, repo: "0" }, { form: true });
  expect(done.status).toBe(303);
  expect(done.headers.get("location")).toBe("/#/site/site");
  return dev;
}

async function signIn(email: string) {
  const b = browser();
  const before = mails.length;
  await b.send("POST", "/auth/login", { email });
  const link = mails.slice(before).find((m) => m.to === email)?.text.match(/https?:\/\/\S+token=([0-9a-f]+)/);
  if (!link) return { b, ok: false };
  const res = await b.send("POST", "/auth/callback", { token: link[1]! }, { form: true });
  return { b, ok: res.status === 303 };
}

/** Signs in with GitHub as the fake user with this OAuth code. */
async function githubSignIn(code: string) {
  const b = browser();
  const start = await b.send("GET", "/github/login");
  expect(start.status).toBe(302);
  const url = new URL(start.headers.get("location")!);
  expect(url.origin + url.pathname).toBe(`${GH}/login/oauth/authorize`);
  expect(url.searchParams.get("client_id")).toBe("client");
  // The GitHub App's registered callback URL, so signing in needs no extra app settings.
  expect(url.searchParams.get("redirect_uri")).toBe(`${ORIGIN}/github/setup`);
  return { b, res: await b.send("GET", `/github/setup?code=${code}&state=${url.searchParams.get("state")}`) };
}

describe("sign in with GitHub", () => {
  test("an admin gets back into their site", async () => {
    await setupSite();
    const { b, res } = await githubSignIn("code_dev");
    expect(res.status).toBe(303);
    expect(res.headers.get("location")).toBe("/");
    expect((await (await b.send("GET", "/api/me")).json()).sites).toMatchObject([{ id: "site", role: "admin" }]);
  });

  test("the role comes from the invitation, not from GitHub admin rights", async () => {
    const dev = await setupSite();
    gh.addUser({ login: "ed", name: null, email: "Ed@client.test" });
    await dev.send("POST", "/api/sites/site/members", { email: "ed@client.test", role: "editor" });
    const { b } = await githubSignIn("code_ed");
    expect((await (await b.send("GET", "/api/me")).json()).sites).toMatchObject([{ id: "site", role: "editor" }]);
  });

  test("a GitHub user without an okcms account gets neither an account nor a session", async () => {
    await setupSite();
    gh.addUser({ login: "stranger", name: null, email: "stranger@x.test" });
    const { b, res } = await githubSignIn("code_stranger");
    expect(res.status).toBe(403);
    expect(await res.text()).toContain("stranger@x.test");
    expect((await b.send("GET", "/api/me")).status).toBe(401);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM users").first()).toEqual({ n: 1 });
  });

  test("a sign-in that was not started in this browser is refused", async () => {
    await setupSite();
    const b = browser();
    expect((await b.send("GET", "/github/setup?code=code_dev&state=forged")).status).toBe(400);
    await b.send("GET", "/github/login");
    expect((await b.send("GET", "/github/setup?code=code_dev&state=forged")).status).toBe(400);
    expect((await b.send("GET", "/api/me")).status).toBe(401);
  });

  test("cancelling on GitHub returns to the sign-in page", async () => {
    const b = browser();
    const state = new URL((await b.send("GET", "/github/login")).headers.get("location")!).searchParams.get("state")!;
    const res = await b.send("GET", `/github/setup?error=access_denied&state=${state}`);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/");
  });
});

describe("setup and roles", () => {
  test("GitHub install makes the developer admin; /api/me lists the site", async () => {
    const dev = await setupSite();
    const me = await (await dev.send("GET", "/api/me")).json();
    expect(me.user.email).toBe("dana@agency.test");
    expect(me.sites).toEqual([{ id: "site", name: "site", owner: "acme", repo: "site", branch: "main", role: "admin" }]);
  });

  test("setup without our state cookie is refused (no installation pushed onto a browser)", async () => {
    const res = await browser().send("GET", `/github/setup?installation_id=${gh.installationId}&code=code_dev&state=forged`);
    expect(res.status).toBe(400);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM users").first()).toEqual({ n: 0 });
  });

  test("setup names a client secret that GitHub rejects", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    app = createHostedApp({ ...env, GITHUB_CLIENT_SECRET: "wrong" });
    const b = browser();
    const state = new URL((await b.send("GET", "/github/install")).headers.get("location")!).searchParams.get("state")!;
    const res = await b.send("GET", `/github/setup?installation_id=${gh.installationId}&code=code_dev&state=${state}`);
    expect(res.status).toBe(500);
    expect(await res.text()).toContain("GITHUB_CLIENT_SECRET");
  });

  test("setup without access to the GitHub email explains how to approve it", async () => {
    gh.addUser({ login: "early", name: null, email: "early@agency.test", emailAccess: false });
    const b = browser();
    const state = new URL((await b.send("GET", "/github/install")).headers.get("location")!).searchParams.get("state")!;
    const res = await b.send("GET", `/github/setup?installation_id=${gh.installationId}&code=code_early&state=${state}`);
    expect(res.status).toBe(400);
    const text = await res.text();
    expect(text).toContain("Email addresses");
    expect(text).toContain(`${GH}/settings/connections/applications/client`);
    expect(await db.prepare("SELECT COUNT(*) AS n FROM users").first()).toEqual({ n: 0 });
  });

  test("a client without GitHub is invited, signs in by email, edits, and the commit lands on main", async () => {
    const dev = await setupSite();
    const invite = await dev.send("POST", "/api/sites/site/members", { email: "Cleo@Client.test", role: "editor" });
    expect(await invite.json()).toMatchObject({ email: "cleo@client.test", role: "editor", invited: true });
    expect(mails.at(-1)).toMatchObject({ to: "cleo@client.test", subject: "You were invited to edit site" });

    const link = mails.at(-1)!.text.match(/(\/auth\/callback\?token=[0-9a-f]+)/)![1]!;
    const client = browser();
    // Opening the link only shows a button (mail scanners must not use up the token).
    const landing = await client.send("GET", link);
    expect(await landing.text()).toContain('<form method="post" action="/auth/callback">');
    expect(client.jar.has("okcms_session")).toBe(false);
    expect(landing.headers.get("referrer-policy")).toBe("same-origin"); // no-referrer would send Origin: null
    const signIn = await client.send("POST", "/auth/callback", { token: new URL(ORIGIN + link).searchParams.get("token")! }, { form: true });
    expect(signIn.status).toBe(303);

    const view = await (await client.send("GET", "/api/sites/site/c/posts/hello")).json();
    const save = await client.send("PUT", "/api/sites/site/c/posts/hello", { locales: { en: { title: "Hello from Cleo", body: "Hi.\n" } }, baseShas: view.shas });
    expect(save.status).toBe(200);
    expect(gh.files()["posts/en/hello.md"]).toBe("---\ntitle: Hello from Cleo\n---\nHi.\n");
    expect(gh.head().message).toBe("okcms: update posts/hello\n\nCo-authored-by: cleo@client.test <cleo@client.test>");
  });

  test("editors cannot change the schema or members; reviewers cannot write; strangers see nothing", async () => {
    const dev = await setupSite();
    await dev.send("POST", "/api/sites/site/members", { email: "ed@x.test", role: "editor" });
    await dev.send("POST", "/api/sites/site/members", { email: "rev@x.test", role: "reviewer" });
    const ed = (await signIn("ed@x.test")).b;
    const rev = (await signIn("rev@x.test")).b;

    expect((await ed.send("PUT", "/api/sites/site/schema", { schema, baseSha: null })).status).toBe(403);
    expect((await ed.send("GET", "/api/sites/site/members")).status).toBe(403);
    expect((await rev.send("GET", "/api/sites/site/c/posts")).status).toBe(200);
    expect((await rev.send("PUT", "/api/sites/site/c/posts/hello", { locales: { en: { title: "x" } } })).status).toBe(403);
    expect((await rev.send("DELETE", "/api/sites/site/c/posts/hello", { baseShas: {} })).status).toBe(403);

    gh.addUser({ login: "other", name: null, email: "other@x.test" });
    await dev.send("POST", "/api/sites/site/members", { email: "other@x.test", role: "editor" });
    await dev.send("DELETE", `/api/sites/site/members/${(await db.prepare("SELECT id FROM users WHERE email = 'other@x.test'").first<{ id: string }>())!.id}`);
    const other = (await signIn("other@x.test")).b;
    expect((await other.send("GET", "/api/sites/site/c/posts")).status).toBe(404);
    expect((await other.send("GET", "/api/me").then((r) => r.json())).sites).toEqual([]);
  });

  test("GitHub users without admin rights on the repo cannot take over the site", async () => {
    await setupSite();
    gh.addUser({ login: "pusher", name: null, email: "pusher@agency.test", repoAdmin: false });
    const b = browser();
    const state = new URL((await b.send("GET", "/github/install")).headers.get("location")!).searchParams.get("state")!;
    const setup = await b.send("GET", `/github/setup?installation_id=${gh.installationId}&code=code_pusher&state=${state}`);
    expect(setup.status).toBe(400);
    expect(await setup.text()).not.toContain("action=\"/github/setup\"");
    expect((await (await b.send("GET", "/api/me")).json()).sites).toEqual([]);
  });

  test("a new repository reusing an old name does not take over the old site", async () => {
    await setupSite();
    gh.repoId = 2002; // the old repo was deleted; someone created a new one with the same owner/name
    gh.addUser({ login: "squatter", name: null, email: "squatter@x.test" });
    const b = browser();
    const state = new URL((await b.send("GET", "/github/install")).headers.get("location")!).searchParams.get("state")!;
    const token = /name="token" value="([0-9a-f]+)"/.exec(await (await b.send("GET", `/github/setup?installation_id=${gh.installationId}&code=code_squatter&state=${state}`)).text())![1]!;
    const done = await b.send("POST", "/github/setup", { token, repo: "0" }, { form: true });
    expect(done.headers.get("location")).not.toBe("/#/site/site");
    const me = await (await b.send("GET", "/api/me")).json();
    expect(me.sites.map((s: { id: string }) => s.id)).not.toContain("site");
  });

  test("invitations are rate-limited per inviter and name the inviter by email", async () => {
    const dev = await setupSite();
    const statuses = [];
    for (let i = 0; i < 22; i++) statuses.push((await dev.send("POST", "/api/sites/site/members", { email: `p${i}@x.test`, role: "editor" })).status);
    expect(statuses.filter((s) => s === 200)).toHaveLength(20);
    expect(statuses.at(-1)).toBe(429);
    expect(mails.at(-1)!.text).toContain("dana@agency.test invited you to edit the site site");
  });

  test("media secrets resolve only from the site's own MEDIA_<SITE>_ secrets", async () => {
    const dev = await setupSite();
    expect((await dev.send("POST", "/api/sites/site/media/own/uploads", { name: "a.pdf", size: 10 })).status).toBe(200);
    for (const lib of ["steal", "neighbour", "neighbour2"]) expect((await dev.send("POST", `/api/sites/site/media/${lib}/uploads`, { name: "a.pdf", size: 10 })).status).toBe(400);
  });

  test("the last admin cannot remove themselves", async () => {
    const dev = await setupSite();
    const me = await (await dev.send("GET", "/api/me")).json();
    expect((await dev.send("DELETE", `/api/sites/site/members/${me.user.id}`)).status).toBe(409);
  });

  test("the last admin cannot demote themselves", async () => {
    const dev = await setupSite();
    const me = await (await dev.send("GET", "/api/me")).json();
    expect((await dev.send("POST", "/api/sites/site/members", { email: me.user.email, role: "editor" })).status).toBe(409);
    expect((await dev.send("GET", "/api/sites/site/members")).status).toBe(200);
  });
});

describe("sign-in", () => {
  test("unknown addresses get the same answer and no email", async () => {
    const res = await browser().send("POST", "/auth/login", { email: "nobody@x.test" });
    expect(res.status).toBe(200);
    expect(mails).toHaveLength(0);
  });

  test("links work once and expire after 15 minutes", async () => {
    await setupSite();
    const b = browser();
    await b.send("POST", "/auth/login", { email: "dana@agency.test" });
    const token = mails.at(-1)!.text.match(/token=([0-9a-f]+)/)![1]!;
    expect((await b.send("POST", "/auth/callback", { token }, { form: true })).status).toBe(303);
    expect((await browser().send("POST", "/auth/callback", { token }, { form: true })).status).toBe(400);

    await b.send("POST", "/auth/login", { email: "dana@agency.test" });
    const late = mails.at(-1)!.text.match(/token=([0-9a-f]+)/)![1]!;
    clock += 16 * 60_000;
    expect((await browser().send("POST", "/auth/callback", { token: late }, { form: true })).status).toBe(400);
  });

  test("invitation links work once and last 7 days, sign-in links stay at 15 minutes", async () => {
    const dev = await setupSite();
    await dev.send("POST", "/api/sites/site/members", { email: "cleo@client.test", role: "editor" });
    expect(mails.at(-1)!.text).toContain("expires in 7 days");
    const token = mails.at(-1)!.text.match(/token=([0-9a-f]+)/)![1]!;
    clock += 6 * 24 * 60 * 60_000; // read the email six days later
    expect((await browser().send("POST", "/auth/callback", { token }, { form: true })).status).toBe(303);
    expect((await browser().send("POST", "/auth/callback", { token }, { form: true })).status).toBe(400);

    await dev.send("POST", "/api/sites/site/members", { email: "lee@client.test", role: "editor" });
    const late = mails.at(-1)!.text.match(/token=([0-9a-f]+)/)![1]!;
    clock += 7 * 24 * 60 * 60_000 + 60_000;
    const expired = await browser().send("POST", "/auth/callback", { token: late }, { form: true });
    expect(expired.status).toBe(400);
    expect(await expired.text()).toContain("Your account still exists");
    // ...and the invitee can still get in with a fresh sign-in link.
    expect((await signIn("lee@client.test")).ok).toBe(true);
    expect(mails.at(-1)!.text).toContain("expires in 15 minutes");
  });

  test("people who already edit another site get a 15-minute invitation link", async () => {
    // A long-lived link would open their other sites too; they can sign in as usual instead.
    const dev = await setupSite();
    await db.prepare("INSERT INTO users (id, email, name, created_at) VALUES ('u-max', 'max@client.test', NULL, 0)").run();
    await db.prepare("INSERT INTO memberships (site_id, user_id, role) VALUES ('elsewhere', 'u-max', 'editor')").run();
    await dev.send("POST", "/api/sites/site/members", { email: "max@client.test", role: "editor" });
    expect(mails.at(-1)!.text).toContain("expires in 15 minutes");
    const token = mails.at(-1)!.text.match(/token=([0-9a-f]+)/)![1]!;
    clock += 16 * 60_000;
    expect((await browser().send("POST", "/auth/callback", { token }, { form: true })).status).toBe(400);
  });

  test("at most 5 links per address per 15 minutes", async () => {
    await setupSite();
    for (let i = 0; i < 8; i++) await browser().send("POST", "/auth/login", { email: "dana@agency.test" });
    expect(mails.filter((m) => m.to === "dana@agency.test")).toHaveLength(5);
  });

  test("tokens and session ids are stored hashed", async () => {
    const dev = await setupSite();
    const session = dev.jar.get("okcms_session")!;
    const rows = await db.prepare("SELECT id_hash FROM sessions").all<{ id_hash: string }>();
    expect(rows.results.map((r) => r.id_hash)).not.toContain(session);
  });

  test("sessions expire after 30 days without use; logout ends them", async () => {
    const dev = await setupSite();
    expect((await dev.send("GET", "/api/me")).status).toBe(200);
    clock += 31 * 24 * 3600_000;
    expect((await dev.send("GET", "/api/me")).status).toBe(401);

    const { b } = await signIn("dana@agency.test");
    expect((await b.send("GET", "/api/me")).status).toBe(200);
    const cookie = b.jar.get("okcms_session")!;
    await b.send("POST", "/auth/logout");
    const replay = await app.fetch(new Request(ORIGIN + "/api/me", { headers: { cookie: `okcms_session=${cookie}` } }));
    expect(replay.status).toBe(401);
  });

  test("writes from another origin are refused", async () => {
    const dev = await setupSite();
    const view = await (await dev.send("GET", "/api/sites/site/c/posts/hello")).json();
    expect((await dev.send("PUT", "/api/sites/site/c/posts/hello", { locales: { en: { title: "x", body: "" } }, baseShas: view.shas }, { origin: "https://evil.test" })).status).toBe(403);
    expect((await dev.send("PUT", "/api/sites/site/c/posts/hello", { locales: { en: { title: "x", body: "" } }, baseShas: view.shas }, { origin: null })).status).toBe(403);
    expect(gh.files()["posts/en/hello.md"]).toContain("title: Hello\n");
  });
});

test("D1 migration matches the schema the tests run on", async () => {
  const { readFile } = await import("node:fs/promises");
  const { SCHEMA_SQL } = await import("../src/db.ts");
  expect((await readFile(new URL("../../worker/migrations/0001_init.sql", import.meta.url), "utf8")).trim()).toBe(SCHEMA_SQL.trim());
});
