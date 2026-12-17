# @okcms/admin

React 19 SPA, built with Vite. It has no router or state library: hash routes live in `router.ts`, and data is loaded with `useEffect` through `api.ts`.

## Local vs hosted

`Root` (`Account.tsx`) calls `/api/me`:
- `"local"` means `okcms dev`: no login, everything allowed.
- `null` shows the sign-in page.
- Otherwise it is a hosted user. The chosen site is kept in `localStorage`, and `selectSite` points the API `BASE` at `/api/sites/<id>`.

Role checks in the UI (`hosted?.site.role`) only hide controls. The server enforces roles.

## Rich text (`editor/`)

Milkdown with remark, the same parser as `@okcms/core`. Gotchas from the editor spike (`spikes/editor/README.md`) that the code relies on:
- Every MDX node is an atom that stores its mdast as JSON (`mdx.ts`).
  - Strip only `position` and `estree` from it; the rest of `data` is needed.
  - Milkdown's `remarkLineBreak` turns soft breaks inside stored subtrees into `break` nodes. `restoreJson` turns them back.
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

## Design

The look is calm and editorial: Newsreader (serif) and Instrument Sans, defined with plain CSS in `style.css`. Keep new UI consistent with it rather than adding a component library.

Tests (`test/`) run in Node without a DOM, so keep testable logic in modules that import cleanly there.
