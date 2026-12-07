import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { timingSafeEqual } from "node:crypto";
import { config } from "../../config";
import { AppError } from "../../utils/errors";
import {
  API_KEY_PREFIX,
  findValidApiKey,
  findUserById,
  findOrgById,
} from "../../db/empcloud";

export interface AuthPayload {
  // EmpCloud IDs (source of truth — bigint stored as number)
  empcloudUserId: number;
  empcloudOrgId: number;
  // Rewards profile ID (UUID in rewards DB, null if profile not yet created)
  rewardsProfileId: string | null;
  // User info from EmpCloud
  role: "super_admin" | "org_admin" | "hr_admin" | "hr_manager" | "employee";
  email: string;
  firstName: string;
  lastName: string;
  orgName: string;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

export function authenticate(req: Request, _res: Response, next: NextFunction) {
  // The dashboard service can only read aggregate widget data, never act as
  // an administrator on business endpoints.
  const internalService = req.headers["x-internal-service"];
  const internalSecret = req.headers["x-internal-secret"];
  const expectedSecret = process.env.INTERNAL_SERVICE_SECRET || "";
  if (internalService === "empcloud-dashboard") {
    const provided = typeof internalSecret === "string" ? Buffer.from(internalSecret) : Buffer.alloc(0);
    const expected = Buffer.from(expectedSecret);
    if (!expected.length || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
      return next(new AppError(401, "UNAUTHORIZED", "Invalid internal service credentials"));
    }
    const path = (req.originalUrl || req.url || "").split("?")[0];
    if (req.method !== "GET" || !["/api/v1/analytics/dashboard", "/api/v1/analytics/overview"].includes(path)) {
      return next(new AppError(403, "FORBIDDEN", "Internal service is not allowed on this endpoint"));
    }
    const orgId = Number(req.query.organization_id);
    if (Number.isSafeInteger(orgId) && orgId > 0) {
      req.user = {
        empcloudUserId: 0,
        empcloudOrgId: orgId,
        rewardsProfileId: null,
        role: "employee",
        email: "system@empcloud.internal",
        firstName: "System",
        lastName: "Service",
        orgName: "System",
      };
      return next();
    }
    return next(new AppError(400, "INVALID_ORGANIZATION", "A valid organization_id is required"));
  }

  const header = req.headers.authorization;
  if (!header?.startsWith("Bearer ")) {
    return next(new AppError(401, "UNAUTHORIZED", "Missing or invalid authorization header"));
  }

  const token = header.slice(7);

  // Shared API-key path — an `empc_` token is an opaque key minted in EmpCloud,
  // not a JWT. Validate it against the shared EmpCloud `api_keys` table and
  // build the same AuthPayload an SSO login would, so the role-based
  // authorize() checks downstream work unchanged.
  if (typeof token === "string" && token.startsWith(API_KEY_PREFIX)) {
    void authenticateApiKey(token, req, next);
    return;
  }

  try {
    const payload = jwt.verify(token, config.jwt.secret, { algorithms: ["HS256"] }) as AuthPayload;
    if (!payload || typeof payload !== "object") return next(new AppError(401, "INVALID_TOKEN", "Invalid access token claims"));
    // Issue #21 — Tokens minted by EmpCloud SSO carry empcloudOrgId /
    // empcloudUserId as strings (mysql2 returns BIGINT as string when the
    // EmpCloud server signs the payload, jsonwebtoken preserves it). Every
    // downstream service then does `entity.organization_id !== orgId`,
    // which evaluates 1 !== "1" === true and throws NotFoundError. The
    // list endpoints work because knex passes the value to MySQL which
    // auto-coerces. Coerce here once so downstream code can keep using
    // strict equality.
    if (payload.empcloudOrgId != null) {
      (payload as any).empcloudOrgId = Number(payload.empcloudOrgId);
    }
    if (payload.empcloudUserId != null) {
      (payload as any).empcloudUserId = Number(payload.empcloudUserId);
    }
    if (typeof payload.role !== "string") {
      return next(new AppError(401, "INVALID_TOKEN", "Invalid access token claims"));
    }
    payload.role = mapEmpCloudRole(payload.role);
    if (!Number.isSafeInteger(payload.empcloudUserId) || payload.empcloudUserId <= 0 ||
        !Number.isSafeInteger(payload.empcloudOrgId) || payload.empcloudOrgId <= 0 ||
        !["super_admin", "org_admin", "hr_admin", "hr_manager", "employee"].includes(payload.role)) {
      return next(new AppError(401, "INVALID_TOKEN", "Invalid access token claims"));
    }
    req.user = payload;
    next();
  } catch (err: any) {
    if (err.name === "TokenExpiredError") {
      return next(new AppError(401, "TOKEN_EXPIRED", "Access token has expired"));
    }
    return next(new AppError(401, "INVALID_TOKEN", "Invalid access token"));
  }
}

/**
 * Map an EmpCloud role string to an emp-rewards role. Mirrors the SSO login
 * mapping: HR-side admins keep elevated scope, everyone else is an employee.
 */
export function mapEmpCloudRole(role: string): AuthPayload["role"] {
  const roleMap: Record<string, AuthPayload["role"]> = {
    super_admin: "super_admin",
    org_admin: "org_admin",
    hr_admin: "hr_admin",
    admin: "hr_admin",
    hr_manager: "hr_manager",
    manager: "employee",
    employee: "employee",
  };
  return roleMap[role?.toLowerCase()] || "employee";
}

/**
 * Validate a shared EmpCloud API key and populate req.user. The key mirrors the
 * owner admin (resolved live from EmpCloud), so deactivating the user or
 * revoking the key kills access immediately. Any failure resolves to a 401 via
 * next() — never throws into the event loop.
 */
async function authenticateApiKey(rawKey: string, req: Request, next: NextFunction): Promise<void> {
  try {
    const key = await findValidApiKey(rawKey);
    if (!key) {
      return next(new AppError(401, "INVALID_API_KEY", "Invalid or expired API key"));
    }

    const ecUser = await findUserById(key.user_id);
    if (!ecUser || ecUser.status !== 1) {
      return next(new AppError(401, "INVALID_API_KEY", "API key owner not found or inactive"));
    }

    if (Number(key.organization_id) !== Number(ecUser.organization_id)) {
      return next(new AppError(401, "INVALID_API_KEY", "API key tenant binding is invalid"));
    }

    const ecOrg = await findOrgById(ecUser.organization_id);
    if (!ecOrg || !ecOrg.is_active) {
      return next(new AppError(401, "INVALID_API_KEY", "API key organization is inactive"));
    }

    req.user = {
      empcloudUserId: Number(ecUser.id),
      empcloudOrgId: Number(ecUser.organization_id),
      rewardsProfileId: null,
      role: mapEmpCloudRole(ecUser.role),
      email: ecUser.email,
      firstName: ecUser.first_name,
      lastName: ecUser.last_name,
      orgName: ecOrg?.name ?? "",
    };
    next();
  } catch {
    next(new AppError(401, "API_KEY_AUTH_FAILED", "API key validation failed"));
  }
}

export function authorize(...roles: AuthPayload["role"][]) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(new AppError(401, "UNAUTHORIZED", "Not authenticated"));
    }
    if (roles.length > 0 && !roles.includes(req.user.role)) {
      return next(
        new AppError(403, "FORBIDDEN", "You do not have permission to perform this action"),
      );
    }
    next();
  };
}
