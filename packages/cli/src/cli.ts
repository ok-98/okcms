#!/usr/bin/env node
import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { ContentService, createApp, SCHEMA_PATH } from "@okcms/server";
import { LocalBackend } from "@okcms/server/local";
import { Hono } from "hono";

const USAGE = `okcms dev [--root <site dir>] [--port 4321]

  Edit the site's content in the browser. Files are written to disk;
  commit them with git as usual.`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: { root: { type: "string", default: "." }, port: { type: "string", default: "4321" }, help: { type: "boolean", short: "h" } },
});

if (values.help || positionals[0] !== "dev") {
  console.log(USAGE);
  process.exit(values.help ? 0 : 1);
}

const root = resolve(values.root);
const port = Number(values.port);
// The published package ships the admin next to the bundle (dist/admin, see build.ts);
// in the monorepo it is the admin package's own build.
const bundledAdmin = resolve(import.meta.dirname, "admin");
const adminDir = existsSync(bundledAdmin) ? bundledAdmin : resolve(import.meta.dirname, "../../admin/dist");

const backend = new LocalBackend(root);
// Media secrets ("env:NAME" in the schema) come from this process's environment.
const api = createApp({ site: (id) => (id === "local" ? { backend, content: new ContentService(backend), secret: (name) => process.env[name] } : undefined) });

const allowedHosts = new Set([`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`]);
const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".woff2": "font/woff2", ".png": "image/png" };

const app = new Hono()
  // Only this machine's browser may talk to us: blocks DNS rebinding and cross-site requests
  // from other pages open in the developer's browser.
  .use(async (c, next) => {
    const host = c.req.header("host") ?? "";
    const origin = c.req.header("origin");
    if (!allowedHosts.has(host) || (origin && !allowedHosts.has(origin.replace(/^https?:\/\//, "")))) return c.text("Forbidden", 403);
    await next();
  })
  .route("/", api)
  .get("*", async (c) => {
    if (c.req.path.startsWith("/api/")) return c.notFound();
    let file = resolve(adminDir, "." + decodeURIComponent(c.req.path));
    if (!file.startsWith(adminDir + sep) || !existsSync(file) || !extname(file)) file = join(adminDir, "index.html"); // SPA fallback
    if (!existsSync(file)) return c.text("Admin not built: run `pnpm --filter @okcms/admin build`", 500);
    return c.body(await readFile(file), 200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
  });

if (!existsSync(join(root, SCHEMA_PATH))) console.warn(`! ${join(root, SCHEMA_PATH)} not found. Create it to define your collections.`);

serve({ fetch: app.fetch, port, hostname: "127.0.0.1" }, () => {
  console.log(`okcms dev → http://localhost:${port}\n  site: ${root}`);
});
