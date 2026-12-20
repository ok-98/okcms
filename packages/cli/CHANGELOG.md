# okcms

## 0.3.0

### Minor Changes

- d5eac32: New commands: `okcms types` writes TypeScript types for your collections from the schema, and `okcms mcp` is an MCP server that lets AI agents read and edit content with the same validation as the editor.
- 2fb2c9f: New `okcms init`: writes `.okcms/schema.json` for a site that already has content, guessing collections, locales, i18n layouts and field types from the existing Markdown, MDX and JSON files.

## 0.2.2

### Patch Changes

- b0bfbf1: Editing a list in frontmatter no longer reformats it: `{ … }` items, quotes, comments and indentation are kept.

## 0.2.1

### Patch Changes

- 6b32a7a: Use null-kit's calmer ash theme: charcoal instead of black, with gray borders and small pale shadows. It still follows your system's light or dark mode.

## 0.2.0

### Minor Changes

- 0ea25a7: Entries and single translations can be deleted in the editor. Deleting an entry removes all its translations in one commit, and is refused if a file changed since you opened it.

## 0.1.1

### Patch Changes

- 9812cc7: Published from GitHub Actions with npm provenance, so npm shows which commit and workflow built the package.

## 0.1.0

### Minor Changes

- First release: `npx okcms dev --root <site>` opens the editor for a site folder, with the admin built in.
