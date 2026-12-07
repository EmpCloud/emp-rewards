// ============================================================================
// KUDOS SERVICE
// Manages sending/listing/deleting kudos, reactions, and comments.
// ============================================================================

import { v4 as uuidv4 } from "uuid";
import { getDB } from "../../db/adapters";
import { getEmpCloudDB, findUserById } from "../../db/empcloud";
import { KudosVisibility, PointTransactionType } from "@emp-rewards/shared";
import type { Kudos, KudosReaction, KudosComment, RecognitionSettings } from "@emp-rewards/shared";
import type { QueryResult } from "../../db/adapters/interface";
import { AppError, NotFoundError, ForbiddenError } from "../../utils/errors";
import { logger } from "../../utils/logger";
import * as pointsService from "../points/points.service";
import * as slackService from "../slack/slack.service";
import * as teamsService from "../teams/teams.service";
import * as pushService from "../push/push.service";
import * as milestoneService from "../milestone/milestone.service";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

async function getSettings(orgId: number): Promise<RecognitionSettings | null> {
  const db = getDB();
  return db.findOne<RecognitionSettings>("recognition_settings", { organization_id: orgId });
}

// ---------------------------------------------------------------------------
// sendKudos
// ---------------------------------------------------------------------------
export async function sendKudos(
  orgId: number,
  senderId: number,
  data: {
    receiver_id: number;
    category_id?: string | null;
    message: string;
    points?: number;
    visibility?: string;
    feedback_type?: string;
    is_anonymous?: boolean;
  },
): Promise<Kudos> {
  const db = getDB();

  // Fetch org settings
  const settings = await getSettings(orgId);
  const pointsPerKudos = settings?.points_per_kudos ?? 10;

  const recipient = await findUserById(data.receiver_id);
  if (!recipient || recipient.status !== 1 || Number(recipient.organization_id) !== orgId) {
    throw new AppError(400, "INVALID_RECIPIENT", "Select an active recipient in your organization");
  }

  // The caller cannot mint points beyond the organization's configured award.
  if (data.points !== undefined && (!Number.isSafeInteger(data.points) || data.points < 0 || data.points > pointsPerKudos)) {
    throw new AppError(400, "INVALID_POINTS", "Points exceed the configured kudos allowance");
  }
  let pointsToAward = data.points ?? pointsPerKudos;

  // Apply category multiplier if category provided
  if (data.category_id) {
    const category = await db.findById<any>("recognition_categories", data.category_id);
    if (!category || Number(category.organization_id) !== orgId || category.is_active === false || category.is_active === 0) {
      throw new AppError(400, "INVALID_CATEGORY", "Select an active category in your organization");
    }
    pointsToAward = Math.round(pointsToAward * Number(category.points_multiplier ?? 1));
  }

  // Self-kudos check
  if (senderId === data.receiver_id && !(settings?.allow_self_kudos)) {
    throw new AppError(400, "SELF_KUDOS_NOT_ALLOWED", "You cannot send kudos to yourself");
  }

  // Check daily limit
  if (settings?.max_kudos_per_day) {
    const today = new Date().toISOString().slice(0, 10);
    const [rows] = await db.raw<any>(
      `SELECT COUNT(*) as count FROM kudos
       WHERE organization_id = ? AND sender_id = ? AND DATE(created_at) = ?`,
      [orgId, senderId, today],
    );
    const count = Number(rows[0]?.count || 0);
    if (count >= settings.max_kudos_per_day) {
      throw new AppError(429, "DAILY_LIMIT_REACHED", "You have reached your daily kudos limit");
    }
  }

  // Create the kudos record
  const kudos = await db.create<Kudos>("kudos", {
    id: uuidv4(),
    organization_id: orgId,
    sender_id: senderId,
    receiver_id: data.receiver_id,
    category_id: data.category_id || null,
    message: data.message,
    points: pointsToAward,
    visibility: data.visibility || KudosVisibility.PUBLIC,
    feedback_type: data.feedback_type || "kudos",
    is_anonymous: data.is_anonymous || false,
  } as any);

  // Credit points to recipient
  if (pointsToAward > 0) {
    await pointsService.earnPoints(
      orgId,
      data.receiver_id,
      pointsToAward,
      PointTransactionType.KUDOS_RECEIVED,
      "kudos",
      kudos.id,
      `Kudos received from ${data.is_anonymous ? "anonymous" : "a colleague"}`,
    );
  }

  // Credit small bonus to sender (10% of points awarded)
  const senderBonus = pointsToAward > 0 ? Math.max(1, Math.floor(pointsToAward * 0.1)) : 0;
  if (senderBonus > 0 && senderId !== data.receiver_id) {
    await pointsService.earnPoints(
      orgId,
      senderId,
      senderBonus,
      PointTransactionType.KUDOS_SENT,
      "kudos",
      kudos.id,
      "Bonus for sending kudos",
    );
  }

  logger.info(`Kudos sent: id=${kudos.id} sender=${senderId} receiver=${data.receiver_id} org=${orgId}`);

  // Send Slack notification (non-blocking — errors are caught silently)
  slackService.sendKudosNotification(orgId, kudos.id).catch(() => {});

  // Send Teams notification (non-blocking)
  teamsService.sendKudosToTeams(orgId, kudos.id).catch(() => {});

  // Send push notification to the recipient (non-blocking)
  (async () => {
    try {
      let senderName = "Someone";
      if (!data.is_anonymous) {
        try {
          const { getEmpCloudDB } = await import("../../db/empcloud");
          const empDb = getEmpCloudDB();
          const [senderRows] = await empDb.raw(
            `SELECT first_name, last_name FROM users WHERE id = ? LIMIT 1`,
            [senderId],
          );
          if (senderRows && senderRows[0]) {
            senderName = `${senderRows[0].first_name} ${senderRows[0].last_name}`.trim();
          }
        } catch {
          // Use fallback name
        }
      } else {
        senderName = "Anonymous";
      }
      await pushService.notifyKudosReceived(data.receiver_id, {
        senderName,
        message: data.message,
        points: pointsToAward,
        kudosId: kudos.id,
      });
    } catch {
      // Non-blocking
    }
  })();

  // Check milestones for both sender and receiver (non-blocking)
  milestoneService.checkMilestones(orgId, data.receiver_id).catch(() => {});
  if (senderId !== data.receiver_id) {
    milestoneService.checkMilestones(orgId, senderId).catch(() => {});
  }

  return kudos;
}

// ---------------------------------------------------------------------------
// attachReactionsToKudos — single batch fetch of reactions for a list of
// kudos. Used by listKudos / getPublicFeed / getReceivedKudos / getSentKudos
// so reaction counts render on the first page paint.
//
// Issues #17 and #18 — Without this, the client-side reactionsMap stays
// empty until the user clicks a reaction button (or opens comments on the
// feed), so the like / clap / heart counts show as "0" / label even when
// reactions exist on the server.
// ---------------------------------------------------------------------------
async function attachReactionsToKudos<T extends Kudos>(
  result: QueryResult<T>,
): Promise<QueryResult<T & { reactions: KudosReaction[] }>> {
  if (result.data.length === 0) {
    return { ...result, data: [] as Array<T & { reactions: KudosReaction[] }> };
  }
  const db = getDB();
  const kudosIds = result.data.map((k) => k.id);
  const placeholders = kudosIds.map(() => "?").join(",");
  // mysql2 returns [rows, fields]; tests stub db.raw without a value so
  // it returns undefined. Guard so an unexpected shape degrades to "no
  // reactions" rather than throwing TypeError on the destructure.
  const rawResult = await db.raw<any>(
    `SELECT * FROM kudos_reactions WHERE kudos_id IN (${placeholders}) ORDER BY created_at ASC`,
    kudosIds,
  );
  const reactions: KudosReaction[] = Array.isArray(rawResult?.[0]) ? rawResult[0] : [];
  const byKudos = new Map<string, KudosReaction[]>();
  for (const r of reactions) {
    const arr = byKudos.get(r.kudos_id) ?? [];
    arr.push(r);
    byKudos.set(r.kudos_id, arr);
  }
  return {
    ...result,
    data: result.data.map((k) => ({ ...k, reactions: byKudos.get(k.id) ?? [] })),
  };
}

// ---------------------------------------------------------------------------
// attachUserNamesToKudos — batch-fetch sender + receiver display names from
// the EmpCloud master DB and stamp `sender_name` / `receiver_name` onto each
// row. The kudos table stores only numeric user ids; the My Kudos / feed UI
// otherwise renders "User #3" instead of the person's name (#10, this
// screenshot). EmpCloud is the source of truth for user identity, so the
// names are joined at read time rather than denormalized into the kudos
// row at write time (avoids stale data after a profile rename).
//
// Falls through gracefully when the EmpCloud DB is unreachable — names
// just stay undefined and the client falls back to the old "User #<id>"
// label.
// ---------------------------------------------------------------------------
async function attachUserNamesToKudos<T extends Kudos>(
  result: QueryResult<T>,
): Promise<QueryResult<T & { sender_name?: string; receiver_name?: string }>> {
  if (result.data.length === 0) {
    return { ...result, data: [] as Array<T & { sender_name?: string; receiver_name?: string }> };
  }
  const ids = new Set<number>();
  for (const k of result.data) {
    if (k.sender_id) ids.add(Number(k.sender_id));
    if (k.receiver_id) ids.add(Number(k.receiver_id));
  }
  const idList = Array.from(ids).filter((n) => Number.isFinite(n) && n > 0);
  const nameById: Record<string, string> = {};
  if (idList.length > 0) {
    try {
      const ec = getEmpCloudDB();
      const users = await ec("users")
        .whereIn("id", idList)
        .select("id", "first_name", "last_name");
      for (const u of users as Array<{ id: number; first_name: string | null; last_name: string | null }>) {
        const full = [u.first_name, u.last_name].filter(Boolean).join(" ").trim();
        if (full) nameById[String(u.id)] = full;
      }
    } catch {
      // EmpCloud unreachable — leave names empty, client falls back to "User #<id>".
    }
  }
  return {
    ...result,
    data: result.data.map((k) => ({
      ...k,
      sender_name: nameById[String(k.sender_id)],
      receiver_name: nameById[String(k.receiver_id)],
    })),
  };
}

// ---------------------------------------------------------------------------
// listKudos — paginated, filter by visibility, with reactions attached.
// ---------------------------------------------------------------------------
export async function listKudos(
  orgId: number,
  params: { page?: number; perPage?: number; visibility?: string },
): Promise<QueryResult<Kudos & { reactions: KudosReaction[] }>> {
  const db = getDB();
  const filters: Record<string, any> = { organization_id: orgId };
  if (params.visibility) {
    filters.visibility = params.visibility;
  }
  const result = await db.findMany<Kudos>("kudos", {
    page: params.page || 1,
    limit: params.perPage || 20,
    sort: { field: "created_at", order: "desc" },
    filters,
  });
  return attachUserNamesToKudos(await attachReactionsToKudos(result));
}

// ---------------------------------------------------------------------------
// getKudos — single kudos with reactions + comments
// ---------------------------------------------------------------------------
export async function getKudos(
  orgId: number,
  id: string,
): Promise<{ kudos: Kudos; reactions: KudosReaction[]; comments: KudosComment[] }> {
  const db = getDB();
  const kudos = await db.findById<Kudos>("kudos", id);

  if (!kudos || kudos.organization_id !== orgId) {
    throw new NotFoundError("Kudos", id);
  }

  const [reactionsResult] = await db.raw<any>(
    `SELECT * FROM kudos_reactions WHERE kudos_id = ? ORDER BY created_at ASC`,
    [id],
  );

  const [commentsResult] = await db.raw<any>(
    `SELECT * FROM kudos_comments WHERE kudos_id = ? ORDER BY created_at ASC`,
    [id],
  );
  const comments: any[] = commentsResult || [];

  // Resolve names from empcloud for the kudos parties and every commenter.
  const { getEmpCloudDB } = await import("../../db/empcloud");
  const empDb = getEmpCloudDB();
  const userIds = [
    ...new Set(
      [kudos.sender_id, kudos.receiver_id, ...comments.map((c) => c.user_id)].filter(
        (uid): uid is number => typeof uid === "number",
      ),
    ),
  ];
  const nameById = new Map<number, string>();
  if (userIds.length > 0) {
    const users = await empDb("users").whereIn("id", userIds).select("id", "first_name", "last_name");
    for (const u of users) nameById.set(u.id, `${u.first_name ?? ""} ${u.last_name ?? ""}`.trim());
  }

  return {
    kudos: {
      ...kudos,
      sender_name: kudos.is_anonymous ? undefined : nameById.get(kudos.sender_id),
      receiver_name: nameById.get(kudos.receiver_id),
    } as any,
    reactions: reactionsResult || [],
    comments: comments.map((c) => ({ ...c, user_name: nameById.get(c.user_id) })),
  };
}

// ---------------------------------------------------------------------------
// deleteKudos — only sender can delete
// ---------------------------------------------------------------------------
export async function editKudos(orgId: number, id: string, userId: number, message: string): Promise<void> {
  const db = getDB();
  const kudos = await db.findOne<Kudos>("kudos", { id, organization_id: orgId });
  if (!kudos) throw new NotFoundError("Kudos", id);
  if (kudos.sender_id === 0 || kudos.sender_id !== userId) {
    throw new ForbiddenError("Only the sender can edit their kudos");
  }
  await db.updateMany("kudos", { id, organization_id: orgId, sender_id: userId }, { message });
  logger.info(`Kudos message edited: id=${id} by user=${userId}`);
}

export async function deleteKudos(orgId: number, id: string, userId: number): Promise<void> {
  const db = getDB();
  await db.transaction(async (trx) => {
    // Lock the kudos first so concurrent delete requests cannot reverse it twice.
    const [rows] = await trx.raw<[Kudos[], unknown]>(
      "SELECT * FROM kudos WHERE id = ? AND organization_id = ? FOR UPDATE", [id, orgId],
    );
    const kudos = rows[0];
    if (!kudos) throw new NotFoundError("Kudos", id);
    if (Number(kudos.sender_id) === 0 || Number(kudos.sender_id) !== userId) {
      throw new ForbiddenError("Only the sender can delete their kudos");
    }

    // Use actual ledger credits rather than reconstructing bonuses from kudos.points.
    // Net against earlier reversals, including partial deductions by the old code.
    const [credits] = await trx.raw<[Array<{ user_id: number; outstanding: string | number }>, unknown]>(
      `SELECT user_id, SUM(amount) AS outstanding FROM point_transactions
       WHERE organization_id = ? AND reference_type = 'kudos' AND reference_id = ?
         AND user_id IN (?, ?) AND type IN (?, ?, ?)
       GROUP BY user_id HAVING SUM(amount) > 0 ORDER BY user_id`,
      [orgId, id, kudos.sender_id, kudos.receiver_id,
        PointTransactionType.KUDOS_RECEIVED, PointTransactionType.KUDOS_SENT, PointTransactionType.ADMIN_ADJUSTMENT],
    );
    for (const credit of credits) {
      const amount = Number(credit.outstanding);
      const [balances] = await trx.raw<[Array<{ id: string; current_balance: string | number }>, unknown]>(
        "SELECT id, current_balance FROM point_balances WHERE organization_id = ? AND user_id = ? FOR UPDATE",
        [orgId, credit.user_id],
      );
      const balance = balances[0];
      if (!balance) throw new AppError(409, "POINT_BALANCE_MISSING", "Point balance is missing; deletion was cancelled without changing points");
      const balanceAfter = Number(balance.current_balance) - amount;
      // A reversal is not a redemption. Already-spent credits may produce a debt.
      await trx.raw(
        `UPDATE point_balances SET current_balance = current_balance - ?,
         total_earned = GREATEST(0, total_earned - ?), updated_at = NOW()
         WHERE id = ? AND organization_id = ?`, [amount, amount, balance.id, orgId],
      );
      await trx.raw(
        `INSERT INTO point_transactions
         (id, organization_id, user_id, type, amount, balance_after, reference_type, reference_id, description)
         VALUES (?, ?, ?, ?, ?, ?, 'kudos', ?, ?)`,
        [uuidv4(), orgId, credit.user_id, PointTransactionType.ADMIN_ADJUSTMENT,
          -amount, balanceAfter, id, "Credit reversed: kudos deleted by sender"],
      );
    }
    await trx.raw("DELETE FROM kudos WHERE id = ? AND organization_id = ?", [id, orgId]);
  });
  logger.info(`Kudos deleted with points reversed: id=${id} by user=${userId}`);
}

// ---------------------------------------------------------------------------
// addReaction — INSERT IGNORE for dedup
// ---------------------------------------------------------------------------
export async function addReaction(
  orgId: number,
  kudosId: string,
  userId: number,
  reaction: string,
): Promise<void> {
  const db = getDB();

  // Verify kudos exists AND belongs to the same organization
  const kudos = await db.findById<Kudos>("kudos", kudosId);
  if (!kudos || kudos.organization_id !== orgId) {
    throw new NotFoundError("Kudos", kudosId);
  }

  try {
    await db.raw(
      `INSERT IGNORE INTO kudos_reactions (id, kudos_id, user_id, reaction_type, created_at)
       VALUES (?, ?, ?, ?, NOW())`,
      [uuidv4(), kudosId, userId, reaction],
    );
  } catch (err: any) {
    // Duplicate — silently ignore
    if (err.code !== "ER_DUP_ENTRY") throw err;
  }
}

// ---------------------------------------------------------------------------
// removeReaction
// ---------------------------------------------------------------------------
export async function removeReaction(
  orgId: number,
  kudosId: string,
  userId: number,
  reaction: string,
): Promise<void> {
  const db = getDB();
  await db.deleteMany("kudos_reactions", {
    kudos_id: kudosId,
    user_id: userId,
    reaction_type: reaction,
  });
}

// ---------------------------------------------------------------------------
// addComment
// ---------------------------------------------------------------------------
export async function addComment(
  orgId: number,
  kudosId: string,
  userId: number,
  message: string,
): Promise<KudosComment> {
  const db = getDB();

  // Verify kudos exists AND belongs to the same organization
  const kudos = await db.findById<Kudos>("kudos", kudosId);
  if (!kudos || kudos.organization_id !== orgId) {
    throw new NotFoundError("Kudos", kudosId);
  }

  const comment = await db.create<KudosComment>("kudos_comments", {
    id: uuidv4(),
    kudos_id: kudosId,
    user_id: userId,
    content: message,
  } as any);

  return comment;
}

// ---------------------------------------------------------------------------
// deleteComment
// ---------------------------------------------------------------------------
export async function deleteComment(commentId: string, userId: number): Promise<void> {
  const db = getDB();
  const comment = await db.findById<KudosComment>("kudos_comments", commentId);

  if (!comment) {
    throw new NotFoundError("Comment", commentId);
  }

  if (comment.user_id !== userId) {
    throw new ForbiddenError("Only the comment author can delete their comment");
  }

  await db.delete("kudos_comments", commentId);
}

// ---------------------------------------------------------------------------
// sendBirthdayKudos — auto-generated birthday kudos from "system"
// ---------------------------------------------------------------------------
export async function sendBirthdayKudos(
  orgId: number,
  employeeId: number,
  fromSystem: boolean = true,
): Promise<Kudos> {
  const db = getDB();

  const kudos = await db.create<Kudos>("kudos", {
    id: uuidv4(),
    organization_id: orgId,
    sender_id: fromSystem ? 0 : employeeId,
    receiver_id: employeeId,
    category_id: null,
    message: "Happy Birthday! Wishing you a fantastic day filled with joy and celebration!",
    points: 0,
    visibility: KudosVisibility.PUBLIC,
    feedback_type: "kudos",
    is_anonymous: false,
  } as any);

  logger.info(`Birthday kudos sent: id=${kudos.id} employee=${employeeId} org=${orgId}`);
  return kudos;
}

// ---------------------------------------------------------------------------
// sendAnniversaryKudos — "Congratulations on X years!"
// ---------------------------------------------------------------------------
export async function sendAnniversaryKudos(
  orgId: number,
  employeeId: number,
  years: number,
  fromSystem: boolean = true,
): Promise<Kudos> {
  const db = getDB();

  const kudos = await db.create<Kudos>("kudos", {
    id: uuidv4(),
    organization_id: orgId,
    sender_id: fromSystem ? 0 : employeeId,
    receiver_id: employeeId,
    category_id: null,
    message: `Congratulations on ${years} year${years !== 1 ? "s" : ""} with the organization! Thank you for your dedication and contributions.`,
    points: 0,
    visibility: KudosVisibility.PUBLIC,
    feedback_type: "kudos",
    is_anonymous: false,
  } as any);

  logger.info(`Anniversary kudos sent: id=${kudos.id} employee=${employeeId} years=${years} org=${orgId}`);
  return kudos;
}

// ---------------------------------------------------------------------------
// getReceivedKudos — kudos received by a specific user
// ---------------------------------------------------------------------------
export async function getReceivedKudos(
  orgId: number,
  userId: number,
  params: { page?: number; perPage?: number },
): Promise<QueryResult<Kudos & { reactions: KudosReaction[] }>> {
  const db = getDB();
  const result = await db.findMany<Kudos>("kudos", {
    page: params.page || 1,
    limit: params.perPage || 20,
    sort: { field: "created_at", order: "desc" },
    filters: {
      organization_id: orgId,
      receiver_id: userId,
    },
  });
  return attachUserNamesToKudos(await attachReactionsToKudos(result));
}

// ---------------------------------------------------------------------------
// getSentKudos — kudos sent by a specific user
// ---------------------------------------------------------------------------
export async function getSentKudos(
  orgId: number,
  userId: number,
  params: { page?: number; perPage?: number },
): Promise<QueryResult<Kudos & { reactions: KudosReaction[] }>> {
  const db = getDB();
  const result = await db.findMany<Kudos>("kudos", {
    page: params.page || 1,
    limit: params.perPage || 20,
    sort: { field: "created_at", order: "desc" },
    filters: {
      organization_id: orgId,
      sender_id: userId,
    },
  });
  return attachUserNamesToKudos(await attachReactionsToKudos(result));
}

// ---------------------------------------------------------------------------
// getPublicFeed — public kudos feed ordered by created_at desc
// ---------------------------------------------------------------------------
export async function getPublicFeed(
  orgId: number,
  params: { page?: number; perPage?: number },
): Promise<QueryResult<Kudos & { reactions: KudosReaction[] }>> {
  const db = getDB();
  const result = await db.findMany<Kudos>("kudos", {
    page: params.page || 1,
    limit: params.perPage || 20,
    sort: { field: "created_at", order: "desc" },
    filters: {
      organization_id: orgId,
      visibility: KudosVisibility.PUBLIC,
    },
  });
  return attachUserNamesToKudos(await attachReactionsToKudos(result));
}
