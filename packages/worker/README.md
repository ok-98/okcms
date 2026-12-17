# @okcms/worker

okcms online: the admin plus accounts, on Cloudflare Workers + D1. Content is committed to GitHub through a GitHub App.

- Try it locally and deploy: [Hosting](../docs/src/content/docs/guides/hosting.mdx)
- Media libraries and secrets: [Media](../docs/src/content/docs/guides/media.mdx)

```sh
pnpm build      # admin → public/
pnpm dev:fake   # against dev/fake-github.ts (start `node dev/fake-github.ts` first)
pnpm deploy     # see the hosting guide for secrets and env vars
```
