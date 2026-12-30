#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { inferSchema, isSiteUrl, parseSchema, schemaTypes } from "@okcms/core";
import { ContentService, createApp, mcpHandler, SCHEMA_PATH } from "@okcms/server";
import { LocalBackend } from "@okcms/server/local";
import { Hono } from "hono";
import pkg from "../package.json" with { type: "json" };

const USAGE = `okcms init [--root <site dir>] [--force] [content dirs...]
  Write .okcms/schema.json, inferred from the existing content files.
  Looks in src/content, content, src/data and data unless dirs are given.

okcms dev [--root <site dir>] [--port 4321] [--site-url <address>]
  Edit the site's content in the browser. Files are written to disk;
  commit them with git as usual.
  --site-url shows pages of another address in the live preview, for
  example your dev server: --site-url http://localhost:3000

okcms types [--root <site dir>] [--out .okcms/types.ts]
  Write TypeScript types for the site's collections.

okcms mcp [--root <site dir>] [--allow-code]
  MCP server on stdio, for AI agents to read and edit the site's content.
  --allow-code lets saves add MDX import/export and {expressions}.`;

const { positionals, values } = parseArgs({
  allowPositionals: true,
  options: {
    root: { type: "string", default: "." },
    port: { type: "string", default: "4321" },
    "site-url": { type: "string" },
    out: { type: "string" },
    "allow-code": { type: "boolean", default: false },
    force: { type: "boolean", default: false },
    help: { type: "boolean", short: "h" },
  },
});

const command = positionals[0];
if (values.help || !["init", "dev", "types", "mcp"].includes(command!)) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 1);
}

const root = resolve(values.root);
const backend = new LocalBackend(root);
// Media secrets ("env:NAME" in the schema) come from this process's environment.
const localSite = () => ({ backend, content: new ContentService(backend), secret: (name: string) => process.env[name] });

if (command === "init") {
  await init(positionals.slice(1));
} else if (command === "types") {
  const out = values.out ? resolve(values.out) : join(root, ".okcms/types.ts");
  try {
    const code = schemaTypes(await localSite().content.schema());
    mkdirSync(dirname(out), { recursive: true });
    writeFileSync(out, code);
    console.log(`okcms types → ${out}`);
  } catch (e) {
    console.error(`! ${(e as Error).message}`);
    process.exit(1);
  }
} else if (command === "mcp") {
  // stdout carries the protocol: anything else goes to stderr.
  const handle = mcpHandler(localSite, { allowCode: values["allow-code"], version: pkg.version });
  for await (const line of createInterface({ input: process.stdin })) {
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } }) + "\n");
      continue;
    }
    const res = await handle(msg);
    if (res) process.stdout.write(JSON.stringify(res) + "\n");
  }
} else {
  if (values["site-url"] !== undefined && !isSiteUrl(values["site-url"])) {
    console.error("! --site-url must be an https:// address, or http:// for localhost");
    process.exit(1);
  }
  dev(Number(values.port));
}

function dev(port: number) {
  // The published package ships the admin next to the bundle (dist/admin, see build.ts);
  // in the monorepo it is the admin package's own build.
  const bundledAdmin = resolve(import.meta.dirname, "admin");
  const adminDir = existsSync(bundledAdmin) ? bundledAdmin : resolve(import.meta.dirname, "../../admin/dist");

  const api = createApp({ site: (id) => (id === "local" ? { ...localSite(), siteUrl: values["site-url"] } : undefined) });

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
}

async function init(dirs: string[]) {
  const schemaFile = join(root, SCHEMA_PATH);
  if (existsSync(schemaFile) && !values.force) {
    console.error(`! ${schemaFile} already exists. Use --force to replace it.`);
    process.exit(1);
  }
  const roots = dirs.length ? dirs.map((d) => resolve(d)) : ["src/content", "content", "src/data", "data"].map((d) => join(root, d)).filter(existsSync);
  const files: { path: string; content: string }[] = [];
  for (const dir of roots) {
    const rel = relative(root, dir).split(sep).join("/");
    if (rel.startsWith("..")) {
      console.error(`! ${dir} is outside the site folder ${root}`);
      process.exit(1);
    }
    for (const path of await backend.listFiles(rel)) if (/\.(md|mdx|json)$/.test(path)) files.push({ path, content: (await backend.readFile(path))!.content });
  }
  if (!files.length) {
    console.error(`! No .md, .mdx or .json files found in ${roots.length ? roots.join(", ") : "src/content, content, src/data or data"}. Pass the folders that hold your content: okcms init <dir>...`);
    process.exit(1);
  }

  const { schema, notes } = inferSchema(files);
  parseSchema(schema); // a failure here is a bug in inferSchema, not in the site
  mkdirSync(dirname(schemaFile), { recursive: true });
  writeFileSync(schemaFile, JSON.stringify(schema, null, 2) + "\n");

  const { locales, collections } = schema as { locales: { available: string[] }; collections: Record<string, { kind: string; path: string; format: string; i18n: string; fields: object }> };
  console.log(`okcms init → ${schemaFile}\n  locales: ${locales.available.join(", ")}`);
  for (const [name, c] of Object.entries(collections)) console.log(`  ${name}: ${c.kind} ${c.format} at ${c.path}, i18n ${c.i18n}, ${Object.keys(c.fields).length} fields`);
  for (const note of notes) console.log(`  note: ${note}`);
  console.log("Check the guesses in the editor (okcms dev → Content model) before relying on them.");
}
