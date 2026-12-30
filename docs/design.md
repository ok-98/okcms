# okcms — Design Document

Status: draft · 2026-12-16

## 1. What we are building

okcms is an open-source, Git-based CMS. Content lives as Markdown, MDX and JSON files in the
site's own GitHub repository; the CMS is an editing layer on top of it.

It combines:

- **GitCMS's ease of use** — schema configured in the UI, clean editor, non-technical editors log in with email.
- **TinaCMS's extensibility** — custom field widgets, custom media storage (e.g. your own upload script, files not in Git).
- **First-class multi-language support**, which neither does well today.

Business model: open core. The CMS (admin + server) is MIT and fully self-hostable. A paid hosted
cloud can come later and runs the same code.

### Goals

1. Developers edit locally (`npx okcms dev`); clients edit online — same UI, same schema.
2. Schema is a JSON file in the repo, editable in the UI, extendable with code plugins.
3. Translations are a core concept: per-field localization, layout choice per collection, outdated-translation tracking.
4. Multiple media libraries per site: Git, S3-compatible, or a custom HTTP endpoint.
5. Editors do not need GitHub accounts.

### Non-goals (for now)

- Git hosts other than GitHub.
- Live visual / click-to-edit preview (planned after MVP).
- Draft branches / PR review workflow (MVP commits directly to `main`).
- Fine-grained permissions (per collection / per locale).
- Hosted cloud billing.

### Target sites

Astro and Next.js first. The core only reads and writes files at paths defined by the schema, so any
static site generator that reads Markdown/JSON works; framework helpers (type generation, preview)
are optional add-ons.

## 2. Architecture

```
┌──────────────────────────┐        ┌───────────────────────────────────────────┐
│  Admin SPA (React)       │  /api  │  okcms server (Hono)                       │
│  schema editor           ├───────►│  auth: magic link, sessions, roles         │
│  entry editor (MD/MDX)   │        │  content service: parse, validate, i18n    │
│  i18n matrix             │        │  media service: adapters, upload tickets   │
│  media browser           │        │  Backend interface                          │
│  plugins (ESM, runtime)  │        │    ├─ LocalBackend  (fs, Node, dev only)   │
└──────────────────────────┘        │    └─ GitHubBackend (GitHub App)           │
                                    └──────────────┬───────────────┬────────────┘
                                                   │               │
                                         D1 (users, sessions,   GitHub repo
                                         sites, index cache)    (content, schema, git media)
```

The SPA only talks to `/api` and never knows which backend is active. The same server code runs in
two modes:

| Mode | Command / deploy | Runtime | Backend | Auth | Storage of users |
|---|---|---|---|---|---|
| Local | `npx okcms dev` | Node | `LocalBackend` (files on disk) | none, binds 127.0.0.1, everyone is admin | — |
| Online | Cloudflare Worker | Workers | `GitHubBackend` (GitHub App) | email magic link | D1 |

The SPA is served from the same origin as the API (Workers static assets), so sessions are plain
first-party cookies.

### Packages (monorepo, pnpm workspaces)

| Package | Contents |
|---|---|
| `@okcms/core` | Schema types + validation, file formats (md/mdx/json), i18n layouts, path resolution. Runtime-agnostic, no Node APIs. |
| `@okcms/server` | Hono app, `Backend` interface + implementations, auth, media adapters, D1 access. |
| `@okcms/admin` | React SPA. |
| `okcms` (CLI) | `okcms dev`, `okcms init` (infers `.okcms/schema.json` from existing content), `okcms types`, `okcms mcp`. A GitHub App manifest flow for self-hosters could join `init` later. |

## 3. Schema

Stored at `.okcms/schema.json` in the site repo. Editing the schema in the UI produces a commit
(online) or a file write (local), exactly like content. Only admins may change it.

```json
{
  "$schema": "https://okcms.dev/schema/v1.json",
  "version": 1,
  "locales": { "default": "en", "available": ["en", "de", "pl"] },
  "media": {
    "repo": { "adapter": "git", "dir": "public/uploads", "publicPath": "/uploads" },
    "cdn":  { "adapter": "s3", "bucket": "site-assets", "region": "auto",
              "endpoint": "https://<account>.r2.cloudflarestorage.com",
              "publicUrl": "https://cdn.example.com" },
    "own":  { "adapter": "http", "endpoint": "https://example.com/api/cms-upload" }
  },
  "plugins": ["https://example.com/okcms-plugins.js"],
  "collections": {
    "posts": {
      "label": "Blog posts",
      "kind": "folder",
      "path": "src/content/posts",
      "format": "mdx",
      "i18n": "folder",
      "fields": {
        "title":  { "type": "string", "localized": true, "required": true },
        "slug":   { "type": "slug", "from": "title", "localized": true },
        "date":   { "type": "date", "required": true },
        "tags":   { "type": "multiselect", "options": ["news", "guide", "release"] },
        "cover":  { "type": "image", "library": "cdn" },
        "author": { "type": "reference", "collection": "authors" },
        "rating": { "type": "custom", "widget": "star-rating" },
        "body":   { "type": "richtext", "localized": true, "components": ["Callout", "YouTube"] }
      }
    },
    "settings": {
      "label": "Site settings",
      "kind": "singleton",
      "path": "src/data/settings.json",
      "format": "json",
      "i18n": "inline",
      "fields": {
        "siteName": { "type": "string", "localized": true },
        "social": { "type": "list", "of": {
          "type": "object", "fields": {
            "label": { "type": "string" },
            "url":   { "type": "url" }
          }
        }}
      }
    }
  },
  "components": {
    "Callout": { "props": { "type": { "type": "select", "options": ["info", "warn"] } }, "children": true },
    "YouTube": { "props": { "id": { "type": "string", "required": true } } }
  }
}
```

### Collections

- `kind: "folder"` — many entries, one file per entry (per locale).
- `kind: "singleton"` — exactly one file (settings, navigation, homepage data).
- `format`: `md`, `mdx` or `json`.
  - `md` / `mdx`: non-body fields are YAML frontmatter; the single `richtext` field is the body.
  - `json`: all fields are JSON keys; `richtext` fields are stored as Markdown strings.

### Field types (v1)

`string`, `text` (multi-line), `number`, `boolean`, `date`, `datetime`, `url`, `slug`, `select`,
`multiselect`, `image`, `file`, `reference`, `object`, `list`, `richtext`, `custom`.

Common options: `label`, `required`, `default`, `hidden`, `help`, `localized`.

`@okcms/core` turns field definitions into Zod schemas; the same validation runs in the SPA (inline
errors) and on the server (authoritative, before every write).

### Schema editing in the UI

Form-based builder: add/reorder/rename fields, pick types, set options. Renaming or deleting a field
does not rewrite content automatically; the UI warns and offers a one-shot migration (rename key in
all entries of that collection, in one commit).

### Code extension: plugins

Plugins are ES modules loaded at runtime by the admin from URLs in `schema.plugins` (typically a
file deployed with the site, built by `okcms build-plugins`, or the Vite dev server in local mode).

```ts
// okcms.plugins.tsx
import { definePlugin } from "@okcms/admin/plugin";

export default definePlugin({
  widgets: {
    "star-rating": ({ value, onChange }) => <Stars value={value ?? 0} onChange={onChange} />,
  },
  components: {
    // optional custom editor UI for MDX components declared in schema.components
    YouTube: ({ props }) => <img src={`https://img.youtube.com/vi/${props.id}/0.jpg`} />,
  },
  hooks: {
    beforeSave: (entry) => entry, // e.g. normalise data, compute fields
  },
});
```

React is provided by the host via an import map, so plugins do not bundle their own copy. Plugins run
with the editor's session — see Security.

## 4. Content storage

### Formatting preservation

Edits must produce minimal diffs, because humans also edit these files in their IDE.

- YAML frontmatter is edited through the `yaml` library's Document API (keeps key order, comments, quoting).
- JSON keeps the original key order and indentation (detected per file) and trailing newline.
- Markdown/MDX bodies: parsed with unified/remark (+ `remark-mdx`, `remark-frontmatter`). Anything the
  editor does not understand (MDX expressions, imports, unknown JSX, HTML) is kept as a raw,
  non-editable block and written back byte-for-byte. **Lossless round-trip is a hard requirement.**

### Entry identity

The file name (without locale suffix / folder) is the entry's identity and translation key, e.g.
`hello-world`. A localized URL slug, if wanted, is a separate `slug` field — the file name stays the
same across locales so translations stay linked without an extra ID.

## 5. Internationalization

### Layouts (chosen per collection)

| Layout | Default locale | Other locales | Works with |
|---|---|---|---|
| `folder` | `posts/en/hello.mdx` | `posts/de/hello.mdx` | md, mdx, json |
| `suffix` | `posts/hello.mdx` | `posts/hello.de.mdx` | md, mdx, json |
| `inline` | one file, localized fields stored as `{ "en": "…", "de": "…" }` | same file | json only |
| `none` | collection is not translated | — | all |

`folder` is the default for new collections (best fit for Astro/Next i18n routing).

### Localized vs shared fields

- Fields with `localized: true` are edited per locale.
- Shared fields (no flag) belong to the default locale. In `folder`/`suffix` layouts they are still
  written into every locale file, so the site generator needs no CMS logic; saving the default locale
  updates all locale files in the **same commit**.

### Outdated translations

When a translation is saved, the CMS records, per localized field, a short hash of the default-locale
value it was translated from:

```yaml
---
title: Hallo Welt
_okcms:
  from: { title: 3f9a1c2e, body: 91be07d4 }
---
```

(JSON files use a `"_okcms"` key; `inline` layout stores the hashes in the same structure next to the values.)

A field is **outdated** when the current hash of the source value differs from the stored one. The
UI shows per-field badges and lets the translator see the source diff since the last translation.

### UI

- **Translation matrix** per collection: rows = entries, columns = locales, cells = missing / outdated / up to date.
- **Side-by-side editor**: source locale read-only on the left, target on the right, shared fields hidden on the target side.
- "Create translation" pre-fills localized fields from the source (or empty, configurable).
- Machine translation (DeepL / LLM) is a plugin hook (`translate(fields, from, to)`), not part of core.

## 6. Media

### Adapter interface

```ts
interface MediaAdapter {
  list(prefix: string, cursor?: string): Promise<{ items: MediaItem[]; cursor?: string }>;
  createUpload(file: { name: string; type: string; size: number }): Promise<UploadTicket>;
  delete(key: string): Promise<void>;
  publicUrl(key: string): string;
}

type UploadTicket =
  | { kind: "direct"; method: "PUT" | "POST"; url: string; headers?: Record<string, string>; fields?: Record<string, string>; publicUrl: string }
  | { kind: "staged" };   // git adapter: bytes go into the next content commit
```

Uploads go **directly from the browser** to the storage where possible, so file bytes do not pass
through the Worker.

### Built-in adapters

| Adapter | Upload path | Stored in content as |
|---|---|---|
| `git` | Staged in the browser, committed together with the entry save (one commit, one deploy, no orphan files). Local mode writes to disk. | public path, e.g. `/uploads/cat.jpg` |
| `s3` | Presigned PUT URL signed by the server (credentials are server secrets). Covers S3, R2, B2, DO Spaces, MinIO. | full public URL |
| `http` | Custom endpoint — "bring your own upload script". | URL returned by the endpoint |

Several libraries can be active at once; each `image`/`file` field picks one with `library`.

### `http` adapter contract

The server issues a short-lived **upload ticket** (HS256 JWT, signed with a secret shared with the
endpoint, 5 min expiry, contains site, user, library, file name/type/size). The browser sends:

```
POST {endpoint}            Authorization: Bearer <ticket>    multipart/form-data: file
→ 200 { "url": "https://…", "key": "…" }

GET  {endpoint}?prefix=&cursor=    → { items: [{ key, url, size, type, modified }], cursor? }   (optional)
DELETE {endpoint}/{key}            → 204                                                         (optional)
```

The endpoint verifies the ticket; it never needs to know about okcms users.

## 7. Backends

```ts
interface Backend {
  head(): Promise<string>;                                   // current commit / "local"
  readFile(path: string): Promise<{ content: Uint8Array; sha: string } | null>;
  readDir(path: string): Promise<{ path: string; sha: string; content?: string }[]>;
  commit(input: {
    changes: { path: string; content: Uint8Array | null }[]; // null = delete
    message: string;
    author: { name: string; email: string };
    baseShas: Record<string, string | null>;                 // what the editor saw
  }): Promise<{ head: string }>;
}
```

### LocalBackend (dev)

- Reads/writes the working tree; no commits (developer commits with normal Git).
- `fs.watch` on content paths pushes change events to the SPA via SSE, so edits in the IDE show up in the admin.
- Only listens on `127.0.0.1`; no auth.

### GitHubBackend (online)

- Authenticates as a **GitHub App installation** (installation token minted on the server, cached until expiry).
- **Atomic multi-file commits** via the Git Data API: create blobs → tree on top of `main`'s tree →
  commit → update `refs/heads/main` without force.
- Commits are authored by the app bot with a `Co-authored-by: Name <email>` trailer for the editor,
  so Git history is the audit log.
- **Conflicts**: if the ref update fails because `main` moved, the server checks whether any touched
  file's blob SHA differs from `baseShas`.
  - No overlap → rebuild the tree on the new head and retry (automatic).
  - Overlap → `409` with the remote version; the UI shows a field-level comparison and lets the editor choose.
- **Reading many files**: listing a collection uses one GraphQL query per directory
  (`object(expression: "main:<path>") { ... on Tree { entries { name oid object { ... on Blob { text } } } } }`).
  Parsed entries are cached in D1 keyed by blob SHA, so unchanged files are never re-parsed.

## 8. Auth, users, roles

- **Login**: email magic link. Token = 32 random bytes, stored hashed, single use, 15 min expiry.
  Email is sent through an adapter (Cloudflare Email Sending or Resend).
- **GitHub login**: for people who already have an account, matched by their verified primary GitHub email.
  It creates no account and grants no role. Uses the GitHub App's OAuth client and its setup callback URL.
- **Sessions**: random ID in an `HttpOnly; Secure; SameSite=Lax` cookie, stored hashed in D1, 30-day sliding expiry.
- **Invite-only**: no public sign-up. Admins invite by email; invite = membership row + magic link.
- **First admin / site setup**: the person installing the GitHub App authorizes with GitHub during
  installation (GitHub App "request user authorization during installation"); their verified email
  becomes the site's first admin. After that, nobody needs GitHub.
- **Self-hosting**: `okcms init` creates a private GitHub App via the manifest flow and writes its
  credentials to `.dev.vars` / Worker secrets.

### Roles (per site)

| Role | Content | Media | Schema & settings | Members |
|---|---|---|---|---|
| admin | ✓ | ✓ | ✓ | ✓ |
| editor | ✓ | ✓ | — | — |
| reviewer | read | read | — | — |

`reviewer` is read-only until a draft/review workflow exists. Permissions are stored as a role name
now; the check function takes `(user, action, resource)` so collection/locale rules can be added later
without touching call sites.

## 9. Data model (D1)

```sql
users        (id TEXT PK, email TEXT UNIQUE, name TEXT, created_at INT)
login_tokens (token_hash TEXT PK, email TEXT, expires_at INT, used_at INT)
sessions     (id_hash TEXT PK, user_id TEXT, expires_at INT)
sites        (id TEXT PK, name TEXT, owner TEXT, repo TEXT, branch TEXT, installation_id INT, created_at INT)
memberships  (site_id TEXT, user_id TEXT, role TEXT, PRIMARY KEY (site_id, user_id))
entry_cache  (site_id TEXT, path TEXT, blob_sha TEXT, data TEXT, PRIMARY KEY (site_id, path))
```

Media adapter secrets (S3 keys, HTTP ticket secret) are Worker secrets / env vars referenced by
name from the schema (`"secretKey": "env:CDN_SECRET"`), never stored in the repo.

## 10. HTTP API (sketch)

```
POST   /auth/login                     { email }               → sends link
GET    /auth/callback?token=…                                  → sets cookie, redirects
POST   /auth/logout

GET    /api/sites
GET    /api/sites/:site/schema
PUT    /api/sites/:site/schema                                  (admin)

GET    /api/sites/:site/c/:collection?locale=en                → entry list (from cache)
GET    /api/sites/:site/c/:collection/:entry                   → all locales + shas
PUT    /api/sites/:site/c/:collection/:entry   { locales: { en: {…}, de: {…} }, baseShas, staged media }
DELETE /api/sites/:site/c/:collection/:entry?locale=…
GET    /api/sites/:site/i18n/:collection                       → translation matrix

GET    /api/sites/:site/media/:library?prefix=&cursor=
POST   /api/sites/:site/media/:library/uploads  { name, type, size } → UploadTicket
DELETE /api/sites/:site/media/:library/:key

GET    /api/sites/:site/members                                 (admin)
POST   /api/sites/:site/members   { email, role }               (admin)
DELETE /api/sites/:site/members/:user                           (admin)

GET    /api/events                                              (local mode: SSE file changes)
```

## 11. Admin UI

- **Sidebar**: collections, singletons, media libraries, settings.
- **Entry list**: table with title, date, locale status chips; search/filter client-side over the cached index.
- **Entry editor**: form for fields + rich-text editor for the body. Components from `schema.components`
  appear in a `/` slash menu and render as cards with prop forms (or the plugin's custom view).
  Locale switcher in the header; side-by-side mode for translating.
- **Schema builder**: collections and fields, drag to reorder, type picker, preview of the generated form.
- **Media browser**: per library, grid view, upload by drag & drop, pick into fields.

Editor: **Milkdown** (decided in the M1 spike, see `spikes/editor/README.md`). It is built on remark
like `@okcms/core`. MDX nodes are atom nodes that keep their mdast unchanged. With `mergeBody`, the
Astro and Next fixtures round-trip with zero changed lines. Tiptap's `marked`-based Markdown has no MDX
support, and it lost tables and HTML in the same test.

## 12. Security

- All writes validated server-side against the schema; paths are resolved from the schema only
  (no client-supplied paths → no path traversal outside collection directories).
- Installation tokens and adapter secrets never reach the browser.
- Plugins execute arbitrary JS in the admin origin with the user's session. Only admins can add
  plugin URLs; the UI shows them clearly; CSP restricts script sources to self + configured plugin origins.
- Magic-link endpoint is rate-limited per email and per IP; responses do not reveal whether an email exists.
- Rendering MDX/HTML in the editor never executes it (no `eval`, previews are static).
- CSRF: `SameSite=Lax` cookie + `Origin` check on all non-GET requests.

## 13. Milestones

| # | Scope | Done when |
|---|---|---|
| M1 | `core`: schema types/validation, md/mdx/json read+write with formatting preservation, i18n layouts; editor spike | Round-trip tests pass on sample Astro + Next repos; editor chosen |
| M2 | `server` + CLI with `LocalBackend`; `okcms dev` serving admin skeleton | Edit an entry in the browser, file changes on disk with minimal diff |
| M3 | Admin: collection list, entry editor, schema builder, locale switcher | Build a blog schema in the UI and write posts in 2 languages locally |
| M4 | `GitHubBackend`, GitHub App setup, magic-link auth, D1, roles, Worker deploy | Client without GitHub account edits a site; commit appears on `main` |
| M5 | Media: `git` (staged), `s3` (presigned), `http` (tickets) | Upload to R2 and to a custom endpoint from the same site |
| M6 | i18n polish: outdated tracking, translation matrix, side-by-side editor | Changing an English title flags the German translation as outdated |

After MVP: draft branches/PRs, granular permissions, GitLab,
hosted cloud, MCP over HTTP for hosted sites (`mcpHandler` is transport-agnostic; needs OAuth).

Done after MVP: live preview (section 15), `okcms mcp` (stdio, local files), `okcms types` (plain TS interfaces, no runtime deps) and `okcms init` (schema inferred from content; never guesses select/media/reference, shares a field across locales only with proof).

## 14. Open questions

1. `_okcms` translation metadata in frontmatter vs. a sidecar file — frontmatter travels with the
   file but adds a key the site has to ignore (Astro's default Zod objects strip unknown keys; strict schemas would not).
2. JSON content: data files only, or also allow rich text stored as structured JSON blocks?
3. "Any static site" support: do we commit to Hugo/Jekyll/11ty file conventions or leave it to the schema paths?
4. Should git-adapter media also be allowed to commit immediately (useful for media-only sessions)?
5. Cloud tenancy: one shared GitHub App for the hosted cloud vs. per-customer apps.
6. ~~`okcms types`: plain TS or also Zod config?~~ Plain TS interfaces. Astro/Zod config can come later if users ask.

## 15. Live preview

### Why

Clients who edit online fill in a form and cannot picture the result; today they see it only after a
save has gone live. Live preview shows the site's real page next to the form and changes it while they
type, before anything is saved.

- **Goals:** works on static sites; one small script for any framework; visitors are never affected.
- **Non-goals:** an exact render of MDX components, previewing entries that have no page yet, drafts.
- **Failure would be:** a preview that shows wrong content without saying so, or a way for anyone but
  the site's own okcms to change its pages.

### Approaches considered

| Approach | Trade-off |
|---|---|
| **Swap marked text inside the live page (chosen)** | Works on static sites, online and locally. Approximate: only marked parts change, components are placeholders. |
| Re-render on the site's server for each edit | Exact, but every site needs a server and per-framework code, and MDX cannot be evaluated on Workers. |
| Autosave to disk and let the site's dev server refresh | Exact and needs no site changes, but only works in `okcms dev`, so it does nothing for clients online. |

Chosen on 2026-12-30, because the first users are clients online.

### What the developer sets up

1. The site's address and each collection's page path, in the schema or under **Content model**:

   ```json
   {
     "siteUrl": "https://example.com",
     "collections": {
       "posts": { "page": { "en": "/blog/{entry}/", "de": "/de/blog/{slug}/" } },
       "settings": { "page": "/" }
     }
   }
   ```

   `page` is one path for all languages or one per language. It may contain `{entry}`, `{locale}` and
   `{<field>}` (the saved value of a top-level field in that language). Both keys are optional; a
   collection or language without a path has no Preview button. A placeholder that names no field is a
   schema error, renaming a field in the content model renames it in `page` too, and an entry whose
   field is empty says which value its address is missing.

2. A snippet in the site's layout. Visitors never download the script, because it is only loaded inside a frame:

   ```html
   <script>
     if (window.parent !== window) {
       const s = document.createElement("script");
       s.src = "https://cms.example.com/preview.js";
       document.head.append(s);
     }
   </script>
   ```

3. Marks where fields appear: `data-okcms="title"`, `data-okcms="social.0.label"` for nested values, and
   `data-okcms="settings:siteName"` to name the collection when two of them share a field name on one page.

4. If the site sends `frame-ancestors`, `X-Frame-Options` or `script-src` headers, they must allow the okcms address.

### What the editor sees

```
┌ Hello world              [Preview] [Save] ┐
│ Title [Hello wor|]  │  example.com/blog/… │
│ Body  [..........]  │  Hello wor          │
└─────────────────────┴─────────────────────┘
```

- **Preview** opens the page beside the form. The choice is remembered. On narrow screens it switches
  between form and page. Opening it hides the source-language column, which can be switched back on.
- What changes while typing:

  | Field | In the page |
  |---|---|
  | `string`, `text` | text replaced |
  | `image` | image replaced, also when the file is not saved yet |
  | `richtext` | content replaced with rendered Markdown |
  | everything else (dates, numbers, choices, links, …) | unchanged: the site formats these its own way |

- A field is only replaced once it differs from what was loaded when the entry was opened. So real
  components stay on the page until the body is edited. After that they are labeled boxes, with their
  text content inside, until the site is rebuilt and the entry is opened again.
- After a save the edits stay visible, because the site has not been rebuilt yet. When `okcms dev` shows
  a local dev server, the site's own refresh takes over.
- Clicking a marked part focuses its field. Other links in the page do nothing, so the preview cannot
  wander to a page the edits do not belong to.
- Switching language loads that language's page. **Discard** reloads the page.
- A body with a syntax error keeps the last good version on the page.
- Reviewers can open the preview; it shows the page as it is.
- Instead of a silently wrong preview:
  - entry or translation never saved: "This page exists once the entry is saved and the site is rebuilt."
  - page loads without marks for this entry (often a 404 while the site builds): says so, with **Reload**.
  - page does not answer within 10 seconds: names the likely causes (framing blocked, snippet missing)
    and links to the page.
  - page redirects to another address (`www.`): names both addresses.

### How it works

- `preview.js` is one hand-written file in `packages/admin/public`, so the Worker and `okcms dev` both
  serve it and it always matches the admin's version.
- The page and the admin talk through `postMessage`:
  - page → admin: `ready` with the marks it found, and `focus` with a field path
  - admin → page: `update` with, per field, plain text, HTML, or an image as a URL or a `Blob`
- Images from git libraries are sent as a `Blob` read through okcms, because the site does not have the file yet.
- `core`: the two schema keys with validation, and a function that builds the page URL.
- `admin`: a Markdown/MDX → HTML renderer (`mdast-util-to-hast` and `hast-util-to-html`, same family as
  remark), the preview pane, and the inputs in the content model.
- `okcms dev --site-url http://localhost:3000` replaces `siteUrl` for that run without writing it to the
  schema. The site's snippet then has to load `preview.js` from okcms dev, for example through an env variable.
- The server gets no new endpoint, no table and no GitHub permission.

### Security rules (each gets a test where it can run without a browser)

- `preview.js` accepts messages only when `event.origin` is the address it was loaded from and
  `event.source` is the parent window. It does nothing outside a frame, and leaves the page alone until
  okcms has answered, so sites embedded elsewhere keep working.
- The admin accepts messages only from its own iframe and `siteUrl`'s origin, and sends to exactly that origin.
- `siteUrl` must be `https:`, or `http:` on localhost, and never okcms's own address. Values put into
  `page` are URL-encoded and cannot change the origin.
- The iframe is sandboxed: scripts and its own origin are allowed; submitting forms and navigating the okcms tab are not.
- MDX code is never run. Raw HTML in a body is left out, and links keep the editor's safe-href rule.
- Only admins can change `siteUrl` and `page`, like the rest of the schema.

### Order of work

1. **Risk check first:** a throwaway Next and Astro page. React may overwrite replaced text in parts it
   controls in the browser. If re-applying the edit does not fix that, stop and revisit this design.
   Checked 2026-12-30 with Next 16.5.3 and Astro 7.5.5 production builds: replaced text and HTML stay, also
   in client components that re-render, when the page has loaded first. Replaced before React starts, they
   are lost (React error 418) unless re-applied. So `preview.js` waits for the page to load and re-applies
   its values with a `MutationObserver`.
2. Schema keys and page URLs in `core`.
3. Renderer, `preview.js` and the preview pane.
4. Content model inputs and `--site-url`.
5. A "Live preview" guide, updates to the schema and CLI reference, and a changeset.

Done when an editor signed in online types a title and a body on a static Astro site and on a Next site,
sees both change in the page before saving, and a visitor's page load requests nothing from okcms.

### Not in the first version

Adding, removing or reordering list items in the page; layout that depends on a value; previews of
unpublished entries (these come with draft branches); components rendered by plugins.
