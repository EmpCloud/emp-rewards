import { beforeEach, afterEach, expect, it, vi } from "vitest";
const mocks = vi.hoisted(() => ({ raw: vi.fn(), findById: vi.fn(), create: vi.fn(), profiles: vi.fn(), departments: vi.fn() }));
vi.mock("../db/adapters", () => ({ getDB: () => mocks }));
vi.mock("./user-profiles", async (original) => ({ ...(await original<any>()), getUserProfiles: mocks.profiles,
  attachProfiles: async (_org: number, rows: any[]) => rows.map((r) => ({ ...r, first_name: "Employee" })),
}));
vi.mock("../db/empcloud", () => ({ getEmpCloudDB: () => () => ({ where: () => ({ select: mocks.departments }) }) }));
import { getTodayCelebrations, getUpcomingCelebrations } from "./celebration/celebration.service";
import { getLeaderboard, getMyRank } from "./leaderboard/leaderboard.service";
import { getDepartmentParticipation, getManagerDashboard, getManagerComparison } from "./analytics/analytics.service";
import { effectiveChallengeStatus, getChallenge, getChallengeLeaderboard, joinChallenge } from "./challenge/challenge.service";

beforeEach(() => {
  vi.resetAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-12-11T12:00:00Z"));
  mocks.profiles.mockResolvedValue([
    { id: 1, first_name: "Manager", status: 1, department_id: 5, reporting_manager_id: null },
    { id: 2, first_name: "Employee", status: 1, department_id: 5, reporting_manager_id: 1 },
    { id: 3, first_name: "Inactive", status: 2, department_id: 5, reporting_manager_id: 1 },
  ]);
  mocks.raw.mockResolvedValue([[], []]);
  mocks.departments.mockResolvedValue([{ id: 5, name: "Engineering" }]);
});
afterEach(() => vi.useRealTimers());

it("loads celebrations with a rewards-only query and attaches identity separately", async () => {
  mocks.raw.mockResolvedValue([[{ id: "birthday", user_id: 2 }]]);
  expect((await getTodayCelebrations(7))[0].first_name).toBe("Employee");
  await getUpcomingCelebrations(7);
  expect(mocks.raw.mock.calls.every(([sql]) => !sql.includes("empcloud."))).toBe(true);
  expect(mocks.raw.mock.calls.every(([, params]) => params[0] === 7)).toBe(true);
});

it("keeps period ranks, active participants, and personal rank consistent", async () => {
  mocks.raw.mockResolvedValue([[
    { user_id: 3, total_points: 1000, kudos_received: 20, kudos_sent: 0, badges_earned: 0 },
    { user_id: 2, total_points: "50", kudos_received: 3, kudos_sent: 2, badges_earned: 1 },
    { user_id: 1, total_points: 10, kudos_received: 0, kudos_sent: 1, badges_earned: 0 },
  ]]);
  const result = await getLeaderboard(7, "monthly", "2026-12", { page: 1, perPage: 1 });
  expect(result).toMatchObject({ total: 2, totalPages: 2 });
  expect(result.entries[0]).toMatchObject({ user_id: 2, rank: 1, total_points: 50 });
  expect(await getMyRank(7, 2, "monthly", "2026-12")).toMatchObject({ rank: 1, kudos_received: 3, kudos_sent: 2, totalParticipants: 2 });
  expect(mocks.raw.mock.calls.every(([sql]) => !sql.includes("empcloud."))).toBe(true);
  expect(mocks.profiles).toHaveBeenCalledWith(7, [3, 2, 1]);
});

it("counts department members and distinct kudos without duplicate internal events", async () => {
  mocks.raw.mockResolvedValue([[{ id: "k1", sender_id: 1, receiver_id: 2 }]]);
  expect(await getDepartmentParticipation(7)).toEqual([expect.objectContaining({
    department_name: "Engineering", total_employees: 2, active_participants: 2, participationRate: 100, total_kudos: 1,
  })]);
});

it("uses reporting_manager_id and counts each team event once", async () => {
  mocks.raw.mockResolvedValue([[{ sender_id: 1, receiver_id: 2, created_at: "2026-12-10T00:00:00Z" }]]);
  expect(await getManagerDashboard(7, 1)).toMatchObject({ teamSize: 1, kudosGivenThisMonth: 1, teamKudosReceived: 1 });
  expect(await getManagerComparison(7)).toEqual([expect.objectContaining({ manager_id: 1, team_size: 1, team_kudos_3m: 1, rank: 1 })]);
});

it("loads existing challenge participants without joining the identity schema", async () => {
  mocks.findById.mockResolvedValue({ id: "c1", organization_id: 7, status: "active", start_date: "2026-12-01", end_date: "2026-12-31" });
  mocks.raw.mockResolvedValue([[{ user_id: 2 }]]);
  expect((await getChallenge(7, "c1")).participants[0].first_name).toBe("Employee");
  expect((await getChallengeLeaderboard(7, "c1"))[0].first_name).toBe("Employee");
  expect(mocks.raw.mock.calls.every(([sql]) => !sql.includes("empcloud."))).toBe(true);
});

it("keeps inclusive end dates, ended state, and final states distinct", () => {
  const challenge = { status: "active" as const, start_date: "2026-12-01", end_date: "2026-12-11" };
  expect(effectiveChallengeStatus(challenge)).toBe("active");
  expect(effectiveChallengeStatus({ ...challenge, end_date: "2026-05-23" })).toBe("ended");
  expect(effectiveChallengeStatus({ ...challenge, start_date: "2026-12-12" })).toBe("upcoming");
  expect(effectiveChallengeStatus({ ...challenge, status: "completed" })).toBe("completed");
  expect(effectiveChallengeStatus({ ...challenge, status: "cancelled" })).toBe("cancelled");
});

it("blocks joins to expired challenges even when the saved status is active", async () => {
  mocks.findById.mockResolvedValue({ id: "old", organization_id: 7, status: "active", start_date: "2026-05-01", end_date: "2026-05-23" });
  await expect(joinChallenge(7, "old", 2)).rejects.toThrow("no longer accepting");
  expect(mocks.create).not.toHaveBeenCalled();
});
