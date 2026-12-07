import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateKeyPairSync } from "node:crypto";
import jwt from "jsonwebtoken";
import { createRewardSchema, createBadgeSchema, createNominationProgramSchema, sendKudosSchema } from "@emp-rewards/shared";

const mocks = vi.hoisted(() => ({
  config: { jwt: { secret: "test-only-rewards-secret", accessExpiry: "15m", refreshExpiry: "7d" },
    sso: { publicKey: "", issuer: "https://identity.example.test", clientId: "emp-rewards" } },
  findUserById: vi.fn(), findOrgById: vi.fn(), getEmpCloudDB: vi.fn(), findValidApiKey: vi.fn(),
  query: { where: vi.fn(), whereNull: vi.fn(), first: vi.fn() },
}));
vi.mock("../config", () => ({ config: mocks.config }));
vi.mock("../utils/logger", () => ({ logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() } }));
vi.mock("../db/empcloud", () => ({
  API_KEY_PREFIX: "empc_", findValidApiKey: mocks.findValidApiKey,
  findUserById: mocks.findUserById, findOrgById: mocks.findOrgById,
  getEmpCloudDB: mocks.getEmpCloudDB, findUserByEmail: vi.fn(), createOrganization: vi.fn(), createUser: vi.fn(),
}));
import { ssoLogin } from "../services/auth/auth.service";
import { authenticate } from "../api/middleware/auth.middleware";
import { isAllowedOrigin } from "../config/origins";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const claims = { sub: "7", org_id: 1, client_id: "emp-rewards", jti: "test-session-id" };
function providerToken(overrides = {}, expiresIn = "5m") {
  return jwt.sign({ ...claims, ...overrides }, keys.privateKey, {
    algorithm: "RS256", issuer: mocks.config.sso.issuer, expiresIn: expiresIn as any,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.config.sso.publicKey = keys.publicKey.export({ type: "spki", format: "pem" }).toString();
  mocks.query.where.mockReturnThis(); mocks.query.whereNull.mockReturnThis();
  mocks.query.first.mockResolvedValue({ user_id: 7, organization_id: 1 });
  mocks.getEmpCloudDB.mockReturnValue(vi.fn(() => mocks.query));
  mocks.findUserById.mockResolvedValue({ id: 7, organization_id: 1, status: 1, role: "org_admin" });
  mocks.findOrgById.mockResolvedValue({ id: 1, is_active: true });
  mocks.findValidApiKey.mockResolvedValue({ user_id: 7, organization_id: 1 });
});

describe("SSO verification", () => {
  it("accepts a signed, unexpired, client-bound token with an active OAuth record", async () => {
    const result = await ssoLogin(providerToken());
    expect(result.user.empcloudUserId).toBe(7);
    expect(mocks.query.where).toHaveBeenCalledWith(expect.objectContaining({
      user_id: 7, organization_id: 1, client_id: "emp-rewards", jti: claims.jti,
    }));
    expect(mocks.query.whereNull).toHaveBeenCalledWith("revoked_at");
    expect(mocks.query.where).toHaveBeenCalledWith("expires_at", ">", expect.any(Date));
  });
  it("rejects unsigned identity assertions before looking up a user", async () => {
    await expect(ssoLogin(jwt.sign(claims, "", { algorithm: "none" }))).rejects.toThrow("Invalid or expired SSO token");
    expect(mocks.findUserById).not.toHaveBeenCalled();
  });
  it("rejects HS256 tokens", async () => {
    await expect(ssoLogin(jwt.sign(claims, "attacker-secret"))).rejects.toThrow("Invalid or expired SSO token");
  });
  it("rejects expired tokens without a grace period", async () => {
    await expect(ssoLogin(providerToken({}, "-1s"))).rejects.toThrow("Invalid or expired SSO token");
  });
  it.each([{ client_id: "other-module" }, { jti: "" }, { org_id: 0 }])("rejects invalid claims %j", async (override) => {
    await expect(ssoLogin(providerToken(override))).rejects.toThrow("Invalid SSO claims");
  });
  it("rejects an unavailable OAuth database", async () => {
    mocks.getEmpCloudDB.mockImplementationOnce(() => { throw new Error("offline"); });
    await expect(ssoLogin(providerToken())).rejects.toThrow("Unable to validate SSO session");
  });
  it("rejects revoked or missing OAuth records", async () => {
    mocks.query.first.mockResolvedValueOnce(null);
    await expect(ssoLogin(providerToken())).rejects.toThrow("Invalid or expired SSO token");
  });
  it("rejects a token for a different organization than its user", async () => {
    mocks.findUserById.mockResolvedValueOnce({ id: 7, organization_id: 2, status: 1 });
    await expect(ssoLogin(providerToken())).rejects.toThrow("User not found or inactive");
  });
  it("fails closed when the verification key is missing", async () => {
    mocks.config.sso.publicKey = "";
    await expect(ssoLogin(providerToken())).rejects.toThrow("SSO is not configured");
  });
});

describe("access token and service restrictions", () => {
  const req = (overrides = {}) => ({ headers: {}, query: {}, method: "GET", originalUrl: "/api/v1/rewards", ...overrides });
  it("does not accept URL query tokens", () => {
    const next = vi.fn();
    authenticate(req({ query: { token: "secret" } }) as any, {} as any, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 401 }));
  });
  it("does not accept refresh tokens as access tokens", () => {
    const next = vi.fn();
    const token = jwt.sign({ userId: 7, type: "refresh" }, mocks.config.jwt.secret);
    authenticate(req({ headers: { authorization: `Bearer ${token}` } }) as any, {} as any, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: "INVALID_TOKEN" }));
  });
  it("normalizes legacy string IDs and manager roles without granting admin access", () => {
    const next = vi.fn();
    const token = jwt.sign({ empcloudUserId: "7", empcloudOrgId: "1", role: "manager" }, mocks.config.jwt.secret);
    const request = req({ headers: { authorization: `Bearer ${token}` } });
    authenticate(request as any, {} as any, next);
    expect(next).toHaveBeenCalledWith();
    expect((request as any).user).toMatchObject({ empcloudUserId: 7, empcloudOrgId: 1, role: "employee" });
  });
  it("preserves shared API-key authentication", async () => {
    const next = vi.fn();
    const request = req({ headers: { authorization: "Bearer empc_test_key" } });
    authenticate(request as any, {} as any, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledWith());
    expect((request as any).user.empcloudUserId).toBe(7);
  });
  it("rejects API keys whose owner changed organization", async () => {
    mocks.findValidApiKey.mockResolvedValueOnce({ user_id: 7, organization_id: 2 });
    const next = vi.fn();
    authenticate(req({ headers: { authorization: "Bearer empc_test_key" } }) as any, {} as any, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: "INVALID_API_KEY" })));
  });
  it("rejects API keys for inactive organizations", async () => {
    mocks.findOrgById.mockResolvedValueOnce({ id: 1, is_active: false });
    const next = vi.fn();
    authenticate(req({ headers: { authorization: "Bearer empc_test_key" } }) as any, {} as any, next);
    await vi.waitFor(() => expect(next).toHaveBeenCalledWith(expect.objectContaining({ code: "INVALID_API_KEY" })));
  });
  it("restricts internal credentials to aggregate GET endpoints", () => {
    vi.stubEnv("INTERNAL_SERVICE_SECRET", "test-internal-secret");
    try {
      for (const override of [
        { method: "POST", originalUrl: "/api/v1/rewards" },
        { method: "GET", originalUrl: "/api/v1/settings" },
      ]) {
        const next = vi.fn();
        authenticate(req({ ...override, query: { organization_id: "1" }, headers: {
          "x-internal-service": "empcloud-dashboard", "x-internal-secret": "test-internal-secret",
        } }) as any, {} as any, next);
        expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 403 }));
      }
    } finally { vi.unstubAllEnvs(); }
  });
});

describe("catalog and recognition input", () => {
  it("rejects whitespace-only names and messages", () => {
    expect(createRewardSchema.safeParse({ name: "  ", category: "gift_card", points_cost: 10 }).success).toBe(false);
    expect(createBadgeSchema.safeParse({ name: "  ", criteria_type: "manual" }).success).toBe(false);
    expect(sendKudosSchema.safeParse({ receiver_id: 7, message: " \n " }).success).toBe(false);
    expect(createNominationProgramSchema.safeParse({ name: " ", frequency: "monthly", start_date: "2026-12-01" }).success).toBe(false);
  });
  it.each(["javascript:alert(1)", "data:image/svg+xml,<svg/>", "not a URL"])("rejects unsafe image URLs %s", (image_url) => {
    expect(createRewardSchema.safeParse({ name: "Reward", category: "gift_card", points_cost: 10, image_url }).success).toBe(false);
  });
  it("trims valid names", () => {
    expect(createRewardSchema.parse({ name: "  Coffee voucher  ", category: "gift_card", points_cost: 10 }).name).toBe("Coffee voucher");
  });
});

describe("origin checks", () => {
  it.each(["http://localhost.evil.test", "http://127.0.0.1.evil.test", "https://app.empcloud.com.evil.test", "https://app.empcloud.com/path", "null"])("rejects deceptive origins %s", (origin) => {
    expect(isAllowedOrigin(origin, "development", "http://localhost:5180")).toBe(false);
  });
  it("allows real local origins only during development", () => {
    expect(isAllowedOrigin("http://localhost:5180", "development", "")).toBe(true);
    expect(isAllowedOrigin("http://localhost:5180", "production", "https://rewards.empcloud.com")).toBe(false);
    expect(isAllowedOrigin("https://app.empcloud.com", "production", "")).toBe(true);
  });
});
