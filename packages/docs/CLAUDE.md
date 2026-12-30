# @okcms/docs

User documentation, built with Astro and Starlight. Pages are in `src/content/docs`; `/guides` and `/reference` fill their sidebar groups automatically, in `sidebar.order` order. Start pages are listed in `astro.config.mjs`.

## Page ↔ source of truth

When the code on the right changes in a way users notice, update the page on the left in the same commit. Check every fact against the code, never against `docs/design.md`.

| Page | Source files |
| --- | --- |
| `index.mdx` | `README.md` |
| `getting-started.mdx` | `packages/cli/src/cli.ts`, `examples/blog`, root `package.json` scripts |
| `guides/translations.mdx` | `packages/core/src/i18n.ts`, locale status labels in `packages/admin/src/EntryEditor.tsx` |
| `guides/media.mdx` | `packages/server/src/media.ts` (options, defaults, `TYPES`, `MAX_SIZE`), secret naming in `packages/server/src/hosted.ts`, `packages/admin/src/Media.tsx` |
| `guides/hosting.mdx` | `packages/worker/cloudflare.config.ts`, `packages/worker/dev/`, `packages/server/src/hosted.ts` |
| `guides/mdx-components.mdx` | `components` in `packages/core/src/schema.ts`, `mdxCode` in `packages/core/src/body.ts`, `ContentService.save`, `packages/admin/src/editor/` |
| `guides/live-preview.mdx` | `pageUrl` and `isSiteUrl` in `packages/core/src/preview.ts`, `packages/admin/public/preview.js`, `packages/admin/src/preview.ts` and `Preview.tsx` |
| `reference/schema.mdx` | `SchemaDef`, `CollectionDef` and `parseSchema` in `packages/core/src/schema.ts`, `ENTRY_NAME` in `i18n.ts` |
| `reference/fields.mdx` | the `Field` union and `fieldValidator` in `packages/core/src/schema.ts`, `packages/admin/src/FieldInput.tsx` |
| `reference/roles.mdx` | `can` in `packages/server/src/app.ts`, members routes in `hosted.ts` |
| `reference/cli.mdx` | `packages/cli/src/cli.ts` |
| `reference/upload-endpoint.mdx` | `ticket`, `createUpload`, `list` and `delete` in `packages/server/src/media.ts`, `examples/upload-endpoint/server.ts` |

Features that are accepted but not built yet (`plugins`, `custom` widgets, `default`, `slug.from`) are labeled as such. Change that wording when they ship.

## Writing pages

- Use `.mdx` with frontmatter `title`, `description` and, in guides and reference, `sidebar.order`.
- Use Starlight components (`Aside`, `Steps`, `Tabs`/`TabItem`, `Card`/`CardGrid`) through `import { … } from '@astrojs/starlight/components';`. Don't use `:::note` directives: okcms's editor doesn't understand them.
- The docs are an okcms site (`.okcms/schema.json`, edited with `okcms dev --root packages/docs`). A new folder of pages needs a matching collection there, and a new component needs an entry in `components`. `packages/core/test/docs.test.ts` fails if a page doesn't belong to exactly one collection, doesn't save unchanged, or breaks the schema.
- Link between pages with relative paths and a trailing slash, for example `../media/#secrets` from a guide or `../../guides/media/` from a reference page. The site is served under `/okcms/` (the `base` in `astro.config.mjs`), and absolute links like `/guides/media/` would miss it. This includes hero `link`s in frontmatter.

Check with `pnpm docs:build` from the repo root.

## Styling

The site uses [null-kit](https://ok-98.github.io/null-kit/)'s `ash` theme in light mode and `ash-dark` in dark mode.

- The real theme files are loaded through `customCss`. A small Vite plugin in `astro.config.mjs` re-keys them from `data-theme="ash"`/`"ash-dark"` to the `"light"`/`"dark"` that Starlight writes on `<html>`.
- `src/styles/null-kit.css` maps the theme's tokens onto Starlight's `--sl-*` variables and adds square corners and heavy rules. One mapping serves both themes.
- **Use only semantic tokens**: `--color-primary`, `--color-base-*`, `--color-info`/`success`/`warning`/`error` and their `-content`, `--rule-color` and `--shadow-slab*`. Never raw tokens such as `--acid` or `--concrete-*`, which belong to null-kit's default theme. `--color-secondary` is rust in ash, for destructive actions, so don't use it for decoration.
- Only the tokens and themes are loaded, not null-kit's full stylesheet, whose reset would fight Starlight's layout. Check both light and dark.

The repo's `.mcp.json` adds the `null-kit` MCP server (`null-kit-mcp`), which lists null-kit's components, utilities and tokens. Use it to look up token names and values.

## Deployment

`.github/workflows/docs.yml` builds and publishes to GitHub Pages (https://ok-98.github.io/okcms/) on every push to `main` that touches `packages/docs`. There's nothing to deploy by hand.
