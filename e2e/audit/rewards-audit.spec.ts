import { expect, test, type Page } from "@playwright/test";

async function setup(page: Page) {
  await page.addInitScript(() => {
    if (sessionStorage.getItem("rewards-audit-initialized")) return;
    sessionStorage.setItem("rewards-audit-initialized", "true");
    localStorage.setItem("access_token", "local-test-access");
    localStorage.setItem("refresh_token", "local-test-refresh");
    localStorage.setItem("user", JSON.stringify({ empcloudUserId: 7, empcloudOrgId: 1,
      firstName: "Test", lastName: "Admin", role: "org_admin" }));
    localStorage.setItem("sso_source", "empcloud");
    localStorage.setItem("empcloud_return_url", "javascript:alert(1)");
  });
  const state = { dashboardFailure: false, balanceFailure: false, expired: false,
    refreshStatus: 503, beforeRefresh: undefined as undefined | (() => Promise<void>),
    refreshCalls: 0, replayedTokens: [] as string[], requests: [] as URL[] };
  await page.route("**/api/v1/**", async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname.replace("/api/v1", "");
    state.requests.push(url);
    const ok = (data: unknown) => route.fulfill({ json: { success: true, data } });
    const fail = (status = 503) => route.fulfill({ status, json: { success: false, error: { message: "Unavailable" } } });
    if (path === "/auth/refresh-token") {
      state.refreshCalls++;
      if (state.beforeRefresh) await state.beforeRefresh();
      else await new Promise((resolve) => setTimeout(resolve, 75));
      if (state.refreshStatus === 200) {
        state.expired = false;
        return ok({ accessToken: "refreshed-access", refreshToken: "refreshed-refresh" });
      }
      return fail(state.refreshStatus);
    }
    if (state.expired) return fail(401);
    if (route.request().headers().authorization === "Bearer refreshed-access") state.replayedTokens.push("refreshed-access");
    if (state.dashboardFailure) return fail();
    if (path === "/points/balance") return state.balanceFailure ? fail() : ok({ current_balance: 1500, total_earned: 2000, total_redeemed: 500 });
    if (path === "/badges/my") return ok([]);
    if (path === "/kudos") return ok({ data: [], total: 73 });
    if (path === "/kudos/sent") return ok({ data: [], total: 24 });
    if (path === "/kudos/received") return ok({ data: [], total: 37 });
    if (path === "/rewards") return ok({
      data: [{ id: "reward-1", name: url.searchParams.has("search") ? "Learning voucher" : "Coffee voucher",
        description: "Professional learning", category: "gift_card", points_cost: 100,
        quantity_available: 5, is_active: true, image_url: null }],
      total: url.searchParams.has("search") ? 1 : 24,
      totalPages: url.searchParams.has("search") ? 1 : 2,
    });
    return fail(501);
  });
  return state;
}

test("dashboard uses full user totals and a trusted return link", async ({ page }) => {
  await setup(page);
  await page.goto("/dashboard");
  await expect(page.getByText("Kudos Sent", { exact: true }).locator("..")).toContainText("24");
  await expect(page.getByText("Kudos Received", { exact: true }).locator("..")).toContainText("37");
  await expect(page.getByRole("link", { name: "EMP Cloud", exact: true })).toHaveAttribute("href", "https://app.empcloud.com/");
});

test("dashboard failures show an actionable error, not false zero totals", async ({ page }) => {
  const state = await setup(page);
  state.dashboardFailure = true;
  await page.goto("/dashboard");
  await expect(page.getByRole("alert")).toContainText("Your totals are currently unavailable");
  await expect(page.getByText("Kudos Sent", { exact: true })).toHaveCount(0);
  state.dashboardFailure = false;
  await page.getByRole("button", { name: "Retry dashboard" }).click();
  await expect(page.getByText("Kudos Sent", { exact: true }).locator("..")).toContainText("24");
});

test("catalog searches the server and resets pagination", async ({ page }) => {
  const state = await setup(page);
  await page.goto("/rewards");
  await expect(page.getByRole("heading", { name: "Coffee voucher" })).toBeVisible();
  await page.getByRole("button", { name: "Next", exact: true }).click();
  await expect(page.getByText("Page 2 of 2")).toBeVisible();
  await page.getByRole("textbox", { name: "Search rewards" }).fill("professional learning");
  await expect(page.getByRole("heading", { name: "Learning voucher" })).toBeVisible();
  expect(state.requests.some((url) => url.searchParams.get("search") === "professional learning" && url.searchParams.get("page") === "1")).toBe(true);
});

test("failed balance requests disable redemption and allow retry", async ({ page }) => {
  const state = await setup(page);
  state.balanceFailure = true;
  await page.goto("/rewards");
  await expect(page.getByText("Balance unavailable")).toBeVisible();
  await expect(page.getByRole("button", { name: "Check balance first" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Retry balance" })).toBeVisible();
  state.balanceFailure = false;
  await page.getByRole("button", { name: "Retry balance" }).click();
  await expect(page.getByText("1,500 pts")).toBeVisible();
});

test("concurrent refresh failures settle all requests and keep the session", async ({ page }) => {
  const state = await setup(page);
  state.expired = true;
  await page.goto("/dashboard");
  await expect(page.getByRole("alert")).toBeVisible();
  expect(state.refreshCalls).toBe(1);
  await expect(page).toHaveURL(/\/dashboard$/);
  expect(await page.evaluate(() => localStorage.getItem("access_token"))).toBe("local-test-access");
});

test("successful refresh replays concurrent requests with the rotated token", async ({ page }) => {
  const state = await setup(page);
  state.expired = true; state.refreshStatus = 200;
  await page.goto("/dashboard");
  await expect(page.getByText("Kudos Sent", { exact: true }).locator("..")).toContainText("24");
  expect(state.refreshCalls).toBe(1);
  expect(state.replayedTokens.length).toBeGreaterThanOrEqual(5);
  expect(await page.evaluate(() => localStorage.getItem("access_token"))).toBe("refreshed-access");
});

test("rejected refresh clears the session and explains the expiry", async ({ page }) => {
  const state = await setup(page);
  state.expired = true; state.refreshStatus = 403;
  await page.goto("/dashboard");
  await expect(page).toHaveURL(/\/login\?session=expired$/);
  expect(await page.evaluate(() => localStorage.getItem("access_token"))).toBeNull();
  expect(await page.evaluate(() => localStorage.getItem("user"))).toBeNull();
});

test("a refresh cannot overwrite a different login", async ({ page }) => {
  const state = await setup(page);
  state.expired = true; state.refreshStatus = 200;
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  state.beforeRefresh = () => gate;
  await page.goto("/dashboard");
  await expect.poll(() => state.refreshCalls).toBe(1);
  await page.evaluate(() => {
    localStorage.setItem("access_token", "different-login-access");
    localStorage.setItem("refresh_token", "different-login-refresh");
  });
  release();
  await expect(page.getByRole("alert")).toBeVisible();
  expect(await page.evaluate(() => localStorage.getItem("access_token"))).toBe("different-login-access");
  expect(state.replayedTokens).toHaveLength(0);
});

test("mobile layout and reward form stay usable", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await setup(page);
  await page.goto("/rewards");
  await page.getByRole("button", { name: "Add Reward", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Name", exact: true })).toBeVisible();
  await page.getByRole("textbox", { name: "Name", exact: true }).fill("  ");
  await expect(page.getByRole("button", { name: "Add Reward", exact: true })).toBeDisabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Open navigation" }).click();
  await expect(page.getByRole("navigation")).toBeVisible();
  await page.getByRole("button", { name: "Close navigation" }).click();
});
