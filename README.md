# okcms

[![npm](https://img.shields.io/npm/v/okcms)](https://www.npmjs.com/package/okcms)

A Git-based CMS. Your content stays as Markdown, MDX and JSON files in your own GitHub repository. okcms gives you an editor on top of it:

- **Schema in the repo, editable in the UI.** Collections and fields live in `.okcms/schema.json`. You can change them in the schema builder or by hand.
- **Translations built in.** Fields are marked `localized`. Each collection picks its own file layout, and you translate side by side with the original.
- **Media wherever you want it.** Use several libraries per site: files committed to the repo, an S3-compatible bucket (R2, S3, B2, MinIO…), or your own upload endpoint.
- **Editors don't need GitHub.** They sign in with an email link. Roles are admin, editor and reviewer (read only).

Status: early development.

## Try it locally

Needs Node 24+. In your site's folder:

```sh
npx okcms dev           # opens the editor at http://localhost:4321
```

From a checkout of this repo (needs pnpm):

```sh
pnpm install
pnpm dev:example        # builds the admin, opens examples/blog at http://localhost:4321
```

To edit your own site with the checkout's code, run:

```sh
pnpm --filter @okcms/admin build
node packages/cli/src/cli.ts dev --root ../my-site
```

`okcms dev` writes files straight to disk. You commit them with git as usual.

## Online editing

The hosted server runs on Cloudflare Workers with D1. It commits through a GitHub App and sends login emails with Resend. See the [hosting guide](packages/docs/src/content/docs/guides/hosting.mdx).

## Documentation

Read the docs at **https://ok-98.github.io/okcms/**. The source is in `packages/docs` (Starlight); `pnpm docs:dev` runs it locally.

## Repository layout

| Path | What |
| --- | --- |
| `packages/core` | Schema types, validation, file formats, i18n |
| `packages/server` | API (Hono), local and GitHub backends, accounts, media adapters |
| `packages/admin` | Editor UI (React, Milkdown) |
| `packages/cli` | `okcms init`, `okcms dev`, `okcms types`, `okcms mcp` |
| `packages/worker` | Cloudflare Worker deployment |
| `packages/docs` | Documentation site (Starlight), itself editable with okcms |
| `examples/blog` | Example site |
| `examples/upload-endpoint` | Example custom media endpoint |
| `docs/design.md` | Design document |

## Development

```sh
pnpm test
pnpm typecheck
```

## License

[MIT](LICENSE)
