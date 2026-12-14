// ============================================================================
// ANALYTICS SERVICE
// Recognition analytics: overview stats, trends, breakdowns, top users.
// ============================================================================

import { getDB } from "../../db/adapters";
import { getEmpCloudDB } from "../../db/empcloud";
import { attachProfiles, getUserProfiles } from "../user-profiles";

// ---------------------------------------------------------------------------
// getOverview — high-level stats
// ---------------------------------------------------------------------------
export async function getOverview(orgId: number) {
  const db = getDB();

  const [kudosCount] = await db.raw<any>(
    `SELECT COUNT(*) as total FROM kudos WHERE organization_id = ?`,
    [orgId],
  );

  const [pointsDistributed] = await db.raw<any>(
    `SELECT COALESCE(SUM(amount), 0) as total FROM point_transactions
     WHERE organization_id = ? AND amount > 0`,
    [orgId],
  );

  const [badgesAwarded] = await db.raw<any>(
    `SELECT COUNT(*) as total FROM user_badges WHERE organization_id = ?`,
    [orgId],
  );

  const [activePrograms] = await db.raw<any>(
    `SELECT COUNT(*) as total FROM nomination_programs
     WHERE organization_id = ? AND is_active = 1`,
    [orgId],
  );

  const [redemptions] = await db.raw<any>(
    `SELECT COUNT(*) as total FROM reward_redemptions WHERE organization_id = ?`,
    [orgId],
  );

  const [pointsRedeemed] = await db.raw<any>(
    `SELECT COALESCE(SUM(points_spent), 0) as total FROM reward_redemptions
     WHERE organization_id = ? AND status != 'cancelled'`,
    [orgId],
  );

  return {
    totalKudos: Number(kudosCount[0]?.total || 0),
    pointsDistributed: Number(pointsDistributed[0]?.total || 0),
    badgesAwarded: Number(badgesAwarded[0]?.total || 0),
    activePrograms: Number(activePrograms[0]?.total || 0),
    totalRedemptions: Number(redemptions[0]?.total || 0),
    pointsRedeemed: Number(pointsRedeemed[0]?.total || 0),
  };
}

// ---------------------------------------------------------------------------
// getTrends — kudos per week/month over time
// ---------------------------------------------------------------------------
export async function getTrends(orgId: number, params: { interval?: string; months?: number } = {}) {
  const db = getDB();
  const interval = params.interval || "week";
  const months = params.months || 6;

  let dateFormat: string;
  let groupBy: string;
  if (interval === "month") {
    dateFormat = "%Y-%m";
    groupBy = "DATE_FORMAT(created_at, '%Y-%m')";
  } else {
    dateFormat = "%x-W%v";
    groupBy = "DATE_FORMAT(created_at, '%x-W%v')";
  }

  const [rows] = await db.raw<any>(
    `SELECT
       DATE_FORMAT(created_at, '${dateFormat}') as period,
       COUNT(*) as kudos_count,
       COALESCE(SUM(points), 0) as points_total
     FROM kudos
     WHERE organization_id = ? AND created_at >= DATE_SUB(NOW(), INTERVAL ? MONTH)
     GROUP BY ${groupBy}
     ORDER BY MIN(created_at) ASC`,
    [orgId, months],
  );

  // Zero-fill: the query only emits periods that have kudos, so a single active
  // week shows one lonely point. Build the full ordered window and merge, so the
  // chart shows a continuous line (weeks/months with no kudos render as 0).
  const byPeriod = new Map<string, { kudos_count: number; points_total: number }>();
  for (const r of rows || []) {
    byPeriod.set(r.period, {
      kudos_count: Number(r.kudos_count) || 0,
      points_total: Number(r.points_total) || 0,
    });
  }
  const labels = buildPeriodLabels(interval, months);
  return labels.map((period) => ({
    period,
    kudos_count: byPeriod.get(period)?.kudos_count ?? 0,
    points_total: byPeriod.get(period)?.points_total ?? 0,
  }));
}

// Build the ordered list of period labels covering the last `months` months,
// formatted to match the SQL DATE_FORMAT (%x-W%v for weeks, %Y-%m for months).
function buildPeriodLabels(interval: string, months: number): string[] {
  const labels: string[] = [];
  const now = new Date();
  if (interval === "month") {
    for (let i = months - 1; i >= 0; i--) {
      const d = new Date(now.getFullYear(), now.getMonth() - i, 1);
      labels.push(`${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`);
    }
  } else {
    // ~4.345 weeks per month; cover the window in 7-day steps back from today.
    const weeks = Math.max(1, Math.round(months * 4.345));
    const seen = new Set<string>();
    for (let i = weeks - 1; i >= 0; i--) {
      const d = new Date(now.getTime() - i * 7 * 86400000);
      const label = isoWeekLabel(d);
      if (!seen.has(label)) {
        seen.add(label);
        labels.push(label);
      }
    }
  }
  return labels;
}

// ISO week label "%x-W%v" — ISO year + zero-padded ISO week number.
function isoWeekLabel(date: Date): string {
  const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil((((d.getTime() - yearStart.getTime()) / 86400000) + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

// ---------------------------------------------------------------------------
// getCategoryBreakdown — kudos by category
// ---------------------------------------------------------------------------
export async function getCategoryBreakdown(orgId: number) {
  const db = getDB();

  const [rows] = await db.raw<any>(
    `SELECT
       rc.id,
       rc.name,
       rc.icon,
       rc.color,
       COUNT(k.id) as kudos_count,
       COALESCE(SUM(k.points), 0) as points_total
     FROM recognition_categories rc
     LEFT JOIN kudos k ON k.category_id = rc.id AND k.organization_id = rc.organization_id
     WHERE rc.organization_id = ? AND rc.is_active = 1
     GROUP BY rc.id, rc.name, rc.icon, rc.color
     ORDER BY kudos_count DESC`,
    [orgId],
  );

  return rows || [];
}

// ---------------------------------------------------------------------------
// getDepartmentParticipation — participation rates per department
// ---------------------------------------------------------------------------
export async function getDepartmentParticipation(orgId: number) {
  const users = (await getUserProfiles(orgId)).filter((u) => Number(u.status) === 1);
  const departments = await getEmpCloudDB()("organization_departments")
    .where({ organization_id: orgId }).select("id", "name");
  const names = new Map(departments.map((d: any) => [Number(d.id), d.name]));
  const [kudos] = await getDB().raw<any>("SELECT id, sender_id, receiver_id FROM kudos WHERE organization_id = ?", [orgId]);
  const groups = new Map<number | null, typeof users>();
  for (const user of users) {
    const id = user.department_id == null ? null : Number(user.department_id);
    groups.set(id, [...(groups.get(id) || []), user]);
  }
  return Array.from(groups, ([id, members]) => {
    const ids = new Set(members.map((u) => Number(u.id)));
    const events = (kudos || []).filter((k: any) => ids.has(Number(k.sender_id)) || ids.has(Number(k.receiver_id)));
    const participants = new Set<number>();
    for (const k of events) {
      if (ids.has(Number(k.sender_id))) participants.add(Number(k.sender_id));
      if (ids.has(Number(k.receiver_id))) participants.add(Number(k.receiver_id));
    }
    return { department_id: id, department_name: names.get(id!) || "No Department",
      total_employees: members.length, active_participants: participants.size, total_kudos: events.length,
      participationRate: Math.round(participants.size / members.length * 100) };
  }).sort((a, b) => b.total_kudos - a.total_kudos);
}

export async function getTopRecognizers(orgId: number, limit = 10) {
  const [rows] = await getDB().raw<any>(
    `SELECT sender_id as user_id, COUNT(*) as kudos_count, COALESCE(SUM(points), 0) as points_given
     FROM kudos WHERE organization_id = ? AND is_anonymous = 0
     GROUP BY sender_id ORDER BY kudos_count DESC, sender_id ASC LIMIT ?`, [orgId, limit]);
  return attachProfiles(orgId, rows || []);
}

export async function getTopRecognized(orgId: number, limit = 10) {
  const [rows] = await getDB().raw<any>(
    `SELECT receiver_id as user_id, COUNT(*) as kudos_count, COALESCE(SUM(points), 0) as points_earned
     FROM kudos WHERE organization_id = ? GROUP BY receiver_id
     ORDER BY kudos_count DESC, receiver_id ASC LIMIT ?`, [orgId, limit]);
  return attachProfiles(orgId, rows || []);
}

export async function getBudgetUtilization(orgId: number) {
  const db = getDB();

  const [rows] = await db.raw<any>(
    `SELECT
       budget_type,
       period,
       SUM(total_amount) as total_allocated,
       SUM(spent_amount) as total_spent,
       SUM(remaining_amount) as total_remaining
     FROM recognition_budgets
     WHERE organization_id = ? AND is_active = 1
     GROUP BY budget_type, period`,
    [orgId],
  );

  const totalAllocated = (rows || []).reduce((sum: number, r: any) => sum + Number(r.total_allocated), 0);
  const totalSpent = (rows || []).reduce((sum: number, r: any) => sum + Number(r.total_spent), 0);

  return {
    byType: rows || [],
    totalAllocated,
    totalSpent,
    totalRemaining: totalAllocated - totalSpent,
    utilizationRate: totalAllocated > 0 ? Math.round((totalSpent / totalAllocated) * 100) : 0,
  };
}

// ---------------------------------------------------------------------------
// getManagerDashboard — recognition stats for a specific manager's team
// ---------------------------------------------------------------------------
export async function getManagerDashboard(orgId: number, managerId: number) {
  const users = (await getUserProfiles(orgId)).filter((u) => Number(u.status) === 1);
  const team = users.filter((u) => Number(u.reporting_manager_id) === managerId);
  const ids = new Set(team.map((u) => Number(u.id)));
  const [events] = await getDB().raw<any>(
    `SELECT sender_id, receiver_id, created_at FROM kudos WHERE organization_id = ?
     AND created_at >= DATE_SUB(CURDATE(), INTERVAL 6 MONTH)`, [orgId]);
  const now = new Date();
  const month = new Date(now.getFullYear(), now.getMonth(), 1);
  const threeMonths = new Date(now.getFullYear(), now.getMonth() - 3, now.getDate());
  const recent = (events || []).filter((k: any) => new Date(k.created_at) >= threeMonths);
  const monthly = (events || []).filter((k: any) => new Date(k.created_at) >= month);
  const touchesTeam = (k: any) => ids.has(Number(k.sender_id)) || ids.has(Number(k.receiver_id));
  const activeIds = new Set(users.map((u) => Number(u.id)));
  const orgEvents = recent.filter((k: any) => activeIds.has(Number(k.sender_id)) || activeIds.has(Number(k.receiver_id)));
  const trends = new Map<string, number>();
  for (const k of (events || []).filter(touchesTeam)) {
    const date = new Date(k.created_at);
    const period = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    trends.set(period, (trends.get(period) || 0) + 1);
  }
  return { teamSize: team.length,
    kudosGivenThisMonth: monthly.filter((k: any) => Number(k.sender_id) === managerId).length,
    teamKudosReceived: monthly.filter((k: any) => ids.has(Number(k.receiver_id))).length,
    engagementScore: team.length ? Math.round(recent.filter(touchesTeam).length / team.length / 3 * 10) / 10 : 0,
    orgAverageEngagement: users.length ? Math.round(orgEvents.length / users.length / 3 * 10) / 10 : 0,
    teamMembers: team.map((u) => ({ user_id: u.id, first_name: u.first_name, last_name: u.last_name,
      designation: u.designation, kudos_sent: monthly.filter((k: any) => Number(k.sender_id) === Number(u.id)).length,
      kudos_received: monthly.filter((k: any) => Number(k.receiver_id) === Number(u.id)).length,
    })).sort((a, b) => b.kudos_received - a.kudos_received),
    trends: Array.from(trends, ([period, kudos_count]) => ({ period, kudos_count })).sort((a, b) => a.period.localeCompare(b.period)) };
}

export async function getManagerComparison(orgId: number) {
  const users = (await getUserProfiles(orgId)).filter((u) => Number(u.status) === 1);
  const [events] = await getDB().raw<any>(
    `SELECT sender_id, receiver_id FROM kudos WHERE organization_id = ?
     AND created_at >= DATE_SUB(CURDATE(), INTERVAL 3 MONTH)`, [orgId]);
  return users.map((manager) => {
    const team = users.filter((u) => Number(u.reporting_manager_id) === Number(manager.id));
    const ids = new Set(team.map((u) => Number(u.id)));
    const count = (events || []).filter((k: any) => ids.has(Number(k.sender_id)) || ids.has(Number(k.receiver_id))).length;
    return { manager_id: manager.id, first_name: manager.first_name, last_name: manager.last_name,
      designation: manager.designation, team_size: team.length, team_kudos_3m: count,
      engagementScore: team.length ? Math.round(count / team.length / 3 * 10) / 10 : 0 };
  }).filter((m) => m.team_size > 0).sort((a, b) => b.engagementScore - a.engagementScore || Number(a.manager_id) - Number(b.manager_id))
    .map((m, i) => ({ ...m, rank: i + 1 }));
}

