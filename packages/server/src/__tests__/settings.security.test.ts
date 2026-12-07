import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import express from "express";
import jwt from "jsonwebtoken";
import type { Server } from "node:http";

vi.mock("../config", () => ({ config: { jwt: { secret: "settings-test-secret" } } }));
vi.mock("../services/settings/settings.service", () => ({ getSettings: vi.fn(async () => ({
  id: "settings-1", organization_id: 1, points_per_kudos: 10,
  slack_webhook_url: "https://hooks.example.test/private-token", teams_webhook_url: "https://teams.example.test/private-token",
  future_secret_column: "must-stay-private",
})) }));
import { settingsRoutes } from "../api/routes/settings.routes";

let server: Server;
let base: string;
beforeAll(async () => {
  const app = express(); app.use("/settings", settingsRoutes);
  await new Promise<void>((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const address = server.address() as { port: number };
  base = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

describe("settings secrets", () => {
  it.each(["employee", "hr_manager"])("does not expose integration secrets to %s", async (role) => {
    const token = jwt.sign({ empcloudUserId: 7, empcloudOrgId: 1, role }, "settings-test-secret");
    const response = await fetch(`${base}/settings`, { headers: { Authorization: `Bearer ${token}` } });
    expect(response.status).toBe(200);
    const result = await response.json();
    expect(result.data.points_per_kudos).toBe(10);
    expect(result.data).not.toHaveProperty("slack_webhook_url");
    expect(result.data).not.toHaveProperty("teams_webhook_url");
    expect(result.data).not.toHaveProperty("future_secret_column");
  });
});
