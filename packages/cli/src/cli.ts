#!/usr/bin/env node
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";
import { serve } from "@hono/node-server";
import { schemaTypes } from "@okcms/core";
import { ContentService, createApp, mcpHandler, SCHEMA_PATH } from "@okcms/server";
import { LocalBackend } from "@okcms/server/local";
import { Hono } from "hono";
import pkg from "../package.json" with { type: "json" };

const USAGE = `okcms dev [--root <site dir>] [--port 4321]
  Edit the site's content in the browser. Files are written to disk;
  commit them with git as usual.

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
    out: { type: "string" },
    "allow-code": { type: "boolean", default: false },
    help: { type: "boolean", short: "h" },
  },
});

const command = positionals[0];
if (values.help || !["dev", "types", "mcp"].includes(command!)) {
  console.log(USAGE);
  process.exit(values.help ? 0 : 1);
}

const root = resolve(values.root);
const backend = new LocalBackend(root);
// Media secrets ("env:NAME" in the schema) come from this process's environment.
const localSite = () => ({ backend, content: new ContentService(backend), secret: (name: string) => process.env[name] });

if (command === "types") {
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
  dev(Number(values.port));
}

function dev(port: number) {
  // The published package ships the admin next to the bundle (dist/admin, see build.ts);
  // in the monorepo it is the admin package's own build.
  const bundledAdmin = resolve(import.meta.dirname, "admin");
  const adminDir = existsSync(bundledAdmin) ? bundledAdmin : resolve(import.meta.dirname, "../../admin/dist");

  const api = createApp({ site: (id) => (id === "local" ? localSite() : undefined) });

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
