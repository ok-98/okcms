import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

// public/ holds the admin build (see the build script); the plugin serves it as static assets.
export default defineConfig({ plugins: [cloudflare()], server: { port: 8787, strictPort: true } });
