import { randomInt } from "node:crypto";
import { v4 as uuidv4 } from "uuid";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { config } from "../src/config";
import { initDB, closeDB, getDB } from "../src/db/adapters";
import { redeemReward } from "../src/services/reward/reward.service";
import { cancelRedemption } from "../src/services/redemption/redemption.service";

// Only enabled explicitly against CI's disposable, loopback MySQL service.
describe.skipIf(process.env.RUN_MYSQL_INTEGRATION !== "1")("MySQL redemption integrity", () => {
  const orgId = randomInt(1_000_000_000, 2_000_000_000);
  let connected = false;
  beforeAll(async () => {
    if (config.env !== "test" || !["127.0.0.1", "localhost", "::1"].includes(config.db.host)) {
      throw new Error("Integration tests require NODE_ENV=test and a loopback database host");
    }
    await initDB();
    connected = true;
  });
  afterAll(async () => {
    if (!connected) return;
    try {
      for (const table of ["point_transactions", "reward_redemptions", "reward_catalog", "point_balances"]) {
        await getDB().raw(`DELETE FROM ${table} WHERE organization_id = ?`, [orgId]);
      }
    } finally { await closeDB(); }
  });

  async function fixture(userId: number, points = 100) {
    const rewardId = uuidv4();
    await getDB().raw("INSERT INTO reward_catalog (id, organization_id, name, category, points_cost, quantity_available, is_active) VALUES (?, ?, 'QA reward', 'gift_card', 50, 1, 1)", [rewardId, orgId]);
    await getDB().raw("INSERT INTO point_balances (id, organization_id, user_id, total_earned, total_redeemed, current_balance) VALUES (?, ?, ?, ?, 0, ?)", [uuidv4(), orgId, userId, points, points]);
    return rewardId;
  }
  async function state(userId: number, rewardId: string) {
    const [balances] = await getDB().raw<any>("SELECT * FROM point_balances WHERE organization_id = ? AND user_id = ?", [orgId, userId]);
    const [rewards] = await getDB().raw<any>("SELECT * FROM reward_catalog WHERE organization_id = ? AND id = ?", [orgId, rewardId]);
    const [ledger] = await getDB().raw<any>("SELECT * FROM point_transactions WHERE organization_id = ? AND user_id = ?", [orgId, userId]);
    const [redemptions] = await getDB().raw<any>("SELECT * FROM reward_redemptions WHERE organization_id = ? AND user_id = ?", [orgId, userId]);
    return { balance: Number(balances[0].current_balance), stock: rewards[0].quantity_available, ledger, redemptions };
  }

  it("sells the last stock item once under concurrent requests", async () => {
    const reward = await fixture(101);
    const results = await Promise.allSettled([redeemReward(orgId, 101, reward), redeemReward(orgId, 101, reward)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const saved = await state(101, reward);
    expect(saved).toMatchObject({ balance: 50, stock: 0 });
    expect(saved.ledger).toHaveLength(1);
    expect(saved.redemptions).toHaveLength(1);
    expect(saved.ledger[0].reference_id).toBe(saved.redemptions[0].id);
  });

  it("refunds one pending request once under concurrent cancellation", async () => {
    const reward = await fixture(102);
    const redemption = await redeemReward(orgId, 102, reward);
    const results = await Promise.allSettled([cancelRedemption(orgId, redemption.id, 102), cancelRedemption(orgId, redemption.id, 102)]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const saved = await state(102, reward);
    expect(saved).toMatchObject({ balance: 100, stock: 1 });
    expect(saved.redemptions[0].status).toBe("cancelled");
    expect(saved.ledger.filter((row: any) => row.reference_type === "redemption_refund")).toHaveLength(1);
  });

  it("rolls back balance, stock, and redemption when the ledger insert fails", async () => {
    const reward = await fixture(103);
    const db = getDB();
    const originalTransaction = db.transaction.bind(db);
    const spy = vi.spyOn(db, "transaction").mockImplementation((fn) => originalTransaction(async (trx) => {
      const originalRaw = trx.raw.bind(trx);
      trx.raw = async <T>(query: string, params?: any[]): Promise<T> => {
        if (query.startsWith("INSERT INTO point_transactions")) throw new Error("Injected ledger failure");
        return originalRaw<T>(query, params);
      };
      return fn(trx);
    }));
    try {
      await expect(redeemReward(orgId, 103, reward)).rejects.toThrow("Injected ledger failure");
    } finally { spy.mockRestore(); }
    const saved = await state(103, reward);
    expect(saved).toMatchObject({ balance: 100, stock: 1 });
    expect(saved.ledger).toHaveLength(0);
    expect(saved.redemptions).toHaveLength(0);
  });
});
