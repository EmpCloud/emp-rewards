import { getEmpCloudDB } from "../db/empcloud";

export interface UserProfile {
  id: number;
  first_name: string;
  last_name: string;
  email: string;
  designation: string | null;
  department_id: number | null;
  reporting_manager_id: number | null;
  status: number;
}

// Identity data can live on a different host and schema from Rewards.
// Never join it through the Rewards connection or assume a database name.
export async function getUserProfiles(orgId: number, ids?: number[]): Promise<UserProfile[]> {
  if (ids && ids.length === 0) return [];
  let query = getEmpCloudDB()("users").where({ organization_id: orgId });
  if (ids) query = query.whereIn("id", [...new Set(ids.map(Number))]);
  return query.select("id", "first_name", "last_name", "email", "designation",
    "department_id", "reporting_manager_id", "status");
}

export async function attachProfiles<T extends Record<string, any>>(
  orgId: number, rows: T[], key = "user_id",
): Promise<Array<T & Partial<Omit<UserProfile, "id" | "status" | "reporting_manager_id">>>> {
  const profiles = await getUserProfiles(orgId, rows.map((row) => Number(row[key])));
  const byId = new Map(profiles.map((profile) => [Number(profile.id), profile]));
  return rows.map((row) => {
    const profile = byId.get(Number(row[key]));
    return { ...row, ...(profile ? {
      first_name: profile.first_name, last_name: profile.last_name,
      email: profile.email, designation: profile.designation, department_id: profile.department_id,
    } : {}) };
  });
}
