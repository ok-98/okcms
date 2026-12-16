import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// `pnpm dev` here + `okcms dev` on :4321 for the API.
export default defineConfig({
  plugins: [react()],
  server: { proxy: { "/api": { target: "http://localhost:4321", headers: { host: "localhost:4321", origin: "http://localhost:4321" } } } },
});
