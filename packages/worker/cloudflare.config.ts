import { bindings, defineConfig } from "cf/config";
import * as entrypoint from "./src/index.ts" with { type: "cf-worker" };

// Set OKCMS_PUBLIC_URL (e.g. https://cms.example.com) when building for deploy.
const publicUrl = process.env.OKCMS_PUBLIC_URL ?? "http://localhost:8787";
const { hostname } = new URL(publicUrl);

// Static files: ./public (the admin build, copied by `pnpm build`).
// `cf dev --mode fake` runs against dev/fake-github.ts instead of github.com.
export default defineConfig(({ mode }) => ({
  worker: {
    name: "okcms",
    entrypoint,
    compatibilityDate: "2026-12-10",
    // The public URL's host becomes a custom domain (its zone must be in the same account).
    // Without one the Worker is served on workers.dev.
    domains: hostname === "localhost" || hostname.endsWith(".workers.dev") ? [] : [hostname],
    assets: {
      notFoundHandling: "single-page-application",
      runWorkerFirst: ["/api/*", "/auth/*", "/github/*"],
    },
    env: {
      DB: bindings.d1({ name: "okcms" }),
      ASSETS: bindings.assets(),
      PUBLIC_URL: bindings.text(publicUrl),
      GITHUB_APP_ID: bindings.secret(),
      GITHUB_PRIVATE_KEY: bindings.secret(),
      GITHUB_CLIENT_ID: bindings.secret(),
      GITHUB_CLIENT_SECRET: bindings.secret(),
      GITHUB_APP_SLUG: bindings.secret(),
      RESEND_API_KEY: bindings.secret(),
      MAIL_FROM: bindings.text(process.env.OKCMS_MAIL_FROM ?? "okcms <login@localhost>"),
      GITHUB_API_URL: bindings.text(mode === "fake" ? "http://localhost:8790" : "https://api.github.com"),
      GITHUB_WEB_URL: bindings.text(mode === "fake" ? "http://localhost:8790" : "https://github.com"),
    },
  },
}));
