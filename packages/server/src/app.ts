import { PathError } from "@okcms/core";
import { type Context, Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { type Backend, ConflictError } from "./backend.ts";
import { ContentService, NotFoundError, ValidationError } from "./content.ts";
import { MediaError, MediaService } from "./media.ts";

export type Role = "admin" | "editor" | "reviewer";
export type Action = "read" | "write" | "schema" | "members";

/** Role check. Takes the action only for now; resource-level rules (collection, locale) can be added here. */
export function can(role: Role, action: Action) {
  if (role === "admin") return true;
  if (role === "editor") return action === "read" || action === "write";
  return action === "read";
}

export interface Site {
  backend: Backend;
  content: ContentService;
  /** The signed-in user's role. Undefined in local dev, where everyone may do everything. */
  role?: Role;
  /** Credited in commits (GitHub). */
  author?: { name: string; email: string };
  /** Resolves "env:NAME" secrets of media libraries. */
  secret?(name: string): string | undefined;
  /** Replaces the schema's `siteUrl` for the live preview (`okcms dev --site-url`). */
  siteUrl?: string;
}

export interface AppOptions {
  /** Site lookup; returning undefined answers 404. */
  site(id: string, c: Context): Site | undefined | Promise<Site | undefined>;
}

const BaseShas = z.record(z.string(), z.string().nullable()).default({});
const SaveBody = z.object({
  locales: z.record(z.string(), z.record(z.string(), z.unknown())),
  baseShas: BaseShas,
  /** Uploads for git media libraries: path → base64. */
  media: z.record(z.string(), z.string()).optional(),
});

const media = async (site: Site) => new MediaService(await site.content.schema(), site.backend, (n) => site.secret?.(n));

/** The okcms HTTP API. Runtime-agnostic (Node for `okcms dev`, Workers online). */
export function createApp(opts: AppOptions) {
  const app = new Hono<{ Variables: { site: Site } }>();

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    if (err instanceof NotFoundError) return c.json({ error: err.message }, 404);
    if (err instanceof ValidationError) return c.json({ error: "validation", issues: err.issues }, 422);
    if (err instanceof ConflictError) return c.json({ error: "conflict", paths: err.paths }, 409);
    if (err instanceof PathError || err instanceof MediaError) return c.json({ error: err.message }, 400);
    if (err instanceof z.ZodError) return c.json({ error: "invalid schema or request", issues: err.issues }, 422);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  const api = app.basePath("/api/sites/:site");
  api.use(async (c, next) => {
    const site = await opts.site(c.req.param("site")!, c);
    if (!site) return c.json({ error: "unknown site" }, 404);
    const action: Action = c.req.method === "GET" || c.req.method === "HEAD" ? "read" : c.req.path.endsWith("/schema") ? "schema" : "write";
    if (site.role && !can(site.role, action)) return c.json({ error: "your role does not allow this" }, 403);
    c.set("site", site);
    await next();
  });

  api.get("/schema", async (c) => {
    const { content, siteUrl } = c.var.site;
    const schema = await content.schema();
    return c.json(siteUrl ? { ...schema, siteUrl } : schema);
  });

  api.get("/schema/raw", async (c) => c.json(await c.var.site.content.rawSchema()));

  api.put("/schema", bodyLimit({ maxSize: 1024 * 1024 }), async (c) => {
    const body = z.object({ schema: z.record(z.string(), z.unknown()), baseSha: z.string().nullable() }).parse(await c.req.json());
    return c.json(await c.var.site.content.saveSchema(body.schema, body.baseSha));
  });

  api.get("/c/:collection", async (c) => c.json(await c.var.site.content.list(c.req.param("collection"))));

  api.get("/c/:collection/:entry", async (c) => c.json(await c.var.site.content.get(c.req.param("collection"), c.req.param("entry"))));

  // Large enough for git-library uploads sent with the save (base64).
  api.put("/c/:collection/:entry", bodyLimit({ maxSize: 40 * 1024 * 1024 }), async (c) => {
    const body = SaveBody.parse(await c.req.json());
    const staged = body.media ? (await media(c.var.site)).staged(body.media) : [];
    return c.json(await c.var.site.content.save(c.req.param("collection"), c.req.param("entry"), body.locales, body.baseShas, c.var.site.author, staged, !c.var.site.role || c.var.site.role === "admin"));
  });

  /** The whole entry, or one translation with `?locale=`. */
  api.delete("/c/:collection/:entry", bodyLimit({ maxSize: 1024 * 1024 }), async (c) => {
    const { baseShas } = z.object({ baseShas: BaseShas }).parse(await c.req.json());
    return c.json(await c.var.site.content.remove(c.req.param("collection"), c.req.param("entry"), c.req.query("locale"), baseShas, c.var.site.author));
  });

  api.get("/media/:library", async (c) => c.json(await (await media(c.var.site)).list(c.req.param("library"), { prefix: c.req.query("prefix"), cursor: c.req.query("cursor") })));

  api.post("/media/:library/uploads", async (c) => {
    const file = z.object({ name: z.string().min(1).max(200), size: z.number().int().positive() }).parse(await c.req.json());
    return c.json(await (await media(c.var.site)).createUpload(c.req.param("library"), file, c.var.site.author?.email ?? "local"));
  });

  /** git libraries: upload from the media page, committed right away (path → base64, like a save). */
  api.post("/media/:library/files", bodyLimit({ maxSize: 40 * 1024 * 1024 }), async (c) => {
    const body = z.object({ media: z.record(z.string(), z.string()) }).parse(await c.req.json());
    await (await media(c.var.site)).commit(body.media, c.var.site.author);
    return c.body(null, 204);
  });

  api.delete("/media/:library/files", async (c) => {
    await (await media(c.var.site)).delete(c.req.param("library"), c.req.query("key") ?? "", c.var.site.author);
    return c.body(null, 204);
  });

  /** Git-library files for previews in the admin (the site itself is not running). */
  api.get("/media/:library/file", async (c) => {
    const { bytes, type } = await (await media(c.var.site)).read(c.req.param("library"), c.req.query("url") ?? "");
    // Served as a download-safe resource: never run as a page on the okcms origin.
    return c.body(bytes as Uint8Array<ArrayBuffer>, 200, { "content-type": type, "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'", "cache-control": "private, max-age=300" });
  });

  /** Server-sent events: files changed outside okcms (local dev only). */
  api.get("/events", (c) => {
    const { backend } = c.var.site;
    if (!backend.watch) return c.body(null, 204); // tells EventSource not to reconnect
    return streamSSE(c, async (stream) => {
      const unwatch = backend.watch!((path) => void stream.writeSSE({ event: "change", data: path }));
      stream.onAbort(unwatch);
      while (!stream.aborted) await stream.sleep(25_000).then(() => stream.writeSSE({ event: "ping", data: "" }));
      unwatch();
    });
  });

  return app;
}
