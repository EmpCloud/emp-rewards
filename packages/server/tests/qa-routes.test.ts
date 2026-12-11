import express from "express";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import type { Server } from "node:http";
const services = vi.hoisted(() => ({ listRewards: vi.fn(), listChallenges: vi.fn(), rejectRedemption: vi.fn() }));
vi.mock("../src/api/middleware/auth.middleware", () => ({
  authenticate: (req: any, _res: any, next: any) => { req.user = { empcloudOrgId: 7, empcloudUserId: 10 }; next(); },
  authorize: () => (_req: any, _res: any, next: any) => next(),
}));
vi.mock("../src/services/reward/reward.service", () => services);
vi.mock("../src/services/challenge/challenge.service", () => services);
vi.mock("../src/services/redemption/redemption.service", () => services);
import { rewardRoutes } from "../src/api/routes/reward.routes";
import { challengeRoutes } from "../src/api/routes/challenge.routes";
import { redemptionRoutes } from "../src/api/routes/redemption.routes";
import { errorHandler } from "../src/api/middleware/error.middleware";
let server: Server;
let base: string;
beforeAll(async () => {
  const app = express();
  app.use(express.json());
  app.use("/rewards", rewardRoutes);
  app.use("/challenges", challengeRoutes);
  app.use("/redemptions", redemptionRoutes);
  app.use(errorHandler);
  server = await new Promise<Server>((resolve) => { const instance = app.listen(0, "127.0.0.1", () => resolve(instance)); });
  base = `http://127.0.0.1:${(server.address() as any).port}`;
});
afterAll(() => new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

it.each(["page=-1", "perPage=-1", "page=0", "perPage=101", "page=1.5"])("rejects invalid challenge pagination %s", async (query) => {
  const res = await fetch(`${base}/challenges?${query}`);
  expect(res.status).toBe(400);
  expect((await res.json()).error.code).toBe("VALIDATION_ERROR");
  expect(services.listChallenges).not.toHaveBeenCalled();
});
it("rejects unsupported catalog sort fields", async () => {
  const res = await fetch(`${base}/rewards?sort=nonexistent_field`);
  expect(res.status).toBe(400);
  expect(services.listRewards).not.toHaveBeenCalled();
});
it("passes catalog search and pagination to the service before selecting a page", async () => {
  services.listRewards.mockResolvedValue({ data: [], total: 0, totalPages: 0 });
  const res = await fetch(`${base}/rewards?q=Thirteenth%20reward&page=1&perPage=12&sort=name`);
  expect(res.status).toBe(200);
  expect(services.listRewards).toHaveBeenCalledWith(7, expect.objectContaining({ search: "Thirteenth reward", page: 1, perPage: 12, sort: "name" }));
});
it("allows list-view rejection without a JSON body", async () => {
  services.rejectRedemption.mockResolvedValue({ status: "rejected" });
  const res = await fetch(`${base}/redemptions/11111111-1111-4111-8111-111111111111/reject`, { method: "PUT" });
  expect(res.status).toBe(200);
  expect(services.rejectRedemption).toHaveBeenCalledWith(7, "11111111-1111-4111-8111-111111111111", 10, undefined);
});
