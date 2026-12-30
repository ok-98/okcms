# @okcms/admin

React 19 SPA, built with Vite. It has no router or state library: hash routes live in `router.ts`, and data is loaded with `useEffect` through `api.ts`.

## Local vs hosted

`Root` (`Account.tsx`) calls `/api/me`:
- `"local"` means `okcms dev`: no login, everything allowed.
- `null` shows the sign-in page.
- Otherwise it is a hosted user. The chosen site is kept in `localStorage`, and `selectSite` points the API `BASE` at `/api/sites/<id>`.

Role checks in the UI (`hosted?.site.role`) only hide controls. The server enforces roles. Reviewers get `readOnly`, which every screen that edits something must respect.

A screen that can hold unsaved edits calls `useUnsavedGuard` (`router.ts`), so leaving it asks first.

## Rich text (`editor/`)

Milkdown with remark, the same parser as `@okcms/core`. Gotchas from the editor spike (`spikes/editor/README.md`) that the code relies on:
- Every MDX node is an atom that stores its mdast as JSON (`mdx.ts`).
  - Strip only `position` and `estree` from it; the rest of `data` is needed.
  - Milkdown's `remarkLineBreak` turns soft breaks inside stored subtrees into `break` nodes. `restoreJson` turns them back.
- Milkdown neither starts nor fails on MDX it can't parse. `RichText` parses first and falls back to a source textarea.
- Code blocks keep `meta` (`codeWithMeta`).
- Pasted HTML is untrusted:
  - MDX from paste is rebuilt from its source (`pastedAttrs`).
  - Links get a safe href only (`safeLinks`, `href.ts`).

Unedited content must come back byte-identical once it goes through the server's `mergeBody`. Check MDX and Markdown changes against the fixtures in `packages/core/test/fixtures`.

## Media

`Media.tsx` handles both the field input and the media page per library.
- git uploads from a field are staged in the browser and sent with the entry save (base64 `media` in the save body), so the file and the entry land in one commit.
- s3 uploads go `PUT` straight to the bucket.
- http uploads go `POST` with a ticket.

## Live preview

`Preview.tsx` shows the site's page in a sandboxed iframe. `public/preview.js` is the script sites load from okcms; it is plain JavaScript without a build step, and both `okcms dev` and the Worker serve it from the admin's `dist`. They talk through `postMessage`, and both sides check origin and source.

- `preview.ts` holds everything that runs without a DOM: which values changed, body → HTML, message checks.
- `bodyHtml` output goes into `innerHTML` on the site. Raw HTML and MDX code must stay out of it, and links and images keep safe addresses only.
- `preview.js` waits for `load` and re-applies its values with a `MutationObserver`: React undoes changes made before it has started.
- Sites load whatever version their okcms serves, so `preview.js` and the admin always match. Marks on sites (`data-okcms`) are public API.

## Design

The admin uses [null-kit](https://ok-98.github.io/null-kit/), the same as the docs: its `ash` theme, or `ash-dark` when the OS is in dark mode (`main.tsx` sets `data-theme` and follows changes). Primary (steel) is the highlight, the rule color draws borders and decoration, and status colors only mean translation or save state. Fonts are Space Grotesk and JetBrains Mono, self-hosted through fontsource.

- `style.css` imports `null-kit/css` and the two theme files at its top. `data-null-kit-square` on `<html>` keeps every corner square.
- `style.css` styles the app's own classes and plain elements (`button`, `input`, …) in null-kit's look. It uses only the variables at its top, which come from null-kit's semantic tokens (`--color-base-*`, `--color-primary`, …), so one set of rules serves both themes. Use only semantic tokens (`--color-primary`, `--color-base-*`, the status colors and their `-content`, `--rule-color`, `--shadow-slab*`), never raw ones like `--acid` or `--concrete-*`. `--color-secondary` is rust in ash, for destructive actions, so don't use it for muted text or decoration. Check new UI in light and dark.
- Font sizes come from the `--step-*` scale. Never set `font` or `font-size` on `:root`: it redefines `rem` and shrinks the whole scale.
- Inputs are mono, for values a machine reads (paths, keys, URLs, numbers). Inputs for text people write get `.input-text`.
- null-kit's component classes (`.btn`, `.badge`, `.alert`, …) are loaded too and can be used for new UI. Don't name your own classes after them: the admin's checkbox label class is `.checkline`, because null-kit's `.toggle` is a switch.
- The repo's `.mcp.json` adds the `null-kit` MCP server, which lists null-kit's components and tokens.

Tests (`test/`) run in Node without a DOM, so keep testable logic in modules that import cleanly there.
