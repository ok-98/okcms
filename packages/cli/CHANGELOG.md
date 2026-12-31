# okcms

## 0.5.0

### Minor Changes

- 28f58f6: Live preview: a **Preview** button shows the site's real page next to the form, and the page changes while you type, before saving. It works with static sites. Add `siteUrl` and each collection's `page` to the schema (or fill them in under **Content model**), load `preview.js` in the site's layout, and mark elements with `data-okcms`. `okcms dev --site-url http://localhost:3000` previews a local site.

## 0.4.0

### Minor Changes

- 65f7a2f: A pass over the whole editor:
  
  - Leaving a page with unsaved changes asks first, and there is a **Discard** button. Text typed while a save is running is kept.
  - Problems with a save are listed with links to the fields. Clearing an optional link no longer blocks saving, and a value that isn't one of a field's choices is shown instead of looking empty.
  - `reference` fields are picked from a list, and list items can be moved.
  - Text editor: buttons show the formatting at the cursor and switch it off again, links can be edited and removed, task lists can be ticked, and undo and redo have buttons. MDX with a syntax error opens as source instead of an empty editor.
  - Translations can be marked as up to date without editing them. The entry list shows which languages are missing.
  - Content model: renaming a field or collection can no longer overwrite another one.
  - Works on narrow screens and with the keyboard. Clearer loading, error and empty states.
  - Text fields are set in the reading font at reading size, number, date and choice fields are as wide as their values need, and spacing and alignment are the same on every screen.
  - Hosted: roles can be changed under **People**, reviewers get a read-only editor, and the last admin can't take a lower role.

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
