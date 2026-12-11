import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock DB adapter
// ---------------------------------------------------------------------------

const mockDB = {
  create: vi.fn(),
  findOne: vi.fn(),
  findMany: vi.fn(),
  findById: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
  count: vi.fn(),
  raw: vi.fn(),
  transaction: vi.fn(),
};

vi.mock("../../db/adapters", () => ({
  getDB: () => mockDB,
}));

vi.mock("../../utils/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));

import {
  createReward,
  listRewards,
  getReward,
  redeemReward,
  deleteReward,
} from "./reward.service";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ORG_ID = 1;
const USER_ID = 10;

function makeReward(overrides: Record<string, any> = {}) {
  return {
    id: "reward-1",
    organization_id: ORG_ID,
    name: "Gift Card $25",
    description: "Amazon gift card",
    category: "gift_cards",
    points_cost: 500,
    monetary_value: 2500,
    image_url: null,
    quantity_available: 10,
    is_active: true,
    created_at: new Date(),
    ...overrides,
  };
}

function makeBalance(overrides: Record<string, any> = {}) {
  return {
    id: "bal-1",
    organization_id: ORG_ID,
    user_id: USER_ID,
    total_earned: 1000,
    total_redeemed: 200,
    current_balance: 800,
    ...overrides,
  };
}

function makeRedemption(overrides: Record<string, any> = {}) {
  return {
    id: "red-1",
    organization_id: ORG_ID,
    user_id: USER_ID,
    reward_id: "reward-1",
    points_spent: 500,
    status: "pending",
    created_at: new Date(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("reward.service", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockDB.transaction.mockImplementation((fn) => fn({ raw: mockDB.raw }));
  });

  // -------------------------------------------------------------------------
  // createReward
  // -------------------------------------------------------------------------
  describe("createReward", () => {
    it("should create a reward in the catalog", async () => {
      const reward = makeReward();
      mockDB.create.mockResolvedValue(reward);

      const result = await createReward(ORG_ID, {
        name: "Gift Card $25",
        category: "gift_cards",
        points_cost: 500,
      });

      expect(result.name).toBe("Gift Card $25");
      expect(mockDB.create).toHaveBeenCalledWith(
        "reward_catalog",
        expect.objectContaining({
          organization_id: ORG_ID,
          name: "Gift Card $25",
          points_cost: 500,
        }),
      );
    });
  });

  // -------------------------------------------------------------------------
  // listRewards
  // -------------------------------------------------------------------------
  describe("listRewards", () => {
    it("should return paginated rewards", async () => {
      mockDB.findMany.mockResolvedValue({
        data: [makeReward()],
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
      });

      const result = await listRewards(ORG_ID, {});

      expect(result.data).toHaveLength(1);
      expect(result.total).toBe(1);
    });

    it("should filter by category", async () => {
      mockDB.findMany.mockResolvedValue({ data: [], total: 0, page: 1, limit: 20, totalPages: 0 });

      await listRewards(ORG_ID, { category: "experiences" });

      expect(mockDB.findMany).toHaveBeenCalledWith(
        "reward_catalog",
        expect.objectContaining({
          filters: expect.objectContaining({ category: "experiences" }),
        }),
      );
    });
  });

  // -------------------------------------------------------------------------
  // redeemReward — balance check
  // -------------------------------------------------------------------------
  describe("redeemReward", () => {
    function prepare(reward: any = makeReward(), balance: any = makeBalance()) {
      mockDB.raw.mockImplementation(async (sql: string) => {
        if (sql.includes("SELECT * FROM reward_catalog")) return [[reward].filter(Boolean)];
        if (sql.includes("SELECT * FROM point_balances")) return [[balance].filter(Boolean)];
        if (sql.includes("SELECT * FROM reward_redemptions")) return [[makeRedemption()]];
        return [[], []];
      });
    }
    it("locks stock and balance and links the ledger to the exact redemption", async () => {
      prepare();
      const result = await redeemReward(ORG_ID, USER_ID, "reward-1");
      expect(result.status).toBe("pending");
      expect(mockDB.transaction).toHaveBeenCalledOnce();
      expect(mockDB.raw.mock.calls[0][0]).toContain("FOR UPDATE");
      expect(mockDB.raw.mock.calls[1][0]).toContain("FOR UPDATE");
      expect(mockDB.raw).toHaveBeenCalledWith(expect.stringContaining("current_balance = current_balance - ?"), [500, 500, "bal-1", ORG_ID]);
      const redemptionInsert = mockDB.raw.mock.calls.find(([sql]) => sql.includes("INSERT INTO reward_redemptions"))!;
      const ledgerInsert = mockDB.raw.mock.calls.find(([sql]) => sql.includes("INSERT INTO point_transactions"))!;
      expect(ledgerInsert[1][5]).toBe(redemptionInsert[1][0]);
      expect(mockDB.create).not.toHaveBeenCalled();
      expect(mockDB.update).not.toHaveBeenCalled();
    });
    it("rejects insufficient points before writing", async () => {
      prepare(makeReward(), makeBalance({ current_balance: 100 }));
      await expect(redeemReward(ORG_ID, USER_ID, "reward-1")).rejects.toThrow("Insufficient points");
      expect(mockDB.raw.mock.calls.some(([sql]) => /INSERT|UPDATE point_balances/.test(sql))).toBe(false);
    });
    it("rejects missing and out-of-stock rewards", async () => {
      prepare(null);
      await expect(redeemReward(ORG_ID, USER_ID, "reward-1")).rejects.toThrow("not found");
      prepare(makeReward({ quantity_available: 0 }));
      await expect(redeemReward(ORG_ID, USER_ID, "reward-1")).rejects.toThrow("out of stock");
    });
    it("does not decrement unlimited stock", async () => {
      prepare(makeReward({ quantity_available: null }));
      await redeemReward(ORG_ID, USER_ID, "reward-1");
      expect(mockDB.raw.mock.calls.some(([sql]) => sql.includes("UPDATE reward_catalog"))).toBe(false);
    });
    it("propagates a ledger failure to the transaction so all earlier writes roll back", async () => {
      prepare();
      const normal = mockDB.raw.getMockImplementation()!;
      mockDB.raw.mockImplementation(async (...args) => {
        if (args[0].includes("INSERT INTO point_transactions")) throw new Error("ledger unavailable");
        return normal(...args);
      });
      await expect(redeemReward(ORG_ID, USER_ID, "reward-1")).rejects.toThrow("ledger unavailable");
      expect(mockDB.raw.mock.calls.some(([sql]) => sql.includes("SELECT * FROM reward_redemptions"))).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // deleteReward (soft delete)
  // -------------------------------------------------------------------------
  describe("deleteReward", () => {
    it("should soft-delete by marking inactive", async () => {
      mockDB.findOne.mockResolvedValue(makeReward());
      mockDB.update.mockResolvedValue(makeReward({ is_active: false }));

      const result = await deleteReward(ORG_ID, "reward-1");

      expect(mockDB.update).toHaveBeenCalledWith(
        "reward_catalog",
        "reward-1",
        expect.objectContaining({ is_active: false }),
      );
    });

    it("should throw NotFoundError for missing reward", async () => {
      mockDB.findOne.mockResolvedValue(null);

      await expect(deleteReward(ORG_ID, "nope")).rejects.toThrow("not found");
    });
  });
});
