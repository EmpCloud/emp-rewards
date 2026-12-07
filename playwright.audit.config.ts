import { defineConfig } from "@playwright/test";
import path from "node:path";

export default defineConfig({
  testDir: "./e2e/audit",
  workers: 2,
  reporter: "list",
  outputDir: "./logs/audit-tests",
  use: {
    baseURL: "http://127.0.0.1:5192",
    browserName: "chromium",
    channel: process.platform === "win32" ? "msedge" : undefined,
    screenshot: "only-on-failure",
  },
  projects: [
    { name: "light", use: { colorScheme: "light" } },
    { name: "dark", use: { colorScheme: "dark" } },
  ],
  webServer: {
    command: "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5192 --strictPort",
    cwd: path.resolve(__dirname, "packages/client"),
    url: "http://127.0.0.1:5192",
    env: { VITE_API_URL: "/api/v1", NODE_ENV: "development" },
  },
});
