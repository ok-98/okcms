# @okcms/worker

okcms online: the admin plus accounts, on Cloudflare Workers + D1. Content is committed to GitHub through a GitHub App.

## Try it locally (no GitHub needed)

```sh
pnpm build                  # admin → public/
node dev/fake-github.ts     # fake GitHub with examples/blog, writes .dev.vars.fake
pnpm dev:fake               # http://localhost:8787 (in a second terminal)
```

Open http://localhost:8787, choose **Connect a GitHub repository**, then pick `acme/blog`. Sign-in links (invites) are printed in the `pnpm dev:fake` log instead of being emailed. Commits appear in the fake GitHub's log.

## Deploy

1. **Create a GitHub App** (GitHub → Settings → Developer settings → GitHub Apps → New):
   - Homepage URL: `https://<your okcms domain>`
   - Callback URL and Setup URL: `https://<your okcms domain>/github/setup`
   - Turn on **Request user authorization (OAuth) during installation** and **Redirect on update**
   - Webhook: off
   - Repository permissions: **Contents: Read and write** (Metadata: Read is added automatically)
   - Account permissions: **Email addresses: Read**
   - Generate a client secret and a private key.
2. **Secrets.** Put these in a file outside the repository (for example `~/okcms.secrets.env`, one `NAME=value` per line):
   `GITHUB_APP_ID`, `GITHUB_PRIVATE_KEY` (the .pem contents), `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`,
   `GITHUB_APP_SLUG` (the app's URL name) and `RESEND_API_KEY` (sign-in emails are sent with resend.com).
3. **Deploy** with your public URL:
   ```sh
   pnpm build
   OKCMS_PUBLIC_URL=https://cms.example.com OKCMS_MAIL_FROM="okcms <login@example.com>" npx cf deploy --secrets-file ~/okcms.secrets.env
   ```
   `OKCMS_MAIL_FROM` must use a domain verified in Resend. The first deploy creates the D1 database `okcms`.
4. **Create the tables:** `npx cf d1 list` shows the database ID, then `npx cf d1 migrations apply <ID>`.
5. Open your URL → **Connect a GitHub repository**. You become the site's admin; invite editors under **People**.
