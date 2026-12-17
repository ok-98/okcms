# @okcms/server

Runs on Node (`okcms dev`) and on Cloudflare Workers. Code outside `local.ts` must stay Worker-safe: `fetch`, WebCrypto, `atob`/`btoa` (see `toBase64` in `backend.ts`), and no `Buffer`, `fs` or `process`.

## Request flow

`createApp` (`app.ts`) builds the `/api/sites/:site` routes. For each request:
1. `site(id)` resolves a `Site`.
2. `can(role, action)` gates the request.
3. The request is handled by `ContentService` or `MediaService`, which is built per request from the schema.

Errors map to status codes in `app.onError`:
- `ValidationError` / `ZodError` → 422
- `ConflictError` → 409
- `PathError` / `MediaError` → 400
- `NotFoundError` → 404

When you add an error type, map it there too.

## Hosted mode (`hosted.ts`)

These are deliberate decisions, each with a reason in the code comments. Don't simplify them away:
- Magic-link tokens and session ids are stored hashed and compared in constant time.
- `GET /auth/callback` only shows a button, because mail scanners prefetch links. `POST` claims the token in one SQL statement.
- Login is invite-only, and the response doesn't reveal whether an address has an account.
- Invites are rate-limited per address and per inviter (`login_tokens.sent_by`).
- CSRF: requests that change state must have our own `Origin`.
- **Connecting a repo:**
  - Only GitHub repo admins can connect one, and they become okcms admin of it.
  - Sites are matched by GitHub `repo_id`, never by name, so renames and transfers keep the site.
- **Media secrets:** `env:NAME` in site `my-blog` reads `MEDIA_MY_BLOG__NAME`. The name regex has no `__` and no leading or trailing `_`, so one site can't name its way into another site's secrets.

## GitHubBackend (`github.ts`)

- Authenticates as the App: a JWT, then an installation token cached per isolate. Keys arrive as PKCS#1 and are wrapped to PKCS#8 for WebCrypto.
- One instance per request. The branch head is read once, so every read sees one snapshot.
- `commit` goes through the Git Data API:
  - blobs, then tree, then commit, then a fast-forward of the ref
  - binary data is uploaded as base64 blobs
  - when the ref moved, it retries, as long as none of the files the editor saw changed (`baseShas`)

## Media (`media.ts`)

- **git:** files are staged and committed with the entry save. The media page's upload commits right away.
- **s3:** SigV4 query presigning (`presign`), with path-style URLs.
- **http:** HS256 tickets valid for 5 minutes, with the actions upload, list and delete. `examples/upload-endpoint/server.ts` is the reference receiver.

## Tests

- `test/fake-github.ts` implements the GitHub endpoints used here, backed by in-memory git objects.
- `test/d1.ts` is D1 on `node:sqlite`.
- Stub outbound `fetch` with `vi.stubGlobal`. Requests to the GitHub API must still be forwarded to the fake (see `outbound` in `media.test.ts`).
