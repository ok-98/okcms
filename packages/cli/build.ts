// Builds the published package: dist/cli.js (the CLI with @okcms/server, @okcms/core and
// every npm dependency bundled in, so Node never loads .ts from node_modules) and
// dist/admin (the built admin, served by `okcms dev`).
import { execFileSync } from "node:child_process";
import { cpSync, rmSync } from "node:fs";
import { build } from "esbuild";

rmSync("dist", { recursive: true, force: true });
execFileSync("pnpm", ["--filter", "@okcms/admin", "build"], { stdio: "inherit", shell: process.platform === "win32" });
await build({
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node24",
  // Some bundled CommonJS dependencies call require(); give the ESM bundle one.
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  logLevel: "info",
});
cpSync("../admin/dist", "dist/admin", { recursive: true });
