# Live Preview Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Editors see the site's real page next to the form, and it changes while they type, before saving.

**Architecture:** The admin shows the live page in a sandboxed iframe. A small script on the site, loaded only inside a frame, swaps the content of elements marked `data-okcms` when the admin sends new values through `postMessage`. Page addresses come from two new schema keys. The server only gains an optional `siteUrl` override for `okcms dev`.

**Tech Stack:** TypeScript, zod, React 19, unified/mdast, vitest. New admin dependencies: `mdast-util-to-hast` 13.2.2, `hast-util-to-html` 9.0.7.

**Spec:** `docs/design.md`, section 15

## Global Constraints

- Works on static sites; one script for any framework; a visitor's page load requests nothing from okcms.
- `preview.js` accepts messages only when `event.origin` is the address it was loaded from and `event.source` is the parent window.
- The admin accepts messages only from its own iframe and `siteUrl`'s origin, and sends to exactly that origin.
- `siteUrl` is `https:`, or `http:` on localhost, and never okcms's own address.
- MDX code is never run. Raw HTML in a body is left out. Links keep the editor's safe-href rule (`isSafeHref`).
- Only `string`, `text`, `image` and `richtext` values change in the page.
- `@okcms/core` has no I/O. Admin styles use null-kit's semantic tokens only and are checked in light and dark.
- Before each commit: `pnpm test` and `pnpm typecheck`.
- Work on branch `live-preview`. Commit there; do not push.

## Review Focus

1. A field typed back to its original text: the page must follow, not keep the last edit (Task 3).
2. Half-typed MDX such as `<Cal`: the page keeps the last good body (Task 3).
3. Slugs with `/`, `..`, `?`, `#` or accents: the address stays on the site and points at the right page (Task 2).
4. Values that are not text (`title: 2024`, cleared fields): shown as text or empty, never "undefined" (Task 3).
5. Renaming a field or removing a language that `page` uses: the content model must still save (Task 6).

## Files

| File | Responsibility |
|---|---|
| `packages/core/src/schema.ts` | `siteUrl` and `page`: types and validation |
| `packages/core/src/preview.ts` (new) | `pageUrl`: address of an entry's page |
| `packages/core/src/body.ts` | export `parseBody` |
| `packages/admin/src/preview.ts` (new) | pure logic: body HTML, changed values, message checks, `page` edits |
| `packages/admin/public/preview.js` (new) | the script that runs in the site's page |
| `packages/admin/src/Preview.tsx` (new) | the preview pane |
| `packages/admin/src/EntryEditor.tsx`, `App.tsx`, `Media.tsx`, `style.css` | wiring and layout |
| `packages/admin/src/SchemaBuilder.tsx` | inputs for the two keys |
| `packages/server/src/app.ts`, `packages/cli/src/cli.ts` | `--site-url` |

---

### Task 1: Risk check (throwaway)

**Files:** a scratch folder outside the repo. Modify only `docs/design.md`, section 15, with the result.

- [ ] **Step 1: Build two small sites.** Astro 7.5.5 static with one page, and Next 16.5.3 (production build) with: text in a server component, text in a client component, and a client component that re-renders every second and prints its own prop.
- [ ] **Step 2: Swap marked text and `innerHTML` in each**, once before and once after hydration, from a parent page on another port.
- [ ] **Step 3: Record what survives.** For each Next case note: kept, overwritten, or error in the console. Then try re-applying through a `MutationObserver`, disconnected while it writes.
- [ ] **Step 4: Decide.**
  - Text in server components and static client text survives: go on.
  - It survives only with the observer: go on, and the observer becomes part of Task 4.
  - It is still lost or React throws: stop and take the finding back to the user.
- [ ] **Step 5: Write two or three lines with the result under "Order of work" in the spec and commit.**

### Task 2: Schema keys and page addresses

**Files:**
- Modify: `packages/core/src/schema.ts`, `packages/core/src/index.ts`
- Create: `packages/core/src/preview.ts`
- Test: `packages/core/test/preview.test.ts`

**Interfaces:**
- Produces: `Schema.siteUrl?: string`, `Collection.page?: string | Record<string, string>`
- Produces: `pageUrl(schema: Schema, collection: string, entry: string, locale: string, data: EntryData): { url: string } | { missing: string } | undefined`. `undefined`: no preview configured here. `missing`: the placeholder without a usable value.

- [ ] **Step 1: Write failing tests** on a schema with `siteUrl: "https://example.com"`, languages `en` and `de`, and `posts` with `page: { en: "/blog/{entry}/", de: "/de/blog/{slug}/" }`:

```ts
const url = (locale: string, data = {}) => pageUrl(schema, "posts", "hello", locale, data);

test("page addresses per language", () => {
  expect(url("en")).toEqual({ url: "https://example.com/blog/hello/" });
  expect(url("de", { slug: "hallo" })).toEqual({ url: "https://example.com/de/blog/hallo/" });
  expect(url("de")).toEqual({ missing: "slug" });
});

test("values cannot leave the site", () => {
  expect(url("de", { slug: "a/b" })).toEqual({ url: "https://example.com/de/blog/a/b/" });
  expect(url("de", { slug: "/a/" })).toEqual({ url: "https://example.com/de/blog/a/" });
  expect(url("de", { slug: "ä?x#y" })).toEqual({ url: "https://example.com/de/blog/%C3%A4%3Fx%23y/" });
  for (const slug of ["..", "a/../b", ".", "", ["x"]]) expect(url("de", { slug })).toEqual({ missing: "slug" });
});
```

  Also cover: `siteUrl` with a base path (`https://x.io/okcms/` + `/a/` → `https://x.io/okcms/a/`); one string for all languages with `{locale}`; `undefined` without `siteUrl`, without `page`, and for a language missing from the map.

- [ ] **Step 2: Write failing validation tests.** `parseSchema` rejects, with the issue on the given path:
  - at `siteUrl`: `http://example.com`, `javascript:alert(1)`, `https://user:pw@example.com`, `https://example.com/?a=1`. It accepts `http://localhost:3000`.
  - at `collections.posts.page`: a path without a leading `/`; an unknown `{author_name}`; a language not in `available`; `{entry}` in a singleton.
- [ ] **Step 3: Run** `pnpm vitest run packages/core/test/preview.test.ts`. Expected: FAIL, `pageUrl` is not exported.
- [ ] **Step 4: Implement.** Placeholders are `/\{([^{}]+)\}/g`; allowed names are `entry`, `locale` and the collection's top-level fields. Encode values per `/` segment. Append the path to `siteUrl` as text; do not use `new URL(path, base)`, which drops a base path.
- [ ] **Step 5: Run the test file, `pnpm test` and `pnpm typecheck`.** Expected: PASS.
- [ ] **Step 6: Commit** `Add site address and page paths to the schema`.

### Task 3: What the page should show

**Files:**
- Create: `packages/admin/src/preview.ts`
- Modify: `packages/core/src/body.ts` (export `parseBody(text: string, mdx: boolean): Root` from the existing parsers), `packages/admin/package.json`
- Test: `packages/admin/test/preview.test.ts`

**Interfaces:**
- Produces: `bodyHtml(text: string, mdx: boolean): string`; throws on a syntax error.
- Produces: `type PreviewValue = { text: string } | { html: string } | { image: string; library: string }`
- Produces: `previewChanges(fields: Record<string, Field>, mdx: boolean, baseline: EntryData, current: EntryData, sent: Set<string>): [path: string, value: PreviewValue][]`. Returns values that differ from `baseline` or whose path is in `sent`. It does not change `sent`.

- [ ] **Step 1: Write failing tests for `bodyHtml`:**

```ts
test("Markdown becomes HTML, code never does", () => {
  expect(bodyHtml("# Hi *you*", true)).toBe("<h1>Hi <em>you</em></h1>");
  expect(bodyHtml("| a |\n|---|\n| b |", false)).toContain("<td>b</td>");
  expect(bodyHtml("import X from './x'\n\n{process.env.SECRET}", true)).not.toMatch(/import|SECRET/);
  expect(bodyHtml("<img src=x onerror=alert(1)>\n\ntext", false)).toBe("<p>text</p>");
  expect(bodyHtml("[x](javascript:alert(1))", false)).not.toContain("javascript:");
  expect(() => bodyHtml("<Cal", true)).toThrow();
});

test("components are labeled boxes with their text", () => {
  const html = bodyHtml('<Callout type="info">\n\nMind the **gap**\n\n</Callout>', true);
  expect(html).toContain("data-okcms-component=\"Callout\"");
  expect(html).toContain("<strong>gap</strong>");
});
```

- [ ] **Step 2: Write failing tests for `previewChanges`** with fields `title` (string), `date` (date), `cover` (image, library `repo`), `links` (list of objects with a string `label`) and `body` (richtext). Assert:
  - equal data gives `[]`; a changed `date` gives `[]`.
  - a changed title gives `[["title", { text: "New" }]]`; `2024` gives `{ text: "2024" }`; a cleared title gives `{ text: "" }`.
  - title equal to the baseline with `sent = new Set(["title"])` is still returned.
  - a changed label in the second item gives the path `links.1.label`; a list whose length differs from the baseline gives nothing.
  - body `<Cal` with `mdx: true` gives no entry for `body`, and other changes are still returned.
- [ ] **Step 3: Run** `pnpm vitest run packages/admin/test/preview.test.ts`. Expected: FAIL.
- [ ] **Step 4: Install the two dependencies at the exact versions above and implement.** `toHast` with custom handlers for the MDX nodes, then `toHtml`. Capitalized or dotted element names become boxes (`span` inline, `div` as a block) with the name as label. Lowercase ones keep only their children. Imports and exports disappear, and `{expressions}` show as `{…}`. Images with a relative path show their alt text, because the site's build resolves those.
- [ ] **Step 5: Run the test file, `pnpm test` and `pnpm typecheck`.** Expected: PASS.
- [ ] **Step 6: Commit** `Render preview values for an entry`.

### Task 4: The script in the site's page

**Files:**
- Create: `packages/admin/public/preview.js` (plain JavaScript, no imports; Vite copies it to `dist/preview.js`)
- Test: `packages/admin/test/preview-script.test.ts`, which runs the file with `node:vm` against small fake `window` and `document` objects

**Interfaces:**
- Page → admin: `{ okcms: "ready", marks: string[] }`, `{ okcms: "focus", mark: string }`
- Admin → page: `{ okcms: "update", collection: string, values: [path: string, value][] }`, where value is `{ text: string }`, `{ html: string }` or `{ image: string | Blob }`
- A mark is `path` or `collection:path`. A plain mark matches every collection.

- [ ] **Step 1: Write failing tests:**
  - outside a frame (`parent === window`) nothing is posted and no listener is added.
  - `ready` is posted to the script's own origin, never `"*"`, with the marks on the page.
  - an `update` from another origin, or from a source other than `parent`, changes nothing.
  - `{ text }` sets `textContent`, so `<b>` stays text. `{ html }` sets `innerHTML`.
  - `settings:title` ignores an update for `posts`; plain `title` takes it.
- [ ] **Step 2: Run** `pnpm vitest run packages/admin/test/preview-script.test.ts`. Expected: FAIL, file not found.
- [ ] **Step 3: Implement.**
  - Origin: `new URL(document.currentScript.src).origin`.
  - Post `ready` once the page has loaded.
  - Images: use the marked `<img>` or the first one inside the mark. Set `src`, remove `srcset` and `sizes`, and remove `<source>` siblings in a `<picture>`. A `Blob` becomes an object URL, and the previous one is revoked. An empty string hides the image.
  - Clicks, in the capture phase: a click inside a mark posts `focus`. Every link click is prevented and stopped.
  - Add the observer if Task 1 asked for it.
- [ ] **Step 4: Run the test file, then `pnpm --filter @okcms/admin build`.** Expected: PASS, and `packages/admin/dist/preview.js` exists.
- [ ] **Step 5: Commit** `Add the live preview script for sites`.

### Task 5: The preview pane

**Files:**
- Create: `packages/admin/src/Preview.tsx`
- Modify: `packages/admin/src/preview.ts`, `EntryEditor.tsx`, `App.tsx`, `Media.tsx` (export `previewUrl`), `style.css`
- Test: `packages/admin/test/preview.test.ts`

**Interfaces:**
- Consumes: `pageUrl` (Task 2), `previewChanges` (Task 3), the messages of Task 4.
- Produces: `readMessage(e: { origin: string; source: unknown; data: unknown }, frame: unknown, siteOrigin: string): { ready: string[] } | { focus: string } | { wrongOrigin: string } | undefined`
- Produces: `<Preview url collection fields mdx baseline current onFocus />`
- `EntryEditor` gains the prop `hosted: boolean`, passed down from `App`.

- [ ] **Step 1: Write failing tests for `readMessage`:** a valid `ready` and `focus`; another `source` gives `undefined`; the right frame with another origin gives `{ wrongOrigin }`; junk data (`null`, a string, `marks: [1]`) gives `undefined`.
- [ ] **Step 2: Run the test file (FAIL), implement `readMessage`, run again (PASS).**
- [ ] **Step 3: Build `Preview`.**
  - `<iframe key={url} sandbox="allow-scripts allow-same-origin allow-forms" title="Preview">`.
  - On `ready`: empty `sent`, then send all changes. Afterwards send on each change, at most every 100 ms, and add the sent paths to `sent`.
  - Images that are not absolute URLs: fetch `previewUrl(library, url)` and send the `Blob`.
  - Notices, each with **Reload** and an **Open page** link:

  | When | Text |
  |---|---|
  | `ready` without marks | This page has no editable parts. If the entry is new, the site may still be building. |
  | no `ready` after 10 seconds | The page did not answer. It may not allow being shown here, or the okcms snippet is missing. |
  | `wrongOrigin` | The page opened at {origin}, but the site address in the content model is {siteUrl}. |
  | the page is on okcms's own origin | The site address must not be the address of okcms. No iframe is created. |

- [ ] **Step 4: Wire it into `EntryEditor`.**
  - A **Preview** toggle in the header, shown only when `pageUrl` is not `undefined`, remembered in `localStorage` under `okcms.preview`.
  - `{ missing }` shows "The page address needs a value for {label}." An entry or translation that was never saved shows "This page exists once the entry is saved and the site is rebuilt."
  - `pageUrl` gets the saved values. `current` is the draft, with `withSharedFields` applied for translations.
  - `baseline` is the first loaded version per language. Online it stays after a save; in `okcms dev` it becomes the saved version.
  - **Discard** remounts the iframe. `onFocus` calls `focusField` with the first path segment.
  - Turning the preview on switches `compare` off; the checkbox can switch it back.
- [ ] **Step 5: Layout.** From 1100px the form and a sticky iframe share the width. Below that, a two-button switch shows one of them and hides the other with CSS, so the iframe stays loaded.
- [ ] **Step 6: Check in the browser** with `okcms dev` and the Astro site from Task 1: typing in title and body, a new image, language switch, discard, reviewer mode, each notice, light and dark, 400px wide.
- [ ] **Step 7: Run `pnpm test`, `pnpm typecheck` and the admin build. Commit** `Show the site's page next to the entry form`.

### Task 6: Content model inputs

**Files:**
- Modify: `packages/admin/src/SchemaBuilder.tsx`, `packages/admin/src/preview.ts`
- Test: `packages/admin/test/preview.test.ts`

**Interfaces:**
- Produces: `type Page = string | Record<string, string>`, `renameInPage(page: Page | undefined, from: string, to: string): Page | undefined`, `dropLocale(page: Page | undefined, locale: string): Page | undefined`

- [ ] **Step 1: Write failing tests:** renaming `slug` to `path` changes `{slug}` in a string and in every language of a map, and leaves `{slug_old}` alone. Dropping `de` removes its key; dropping the last key gives `undefined`; a string stays as it is.
- [ ] **Step 2: Run (FAIL), implement, run (PASS).**
- [ ] **Step 3: Add the inputs.**
  - A "Live preview" section with **Site address** (`siteUrl`), removed from the file when empty.
  - Per collection **Page address**, with the help text "For example /blog/{entry}/. {entry} is the file name, {locale} the language, and any field key works too." With several languages, a **Different per language** checkbox turns it into one input per language.
  - Problems from the server show under each input through `issuesAt`; site-level ones need `issuesAt("siteUrl")`.
  - Call `renameInPage` when a field is renamed, and `dropLocale` on every collection when a language is removed.
- [ ] **Step 4: Check in the browser:** rename a field used in `page`, remove a language used in it, and save both times without an error.
- [ ] **Step 5: Run `pnpm test` and `pnpm typecheck`. Commit** `Edit the site and page addresses in the content model`.

### Task 7: `okcms dev --site-url`

**Files:**
- Modify: `packages/server/src/app.ts` (`Site.siteUrl?: string`; `GET /schema` answers with it in place of the schema's own), `packages/cli/src/cli.ts`
- Test: `packages/server/test/api.test.ts`

- [ ] **Step 1: Write a failing test:** an app whose site has `siteUrl: "http://localhost:3000"` returns it from `GET /schema`. `GET /schema/raw` does not contain it, and the file on disk is unchanged.
- [ ] **Step 2: Run (FAIL), implement, run (PASS).** The CLI parses `--site-url`, checks it with the rule from Task 2 (export `isSiteUrl(value: string): boolean` from core) and exits with 1 and a message when it is not valid. Add it to `USAGE`.
- [ ] **Step 3: Run `pnpm test` and `pnpm typecheck`. Commit** `Add --site-url to okcms dev`.

### Task 8: Docs and the full check

**Files:**
- Create: `packages/docs/src/content/docs/guides/live-preview.mdx`, `.changeset/live-preview.md` (minor)
- Modify: `reference/schema.mdx`, `reference/cli.mdx`, `packages/docs/CLAUDE.md` (page table), `packages/admin/CLAUDE.md`, `docs/design.md` (section 15 title and the "After MVP" lines)

- [ ] **Step 1: Write the guide:** what editors see; site and page addresses; the snippet for Astro (`<script is:inline>`) and Next; marks, with nested paths and `collection:path`; which field types change; the headers `frame-ancestors`, `X-Frame-Options` and `script-src`; local use with `--site-url` and an env variable for the script address; what the preview cannot show.
- [ ] **Step 2: Run** `pnpm docs:build` and `pnpm vitest run packages/core/test/docs.test.ts`. Expected: PASS.
- [ ] **Step 3: Check the spec's "Done when"** with the hosted Worker (`pnpm --filter @okcms/worker dev:fake`) signed in as an editor, once with the static Astro site and once with the Next site: title and body change in the page before saving, stay after saving, and opening the site without a frame requests nothing from okcms.
- [ ] **Step 4: Run** `pnpm test`, `pnpm typecheck`, `pnpm --filter @okcms/admin build` and `pnpm --filter okcms build`. Expected: PASS, and `packages/cli/dist/admin/preview.js` exists.
- [ ] **Step 5: Commit** `Document live preview`.
