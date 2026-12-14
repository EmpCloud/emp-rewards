import { beforeEach, expect, it, vi } from "vitest";
const db = vi.hoisted(() => ({ raw: vi.fn(), transaction: vi.fn() }));
vi.mock("../../db/adapters", () => ({ getDB: () => db }));
import { approveRedemption, cancelRedemption, rejectRedemption } from "./redemption.service";

let redemption: any;
beforeEach(() => {
  vi.resetAllMocks();
  redemption = { id: "r1", user_id: 10, reward_id: "gift", points_spent: 50, status: "pending" };
  db.transaction.mockImplementation((fn) => fn({ raw: db.raw }));
  db.raw.mockImplementation(async (sql: string, params: any[]) => {
    if (sql.startsWith("SELECT * FROM reward_redemptions")) return [[{ ...redemption }]];
    if (sql.startsWith("SELECT * FROM reward_catalog")) return [[{ quantity_available: 0 }]];
    if (sql.startsWith("SELECT * FROM point_balances")) return [[{ id: "b1", current_balance: "20" }]];
    if (sql.startsWith("UPDATE reward_redemptions")) redemption.status = params[0];
    return [[], []];
  });
});

it("refunds exactly once after locking the pending redemption, stock, and balance", async () => {
  expect((await cancelRedemption(1, "r1", 10)).status).toBe("cancelled");
  expect(db.raw.mock.calls.slice(0, 3).every(([sql]) => sql.includes("FOR UPDATE"))).toBe(true);
  expect(db.raw).toHaveBeenCalledWith(expect.stringContaining("current_balance = current_balance + ?"), [50, 50, "b1", 1]);
  const ledger = db.raw.mock.calls.find(([sql]) => sql.startsWith("INSERT INTO point_transactions"))!;
  expect(ledger[1].slice(1, 6)).toEqual([1, 10, 50, 70, "r1"]);
  await expect(cancelRedemption(1, "r1", 10)).rejects.toThrow("cancelled");
  expect(db.raw.mock.calls.filter(([sql]) => sql.startsWith("INSERT INTO point_transactions"))).toHaveLength(1);
});

it("rejects cancellation by a different employee before refunding", async () => {
  await expect(cancelRedemption(1, "r1", 11)).rejects.toThrow("own redemptions");
  expect(db.raw).toHaveBeenCalledTimes(1);
});

it("serializes approval so a later rejection cannot refund approved points", async () => {
  expect((await approveRedemption(1, "r1", 20)).status).toBe("approved");
  await expect(rejectRedemption(1, "r1", 20)).rejects.toThrow("approved");
  expect(db.raw.mock.calls.some(([sql]) => sql.includes("INSERT INTO point_transactions"))).toBe(false);
});

it("propagates a refund ledger failure without marking the request rejected", async () => {
  const normal = db.raw.getMockImplementation()!;
  db.raw.mockImplementation(async (...args) => {
    if (args[0].startsWith("INSERT INTO point_transactions")) throw new Error("refund ledger failure");
    return normal(...args);
  });
  await expect(rejectRedemption(1, "r1", 20)).rejects.toThrow("refund ledger failure");
  expect(redemption.status).toBe("pending");
});

it("aborts a refund if its point balance is missing", async () => {
  const normal = db.raw.getMockImplementation()!;
  db.raw.mockImplementation(async (...args) => args[0].startsWith("SELECT * FROM point_balances") ? [[]] : normal(...args));
  await expect(cancelRedemption(1, "r1", 10)).rejects.toThrow("balance is missing");
  expect(db.raw.mock.calls.some(([sql]) => sql.startsWith("UPDATE"))).toBe(false);
});
