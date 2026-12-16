import { test, expect, type Page } from "@playwright/test";
import fs from "node:fs";
import path from "node:path";

const languages = ["en", "es", "de", "fr", "pt", "hi", "ja", "zh", "ar"];
const dictionary = (code: string) =>
  JSON.parse(
    fs.readFileSync(
      path.resolve("packages/client/src/locales", code + ".json"),
      "utf8",
    ),
  );
const categoryId = "11111111-1111-4111-8111-111111111111";

async function setup(page: Page, code = "en") {
  await page.addInitScript((code) => {
    localStorage.setItem("emp-rewards-language", code);
    localStorage.setItem("access_token", "local-localization-test");
    localStorage.setItem(
      "user",
      JSON.stringify({
        id: 1,
        empcloudUserId: 1,
        empcloudOrgId: 1,
        orgId: 1,
        role: "org_admin",
        firstName: "Original",
        lastName: "Reviewer",
        email: "reviewer@example.test",
      }),
    );
  }, code);
  await page.route("**/api/v1/**", (route) => {
    const apiPath = new URL(route.request().url()).pathname.replace(
      "/api/v1",
      "",
    );
    let data: unknown = [];
    if (apiPath === "/analytics/overview")
      data = {
        totalKudos: 1234,
        pointsDistributed: 5000,
        badgesAwarded: 3,
        activePrograms: 2,
        totalRedemptions: 1,
        pointsRedeemed: 500,
      };
    if (apiPath === "/users/search")
      data = [
        {
          id: 2,
          first_name: "Original",
          last_name: "Colleague",
          email: "colleague@example.test",
          designation: "Original designation",
        },
      ];
    if (apiPath === "/settings/categories")
      data = [
        {
          id: categoryId,
          name: "Original category",
          description: "Original description",
          color: "#f59e0b",
          points_multiplier: 1,
        },
      ];
    if (apiPath === "/kudos/received" || apiPath === "/kudos/sent")
      data = { data: [], total: 0 };
    return route.fulfill({ json: { success: true, data } });
  });
}

for (const code of ["es", "ja", "ar"]) {
  test(`${code}: populated analytics keeps organization data and translates chart copy`, async ({
    page,
  }) => {
    await setup(page, code);
    await page.route("**/api/v1/analytics/trends?**", (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            { period: "2026-12-01", kudos_count: 10, points_total: 100 },
            { period: "2026-12-02", kudos_count: 15, points_total: 150 },
          ],
        },
      }),
    );
    await page.route("**/api/v1/analytics/categories", (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            {
              id: categoryId,
              name: "Original category",
              kudos_count: 25,
              points_total: 250,
            },
          ],
        },
      }),
    );
    await page.route("**/api/v1/analytics/top-recognizers", (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            {
              user_id: 2,
              first_name: "Original",
              last_name: "Colleague",
              designation: "Original designation",
              kudos_count: 25,
            },
          ],
        },
      }),
    );
    await page.goto("/analytics");
    const copy = dictionary(code);
    await expect(
      page.getByText("Original category", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText("Original Colleague", { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(copy["Most active kudos senders"], { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByTitle(
        copy["Rank {{rank}}"].replace("{{rank}}", (1).toLocaleString(code)),
      ),
    ).toBeVisible();
    await expect(page.getByTitle(copy["vs previous period"])).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute(
      "dir",
      code === "ar" ? "rtl" : "ltr",
    );
  });

  test(`${code}: test-push notifications translate counts and failures`, async ({
    page,
  }) => {
    await setup(page, code);
    await page.addInitScript(() => {
      Object.defineProperty(navigator.serviceWorker, "ready", {
        value: Promise.resolve({
          pushManager: {
            getSubscription: async () => ({
              endpoint: "https://example.test/subscription",
            }),
          },
        }),
      });
    });
    await page.route("**/api/v1/push/test", (route) =>
      route.fulfill({
        json: {
          success: true,
          data: { message: "English backend notification", sent: 1, total: 2 },
        },
      }),
    );
    await page.goto("/settings");
    const copy = dictionary(code);
    await page
      .getByRole("button", { name: copy["Push Notifications"], exact: true })
      .click();
    await page
      .getByRole("button", {
        name: copy["Send Test Notification"],
        exact: true,
      })
      .click();
    await expect(
      page.getByText(
        copy["Test notification sent to {{sent}} of {{total}} device(s)."]
          .replace("{{sent}}", "1")
          .replace("{{total}}", "2"),
        { exact: true },
      ),
    ).toBeVisible();
    await page.route("**/api/v1/push/test", (route) =>
      route.fulfill({
        status: 500,
        json: {
          success: false,
          error: { message: "Unrecognized English service failure" },
        },
      }),
    );
    await page
      .getByRole("button", {
        name: copy["Send Test Notification"],
        exact: true,
      })
      .click();
    await expect(
      page.getByText(copy["Failed to send test notification"], { exact: true }),
    ).toBeVisible();
  });
}

async function switchLanguage(page: Page, code: string) {
  await page.evaluate(async (code) => {
    const { default: i18n } = await import("/src/lib/i18n.ts");
    await i18n.changeLanguage(code);
  }, code);
  await expect(page.locator("html")).toHaveAttribute("lang", code);
}

for (const code of languages) {
  test(`${code}: analytics empty states, ranges, theme names and data contracts`, async ({
    page,
  }) => {
    await setup(page, code);
    const requests: string[] = [];
    page.on("request", (request) => {
      if (request.url().includes("/analytics/trends"))
        requests.push(request.url());
    });
    await page.goto("/analytics");
    const copy = dictionary(code);
    await expect(
      page.getByRole("heading", { name: copy["Kudos Trends"], exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(copy["No trend data yet"], { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(copy["No category breakdown yet"], { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(copy["No data yet"], { exact: true }),
    ).toHaveCount(2);
    await expect(
      page.getByText(copy["Filters the trends chart"], { exact: true }),
    ).toBeVisible();
    for (const key of ["Light theme", "Dark theme", "System theme"])
      await expect(
        page.getByRole("button", { name: copy[key], exact: true }),
      ).toBeVisible();
    await page
      .getByRole("button", { name: copy["7 days"], exact: true })
      .click();
    await expect(
      page.getByText(copy["Daily recognition volume — last 7 days"], {
        exact: true,
      }),
    ).toBeVisible();
    await expect
      .poll(() =>
        requests.some(
          (url) =>
            new URL(url).searchParams.get("interval") === "day" &&
            new URL(url).searchParams.get("months") === "1",
        ),
      )
      .toBe(true);
    await page
      .getByRole("button", { name: copy["Dark theme"], exact: true })
      .click();
    await expect(page.locator("html")).toHaveClass(/dark/);
    expect(await page.evaluate(() => localStorage.getItem("theme"))).toBe(
      "dark",
    );
  });

  test(`${code}: language changes preserve Kudos drafts and raw submit values`, async ({
    page,
  }) => {
    await setup(page);
    let payload: unknown;
    await page.route("**/api/v1/kudos", async (route) => {
      payload = route.request().postDataJSON();
      await route.fulfill({
        status: 500,
        json: {
          success: false,
          error: { message: "Unrecognized English service exception" },
        },
      });
    });
    await page.goto("/kudos/send");
    await page
      .getByPlaceholder("Search employees by name or email...")
      .fill("Original");
    await page.getByRole("button", { name: /Original Colleague/ }).click();
    await page.getByRole("button", { name: /Original category/ }).click();
    await page.locator("textarea").fill('Original message <tag> "quote"');
    await page.getByRole("button", { name: "Private", exact: true }).click();
    await switchLanguage(page, code);
    const copy = dictionary(code);
    await expect(page.locator("main h1")).toHaveText(copy["Send Kudos"]);
    await expect(
      page.getByText(copy["Visibility:"], { exact: true }),
    ).toBeVisible();
    await expect(page.locator("textarea")).toHaveValue(
      'Original message <tag> "quote"',
    );
    await expect(
      page.getByText("Original Colleague", { exact: true }),
    ).toBeVisible();
    await page
      .getByRole("button", { name: copy["Send Kudos"], exact: true })
      .click();
    await expect(
      page.getByText(
        code === "en"
          ? "Unrecognized English service exception"
          : copy["Failed to send kudos"],
        { exact: true },
      ),
    ).toBeVisible();
    expect(payload).toEqual({
      receiver_id: 2,
      category_id: categoryId,
      message: 'Original message <tag> "quote"',
      visibility: "private",
      is_anonymous: false,
    });
    await expect(page.locator("textarea")).toHaveValue(
      'Original message <tag> "quote"',
    );
  });

  test(`${code}: notifications translate live while employee content and anonymity stay intact`, async ({
    page,
  }) => {
    await setup(page);
    let reads = 0;
    await page.route("**/api/v1/kudos/received?**", (route) => {
      reads++;
      return route.fulfill({
        json: {
          success: true,
          data: {
            data: [
              {
                id: "k1",
                sender_id: 2,
                sender_name: "Original Sender",
                is_anonymous: false,
                message: 'Original <message> "quotes"',
                points: 10,
                created_at: "2026-12-01T10:00:00Z",
              },
              {
                id: "k2",
                sender_id: 99,
                sender_name: "Hidden identity",
                is_anonymous: true,
                message: "Original anonymous message",
                created_at: "2026-12-01T09:00:00Z",
              },
            ],
          },
        },
      });
    });
    await page.route("**/api/v1/badges/my", (route) =>
      route.fulfill({
        json: {
          success: true,
          data: [
            {
              id: "b1",
              awarded_reason: "Original award reason",
              created_at: "2026-12-02T09:00:00Z",
            },
          ],
        },
      }),
    );
    await page.goto("/notifications");
    await expect(
      page.getByText("Original award reason", { exact: false }),
    ).toBeVisible();
    const before = reads;
    await switchLanguage(page, code);
    const copy = dictionary(code);
    await expect(
      page.getByText(
        copy['{{sender}} sent you kudos: "{{message}}"']
          .replace("{{sender}}", "Original Sender")
          .replace("{{message}}", 'Original <message> "quotes"'),
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByText(
        copy["You earned a badge: {{reason}}"].replace(
          "{{reason}}",
          "Original award reason",
        ),
        { exact: true },
      ),
    ).toBeVisible();
    await expect(
      page.getByText("Hidden identity", { exact: false }),
    ).toHaveCount(0);
    await expect(
      page.getByText(
        copy['{{sender}} sent you kudos: "{{message}}"']
          .replace("{{sender}}", copy.Anonymous)
          .replace("{{message}}", "Original anonymous message"),
        { exact: true },
      ),
    ).toBeVisible();
    expect(reads).toBe(before);
    expect(await page.locator("main tag").count()).toBe(0);
  });
}
