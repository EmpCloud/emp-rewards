import { describe, it, expect, vi, beforeEach } from "vitest";

// ---------------------------------------------------------------------------
// Mock DB adapter
// ---------------------------------------------------------------------------

const mockDB = {
  create: vi.fn(),
  findOne: vi.fn(),
  findMany: vi.fn(),
  findById: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  transaction: vi.fn(),
  delete: vi.fn(),
  deleteMany: vi.fn(),
  count: vi.fn(),
  raw: vi.fn(),
};

vi.mock("../../db/adapters", () => ({
  getDB: () => mockDB,
}));

// Mock the EmpCloud (master) DB used by kudos name-enrichment. The list/get
// functions resolve sender/receiver ids to names via
// empDb("users").whereIn(...).select(...); return a chainable builder that
// yields no rows by default — names stay undefined and the UI falls back to
// "User #<id>", which is fine for these unit tests.
const mockEmpUsers: any[] = [];
const empQueryBuilder: any = {
  whereIn: vi.fn(() => empQueryBuilder),
  select: vi.fn(() => Promise.resolve(mockEmpUsers)),
};
vi.mock("../../db/empcloud", () => ({
  getEmpCloudDB: () => () => empQueryBuilder,
  findUserById: vi.fn(async () => ({ id: 20, organization_id: 1, status: 1 })),
}));

vi.mock("../../utils/logger", () => ({
  logger: { info: vi.fn(), error: vi.fn(), warn: vi.fn() },
}));


// Mock dependent services
vi.mock("../points/points.service", () => ({
  earnPoints: vi.fn().mockResolvedValue({ id: "txn-1" }),
  spendPoints: vi.fn().mockResolvedValue({ id: "txn-2" }),
}));

vi.mock("../slack/slack.service", () => ({
  sendKudosNotification: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../teams/teams.service", () => ({
  sendKudosToTeams: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../push/push.service", () => ({
  notifyKudosReceived: vi.fn().mockResolvedValue(undefined),
}));

vi.mock("../milestone/milestone.service", () => ({
  checkMilestones: vi.fn().mockResolvedValue([]),
}));

import { sendKudos, listKudos, deleteKudos, editKudos, addReaction } from "./kudos.service";
import * as pointsService from "../points/points.service";
import { findUserById } from "../../db/empcloud";

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const ORG_ID = 1;
const SENDER_ID = 10;
const RECEIVER_ID = 20;

describe("editKudos ownership", () => {
  beforeEach(() => vi.clearAllMocks());

  it("updates only the sender's message without awarding points again", async () => {
    mockDB.findOne.mockResolvedValue(makeKudos());
    await editKudos(ORG_ID, "kudos-1", SENDER_ID, "Updated thanks");
    expect(mockDB.findOne).toHaveBeenCalledWith("kudos", { id: "kudos-1", organization_id: ORG_ID });
    expect(mockDB.updateMany).toHaveBeenCalledWith("kudos", {
      id: "kudos-1", organization_id: ORG_ID, sender_id: SENDER_ID,
    }, { message: "Updated thanks" });
    expect(pointsService.earnPoints).not.toHaveBeenCalled();
    expect(pointsService.spendPoints).not.toHaveBeenCalled();
  });

  it("rejects a recipient or administrator who is not the sender", async () => {
    mockDB.findOne.mockResolvedValue(makeKudos());
    await expect(editKudos(ORG_ID, "kudos-1", RECEIVER_ID, "Changed")).rejects.toThrow("Only the sender");
    expect(mockDB.updateMany).not.toHaveBeenCalled();
  });

  it("rejects missing or other-organization kudos", async () => {
    mockDB.findOne.mockResolvedValue(null);
    await expect(editKudos(99, "kudos-1", SENDER_ID, "Changed")).rejects.toThrow("not found");
    expect(mockDB.updateMany).not.toHaveBeenCalled();
  });

  it("never edits system kudos", async () => {
    mockDB.findOne.mockResolvedValue(makeKudos({ sender_id: 0 }));
    await expect(editKudos(ORG_ID, "kudos-1", 0, "Changed")).rejects.toThrow("Only the sender");
    expect(mockDB.updateMany).not.toHaveBeenCalled();
  });
});

function makeKudos(overrides: Record<string, any> = {}) {
  return {
    id: "kudos-1",
    organization_id: ORG_ID,
    sender_id: SENDER_ID,
    receiver_id: RECEIVER_ID,
    category_id: null,
    message: "You did an amazing job!",
    points: 10,
    visibility: "public",
    feedback_type: "kudos",
    is_anonymous: false,
    created_at: new Date(),
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe("kudos.service", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // -------------------------------------------------------------------------
  // sendKudos
  // -------------------------------------------------------------------------
  describe("sendKudos", () => {
    it("rejects a recipient from another organization before writing or crediting points", async () => {
      mockDB.findOne.mockResolvedValue(null);
      vi.mocked(findUserById).mockResolvedValueOnce({ organization_id: 2, status: 1 } as any);
      await expect(sendKudos(ORG_ID, SENDER_ID, { receiver_id: RECEIVER_ID, message: "Thanks" })).rejects.toThrow("in your organization");
      expect(mockDB.create).not.toHaveBeenCalled();
      expect(pointsService.earnPoints).not.toHaveBeenCalled();
    });
    it("rejects caller-controlled point inflation", async () => {
      mockDB.findOne.mockResolvedValue({ points_per_kudos: 10 });
      await expect(sendKudos(ORG_ID, SENDER_ID, { receiver_id: RECEIVER_ID, message: "Thanks", points: 1000000 })).rejects.toThrow("allowance");
      expect(mockDB.create).not.toHaveBeenCalled();
    });
    it("rejects categories belonging to a different organization", async () => {
      mockDB.findOne.mockResolvedValue({ points_per_kudos: 10 });
      mockDB.findById.mockResolvedValueOnce({ organization_id: 2, points_multiplier: 10 });
      await expect(sendKudos(ORG_ID, SENDER_ID, { receiver_id: RECEIVER_ID, message: "Thanks", category_id: "foreign-category" })).rejects.toThrow("active category in your organization");
      expect(mockDB.create).not.toHaveBeenCalled();
    });
    it("does not award a sender bonus for zero-point recognition", async () => {
      mockDB.findOne.mockResolvedValue(null);
      mockDB.create.mockResolvedValue(makeKudos({ points: 0 }));
      await sendKudos(ORG_ID, SENDER_ID, { receiver_id: RECEIVER_ID, message: "Thanks", points: 0 });
      expect(pointsService.earnPoints).not.toHaveBeenCalled();
    });
    it("should create kudos and award points to receiver", async () => {
      // No settings - will use default 10 points
      mockDB.findOne.mockResolvedValue(null); // no recognition_settings
      mockDB.create.mockResolvedValue(makeKudos());

      const result = await sendKudos(ORG_ID, SENDER_ID, {
        receiver_id: RECEIVER_ID,
        message: "You did an amazing job!",
      });

      expect(result.id).toBe("kudos-1");
      expect(mockDB.create).toHaveBeenCalledWith(
        "kudos",
        expect.objectContaining({
          sender_id: SENDER_ID,
          receiver_id: RECEIVER_ID,
          points: 10,
        }),
      );

      // Points earned by receiver
      expect(pointsService.earnPoints).toHaveBeenCalledWith(
        ORG_ID,
        RECEIVER_ID,
        10,
        expect.any(String), // PointTransactionType
        "kudos",
        "kudos-1",
        expect.any(String),
      );
    });

    it("should award sender bonus (10% of points)", async () => {
      mockDB.findOne.mockResolvedValue({ points_per_kudos: 100 });
      mockDB.create.mockResolvedValue(makeKudos({ points: 100 }));

      await sendKudos(ORG_ID, SENDER_ID, {
        receiver_id: RECEIVER_ID,
        message: "Great!",
        points: 100,
      });

      // Sender gets 10% = 10 points
      expect(pointsService.earnPoints).toHaveBeenCalledWith(
        ORG_ID,
        SENDER_ID,
        10,
        expect.any(String),
        "kudos",
        "kudos-1",
        "Bonus for sending kudos",
      );
    });

    it("should throw if self-kudos is not allowed", async () => {
      mockDB.findOne.mockResolvedValue({ allow_self_kudos: false, points_per_kudos: 10 }); // settings

      await expect(
        sendKudos(ORG_ID, SENDER_ID, {
          receiver_id: SENDER_ID,
          message: "Self praise",
        }),
      ).rejects.toThrow("cannot send kudos to yourself");
    });

    it("should throw if daily limit is reached", async () => {
      mockDB.findOne.mockResolvedValue({ max_kudos_per_day: 5, points_per_kudos: 10 });
      mockDB.raw.mockResolvedValue([[{ count: 5 }]]);

      await expect(
        sendKudos(ORG_ID, SENDER_ID, {
          receiver_id: RECEIVER_ID,
          message: "Great!",
        }),
      ).rejects.toThrow("daily kudos limit");
    });

    it("should apply category points multiplier", async () => {
      mockDB.findOne.mockResolvedValue(null); // no settings
      mockDB.findById.mockResolvedValue({
        id: "cat-1",
        organization_id: ORG_ID,
        points_multiplier: 2,
      });
      mockDB.create.mockResolvedValue(makeKudos({ points: 20 }));

      await sendKudos(ORG_ID, SENDER_ID, {
        receiver_id: RECEIVER_ID,
        message: "Wow",
        category_id: "cat-1",
      });

      // Points = 10 (default) * 2 (multiplier) = 20
      expect(mockDB.create).toHaveBeenCalledWith(
        "kudos",
        expect.objectContaining({ points: 20 }),
      );
    });
  });

  // -------------------------------------------------------------------------
  // deleteKudos — points reversed
  // -------------------------------------------------------------------------
  describe("deleteKudos", () => {
    const raw = vi.fn();
    beforeEach(() => {
      raw.mockReset();
      mockDB.transaction.mockImplementation(async (fn: any) => fn({ raw }));
    });

    it("reverses actual credits even when the available balance is insufficient", async () => {
      raw.mockResolvedValue([[], {}])
        .mockResolvedValueOnce([[makeKudos()], {}])
        .mockResolvedValueOnce([[{ user_id: RECEIVER_ID, outstanding: 10 }], {}])
        .mockResolvedValueOnce([[{ id: "balance-1", current_balance: 2 }], {}]);
      await deleteKudos(ORG_ID, "kudos-1", SENDER_ID);
      expect(raw).toHaveBeenCalledWith(expect.stringContaining("FOR UPDATE"), ["kudos-1", ORG_ID]);
      expect(raw).toHaveBeenCalledWith(expect.stringContaining("UPDATE point_balances"), [10, 10, "balance-1", ORG_ID]);
      expect(raw).toHaveBeenCalledWith(expect.stringContaining("INSERT INTO point_transactions"),
        expect.arrayContaining([-10, -8]));
      expect(raw).toHaveBeenLastCalledWith("DELETE FROM kudos WHERE id = ? AND organization_id = ?", ["kudos-1", ORG_ID]);
      expect(pointsService.spendPoints).not.toHaveBeenCalled();
    });

    it("does not invent deductions for legacy kudos without ledger credits", async () => {
      raw.mockResolvedValue([[], {}])
        .mockResolvedValueOnce([[makeKudos({ points: 100 })], {}]);
      await deleteKudos(ORG_ID, "kudos-1", SENDER_ID);
      expect(raw).toHaveBeenCalledTimes(3);
    });

    it("uses the outstanding ledger amount after a previous partial reversal", async () => {
      raw.mockResolvedValue([[], {}])
        .mockResolvedValueOnce([[makeKudos({ points: 50 })], {}])
        .mockResolvedValueOnce([[{ user_id: SENDER_ID, outstanding: 5 }], {}])
        .mockResolvedValueOnce([[{ id: "sender-balance", current_balance: 0 }], {}]);
      await deleteKudos(ORG_ID, "kudos-1", SENDER_ID);
      expect(raw).toHaveBeenCalledWith(expect.stringContaining("SUM(amount)"), expect.any(Array));
      expect(raw).toHaveBeenCalledWith(expect.stringContaining("UPDATE point_balances"), [5, 5, "sender-balance", ORG_ID]);
    });

    it("rejects non-senders before reading or changing points", async () => {
      raw.mockResolvedValueOnce([[makeKudos()], {}]);
      await expect(deleteKudos(ORG_ID, "kudos-1", 999)).rejects.toThrow("sender");
      expect(raw).toHaveBeenCalledTimes(1);
    });

    it("rejects missing or already deleted kudos without another reversal", async () => {
      raw.mockResolvedValueOnce([[], {}]);
      await expect(deleteKudos(ORG_ID, "kudos-1", SENDER_ID)).rejects.toThrow("not found");
      expect(raw).toHaveBeenCalledTimes(1);
    });

    it("aborts the transaction on a ledger failure without deleting kudos", async () => {
      raw.mockResolvedValueOnce([[makeKudos()], {}])
        .mockResolvedValueOnce([[{ user_id: RECEIVER_ID, outstanding: 10 }], {}])
        .mockResolvedValueOnce([[{ id: "balance-1", current_balance: 10 }], {}])
        .mockResolvedValueOnce([{}, {}])
        .mockRejectedValueOnce(new Error("ledger unavailable"));
      await expect(deleteKudos(ORG_ID, "kudos-1", SENDER_ID)).rejects.toThrow("ledger unavailable");
      expect(raw).not.toHaveBeenCalledWith(expect.stringContaining("DELETE FROM kudos"), expect.anything());
    });
  });

  // -------------------------------------------------------------------------
  // addReaction
  // -------------------------------------------------------------------------
  describe("addReaction", () => {
    it("should add a reaction to existing kudos", async () => {
      mockDB.findById.mockResolvedValue(makeKudos());
      mockDB.raw.mockResolvedValue(undefined);

      await addReaction(ORG_ID, "kudos-1", SENDER_ID, "thumbsup");

      expect(mockDB.raw).toHaveBeenCalledWith(
        expect.stringContaining("INSERT IGNORE INTO kudos_reactions"),
        expect.arrayContaining(["kudos-1", SENDER_ID, "thumbsup"]),
      );
    });

    it("should throw NotFoundError for missing kudos", async () => {
      mockDB.findById.mockResolvedValue(null);

      await expect(addReaction(ORG_ID, "nope", SENDER_ID, "heart")).rejects.toThrow("not found");
    });
  });

  // -------------------------------------------------------------------------
  // listKudos
  // -------------------------------------------------------------------------
  describe("listKudos", () => {
    it("should return paginated kudos", async () => {
      mockDB.findMany.mockResolvedValue({
        data: [makeKudos()],
        total: 1,
        page: 1,
        limit: 20,
        totalPages: 1,
      });

      const result = await listKudos(ORG_ID, {});

      expect(result.data).toHaveLength(1);
    });
  });
});
