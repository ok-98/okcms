// Reference upload endpoint for okcms "http" media libraries. Node 24, no dependencies.
//
//   UPLOAD_SECRET=... ALLOW_ORIGIN=http://localhost:4321 PUBLIC_URL=http://localhost:4400 node server.ts
//
// okcms schema:  "own": { "adapter": "http", "endpoint": "http://localhost:4400/upload", "secret": "env:UPLOAD_SECRET" }
// okcms gives the browser a 5-minute ticket (HS256 JWT signed with UPLOAD_SECRET); the browser
// POSTs the file here with it. This server never learns about okcms users.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { Readable } from "node:stream";

const SECRET = process.env.UPLOAD_SECRET ?? "";
const ORIGIN = process.env.ALLOW_ORIGIN ?? "http://localhost:4321";
const PORT = Number(process.env.PORT ?? 4400);
const PUBLIC_URL = process.env.PUBLIC_URL ?? `http://localhost:${PORT}`;
const DIR = join(import.meta.dirname, "files");
if (!SECRET) throw new Error("Set UPLOAD_SECRET (the same value okcms has)");
mkdirSync(DIR, { recursive: true });

/** Verified ticket claims, or null. */
function verify(auth: string | undefined) {
  const [h, p, s] = (auth ?? "").replace(/^Bearer /, "").split(".");
  if (!h || !p || !s) return null;
  const expected = createHmac("sha256", SECRET).update(`${h}.${p}`).digest();
  const given = Buffer.from(s, "base64url");
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
  if (JSON.parse(Buffer.from(h, "base64url").toString()).alg !== "HS256") return null;
  const claims = JSON.parse(Buffer.from(p, "base64url").toString());
  return claims.exp > Date.now() / 1000 ? claims : null;
}

createServer(async (req, res) => {
  res.setHeader("access-control-allow-origin", ORIGIN);
  res.setHeader("access-control-allow-headers", "authorization");
  if (req.method === "OPTIONS") return res.writeHead(204).end();
  const url = new URL(req.url ?? "/", PUBLIC_URL);
  const json = (status: number, body: unknown) => res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify(body));

  if (url.pathname === "/upload") {
    const claims = verify(req.headers.authorization);
    if (!claims) return json(401, { error: "Invalid or expired ticket" });
    if (req.method === "GET" && claims.action === "list") {
      const items = readdirSync(DIR).map((key) => ({ key, url: `${PUBLIC_URL}/files/${key}`, size: statSync(join(DIR, key)).size }));
      return json(200, { items });
    }
    if (req.method !== "POST" || claims.action !== "upload") return json(405, { error: "Not allowed" });
    // The file must be what okcms issued the ticket for: its size, under okcms's cleaned name.
    const form = await new Response(Readable.toWeb(req) as ReadableStream, { headers: { "content-type": req.headers["content-type"] ?? "" } }).formData();
    const file = form.get("file");
    if (!(file instanceof File) || file.size !== claims.size) return json(400, { error: "File does not match the ticket" });
    const key = `${randomBytes(4).toString("hex")}-${claims.name}`;
    writeFileSync(join(DIR, key), Buffer.from(await file.arrayBuffer()));
    return json(200, { key, url: `${PUBLIC_URL}/files/${key}` });
  }

  // Delete (sent by the okcms server, not the browser): the ticket names the exact key.
  const d = /^\/upload\/([a-z0-9][a-z0-9.-]*)$/.exec(url.pathname);
  if (req.method === "DELETE" && d) {
    const claims = verify(req.headers.authorization);
    if (!claims || claims.action !== "delete" || claims.key !== d[1]) return json(401, { error: "Invalid or expired ticket" });
    rmSync(join(DIR, d[1]!), { force: true });
    return res.writeHead(204).end();
  }

  const m = /^\/files\/([a-z0-9][a-z0-9.-]*)$/.exec(url.pathname);
  if (req.method === "GET" && m) {
    try {
      return res.writeHead(200, { "x-content-type-options": "nosniff" }).end(readFileSync(join(DIR, m[1]!)));
    } catch {}
  }
  json(404, { error: "Not found" });
}).listen(PORT, "127.0.0.1", () => console.log(`upload endpoint → ${PUBLIC_URL}/upload`));
