# okcms

A Git-based CMS: your content stays as Markdown, MDX and JSON files in your own repository, and its schema (`.okcms/schema.json`) can be edited in the UI.

```sh
npx okcms dev --root path/to/your/site
```

`okcms dev` opens the editor at http://localhost:4321 and writes straight to the files on disk; review with `git diff` and commit as usual. Needs Node 24 or newer.

Documentation: https://ok-98.github.io/okcms/
