import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    host: "0.0.0.0",
    proxy: { "/ws": { target: process.env.PVP_PROXY_TARGET ?? "ws://127.0.0.1:8787", ws: true }, "/health": { target: process.env.PVP_PROXY_TARGET?.replace(/^ws/, "http") ?? "http://127.0.0.1:8787" } }
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./src/test/setup.ts"]
  }
});
