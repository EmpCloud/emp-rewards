// ============================================================================
// POINTS SERVICE
// Manages point balances, transactions, earn/spend/adjust operations.
// ============================================================================

import { v4 as uuidv4 } from "uuid";
import { getDB } from "../../db/adapters";
import { PointTransactionType } from "@emp-rewards/shared";
import type { PointBalance, PointTransaction } from "@emp-rewards/shared";
import type { QueryResult } from "../../db/adapters/interface";
import { AppError, NotFoundError } from "../../utils/errors";
import { logger } from "../../utils/logger";

// ---------------------------------------------------------------------------
// getBalance
// ---------------------------------------------------------------------------
export async function getBalance(orgId: number, userId: number): Promise<PointBalance> {
  const db = getDB();
  const balance = await db.findOne<PointBalance>("point_balances", {
    organization_id: orgId,
    user_id: userId,
  });

  if (!balance) {
    // Auto-create a zero balance row
    const newBalance = await db.create<PointBalance>("point_balances", {
      id: uuidv4(),
      organization_id: orgId,
      user_id: userId,
      total_earned: 0,
      total_redeemed: 0,
      current_balance: 0,
    } as any);
    return newBalance;
  }

  return balance;
}

// ---------------------------------------------------------------------------
// getTransactions
// ---------------------------------------------------------------------------
export async function getTransactions(
  orgId: number,
  userId: number,
  params: { page?: number; perPage?: number },
): Promise<QueryResult<PointTransaction>> {
  const db = getDB();
  return db.findMany<PointTransaction>("point_transactions", {
    page: params.page || 1,
    limit: params.perPage || 20,
    sort: { field: "created_at", order: "desc" },
    filters: {
      organization_id: orgId,
      user_id: userId,
    },
  });
}

async function changePoints(orgId: number, userId: number, amount: number,
  type: PointTransactionType, referenceType: string | null, referenceId: string | null,
  description: string | null, mode: "earn" | "spend" | "adjust"): Promise<PointTransaction> {
  return getDB().transaction(async (trx) => {
    await trx.raw("INSERT INTO point_balances (id, organization_id, user_id, total_earned, total_redeemed, current_balance) VALUES (?, ?, ?, 0, 0, 0) ON DUPLICATE KEY UPDATE id = id",
      [uuidv4(), orgId, userId]);
    const [balances] = await trx.raw<[PointBalance[], unknown]>(
      "SELECT * FROM point_balances WHERE organization_id = ? AND user_id = ? FOR UPDATE", [orgId, userId]);
    const balance = balances[0];
    const after = Number(balance.current_balance) + amount;
    if (mode !== "earn" && after < 0) {
      throw new AppError(400, "INSUFFICIENT_BALANCE", mode === "adjust" ? "Adjustment would result in negative balance" : "Not enough points to complete this action");
    }
    await trx.raw("UPDATE point_balances SET total_earned = total_earned + ?, total_redeemed = total_redeemed + ?, current_balance = current_balance + ?, updated_at = NOW() WHERE id = ? AND organization_id = ?",
      [Math.max(0, amount), Math.max(0, -amount), amount, balance.id, orgId]);
    const id = uuidv4();
    await trx.raw("INSERT INTO point_transactions (id, organization_id, user_id, type, amount, balance_after, reference_type, reference_id, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      [id, orgId, userId, type, amount, after, referenceType, referenceId, description]);
    const [rows] = await trx.raw<[PointTransaction[], unknown]>("SELECT * FROM point_transactions WHERE id = ? AND organization_id = ?", [id, orgId]);
    return rows[0];
  });
}

export async function earnPoints(orgId: number, userId: number, amount: number, type: PointTransactionType,
  referenceType: string | null, referenceId: string | null, description: string | null): Promise<PointTransaction> {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new AppError(400, "INVALID_AMOUNT", "Earn amount must be a positive integer");
  return changePoints(orgId, userId, amount, type, referenceType, referenceId, description, "earn");
}

export async function spendPoints(orgId: number, userId: number, amount: number, type: PointTransactionType,
  referenceType: string | null, referenceId: string | null, description: string | null): Promise<PointTransaction> {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new AppError(400, "INVALID_AMOUNT", "Spend amount must be a positive integer");
  return changePoints(orgId, userId, -amount, type, referenceType, referenceId, description, "spend");
}

export async function adjustPoints(orgId: number, userId: number, amount: number, description: string | null): Promise<PointTransaction> {
  if (!Number.isSafeInteger(amount) || amount === 0) throw new AppError(400, "INVALID_AMOUNT", "Adjustment must be a nonzero integer");
  return changePoints(orgId, userId, amount, PointTransactionType.ADMIN_ADJUSTMENT, null, null,
    description || "Admin adjustment", "adjust");
}
