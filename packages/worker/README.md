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

## Media libraries

Declared in `.okcms/schema.json`; `image` and `file` fields pick one with `"library"`.

```json
"media": {
  "repo": { "adapter": "git", "dir": "public/uploads", "publicPath": "/uploads" },
  "cdn":  { "adapter": "s3", "endpoint": "https://<account>.r2.cloudflarestorage.com", "bucket": "assets",
            "publicUrl": "https://cdn.example.com", "accessKeyId": "<key id>", "secretAccessKey": "env:CDN_SECRET" },
  "own":  { "adapter": "http", "endpoint": "https://example.com/okcms-upload", "secret": "env:UPLOAD_SECRET" }
}
```

- **git**: uploads from a field are committed together with the entry they belong to; uploads on the library's media page are committed right away.
- **s3** (R2, S3, B2, MinIO…): the browser uploads straight to the bucket with a presigned URL. The bucket's CORS rules must allow `PUT` with `content-type` and `content-length` headers from your okcms origin.
- **http**: your own endpoint. See `examples/upload-endpoint/server.ts` for the ticket check and the response format. Listing (`GET`) and deleting (`DELETE <endpoint>/<key>`, sent by the okcms server with a ticket for that key) are optional.

Secrets are never written in the schema, only referenced as `env:NAME`. The s3 `accessKeyId` is not a secret (it is part of every upload URL) and is written as it is. `okcms dev` reads them from its environment. Online, each site has its own: `env:CDN_SECRET` in site `my-blog` reads the Worker secret `MEDIA_MY_BLOG__CDN_SECRET` (site id upper-cased, `-` → `_`, then two underscores). Secret names are `A-Z`, `0-9` and single underscores.

Each library has a page in the sidebar: browse, upload (drop files on it) and delete. Deleting does not check which entries still use a file.

Optional per library: `extensions` (allowed file types; svg and html are off by default) and `maxSize` in bytes (default 20 MB).
