// ============================================================================
// AUTH SERVICE
// Handles login, registration, and token refresh for EMP Rewards.
// Users are stored in the EmpCloud master database.
// ============================================================================

import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { config } from "../../config";
import { logger } from "../../utils/logger";
import {
  findUserByEmail,
  findUserById,
  findOrgById,
  createOrganization,
  createUser,
} from "../../db/empcloud";
import { UnauthorizedError, ConflictError } from "../../utils/errors";
import { mapEmpCloudRole, type AuthPayload } from "../../api/middleware/auth.middleware";

interface LoginResult {
  user: {
    empcloudUserId: number;
    empcloudOrgId: number;
    rewardsProfileId: string | null;
    role: string;
    email: string;
    firstName: string;
    lastName: string;
    orgName: string;
  };
  tokens: {
    accessToken: string;
    refreshToken: string;
  };
}

interface RegisterData {
  orgName: string;
  firstName: string;
  lastName: string;
  email: string;
  password: string;
  country?: string;
}

function signAccessToken(payload: AuthPayload): string {
  return jwt.sign(payload, config.jwt.secret, {
    expiresIn: config.jwt.accessExpiry as any,
  });
}

function signRefreshToken(userId: number): string {
  return jwt.sign({ userId, type: "refresh" }, config.jwt.secret, {
    expiresIn: config.jwt.refreshExpiry as any,
  });
}

export async function login(email: string, password: string): Promise<LoginResult> {
  const user = await findUserByEmail(email);
  if (!user) {
    throw new UnauthorizedError("Invalid email or password");
  }

  if (!user.password) {
    throw new UnauthorizedError("Password not set for this account");
  }

  const valid = await bcrypt.compare(password, user.password);
  if (!valid) {
    throw new UnauthorizedError("Invalid email or password");
  }

  const org = await findOrgById(user.organization_id);
  if (!org || !org.is_active) {
    throw new UnauthorizedError("Organization is inactive");
  }

  const payload: AuthPayload = {
    empcloudUserId: user.id,
    empcloudOrgId: user.organization_id,
    rewardsProfileId: null,
    role: mapEmpCloudRole(user.role),
    email: user.email,
    firstName: user.first_name,
    lastName: user.last_name,
    orgName: org.name,
  };

  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(user.id);

  logger.info(`User logged in: ${user.email} (org: ${org.name})`);

  return {
    user: payload,
    tokens: { accessToken, refreshToken },
  };
}

export async function register(data: RegisterData): Promise<LoginResult> {
  const existing = await findUserByEmail(data.email);
  if (existing) {
    throw new ConflictError("A user with this email already exists");
  }

  const passwordHash = await bcrypt.hash(data.password, 12);

  const org = await createOrganization({
    name: data.orgName,
    country: data.country || "IN",
  });

  const user = await createUser({
    organization_id: org.id,
    first_name: data.firstName,
    last_name: data.lastName,
    email: data.email,
    password: passwordHash,
    role: "hr_admin",
  });

  const payload: AuthPayload = {
    empcloudUserId: user.id,
    empcloudOrgId: org.id,
    rewardsProfileId: null,
    role: mapEmpCloudRole(user.role),
    email: user.email,
    firstName: user.first_name,
    lastName: user.last_name,
    orgName: org.name,
  };

  const accessToken = signAccessToken(payload);
  const refreshToken = signRefreshToken(user.id);

  logger.info(`New organization registered: ${org.name} by ${user.email}`);

  return {
    user: payload,
    tokens: { accessToken, refreshToken },
  };
}

/**
 * SSO login: exchange an EMP Cloud RS256 JWT for a Rewards-specific HS256 JWT.
 * Verify the provider signature and the live, tenant-bound OAuth token record
 * before issuing Rewards tokens. Missing configuration or DB failures fail closed.
 */
export async function ssoLogin(empcloudToken: string): Promise<LoginResult> {
  if (!config.sso?.publicKey) throw new UnauthorizedError("SSO is not configured");
  let decoded: jwt.JwtPayload;
  try {
    const verified = jwt.verify(empcloudToken, config.sso.publicKey, {
      algorithms: ["RS256"], issuer: config.sso.issuer,
    });
    if (!verified || typeof verified !== "object") throw new Error("Invalid claims");
    decoded = verified;
  } catch {
    throw new UnauthorizedError("Invalid or expired SSO token");
  }
  const userId = Number(decoded.sub);
  const orgId = Number(decoded.org_id);
  if (!Number.isSafeInteger(userId) || userId <= 0 ||
      !Number.isSafeInteger(orgId) || orgId <= 0 ||
      typeof decoded.jti !== "string" || !decoded.jti ||
      decoded.client_id !== config.sso.clientId ||
      !Number.isFinite(decoded.exp) || decoded.exp! <= Date.now() / 1000) {
    throw new UnauthorizedError("Invalid SSO claims");
  }
  const { getEmpCloudDB } = await import("../../db/empcloud");
  try {
    const tokenRow = await getEmpCloudDB()("oauth_access_tokens")
      .where({ jti: decoded.jti, user_id: userId, organization_id: orgId, client_id: config.sso.clientId })
      .whereNull("revoked_at")
      .where("expires_at", ">", new Date())
      .first();
    if (!tokenRow) {
      throw new UnauthorizedError("Invalid or expired SSO token");
    }
  } catch (err: any) {
    if (err instanceof UnauthorizedError) throw err;
    throw new UnauthorizedError("Unable to validate SSO session");
  }

  const user = await findUserById(userId);
  if (!user || user.status !== 1 || Number(user.organization_id) !== orgId) {
    throw new UnauthorizedError("User not found or inactive");
  }

  const org = await findOrgById(user.organization_id);
  if (!org || !org.is_active) {
    throw new UnauthorizedError("Organization is inactive");
  }

  const payload: AuthPayload = {
    empcloudUserId: user.id,
    empcloudOrgId: user.organization_id,
    rewardsProfileId: null,
    role: mapEmpCloudRole(user.role),
    email: user.email,
    firstName: user.first_name,
    lastName: user.last_name,
    orgName: org.name,
  };

  const accessToken = signAccessToken(payload);
  const refreshTokenValue = signRefreshToken(user.id);

  logger.info(`SSO login: ${user.email} (org: ${org.name})`);

  return {
    user: payload,
    tokens: { accessToken, refreshToken: refreshTokenValue },
  };
}

export async function refreshToken(token: string): Promise<{ accessToken: string; refreshToken: string }> {
  let decoded: any;
  try {
    decoded = jwt.verify(token, config.jwt.secret, { algorithms: ["HS256"] });
  } catch {
    throw new UnauthorizedError("Invalid or expired refresh token");
  }

  if (decoded.type !== "refresh") {
    throw new UnauthorizedError("Invalid token type");
  }

  const user = await findUserById(decoded.userId);
  if (!user || user.status !== 1) {
    throw new UnauthorizedError("User not found or inactive");
  }

  const org = await findOrgById(user.organization_id);
  if (!org || !org.is_active) {
    throw new UnauthorizedError("Organization is inactive");
  }

  const payload: AuthPayload = {
    empcloudUserId: user.id,
    empcloudOrgId: user.organization_id,
    rewardsProfileId: null,
    role: mapEmpCloudRole(user.role),
    email: user.email,
    firstName: user.first_name,
    lastName: user.last_name,
    orgName: org.name,
  };

  const newAccessToken = signAccessToken(payload);
  const newRefreshToken = signRefreshToken(user.id);

  return { accessToken: newAccessToken, refreshToken: newRefreshToken };
}
