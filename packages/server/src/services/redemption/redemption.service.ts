import { v4 as uuidv4 } from "uuid";
// ============================================================================
// REDEMPTION SERVICE
// ============================================================================

import { getDB } from "../../db/adapters";
import { logger } from "../../utils/logger";
import { AppError, NotFoundError, ValidationError } from "../../utils/errors";
import type {
  RewardRedemption,
  RewardCatalogItem,
  PointBalance,
  RedemptionStatus,
  PaginatedResponse,
} from "@emp-rewards/shared";

const TABLE = "reward_redemptions";
const REWARDS_TABLE = "reward_catalog";
const BALANCES_TABLE = "point_balances";
const TRANSACTIONS_TABLE = "point_transactions";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface ListRedemptionsParams {
  page?: number;
  perPage?: number;
  status?: string;
  userId?: number;
  sort?: string;
  order?: "asc" | "desc";
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function getRedemptionOrThrow(
  orgId: number,
  id: string,
): Promise<RewardRedemption> {
  const db = getDB();
  const redemption = await db.findOne<RewardRedemption>(TABLE, {
    id,
    organization_id: orgId,
  });
  if (!redemption) throw new NotFoundError("Redemption", id);
  return redemption;
}

async function transition(orgId: number, id: string, action: "approve" | "reject" | "fulfill" | "cancel", actor?: number, note?: string): Promise<RewardRedemption> {
  return getDB().transaction(async (trx) => {
    const [rows] = await trx.raw<[RewardRedemption[], unknown]>(
      "SELECT * FROM reward_redemptions WHERE id = ? AND organization_id = ? FOR UPDATE", [id, orgId]);
    const redemption = rows[0];
    if (!redemption) throw new NotFoundError("Redemption", id);
    if (action === "cancel" && Number(redemption.user_id) !== actor) throw new ValidationError("You can only cancel your own redemptions");
    const expected = action === "fulfill" ? "approved" : "pending";
    if (redemption.status !== expected) throw new ValidationError(`Cannot ${action} a redemption with status '${redemption.status}'`);
    if (action === "reject" || action === "cancel") {
      const [rewards] = await trx.raw<[RewardCatalogItem[], unknown]>(
        "SELECT * FROM reward_catalog WHERE id = ? AND organization_id = ? FOR UPDATE", [redemption.reward_id, orgId]);
      const [balances] = await trx.raw<[PointBalance[], unknown]>(
        "SELECT * FROM point_balances WHERE organization_id = ? AND user_id = ? FOR UPDATE", [orgId, redemption.user_id]);
      const balance = balances[0];
      if (!balance) throw new AppError(409, "POINT_BALANCE_MISSING", "Point balance is missing; refund was cancelled without changes");
      const amount = Number(redemption.points_spent);
      await trx.raw("UPDATE point_balances SET current_balance = current_balance + ?, total_redeemed = GREATEST(0, total_redeemed - ?), updated_at = NOW() WHERE id = ? AND organization_id = ?",
        [amount, amount, balance.id, orgId]);
      await trx.raw("INSERT INTO point_transactions (id, organization_id, user_id, type, amount, balance_after, reference_id, reference_type, description) VALUES (?, ?, ?, 'admin_adjustment', ?, ?, ?, 'redemption_refund', ?)",
        [uuidv4(), orgId, redemption.user_id, amount, Number(balance.current_balance) + amount, id, `Refund for redemption ${id}`]);
      if (rewards[0]?.quantity_available != null) {
        await trx.raw("UPDATE reward_catalog SET quantity_available = quantity_available + 1 WHERE id = ? AND organization_id = ?", [redemption.reward_id, orgId]);
      }
    }
    const status = { approve: "approved", reject: "rejected", fulfill: "fulfilled", cancel: "cancelled" }[action];
    await trx.raw("UPDATE reward_redemptions SET status = ?, reviewed_by = ?, review_note = ?, fulfilled_at = ?, updated_at = NOW() WHERE id = ? AND organization_id = ?",
      [status, action === "approve" || action === "reject" ? actor : redemption.reviewed_by ?? null,
        note ?? redemption.review_note ?? null, action === "fulfill" ? new Date() : redemption.fulfilled_at ?? null, id, orgId]);
    const [updated] = await trx.raw<[RewardRedemption[], unknown]>("SELECT * FROM reward_redemptions WHERE id = ? AND organization_id = ?", [id, orgId]);
    return updated[0];
  });
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export async function listRedemptions(
  orgId: number,
  params: ListRedemptionsParams = {},
): Promise<PaginatedResponse<RewardRedemption>> {
  const db = getDB();
  const filters: Record<string, any> = { organization_id: orgId };

  if (params.status) filters.status = params.status;
  if (params.userId) filters.user_id = params.userId;

  const result = await db.findMany<RewardRedemption>(TABLE, {
    page: params.page || 1,
    limit: params.perPage || 20,
    filters,
    sort: params.sort
      ? { field: params.sort, order: params.order || "desc" }
      : { field: "created_at", order: "desc" },
  });

  return {
    data: result.data,
    total: result.total,
    page: result.page,
    perPage: result.limit,
    totalPages: result.totalPages,
  };
}

export async function getRedemption(
  orgId: number,
  id: string,
): Promise<RewardRedemption> {
  return getRedemptionOrThrow(orgId, id);
}

export async function approveRedemption(orgId: number, id: string, approvedBy: number): Promise<RewardRedemption> {
  return transition(orgId, id, "approve", approvedBy);
}

export async function rejectRedemption(orgId: number, id: string, rejectedBy: number, reason?: string): Promise<RewardRedemption> {
  return transition(orgId, id, "reject", rejectedBy, reason);
}

export async function fulfillRedemption(orgId: number, id: string, notes?: string): Promise<RewardRedemption> {
  return transition(orgId, id, "fulfill", undefined, notes);
}

export async function cancelRedemption(orgId: number, id: string, userId: number): Promise<RewardRedemption> {
  return transition(orgId, id, "cancel", userId);
}

export async function getMyRedemptions(
  orgId: number,
  userId: number,
  params: { page?: number; perPage?: number; status?: string } = {},
): Promise<PaginatedResponse<RewardRedemption>> {
  return listRedemptions(orgId, { ...params, userId });
}
