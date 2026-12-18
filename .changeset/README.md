# Changesets

This directory manages versioning and changelogs for okcms. Only the `okcms` package (`packages/cli`) is published; every other package is private and bundled into it.

## Workflow

```bash
# After making a change that should ship, add a changeset:
pnpm changeset
```

CI does the rest: see "Releases" in the root `CLAUDE.md`.

See [changesets docs](https://github.com/changesets/changesets) for more.
