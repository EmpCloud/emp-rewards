// ============================================================================
// LEADERBOARD SERVICE
// Computes and retrieves leaderboard rankings from kudos/points data.
// ============================================================================

import { v4 as uuidv4 } from "uuid";
import { getDB } from "../../db/adapters";
import { getUserProfiles } from "../user-profiles";
import { logger } from "../../utils/logger";
import type { LeaderboardPeriod } from "@emp-rewards/shared";

interface LeaderboardRow {
  user_id: number;
  rank: number;
  total_points: number;
  kudos_received: number;
  kudos_sent: number;
  badges_earned: number;
  first_name?: string;
  last_name?: string;
  email?: string;
  designation?: string;
  department_id?: number | null;
}

interface LeaderboardResult {
  entries: LeaderboardRow[];
  total: number;
  page: number;
  perPage: number;
  totalPages: number;
}

// ---------------------------------------------------------------------------
// Issue #19 — period_key was being stored on snapshots and used to scope
// the leaderboard, but the kudos / badge count subqueries had no date
// filter. So a "weekly" leaderboard showed all-time kudos sent / received,
// which was wrong. Convert (periodType, periodKey) to a date range and
// pass an extra optional date predicate into each count subquery.
//
// All-time => returns null => no date filter => behaviour unchanged.
//
// Returned bounds are half-open: [start, end). Empty period_key (or "all")
// short-circuits to all-time.
// ---------------------------------------------------------------------------
function periodToDateRange(periodType: string, periodKey: string): { start: Date; end: Date } | null {
  if (!periodKey || periodKey === "all" || periodType === "all_time") return null;

  // weekly: "2026-W17"
  const weeklyMatch = /^(\d{4})-W(\d{2})$/.exec(periodKey);
  if (weeklyMatch) {
    const year = Number(weeklyMatch[1]);
    const week = Number(weeklyMatch[2]);
    // Approx: same algorithm as getCurrentPeriodKey in routes — Jan 1 + (week-1)*7 days,
    // walked back to that week's Sunday so the range is monday..sunday.
    const startOfYear = new Date(year, 0, 1);
    const start = new Date(startOfYear);
    start.setDate(startOfYear.getDate() + (week - 1) * 7 - startOfYear.getDay());
    const end = new Date(start);
    end.setDate(start.getDate() + 7);
    return { start, end };
  }

  // monthly: "2026-04"
  const monthlyMatch = /^(\d{4})-(\d{2})$/.exec(periodKey);
  if (monthlyMatch) {
    const year = Number(monthlyMatch[1]);
    const month = Number(monthlyMatch[2]); // 1..12
    return { start: new Date(year, month - 1, 1), end: new Date(year, month, 1) };
  }

  // quarterly: "2026-Q2"
  const quarterlyMatch = /^(\d{4})-Q([1-4])$/.exec(periodKey);
  if (quarterlyMatch) {
    const year = Number(quarterlyMatch[1]);
    const q = Number(quarterlyMatch[2]); // 1..4
    const startMonth = (q - 1) * 3;
    return { start: new Date(year, startMonth, 1), end: new Date(year, startMonth + 3, 1) };
  }

  // yearly: "2026"
  const yearlyMatch = /^(\d{4})$/.exec(periodKey);
  if (yearlyMatch) {
    const year = Number(yearlyMatch[1]);
    return { start: new Date(year, 0, 1), end: new Date(year + 1, 0, 1) };
  }

  return null; // unknown shape — treat as all-time so we don't accidentally hide everything
}

// Points source for the ranking. All-time uses the cumulative point_balances
// balance; a specific period sums positive point_transactions within the range,
// so the leaderboard actually changes when the period selector changes.
function buildPeriodPoints(range: { start: Date; end: Date } | null, orgId: number): {
  select: string;
  join: string;
  params: any[];
} {
  if (!range) {
    return { select: "pb.total_earned", join: "", params: [] };
  }
  return {
    select: "COALESCE(ptp.earned, 0)",
    join: `LEFT JOIN (
             SELECT user_id, SUM(amount) as earned
             FROM point_transactions
             WHERE organization_id = ? AND amount > 0 AND created_at >= ? AND created_at < ?
             GROUP BY user_id
           ) ptp ON ptp.user_id = pb.user_id`,
    params: [orgId, range.start, range.end],
  };
}

// ---------------------------------------------------------------------------
// getLeaderboard — paginated leaderboard for a period
// ---------------------------------------------------------------------------
async function getRankings(orgId: number, periodType: string, periodKey: string): Promise<LeaderboardRow[]> {
  const db = getDB();
  const range = periodToDateRange(periodType, periodKey);
  const pts = buildPeriodPoints(range, orgId);
  const clause = range ? "AND created_at >= ? AND created_at < ?" : "";
  const dates = range ? [range.start, range.end] : [];
  const [rows] = await db.raw<any>(
    `SELECT pb.user_id, ${pts.select} as total_points,
       COALESCE(kr.cnt, 0) as kudos_received, COALESCE(ks.cnt, 0) as kudos_sent,
       COALESCE(be.cnt, 0) as badges_earned
     FROM point_balances pb ${pts.join}
     LEFT JOIN (SELECT receiver_id, COUNT(*) as cnt FROM kudos WHERE organization_id = ? ${clause} GROUP BY receiver_id) kr ON kr.receiver_id = pb.user_id
     LEFT JOIN (SELECT sender_id, COUNT(*) as cnt FROM kudos WHERE organization_id = ? ${clause} GROUP BY sender_id) ks ON ks.sender_id = pb.user_id
     LEFT JOIN (SELECT user_id, COUNT(*) as cnt FROM user_badges WHERE organization_id = ? ${clause} GROUP BY user_id) be ON be.user_id = pb.user_id
     WHERE pb.organization_id = ? ORDER BY total_points DESC, pb.user_id ASC`,
    [...pts.params, orgId, ...dates, orgId, ...dates, orgId, ...dates, orgId],
  );
  const profiles = await getUserProfiles(orgId, (rows || []).map((r: any) => Number(r.user_id)));
  const users = new Map(profiles.filter((u) => Number(u.status) === 1).map((u) => [Number(u.id), u]));
  return (rows || []).filter((r: any) => users.has(Number(r.user_id))).map((r: any, i: number) => {
    const u = users.get(Number(r.user_id))!;
    return { ...r, total_points: Number(r.total_points), kudos_received: Number(r.kudos_received),
      kudos_sent: Number(r.kudos_sent), badges_earned: Number(r.badges_earned), rank: i + 1,
      first_name: u.first_name, last_name: u.last_name, email: u.email,
      designation: u.designation ?? undefined, department_id: u.department_id };
  });
}

export async function getLeaderboard(orgId: number, periodType: string, periodKey: string,
  params: { page?: number; perPage?: number } = {}): Promise<LeaderboardResult> {
  const page = params.page || 1;
  const perPage = params.perPage || 20;
  const rows = await getRankings(orgId, periodType, periodKey);
  return { entries: rows.slice((page - 1) * perPage, page * perPage), total: rows.length,
    page, perPage, totalPages: Math.ceil(rows.length / perPage) };
}

export async function getDepartmentLeaderboard(orgId: number, departmentId: number,
  periodType: string, periodKey: string): Promise<LeaderboardRow[]> {
  return (await getRankings(orgId, periodType, periodKey))
    .filter((row) => Number(row.department_id) === departmentId).slice(0, 50)
    .map((row, i) => ({ ...row, rank: i + 1 }));
}

export async function getMyRank(orgId: number, userId: number, periodType: string, periodKey: string) {
  const rows = await getRankings(orgId, periodType, periodKey);
  const row = rows.find((r) => Number(r.user_id) === userId);
  return { rank: row?.rank ?? 0, total_points: row?.total_points ?? 0,
    kudos_received: row?.kudos_received ?? 0, kudos_sent: row?.kudos_sent ?? 0,
    badges_earned: row?.badges_earned ?? 0, totalParticipants: rows.length };
}

export async function refreshLeaderboard(orgId: number, periodType: string, periodKey: string): Promise<void> {
  const rows = await getRankings(orgId, periodType, periodKey);
  await getDB().transaction(async (trx) => {
    await trx.raw("DELETE FROM leaderboard_snapshots WHERE organization_id = ? AND period = ? AND period_key = ?",
      [orgId, periodType, periodKey]);
    for (const row of rows) {
      await trx.raw("INSERT INTO leaderboard_snapshots (id, organization_id, user_id, period, period_key, `rank`, total_points, kudos_received, kudos_sent, badges_earned) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [uuidv4(), orgId, row.user_id, periodType, periodKey, row.rank, row.total_points,
          row.kudos_received, row.kudos_sent, row.badges_earned]);
    }
  });
  logger.info(`Leaderboard refreshed: org=${orgId} entries=${rows.length}`);
}
