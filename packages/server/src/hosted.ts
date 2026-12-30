// Online mode: accounts (email magic links), sessions, roles and sites in D1; content on GitHub.
import { type Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { z } from "zod";
import { can, createApp, type Role } from "./app.ts";
import { ContentService } from "./content.ts";
import type { DB } from "./db.ts";
import { type GitHubAppConfig, GitHubBackend, GitHubError, request } from "./github.ts";

export interface HostedEnv {
  DB: DB;
  /** Origin the admin is served from, e.g. https://cms.example.com. Used for links in emails and the Origin check. */
  PUBLIC_URL: string;
  GITHUB_APP_ID: string;
  GITHUB_PRIVATE_KEY: string;
  /** OAuth credentials of the app ("Request user authorization during installation" must be on). */
  GITHUB_CLIENT_ID: string;
  GITHUB_CLIENT_SECRET: string;
  /** The app's URL name: github.com/apps/<slug>. */
  GITHUB_APP_SLUG: string;
  GITHUB_API_URL?: string;
  GITHUB_WEB_URL?: string;
  RESEND_API_KEY?: string;
  MAIL_FROM?: string;
}

export interface Mail {
  to: string;
  subject: string;
  text: string;
}

export interface HostedOptions {
  /** Overrides email delivery (tests). */
  sendMail?(mail: Mail): Promise<void>;
  now?(): number;
}

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const SESSION_DAYS = 30;
const LOGIN_TTL = 15 * MINUTE;
// Invitees often read the email hours later. Only for accounts that can reach nothing but the inviting
// site: an account with other sites already signs in normally and gets the short link. Still single-use, stored hashed.
const INVITE_TTL = 7 * DAY;
const COOKIE = "okcms_session";
const STATE_COOKIE = "okcms_github_state";

type User = { id: string; email: string; name: string | null };
type Vars = { user: User };

const enc = new TextEncoder();
const hex = (buf: ArrayBuffer) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
/** Secrets are stored hashed, so a leaked database does not leak working links or sessions. */
const hash = async (secret: string) => hex(await crypto.subtle.digest("SHA-256", enc.encode(secret)));
const randomToken = () => hex(crypto.getRandomValues(new Uint8Array(32)).buffer);
const normEmail = (e: string) => e.trim().toLowerCase();
/** Constant-time comparison for secrets. */
const sameSecret = (a: string, b: string) => {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
};
const Email = z.string().trim().toLowerCase().max(254).pipe(z.email());
const RoleName = z.enum(["admin", "editor", "reviewer"]);

const esc = (s: string) => s.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);
const page = (title: string, body: string) =>
  `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(title)} · okcms</title>
<style>:root{color-scheme:light dark;--ink:light-dark(#232322,#e4e5dd);--paper:light-dark(#f1f2ed,#1b1b1a);--accent:light-dark(#3a5254,#b9d3d3)}
body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:15vh auto;padding:0 1.5rem;color:var(--ink);background:var(--paper)}h1{font:700 2rem/1.1 system-ui,sans-serif;letter-spacing:-.02em;text-transform:uppercase}a{color:inherit}
button{font:600 .8rem/1 ui-monospace,monospace;letter-spacing:.04em;padding:.8rem 1.1rem;border:0;background:var(--accent);color:var(--paper);cursor:pointer}:focus-visible{outline:2px solid var(--ink);outline-offset:2px}form{margin:.5rem 0}.quiet{opacity:.8}</style>
<h1>${esc(title)}</h1>${body}</html>`;

async function sendMail(env: HostedEnv, mail: Mail) {
  if (env.RESEND_API_KEY) {
    const res = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
      body: JSON.stringify({ from: env.MAIL_FROM ?? "okcms <login@okcms.dev>", to: mail.to, subject: mail.subject, text: mail.text }),
    });
    if (!res.ok) throw new Error(`Sending email failed: ${res.status}`);
    return;
  }
  // Without a mail provider links are only printed, which is only acceptable on a developer machine.
  if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(env.PUBLIC_URL)) throw new Error("No mail provider configured (set RESEND_API_KEY)");
  console.log(`\n[okcms mail] to ${mail.to}: ${mail.subject}\n${mail.text}\n`);
}

export function createHostedApp(env: HostedEnv, opts: HostedOptions = {}) {
  const now = opts.now ?? Date.now;
  const db = env.DB;
  const origin = new URL(env.PUBLIC_URL).origin;
  const secure = origin.startsWith("https:");
  const mail = opts.sendMail ?? ((m: Mail) => sendMail(env, m));
  const github: GitHubAppConfig = { appId: env.GITHUB_APP_ID, privateKey: env.GITHUB_PRIVATE_KEY, apiUrl: env.GITHUB_API_URL };
  const webUrl = env.GITHUB_WEB_URL ?? "https://github.com";

  const app = new Hono<{ Variables: Vars }>();

  app.onError((err, c) => {
    if (err instanceof z.ZodError) return c.json({ error: "invalid request", issues: err.issues }, 422);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  // CSRF: state-changing requests must come from our own pages (the session cookie is SameSite=Lax too).
  app.use(async (c, next) => {
    if (c.req.method !== "GET" && c.req.method !== "HEAD" && c.req.header("origin") !== origin) return c.json({ error: "cross-origin request refused" }, 403);
    await next();
  });

  // ---- sessions ----------------------------------------------------------

  const startSession = async (c: Context, userId: string) => {
    const id = randomToken();
    await db.prepare("INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)").bind(await hash(id), userId, now() + SESSION_DAYS * DAY).run();
    setCookie(c, COOKIE, id, { httpOnly: true, secure, sameSite: "Lax", path: "/", maxAge: SESSION_DAYS * 86400 });
  };

  const currentUser = async (c: Context): Promise<User | null> => {
    const id = getCookie(c, COOKIE);
    if (!id) return null;
    const idHash = await hash(id);
    const row = await db
      .prepare("SELECT u.id, u.email, u.name, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id_hash = ? AND s.expires_at > ?")
      .bind(idHash, now())
      .first<User & { expires_at: number }>();
    if (!row) return null;
    // Sliding expiry, written at most once a day.
    if (row.expires_at - now() < (SESSION_DAYS - 1) * DAY) {
      await db.prepare("UPDATE sessions SET expires_at = ? WHERE id_hash = ?").bind(now() + SESSION_DAYS * DAY, idHash).run();
      setCookie(c, COOKIE, id, { httpOnly: true, secure, sameSite: "Lax", path: "/", maxAge: SESSION_DAYS * 86400 });
    }
    return { id: row.id, email: row.email, name: row.name };
  };

  const upsertUser = async (email: string, name?: string | null): Promise<User> => {
    const existing = await db.prepare("SELECT id, email, name FROM users WHERE email = ?").bind(email).first<User>();
    if (existing) return existing;
    const user = { id: crypto.randomUUID(), email, name: name ?? null };
    await db.prepare("INSERT INTO users (id, email, name, created_at) VALUES (?, ?, ?, ?)").bind(user.id, email, user.name, now()).run();
    return user;
  };

  const sendLoginLink = async (email: string, ip: string | null, subject: string, intro: string, sentBy: string | null = null, long = false) => {
    const [ttl, valid] = long ? [INVITE_TTL, "7 days"] : [LOGIN_TTL, "15 minutes"];
    const token = randomToken();
    await db.prepare("INSERT INTO login_tokens (token_hash, email, ip, sent_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)").bind(await hash(token), email, ip, sentBy, now(), now() + ttl).run();
    await mail({ to: email, subject, text: `${intro}\n\n${origin}/auth/callback?token=${token}\n\nThe link works once and expires in ${valid}. If you did not ask for it, ignore this email.` });
  };

  // ---- magic-link login --------------------------------------------------

  app.post("/auth/login", async (c) => {
    const { email } = z.object({ email: Email }).parse(await c.req.json());
    const ip = c.req.header("cf-connecting-ip") ?? null;
    const since = now() - LOGIN_TTL;
    if (ip) {
      const perIp = await db.prepare("SELECT COUNT(*) AS n FROM login_tokens WHERE ip = ? AND created_at > ?").bind(ip, since).first<{ n: number }>();
      if ((perIp?.n ?? 0) >= 20) return c.json({ error: "Too many sign-in requests. Try again in 15 minutes." }, 429);
    }
    const perEmail = await db.prepare("SELECT COUNT(*) AS n FROM login_tokens WHERE email = ? AND created_at > ?").bind(email, since).first<{ n: number }>();
    const user = await db.prepare("SELECT id FROM users WHERE email = ?").bind(email).first();
    // Invite-only, and the answer is the same whether or not the address has an account.
    if (user && (perEmail?.n ?? 0) < 5) await sendLoginLink(email, ip, "Your okcms sign-in link", "Open this link to sign in to okcms:");
    return c.json({ ok: true });
  });

  // GET only shows a button: mail scanners that prefetch links must not use up the single-use token.
  app.get("/auth/callback", (c) => {
    const token = c.req.query("token") ?? "";
    return c.html(
      page("Sign in to okcms", `<form method="post" action="/auth/callback"><input type="hidden" name="token" value="${esc(token)}"><button>Sign in</button></form>`),
      200,
      // same-origin, not no-referrer: no-referrer makes browsers post the form with "Origin: null".
      { "referrer-policy": "same-origin", "cache-control": "no-store" },
    );
  });

  app.post("/auth/callback", async (c) => {
    const form = await c.req.parseBody();
    const tokenHash = await hash(String(form.token ?? ""));
    // One statement claims the token, so two requests can never both use it.
    const claimed = await db.prepare("UPDATE login_tokens SET used_at = ? WHERE token_hash = ? AND used_at IS NULL AND expires_at > ? RETURNING email").bind(now(), tokenHash, now()).first<{ email: string }>();
    const user = claimed ? await db.prepare("SELECT id FROM users WHERE email = ?").bind(claimed.email).first<{ id: string }>() : null;
    if (!user) return c.html(page("This link does not work anymore", `<p class="quiet">Sign-in links work once and expire after 15 minutes, invitations after 7 days. Your account still exists: request a new link with the same email address.</p><p><a href="/">Request a new link</a></p>`), 400);
    await startSession(c, user.id);
    return c.redirect("/", 303);
  });

  app.post("/auth/logout", async (c) => {
    const id = getCookie(c, COOKIE);
    if (id) await db.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(await hash(id)).run();
    deleteCookie(c, COOKIE, { path: "/" });
    return c.json({ ok: true });
  });

  // ---- everything under /api needs a session -----------------------------

  app.use("/api/*", async (c, next) => {
    const user = await currentUser(c);
    if (!user) return c.json({ error: "not signed in" }, 401);
    c.set("user", user);
    await next();
  });

  app.get("/api/me", async (c) => {
    const { results } = await db
      .prepare("SELECT s.id, s.name, s.owner, s.repo, s.branch, m.role FROM memberships m JOIN sites s ON s.id = m.site_id WHERE m.user_id = ? ORDER BY s.name")
      .bind(c.var.user.id)
      .all();
    return c.json({ user: c.var.user, sites: results, installUrl: "/github/install" });
  });

  const roleOf = async (siteId: string, userId: string) =>
    (await db.prepare("SELECT role FROM memberships WHERE site_id = ? AND user_id = ?").bind(siteId, userId).first<{ role: Role }>())?.role;

  // ---- members (admins) --------------------------------------------------

  const members = new Hono<{ Variables: Vars }>().basePath("/api/sites/:site/members");
  members.use(async (c, next) => {
    const role = await roleOf(c.req.param("site")!, c.var.user.id);
    if (!role) return c.json({ error: "unknown site" }, 404);
    if (!can(role, "members")) return c.json({ error: "only admins manage members" }, 403);
    await next();
  });
  members.get("/", async (c) => {
    const { results } = await db.prepare("SELECT u.id, u.email, u.name, m.role FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.site_id = ? ORDER BY u.email").bind(c.req.param("site")).all();
    return c.json(results);
  });
  members.post("/", async (c) => {
    const { email, role } = z.object({ email: Email, role: RoleName }).parse(await c.req.json());
    const site = c.req.param("site")!;
    const user = await upsertUser(email);
    const existed = await roleOf(site, user.id);
    // Only admins get here, so the last one can only be demoted by themselves.
    if (user.id === c.var.user.id && role !== "admin" && (await isOnlyAdmin(site))) return c.json({ error: "A site needs at least one admin" }, 409);
    await db.prepare("INSERT INTO memberships (site_id, user_id, role) VALUES (?, ?, ?) ON CONFLICT (site_id, user_id) DO UPDATE SET role = excluded.role").bind(site, user.id, role).run();
    // Anyone can be admin of their own repo, so invites are rate-limited like sign-ins (per address)
    // and per inviter. The email names the inviter by verified email, never by a free-text name.
    let invited = false;
    if (!existed) {
      const since = now() - LOGIN_TTL;
      const perEmail = await db.prepare("SELECT COUNT(*) AS n FROM login_tokens WHERE email = ? AND created_at > ?").bind(email, since).first<{ n: number }>();
      const perInviter = await db.prepare("SELECT COUNT(*) AS n FROM login_tokens WHERE sent_by = ? AND created_at > ?").bind(c.var.user.id, since).first<{ n: number }>();
      if ((perInviter?.n ?? 0) >= 20) return c.json({ error: "Too many invitations. Try again in 15 minutes." }, 429);
      if ((perEmail?.n ?? 0) < 5) {
        const name = (await db.prepare("SELECT repo FROM sites WHERE id = ?").bind(site).first<{ repo: string }>())?.repo ?? site;
        const elsewhere = await db.prepare("SELECT COUNT(*) AS n FROM memberships WHERE user_id = ? AND site_id != ?").bind(user.id, site).first<{ n: number }>();
        await sendLoginLink(email, null, `You were invited to edit ${name}`, `${c.var.user.email} invited you to edit the site ${name} with okcms. Open this link to sign in:`, c.var.user.id, !elsewhere?.n);
        invited = true;
      }
    }
    return c.json({ id: user.id, email, role, invited });
  });
  const isOnlyAdmin = async (site: string) => ((await db.prepare("SELECT COUNT(*) AS n FROM memberships WHERE site_id = ? AND role = 'admin'").bind(site).first<{ n: number }>())?.n ?? 0) <= 1;
  members.delete("/:user", async (c) => {
    const site = c.req.param("site")!;
    const target = c.req.param("user");
    if (target === c.var.user.id) {
      if (await isOnlyAdmin(site)) return c.json({ error: "A site needs at least one admin" }, 409);
    }
    await db.prepare("DELETE FROM memberships WHERE site_id = ? AND user_id = ?").bind(site, target).run();
    return c.json({ ok: true });
  });
  app.route("/", members);

  // ---- content API (shared with local mode) ------------------------------

  app.route(
    "/",
    createApp({
      site: async (id, c) => {
        const user = c.get("user") as User;
        const row = await db
          .prepare("SELECT s.owner, s.repo, s.branch, s.installation_id, m.role FROM sites s JOIN memberships m ON m.site_id = s.id WHERE s.id = ? AND m.user_id = ?")
          .bind(id, user.id)
          .first<{ owner: string; repo: string; branch: string; installation_id: number; role: Role }>();
        if (!row) return undefined; // not a member: same answer as a missing site
        const backend = new GitHubBackend(github, { owner: row.owner, repo: row.repo, branch: row.branch, installationId: row.installation_id });
        // Media secrets are scoped to the site: "env:CDN_KEY" in site "my-blog" reads Worker secret
        // MEDIA_MY_BLOG__CDN_KEY. A site admin edits the schema, so they must not reach other secrets.
        // Names have no "__" and no leading/trailing "_", so the last "__" always ends the site part:
        // site "my" cannot name its way into "my-blog"'s secrets.
        const prefix = `MEDIA_${id.toUpperCase().replace(/-/g, "_")}__`;
        const secret = (name: string) => {
          const value = /^[A-Z0-9]+(?:_[A-Z0-9]+)*$/.test(name) ? (env as unknown as Record<string, unknown>)[prefix + name] : undefined;
          return typeof value === "string" ? value : undefined;
        };
        return { backend, content: new ContentService(backend), role: row.role, author: { name: user.name ?? user.email, email: user.email }, secret };
      },
    }),
  );

  // ---- connecting a repository (GitHub App installation) ----------------
  // The developer installs the app; GitHub sends them back with an OAuth code (user authorization
  // during installation). Their verified GitHub email becomes the site's first admin. Clients
  // invited afterwards never need GitHub, but people with an account may also sign in with it.

  const githubState = (c: Context) => {
    const state = randomToken();
    setCookie(c, STATE_COOKIE, state, { httpOnly: true, secure, sameSite: "Lax", path: "/github", maxAge: 3600 });
    return state;
  };

  app.get("/github/install", (c) => c.redirect(`${webUrl}/apps/${encodeURIComponent(env.GITHUB_APP_SLUG)}/installations/new?state=${githubState(c)}`));

  // Comes back to /github/setup without an installation_id: that is the callback URL the app already has.
  app.get("/github/login", (c) =>
    c.redirect(`${webUrl}/login/oauth/authorize?${new URLSearchParams({ client_id: env.GITHUB_CLIENT_ID, redirect_uri: `${origin}/github/setup`, state: githubState(c) })}`),
  );

  app.get("/github/setup", async (c) => {
    const { code, installation_id, state, error: cancelled } = c.req.query();
    if (cancelled) return c.redirect("/");
    const expected = getCookie(c, STATE_COOKIE);
    // Without our state cookie this could be someone else's installation or account pushed onto this browser.
    if (!code || !state || !expected || !sameSecret(state, expected)) {
      return c.html(page("Start from okcms", `<p class="quiet">This link is not part of a sign-in or setup started here.</p><p><a href="/">Sign in</a> or <a href="/github/install">connect a GitHub repository</a></p>`), 400);
    }
    const retry = installation_id ? "/github/install" : "/github/login";
    deleteCookie(c, STATE_COOKIE, { path: "/github" });

    const tokenRes = await fetch(`${webUrl}/login/oauth/access_token`, {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify({ client_id: env.GITHUB_CLIENT_ID, client_secret: env.GITHUB_CLIENT_SECRET, code }),
    });
    const { access_token, error } = (await tokenRes.json()) as { access_token?: string; error?: string };
    if (error === "incorrect_client_credentials") {
      console.error("GitHub rejected GITHUB_CLIENT_ID / GITHUB_CLIENT_SECRET");
      return c.html(page("GitHub rejected okcms's credentials", `<p class="quiet">Whoever runs this okcms has to set GITHUB_CLIENT_ID and GITHUB_CLIENT_SECRET to the GitHub App's current values and deploy again.</p>`), 500);
    }
    if (!access_token) return c.html(page("GitHub did not confirm the sign-in", `<p><a href="${retry}">Try again</a></p>`), 400);

    const gh = { apiUrl: env.GITHUB_API_URL };
    const emails = (await request(gh, "/user/emails", { token: access_token }).catch((err) => {
      if (err instanceof GitHubError && err.status === 403) return null;
      throw err;
    })) as { email: string; primary: boolean; verified: boolean }[] | null;
    // The app lacks the permission, or this user approved the app before it was added.
    if (!emails) {
      const approval = `${webUrl}/settings/connections/applications/${encodeURIComponent(env.GITHUB_CLIENT_ID)}`;
      return c.html(
        page(
          "okcms cannot read your GitHub email address",
          `<p class="quiet">The GitHub App needs the account permission "Email addresses: Read-only". If it was added after you approved the app, approve it again:</p>
<ol><li><a href="${esc(approval)}">Revoke the app's access</a> on GitHub.</li>${installation_id ? "<li>Uninstall the app on GitHub.</li>" : ""}<li><a href="${retry}">${installation_id ? "Connect the repository" : "Sign in"} again</a>.</li></ol>`,
        ),
        400,
      );
    }
    const email = emails.find((e) => e.primary && e.verified)?.email;
    if (!email) return c.html(page("No verified email on GitHub", `<p class="quiet">Verify your primary email address on GitHub, then try again.</p>`), 400);

    if (!installation_id) {
      // Signing in is invite-only and grants nothing new: the account and its roles must already exist.
      const known = await db.prepare("SELECT id FROM users WHERE email = ?").bind(normEmail(email)).first<{ id: string }>();
      if (!known) {
        return c.html(page("No okcms account for this address", `<p class="quiet">Your GitHub email address is ${esc(email)}. Ask the person who manages your site to invite it, or connect a repository of your own.</p><p><a href="/">Back to sign-in</a> or <a href="/github/install">connect a GitHub repository</a></p>`), 403);
      }
      await startSession(c, known.id);
      return c.redirect("/", 303);
    }

    const ghUser = (await request(gh, "/user", { token: access_token })) as { name: string | null; login: string };
    // Repos of this installation this GitHub user can see. Only repo admins may connect a repo: they
    // become okcms admin of it (also of an existing site), so read or push access is not enough.
    const repos = (
      (await request(gh, `/user/installations/${Number(installation_id)}/repositories?per_page=100`, { token: access_token })) as {
        repositories: { id: number; name: string; owner: { login: string }; default_branch: string; permissions?: { admin?: boolean } }[];
      }
    ).repositories.filter((r) => r.permissions?.admin === true).map((r) => ({ id: r.id, owner: r.owner.login, repo: r.name, branch: r.default_branch }));

    const user = await upsertUser(normEmail(email), ghUser.name ?? ghUser.login);
    await startSession(c, user.id);
    const token = randomToken();
    await db.prepare("INSERT INTO pending_setups (token_hash, user_id, installation_id, repos, expires_at) VALUES (?, ?, ?, ?, ?)").bind(await hash(token), user.id, Number(installation_id), JSON.stringify(repos), now() + 30 * MINUTE).run();

    if (!repos.length) return c.html(page("No repositories you administer", `<p class="quiet">Only admins of a repository on GitHub can connect it. Ask a repository admin to connect it and invite you.</p>`), 400);
    const forms = repos
      .map((r, i) => `<form method="post" action="/github/setup"><input type="hidden" name="token" value="${token}"><input type="hidden" name="repo" value="${i}"><button>${esc(`${r.owner}/${r.repo}`)}</button></form>`)
      .join("");
    return c.html(page("Which repository is the site?", `<p class="quiet">Signed in as ${esc(email)}. You will be the site's admin.</p>${forms}`));
  });

  app.post("/github/setup", async (c) => {
    const form = await c.req.parseBody();
    const tokenHash = await hash(String(form.token ?? ""));
    const pending = await db.prepare("SELECT user_id, installation_id, repos FROM pending_setups WHERE token_hash = ? AND expires_at > ?").bind(tokenHash, now()).first<{ user_id: string; installation_id: number; repos: string }>();
    const user = await currentUser(c);
    const repo = pending && (JSON.parse(pending.repos) as { id: number; owner: string; repo: string; branch: string }[])[Number(form.repo)];
    if (!pending || !repo || user?.id !== pending.user_id) return c.html(page("Setup expired", `<p><a href="/github/install">Start again</a></p>`), 400);

    // Matched by GitHub's repository id: names can be renamed or reused by a different repository.
    const existing = await db.prepare("SELECT id FROM sites WHERE repo_id = ?").bind(repo.id).first<{ id: string }>();
    let siteId = existing?.id;
    if (!siteId) {
      // Site ids are URL slugs: repo name, then repo-owner, then a numbered suffix.
      const base = repo.repo.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "") || "site";
      for (const candidate of [base, `${base}-${repo.owner.toLowerCase()}`, ...Array.from({ length: 20 }, (_, i) => `${base}-${i + 2}`)]) {
        if (!(await db.prepare("SELECT 1 FROM sites WHERE id = ?").bind(candidate).first())) {
          siteId = candidate;
          break;
        }
      }
      await db.prepare("INSERT INTO sites (id, name, repo_id, owner, repo, branch, installation_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").bind(siteId, repo.repo, repo.id, repo.owner, repo.repo, repo.branch, pending.installation_id, now()).run();
    } else {
      // Same repository: pick up a rename or transfer and the new installation.
      await db.prepare("UPDATE sites SET owner = ?, repo = ?, installation_id = ? WHERE id = ?").bind(repo.owner, repo.repo, pending.installation_id, siteId).run();
    }
    // Repo admins on GitHub (checked above) become admin of the site, also when it already exists.
    await db.batch([
      db.prepare("INSERT INTO memberships (site_id, user_id, role) VALUES (?, ?, 'admin') ON CONFLICT (site_id, user_id) DO UPDATE SET role = 'admin'").bind(siteId, user.id),
      db.prepare("DELETE FROM pending_setups WHERE token_hash = ?").bind(tokenHash),
    ]);
    return c.redirect(`/#/site/${siteId}`, 303);
  });

  return app;
}
