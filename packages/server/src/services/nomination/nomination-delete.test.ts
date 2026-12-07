import { beforeEach, describe, expect, it, vi } from "vitest";
import { deleteProgram } from "./nomination.service";
import { authorize } from "../../api/middleware/auth.middleware";

const db = vi.hoisted(() => ({ deleteMany: vi.fn() }));
vi.mock("../../db/adapters", () => ({ getDB: () => db }));

beforeEach(() => vi.clearAllMocks());

describe("permanent program deletion", () => {
  it("restricts deletion to the requesting organization", async () => {
    db.deleteMany.mockResolvedValue(1);
    await deleteProgram(12, "program-id");
    expect(db.deleteMany).toHaveBeenCalledTimes(1);
    expect(db.deleteMany).toHaveBeenCalledWith("nomination_programs", {
      id: "program-id", organization_id: 12,
    });
  });

  it("reports missing and other-tenant programs as not found", async () => {
    db.deleteMany.mockResolvedValue(0);
    await expect(deleteProgram(99, "other-tenant-program")).rejects.toMatchObject({ statusCode: 404 });
  });

  it("propagates database failures", async () => {
    db.deleteMany.mockRejectedValue(new Error("database unavailable"));
    await expect(deleteProgram(12, "program-id")).rejects.toThrow("database unavailable");
  });
});

describe("program deletion permissions", () => {
  const guard = authorize("org_admin", "hr_admin", "super_admin");
  it.each(["org_admin", "hr_admin", "super_admin"])("allows %s", (role) => {
    const next = vi.fn();
    guard({ user: { role } } as any, {} as any, next);
    expect(next).toHaveBeenCalledWith();
  });
  it.each(["employee", "hr_manager", "manager"])("rejects %s", (role) => {
    const next = vi.fn();
    guard({ user: { role } } as any, {} as any, next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 403 }));
  });
});
