// ============================================================================
// REWARD CATALOG SERVICE
// ============================================================================

import { v4 as uuidv4 } from "uuid";
import { getDB } from "../../db/adapters";
import { logger } from "../../utils/logger";
import { AppError, NotFoundError, ValidationError } from "../../utils/errors";
import type {
  RewardCatalogItem,
  PointBalance,
  RewardRedemption,
  RedemptionStatus,
  PaginatedResponse,
} from "@emp-rewards/shared";

const TABLE = "reward_catalog";
const REDEMPTIONS_TABLE = "reward_redemptions";
const BALANCES_TABLE = "point_balances";
const TRANSACTIONS_TABLE = "point_transactions";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface CreateRewardData {
  name: string;
  description?: string | null;
  category: string;
  points_cost: number;
  monetary_value?: number | null;
  image_url?: string | null;
  quantity_available?: number | null;
  is_active?: boolean;
}

interface ListRewardsParams {
  search?: string;
  page?: number;
  perPage?: number;
  category?: string;
  is_active?: boolean;
  sort?: string;
  order?: "asc" | "desc";
}

// ---------------------------------------------------------------------------
// Service
// ---------------------------------------------------------------------------

export async function createReward(
  orgId: number,
  data: CreateRewardData,
): Promise<RewardCatalogItem> {
  const db = getDB();
  const reward = await db.create<RewardCatalogItem>(TABLE, {
    organization_id: orgId,
    ...data,
  } as any);
  logger.info(`Reward created: ${reward.id} for org ${orgId}`);
  return reward;
}

export async function listRewards(
  orgId: number,
  params: ListRewardsParams = {},
): Promise<PaginatedResponse<RewardCatalogItem>> {
  const db = getDB();
  const filters: Record<string, any> = { organization_id: orgId };

  if (params.category) filters.category = params.category;
  if (params.is_active !== undefined) filters.is_active = params.is_active;

  const result = await db.findMany<RewardCatalogItem>(TABLE, {
    search: params.search,
    searchFields: ["name", "description"],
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

export async function getReward(
  orgId: number,
  id: string,
): Promise<RewardCatalogItem> {
  const db = getDB();
  const reward = await db.findOne<RewardCatalogItem>(TABLE, {
    id,
    organization_id: orgId,
  });
  if (!reward) throw new NotFoundError("Reward", id);
  return reward;
}

export async function updateReward(
  orgId: number,
  id: string,
  data: Partial<CreateRewardData>,
): Promise<RewardCatalogItem> {
  const db = getDB();

  // Verify it belongs to this org
  const existing = await db.findOne<RewardCatalogItem>(TABLE, {
    id,
    organization_id: orgId,
  });
  if (!existing) throw new NotFoundError("Reward", id);

  const updated = await db.update<RewardCatalogItem>(TABLE, id, data as any);
  logger.info(`Reward updated: ${id} for org ${orgId}`);
  return updated;
}

export async function deleteReward(
  orgId: number,
  id: string,
): Promise<RewardCatalogItem> {
  const db = getDB();

  const existing = await db.findOne<RewardCatalogItem>(TABLE, {
    id,
    organization_id: orgId,
  });
  if (!existing) throw new NotFoundError("Reward", id);

  // Soft delete — mark inactive
  const updated = await db.update<RewardCatalogItem>(TABLE, id, {
    is_active: false,
  } as any);
  logger.info(`Reward soft-deleted: ${id} for org ${orgId}`);
  return updated;
}

export async function redeemReward(
  orgId: number,
  userId: number,
  rewardId: string,
): Promise<RewardRedemption> {
  return getDB().transaction(async (trx) => {
    // Serialize stock before locking the buyer's balance. Refunds use this
    // same reward -> balance order, so competing redemptions cannot oversell.
    const [rewards] = await trx.raw<[RewardCatalogItem[], unknown]>(
      "SELECT * FROM reward_catalog WHERE id = ? AND organization_id = ? AND is_active = 1 FOR UPDATE", [rewardId, orgId]);
    const reward = rewards[0];
    if (!reward) throw new NotFoundError("Reward", rewardId);
    if (!Number.isSafeInteger(Number(reward.points_cost)) || Number(reward.points_cost) <= 0) {
      throw new ValidationError("This reward has an invalid points cost and cannot be redeemed");
    }
    if (reward.quantity_available !== null && Number(reward.quantity_available) <= 0) {
      throw new ValidationError("This reward is out of stock");
    }
    const [balances] = await trx.raw<[PointBalance[], unknown]>(
      "SELECT * FROM point_balances WHERE organization_id = ? AND user_id = ? FOR UPDATE", [orgId, userId]);
    const balance = balances[0];
    const cost = Number(reward.points_cost);
    if (!balance || Number(balance.current_balance) < cost) {
      throw new ValidationError(`Insufficient points. You have ${balance?.current_balance ?? 0} but need ${cost}`);
    }
    const balanceAfter = Number(balance.current_balance) - cost;
    const redemptionId = uuidv4();
    await trx.raw("UPDATE point_balances SET current_balance = current_balance - ?, total_redeemed = total_redeemed + ?, updated_at = NOW() WHERE id = ? AND organization_id = ?",
      [cost, cost, balance.id, orgId]);
    if (reward.quantity_available !== null) {
      await trx.raw("UPDATE reward_catalog SET quantity_available = quantity_available - 1 WHERE id = ? AND organization_id = ?", [rewardId, orgId]);
    }
    await trx.raw("INSERT INTO reward_redemptions (id, organization_id, user_id, reward_id, points_spent, status) VALUES (?, ?, ?, ?, ?, 'pending')",
      [redemptionId, orgId, userId, rewardId, cost]);
    await trx.raw("INSERT INTO point_transactions (id, organization_id, user_id, type, amount, balance_after, reference_type, reference_id, description) VALUES (?, ?, ?, 'redemption', ?, ?, 'reward_redemption', ?, ?)",
      [uuidv4(), orgId, userId, -cost, balanceAfter, redemptionId, `Redeemed: ${reward.name}`]);
    const [rows] = await trx.raw<[RewardRedemption[], unknown]>("SELECT * FROM reward_redemptions WHERE id = ? AND organization_id = ?", [redemptionId, orgId]);
    return rows[0];
  });
}
