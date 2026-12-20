import { z } from "zod";
import { type Action, can, type Site } from "./app.ts";
import { MediaService } from "./media.ts";

// MCP (Model Context Protocol) over JSON-RPC 2.0. Transport-agnostic: `okcms mcp` feeds it stdio lines.
// ponytail: hand-rolled, tools only (no resources/prompts/sampling); swap in @modelcontextprotocol/sdk if those are needed.

const str = { type: "string" } as const;
const tools = [
  {
    name: "get_schema",
    description: "The site's schema: locales, media libraries, collections with their fields, MDX components.",
    inputSchema: { type: "object", properties: {} },
    action: "read",
    args: z.object({}),
    run: (site: Site) => site.content.schema(),
  },
  {
    name: "list_entries",
    description: "Entries of a collection: name, title and existing locales. A singleton's only entry is named \"_\".",
    inputSchema: { type: "object", properties: { collection: str }, required: ["collection"] },
    action: "read",
    args: z.object({ collection: z.string() }),
    run: (site: Site, a: { collection: string }) => site.content.list(a.collection),
  },
  {
    name: "get_entry",
    description:
      "Field values of an entry per locale (md/mdx body under the richtext field's key), the file versions (shas) to pass back to save_entry, and which translations are outdated.",
    inputSchema: { type: "object", properties: { collection: str, entry: str }, required: ["collection", "entry"] },
    action: "read",
    args: z.object({ collection: z.string(), entry: z.string() }),
    run: (site: Site, a: { collection: string; entry: string }) => site.content.get(a.collection, a.entry),
  },
  {
    name: "save_entry",
    description:
      "Creates or updates an entry. `locales` maps locale → all field values for that locale (send the whole locale, not a patch; the md/mdx body goes under the richtext field's key as Markdown). Locales left out stay as they are; the default locale must exist before translations. Pass `shas` from get_entry to fail instead of overwriting changes made in the meantime. Saving a translation marks it up to date.",
    inputSchema: {
      type: "object",
      properties: {
        collection: str,
        entry: { type: "string", description: "Entry name: lowercase letters, digits and dashes. \"_\" for a singleton." },
        locales: { type: "object", additionalProperties: { type: "object" } },
        shas: { type: "object", additionalProperties: { type: ["string", "null"] } },
      },
      required: ["collection", "entry", "locales"],
    },
    action: "write",
    args: z.object({
      collection: z.string(),
      entry: z.string(),
      locales: z.record(z.string(), z.record(z.string(), z.unknown())),
      shas: z.record(z.string(), z.string().nullable()).optional(),
    }),
    run: (site: Site, a: { collection: string; entry: string; locales: Record<string, Record<string, unknown>>; shas?: Record<string, string | null> }, allowCode: boolean) =>
      site.content.save(a.collection, a.entry, a.locales, a.shas, site.author, [], allowCode),
  },
  {
    name: "delete_entry",
    description: "Deletes an entry with all its translations, or only the translation `locale`.",
    inputSchema: { type: "object", properties: { collection: str, entry: str, locale: str }, required: ["collection", "entry"] },
    action: "write",
    args: z.object({ collection: z.string(), entry: z.string(), locale: z.string().optional() }),
    run: (site: Site, a: { collection: string; entry: string; locale?: string }) => site.content.remove(a.collection, a.entry, a.locale, {}, site.author),
  },
  {
    name: "list_media",
    description: "Files in a media library, with the URL to put in image/file fields.",
    inputSchema: { type: "object", properties: { library: str, prefix: str, cursor: str }, required: ["library"] },
    action: "read",
    args: z.object({ library: z.string(), prefix: z.string().optional(), cursor: z.string().optional() }),
    run: async (site: Site, a: { library: string; prefix?: string; cursor?: string }) =>
      new MediaService(await site.content.schema(), site.backend, (n) => site.secret?.(n)).list(a.library, a),
  },
] as const;

type Message = { jsonrpc?: string; id?: string | number | null; method?: string; params?: any };

/**
 * Returns a JSON-RPC handler: one request in, one response out (undefined for notifications).
 * `getSite` runs per tool call, like a request: ContentService caches the schema per instance.
 * `allowCode`: may saves add MDX import/export or {expressions}? They run when the site builds,
 * so by default only admins and role-less (local) sites may, like the HTTP API. `okcms mcp` passes false.
 */
export function mcpHandler(getSite: () => Site | Promise<Site>, opts: { allowCode?: boolean; version?: string } = {}) {
  const reply = (id: Message["id"], result: unknown) => ({ jsonrpc: "2.0", id, result });
  const fail = (id: Message["id"], code: number, message: string) => ({ jsonrpc: "2.0", id: id ?? null, error: { code, message } });

  return async (msg: Message): Promise<object | undefined> => {
    if (typeof msg !== "object" || msg === null || typeof msg.method !== "string") return fail(msg?.id, -32600, "Invalid request");
    if (msg.id === undefined) return; // notification (initialized, cancelled): nothing to answer
    switch (msg.method) {
      case "initialize":
        return reply(msg.id, {
          // Every version so far has the tools calls used here, so agree to the client's.
          protocolVersion: typeof msg.params?.protocolVersion === "string" ? msg.params.protocolVersion : "2025-06-18",
          capabilities: { tools: {} },
          serverInfo: { name: "okcms", version: opts.version ?? "0.0.0" },
          instructions: "Edit this site's content through okcms: call get_schema first to learn the collections and fields. Saves are validated against the schema.",
        });
      case "ping":
        return reply(msg.id, {});
      case "tools/list":
        return reply(msg.id, { tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
      case "tools/call": {
        const tool = tools.find((t) => t.name === msg.params?.name);
        if (!tool) return fail(msg.id, -32602, `Unknown tool: ${msg.params?.name}`);
        try {
          const site = await getSite();
          const allowCode = opts.allowCode ?? (!site.role || site.role === "admin");
          if (site.role && !can(site.role, tool.action as Action)) throw new Error("your role does not allow this");
          const result = await (tool.run as (s: Site, a: unknown, c: boolean) => Promise<unknown>)(site, tool.args.parse(msg.params?.arguments ?? {}), allowCode);
          return reply(msg.id, { content: [{ type: "text", text: JSON.stringify(result) }] });
        } catch (e) {
          // Tool errors go back to the model so it can correct itself (validation issues, conflicts, unknown names).
          return reply(msg.id, { content: [{ type: "text", text: (e as Error).message }], isError: true });
        }
      }
      default:
        return fail(msg.id, -32601, `Method not found: ${msg.method}`);
    }
  };
}
