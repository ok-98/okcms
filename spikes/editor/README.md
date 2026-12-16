# Editor spike: Milkdown vs Tiptap (M1)

Run: `node run.ts` (headless, jsdom). Each fixture body from `packages/core/test/fixtures` is loaded
into the editor and read back as Markdown **without edits**, then merged with `mergeBody`.

- **lost words**: words of the original missing from the editor output (content loss).
- **lines changed after merge**: what a save without edits would change on disk. Must be 0.

| Editor | astro-post.mdx | next-docs.mdx | plain.md |
|---|---|---|---|
| Milkdown (commonmark + gfm) | 1 lost (code meta `title`), 1 line | invalid MDX output | 0 / 0 |
| **Milkdown + MDX nodes** | **0 / 0** | **0 / 0** | **0 / 0** |
| Tiptap (starter-kit + @tiptap/markdown) | 2 lost (table), 16 lines | invalid MDX output | 9 lost (HTML), 5 lines |

Versions: @milkdown/kit 7.25, @tiptap/* 3.35, 2026-12-16.

## Decision: Milkdown

- Milkdown's pipeline is remark, the same as `@okcms/core`, so `remark-mdx` plugs straight in (`$remark`).
- MDX nodes (`mdxJsxFlowElement`, `mdxjsEsm`, `mdxFlowExpression`, `mdxJsxTextElement`,
  `mdxTextExpression`) become atom nodes that store the mdast node and return it unchanged on save.
  Combined with `mergeBody`, unedited content stays byte-identical.
- Tiptap's Markdown support is built on `marked`, which has no MDX. Supporting MDX would mean writing
  our own mdast ↔ ProseMirror bridge, which is what Milkdown already is.

## Gotchas found (carry into the admin implementation)

1. Code blocks must keep `meta` (`` ```ts title="x.ts" ``), which the commonmark preset drops:
   extend `codeBlockSchema` with a `meta` attr.
2. Milkdown's `remarkLineBreak` turns soft line breaks into `break` nodes with `data.isInline`, also
   inside raw MDX subtrees. When restoring a stored subtree, convert those back to `"\n"` text.
3. When storing mdast, drop only `position` and `estree`. Other `data` is needed.
4. `<https://…>` autolinks are invalid in MDX (an MDX rule, not an editor problem).

## Next (M3)

The MDX atoms are opaque in this spike. In the admin they become component cards: props form
from `schema.components`, and nested Markdown children edited in a nested Milkdown instance.
