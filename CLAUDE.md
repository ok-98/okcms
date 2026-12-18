# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

okcms is a Git-based CMS. Content lives as Markdown/MDX/JSON files in the site's own GitHub repo, and the schema is `.okcms/schema.json`, which can be edited in the UI. The design doc is `docs/design.md`. The repo directory is named `freecms` for historical reasons; the product is okcms.

## Commands

pnpm monorepo. Node 24+ runs the `.ts` sources directly (there is no build step except for the admin).

```sh
pnpm test                                        # vitest, all packages
pnpm vitest run packages/server/test/media.test.ts   # one file
pnpm vitest run -t "editors cannot add"          # tests whose name matches
pnpm typecheck                                   # tsc per package (core, server, cli, admin)
pnpm dev:example                                 # build admin, then okcms dev on examples/blog at :4321
node packages/cli/src/cli.ts dev --root <site>   # okcms dev on any site folder
pnpm --filter @okcms/admin dev                   # Vite with HMR; proxies /api to okcms dev on :4321
pnpm --filter @okcms/worker dev:fake             # hosted Worker against a fake GitHub (worker/dev/fake-github.ts)
pnpm docs:dev                                    # docs site (Starlight) with live reload
pnpm docs:build                                  # build the docs; fails on broken pages
pnpm changeset                                   # describe a change that should ship (see Releases)
pnpm --filter okcms build                        # bundle the published package into packages/cli/dist
```

There is no linter. Before calling work done, run `pnpm test` and `pnpm typecheck`, and update the docs (see below). Also build the admin (`pnpm --filter @okcms/admin build`) when it changed.

## Architecture

- **`@okcms/core`** has no I/O, so it runs in the browser, Node and Workers:
  - schema types plus its zod validation (`schema.ts`)
  - file parsing and serialization that keeps formatting and frontmatter order (`formats.ts`)
  - i18n layouts and translation source hashes (`i18n.ts`)
  - `mergeBody` (`body.ts`): re-inserts editor output into the original Markdown block by block, so a save only changes the blocks that were edited
- **`@okcms/server`** is a Hono app. `createApp` (`app.ts`) serves `/api/sites/:site/...` and works through two interfaces:
  - `Backend` (`backend.ts`): `LocalBackend` is the filesystem, used by `okcms dev`; `GitHubBackend` is the GitHub App, used online. `commit` is atomic and takes `baseShas`, the version the editor saw (`null` = must not exist). A mismatch throws `ConflictError`, which maps to 409.
  - `Site`: `{ backend, content, role?, author?, secret? }`. `role` is undefined in local dev, which means every action is allowed. Online, `can(role, action)` gates each request: GET is `read`, `/schema` is `schema`, everything else is `write`. Roles are admin, editor and reviewer (read only).
- **`ContentService`** (`content.ts`) reads and saves entries across locales. `MediaService` (`media.ts`) handles the git, s3 and http adapters.
- **`hosted.ts`** (`createHostedApp`) wraps `createApp` for the Worker. It adds email magic-link login (Resend), sessions, site/member tables in D1, GitHub App install and repo matching, invites, and per-site media secrets.
- **`packages/worker`** is a Cloudflare Worker deployed with the `cf` CLI (`cloudflare.config.ts`, not Wrangler). It serves the built admin as static assets; `/api`, `/auth` and `/github` reach the Worker.
- **`packages/cli`** is `okcms dev`. It only accepts localhost Host/Origin, to block DNS rebinding and cross-site requests, and serves `packages/admin/dist`.
- **`packages/admin`** is a React 19 SPA with a hash router (`router.ts`). It talks only to `/api` and never knows which backend is active. The rich-text editor is Milkdown (`editor/`). `mdx.ts` keeps every MDX node as an atom holding its mdast, so MDX survives unchanged; `spikes/editor/README.md` lists the gotchas.

### Things that must stay in sync

- `SCHEMA_SQL` in `server/src/db.ts` and `worker/migrations/0001_init.sql`. A test enforces this. Nothing is released yet, so `0001` is edited in place.
- The server and the admin share types and validation only through `@okcms/core`.

### Security invariants (each has tests; keep them)

- **Media secrets** are written as `"env:NAME"`, never inline.
  - Locally they come from `process.env`.
  - Online they come from the per-site Worker secret `MEDIA_<SITE>__<NAME>`.
  - The s3 `accessKeyId` is written as-is, never resolved from env: it appears in every presigned URL.
- **Media reads** serve only paths the library lists; this blocks traversal, including encoded `..`.
- **Uploads:**
  - The default extension allowlist excludes svg and html.
  - Presigned PUTs sign `content-length`.
  - git uploads can't touch paths outside the library dir.
- **MDX code** (import/export, `{expressions}`, attribute expressions) runs at site build time.
  - Non-admins can't add new code. Code already in any locale of the entry stays allowed (`mdxCode` in core, checked in `ContentService.save`).
  - Pasted MDX is rebuilt from its source, and pasted code is refused (`pastedAttrs`).
- **Links** in the editor never get an unsafe href (`editor/href.ts`).

## Releases

Only `okcms` (`packages/cli`) is published to npm. `build.ts` bundles the CLI with `@okcms/server`, `@okcms/core` and every npm dependency into `dist/cli.js`, and copies the built admin to `dist/admin`. So the package has no runtime dependencies, and the other packages stay `private`. Anything the CLI needs at runtime must be importable by esbuild or copied in `build.ts`.

CI-driven via `.github/workflows/release.yml` (same flow as null-kit):

1. Every change that should ship gets a changeset: `pnpm changeset`. Commit it with the change.
2. Push to `main` → `check` job (typecheck, tests, package build) + `version` job, which opens/updates a **"Version Packages"** PR.
3. Merge that PR → `version` job runs `changeset git-tag` and pushes `okcms@x.y.z`.
4. Create a **GitHub release from that tag** → `publish` job checks the tag matches the package's `package.json`, builds it and runs `npm publish` via npm trusted publishing (OIDC, no token). Prereleases publish to the `next` dist-tag.

Don't publish locally unless CI publishing is broken.

## Docs: keep them current

User docs live in `packages/docs/src/content/docs` (Starlight). They describe only what is implemented; plans belong in `docs/design.md`.

- When a change alters user-facing behavior, update the matching docs page in the same commit. User-facing behavior means: schema keys, collection options or field types; `okcms dev` flags; roles; media adapters, their options or the upload-endpoint contract; hosting, deploy steps, env vars or secrets; editor features users need to know about.
- `packages/docs/CLAUDE.md` maps each page to its source files. Use it to find the page, and when adding a page, add it to that table.
- Pushing to `main` publishes the docs to GitHub Pages (`.github/workflows/docs.yml`).
- After docs changes, run `pnpm docs:build` and `pnpm vitest run packages/core/test/docs.test.ts`. The test keeps the docs a valid okcms site.

Each of `packages/core`, `packages/server`, `packages/admin` and `packages/docs` has its own CLAUDE.md with package-level details and test helpers.
