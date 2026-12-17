# @okcms/core

Pure functions shared by the server, the admin and the Worker. No Node APIs, no `fetch`, no file system. Hashing uses WebCrypto.

## Main rule: a save without edits changes nothing on disk

Editors re-serialize everything in their own style. This package keeps diffs minimal:

- **`serializeFile` (`formats.ts`)**
  - JSON: if the data is deep-equal, the original source is returned. Otherwise it keeps key order (`mergeOrdered`), indentation and the final newline.
  - Frontmatter: patched at text level. Only the lines of changed top-level keys are rewritten (`serializeFrontmatter`, `patchNode`). Comments, quoting and order of everything else stay byte-identical.
  - CRLF files stay CRLF.
- **`mergeBody` (`body.ts`)**
  - Top-level Markdown/MDX blocks are matched by a structural fingerprint (an LCS over blocks). Unchanged blocks keep their original text.
  - The LCS table is capped (`MAX_TABLE`) for hostile input.

Any change here needs a no-op round trip test. `test/fixtures/*.md(x)` are real-world bodies; `spikes/editor/run.ts` checks them against the real editor.

## i18n (`i18n.ts`)

Each collection picks a layout with `i18n`:
- `folder`: `path/<locale>/<entry>.<ext>`
- `suffix`: `<entry>.<locale>.<ext>`, with no suffix for the default locale
- `inline`: one JSON file with `{ field: { en, de } }`; JSON only
- `none`

`entryPath` and `parseEntryPath` are the only places that build or parse these paths. Entry names must match `ENTRY_NAME`, and a bad name or locale throws `PathError`, which the server maps to a client error.

Translation status:
- Fields that aren't `localized` are copied from the source locale (`withSharedFields`).
- A translation stores hashes of the source fields it was translated from under `META_KEY` (`_okcms`).
- `translationStatus` compares those hashes with the current source.

## Schema (`schema.ts`)

The TypeScript types and the zod schema live side by side, so change both together. Cross-field checks are in the `superRefine`, for example that richtext `components` must exist in `schema.components` and that the `inline` layout needs JSON.

`mdxCode` (`body.ts`) lists the MDX nodes that run as JS at build time. The server uses it to stop editors from adding code.
