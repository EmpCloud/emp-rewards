import { defineConfig } from "@playwright/test";
import path from "node:path";

export default defineConfig({
  testDir: "./e2e",
  testMatch: "localization.spec.ts",
  fullyParallel: true,
  workers: 3,
  timeout: 25_000,
  retries: 0,
  reporter: "list",
  use: {
    baseURL: "http://127.0.0.1:5197",
    browserName: "chromium",
    channel: process.platform === "win32" ? "msedge" : undefined,
    viewport: { width: 1440, height: 1000 },
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
  },
  webServer: {
    command:
      "node node_modules/vite/bin/vite.js --host 127.0.0.1 --port 5197 --strictPort",
    cwd: path.resolve("packages/client"),
    url: "http://127.0.0.1:5197",
    env: { VITE_API_URL: "/api/v1" },
    reuseExistingServer: false,
  },
});
