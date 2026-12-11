import { describe, it, expect, vi, beforeEach } from "vitest";
import { PointTransactionType } from "@emp-rewards/shared";
const db = vi.hoisted(() => ({ findOne: vi.fn(), create: vi.fn(), findMany: vi.fn(), raw: vi.fn(), transaction: vi.fn() }));
vi.mock("../../db/adapters", () => ({ getDB: () => db }));
import { getBalance, earnPoints, spendPoints, adjustPoints } from "./points.service";
let balance: any;
let ledger: any;
beforeEach(() => {
  vi.resetAllMocks();
  balance = { id: "balance", current_balance: 80, total_earned: 100, total_redeemed: 20 };
  ledger = null;
  db.transaction.mockImplementation((fn) => fn({ raw: db.raw }));
  db.raw.mockImplementation(async (sql: string, params: any[]) => {
    if (sql.startsWith("SELECT * FROM point_balances")) return [[balance]];
    if (sql.startsWith("INSERT INTO point_transactions")) ledger = { amount: params[4], balance_after: params[5] };
    if (sql.startsWith("SELECT * FROM point_transactions")) return [[ledger]];
    return [[], []];
  });
});
const earn = (amount: number) => earnPoints(1, 10, amount, PointTransactionType.KUDOS_RECEIVED, "kudos", "k1", "Thanks");
const spend = (amount: number) => spendPoints(1, 10, amount, PointTransactionType.REDEMPTION, "reward", "r1", null);
describe("points balance integrity", () => {
  it("returns existing debt without clamping it", async () => {
    db.findOne.mockResolvedValue({ ...balance, current_balance: -86 });
    expect((await getBalance(1, 10)).current_balance).toBe(-86);
  });
  it("creates a zero balance for a new user", async () => {
    db.findOne.mockResolvedValue(null); db.create.mockResolvedValue({ current_balance: 0 });
    expect((await getBalance(1, 10)).current_balance).toBe(0);
  });
  it("credits points and records the post-lock balance", async () => {
    expect(await earn(50)).toEqual({ amount: 50, balance_after: 130 });
    expect(db.raw).toHaveBeenCalledWith(expect.stringContaining("FOR UPDATE"), [1, 10]);
    expect(db.raw).toHaveBeenCalledWith(expect.stringContaining("current_balance = current_balance + ?"), [50, 0, 50, "balance", 1]);
    expect(db.create).not.toHaveBeenCalled();
  });
  it("allows earned points to reduce existing debt", async () => {
    balance.current_balance = -86;
    expect((await earn(20)).balance_after).toBe(-66);
  });
  it("spends an exact balance without going negative", async () => {
    expect(await spend(80)).toEqual({ amount: -80, balance_after: 0 });
  });
  it("rejects overspending before the ledger write", async () => {
    await expect(spend(81)).rejects.toThrow("Not enough points");
    expect(ledger).toBeNull();
  });
  it.each([0, -1, NaN, 1.5])("rejects invalid earn/spend amount %s", async (amount) => {
    await expect(earn(amount)).rejects.toThrow("positive integer");
    await expect(spend(amount)).rejects.toThrow("positive integer");
    expect(db.transaction).not.toHaveBeenCalled();
  });
  it("rejects a negative adjustment beyond the available balance", async () => {
    await expect(adjustPoints(1, 10, -81, null)).rejects.toThrow("negative balance");
    expect(ledger).toBeNull();
  });
  it("records a valid negative adjustment", async () => {
    expect(await adjustPoints(1, 10, -10, null)).toEqual({ amount: -10, balance_after: 70 });
  });
  it("propagates ledger errors to trigger transaction rollback", async () => {
    const normal = db.raw.getMockImplementation()!;
    db.raw.mockImplementation(async (...args) => {
      if (args[0].startsWith("INSERT INTO point_transactions")) throw new Error("ledger failure");
      return normal(...args);
    });
    await expect(earn(20)).rejects.toThrow("ledger failure");
  });
});
