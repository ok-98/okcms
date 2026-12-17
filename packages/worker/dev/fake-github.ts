// Local stand-in for GitHub, seeded with examples/blog, so the hosted flow runs without a real GitHub App.
// Usage: node dev/fake-github.ts   (then `pnpm dev:fake` in another terminal)
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { serve } from "@hono/node-server";
import { createFakeGitHub } from "../../server/test/fake-github.ts";

const PORT = 8790;
const root = join(import.meta.dirname, "../../../examples/blog");
const files: Record<string, string> = {};
for (const e of readdirSync(root, { recursive: true, withFileTypes: true })) {
  if (e.isFile()) files[relative(root, join(e.parentPath, e.name)).replaceAll("\\", "/")] = readFileSync(join(e.parentPath, e.name), "utf8");
}
const gh = createFakeGitHub({ owner: "acme", repo: "blog", files });
gh.setupUrl = "http://localhost:8787/github/setup";
gh.addUser({ login: "dev", name: "Dana Dev", email: "dev@okcms.test" });

// Test credentials for the local Worker (gitignored).
const vars = {
  GITHUB_APP_ID: "123",
  GITHUB_PRIVATE_KEY: gh.privateKey,
  GITHUB_CLIENT_ID: "client",
  GITHUB_CLIENT_SECRET: "secret",
  GITHUB_APP_SLUG: "okcms-local",
  RESEND_API_KEY: "", // empty: sign-in links are printed in the Worker log
};
writeFileSync(join(import.meta.dirname, "../.dev.vars.fake"), Object.entries(vars).map(([k, v]) => `${k}=${JSON.stringify(v)}`).join("\n") + "\n");

serve({ fetch: gh.app.fetch, port: PORT, hostname: "127.0.0.1" }, () =>
  console.log(`fake GitHub → http://localhost:${PORT} (${Object.keys(files).length} files from examples/blog); wrote .dev.vars.fake`),
);
// Print new commits so the run shows what landed on main.
let last = gh.head().sha;
setInterval(() => {
  const head = gh.head();
  if (head.sha !== last) {
    last = head.sha;
    console.log(`commit on main: ${head.message.replaceAll("\n", " | ")}`);
  }
}, 500);

// Create the tables in the local D1 once `pnpm dev:fake` is up (local dev API; the SQL is idempotent).
const sql = readFileSync(join(import.meta.dirname, "../migrations/0001_init.sql"), "utf8");
const migrate = setInterval(async () => {
  const res = await fetch("http://localhost:8787/cdn-cgi/local/explorer/api/d1/database/DB-okcms/raw", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ sql }) }).catch(() => null);
  if (res?.ok) {
    clearInterval(migrate);
    console.log("local D1 tables ready");
  }
}, 2000);
