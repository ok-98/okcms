import { PathError } from "@okcms/core";
import { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { HTTPException } from "hono/http-exception";
import { streamSSE } from "hono/streaming";
import { z } from "zod";
import { type Backend, ConflictError } from "./backend.ts";
import { ContentService, NotFoundError, ValidationError } from "./content.ts";

export interface Site {
  backend: Backend;
  content: ContentService;
}

export interface AppOptions {
  /** Site lookup; returning undefined answers 404. */
  site(id: string): Site | undefined;
}

const SaveBody = z.object({
  locales: z.record(z.string(), z.record(z.string(), z.unknown())),
  baseShas: z.record(z.string(), z.string().nullable()).default({}),
});

/** The okcms HTTP API. Runtime-agnostic (Node for `okcms dev`, Workers online). */
export function createApp(opts: AppOptions) {
  const app = new Hono<{ Variables: { site: Site } }>();

  app.onError((err, c) => {
    if (err instanceof HTTPException) return err.getResponse();
    if (err instanceof NotFoundError) return c.json({ error: err.message }, 404);
    if (err instanceof ValidationError) return c.json({ error: "validation", issues: err.issues }, 422);
    if (err instanceof ConflictError) return c.json({ error: "conflict", paths: err.paths }, 409);
    if (err instanceof PathError) return c.json({ error: err.message }, 400);
    if (err instanceof z.ZodError) return c.json({ error: "invalid schema or request", issues: err.issues }, 422);
    console.error(err);
    return c.json({ error: "internal error" }, 500);
  });

  const api = app.basePath("/api/sites/:site");
  api.use(async (c, next) => {
    const site = opts.site(c.req.param("site")!);
    if (!site) return c.json({ error: "unknown site" }, 404);
    c.set("site", site);
    await next();
  });

  api.get("/schema", async (c) => c.json(await c.var.site.content.schema()));

  // ponytail: no auth in local mode; M4 restricts these two to admins.
  api.get("/schema/raw", async (c) => c.json(await c.var.site.content.rawSchema()));

  api.put("/schema", bodyLimit({ maxSize: 1024 * 1024 }), async (c) => {
    const body = z.object({ schema: z.record(z.string(), z.unknown()), baseSha: z.string().nullable() }).parse(await c.req.json());
    return c.json(await c.var.site.content.saveSchema(body.schema, body.baseSha));
  });

  api.get("/c/:collection", async (c) => c.json(await c.var.site.content.list(c.req.param("collection"))));

  api.get("/c/:collection/:entry", async (c) => c.json(await c.var.site.content.get(c.req.param("collection"), c.req.param("entry"))));

  api.put("/c/:collection/:entry", bodyLimit({ maxSize: 5 * 1024 * 1024 }), async (c) => {
    const body = SaveBody.parse(await c.req.json());
    return c.json(await c.var.site.content.save(c.req.param("collection"), c.req.param("entry"), body.locales, body.baseShas));
  });

  /** Server-sent events: files changed outside okcms (local dev only). */
  api.get("/events", (c) => {
    const { backend } = c.var.site;
    if (!backend.watch) return c.json({ error: "not supported" }, 404);
    return streamSSE(c, async (stream) => {
      const unwatch = backend.watch!((path) => void stream.writeSSE({ event: "change", data: path }));
      stream.onAbort(unwatch);
      while (!stream.aborted) await stream.sleep(25_000).then(() => stream.writeSSE({ event: "ping", data: "" }));
      unwatch();
    });
  });

  return app;
}
