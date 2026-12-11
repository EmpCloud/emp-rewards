import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('access_token', 'local-qa-fixture');
    localStorage.setItem('user', JSON.stringify({ empcloudUserId: 1, role: 'org_admin', firstName: 'Test', lastName: 'Admin' }));
  });
});

test('dashboard uses personal totals and preserves the negative ledger balance', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    let data: any = [];
    if (path.endsWith('/points/balance')) data = { current_balance: -86, total_earned: 308, total_redeemed: 394 };
    if (path.endsWith('/kudos')) data = { data: [], total: 53 };
    if (path.endsWith('/kudos/sent')) data = { data: [], total: 9 };
    if (path.endsWith('/kudos/received')) data = { data: [], total: 1 };
    await route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/dashboard');
  await expect(page.getByRole('link', { name: 'View kudos you have sent' })).toContainText('9');
  await expect(page.getByRole('link', { name: 'View kudos you have received' })).toContainText('1');
  await expect(page.getByText('-86', { exact: true })).toBeVisible();
  await expect(page.getByRole('status')).toContainText('negative point balance');
});

test('personal sent kudos includes a private item from the personal endpoint', async ({ page }) => {
  const requests: string[] = [];
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    requests.push(path);
    const data = { data: path.endsWith('/kudos/sent') ? [{
      id: 'private', sender_id: 1, receiver_id: 2, message: 'Private test recognition',
      points: 5, visibility: 'private', is_anonymous: false, created_at: '2026-12-10T00:00:00Z', reactions: [],
    }] : [], total: 1, totalPages: 1 };
    await route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/kudos?tab=sent');
  await expect(page.getByText('Private test recognition')).toBeVisible();
  expect(requests).toContain('/api/v1/kudos/sent');
  expect(requests).not.toContain('/api/v1/kudos');
});

test('catalog searches beyond the first page using the server query', async ({ page }) => {
  let searched = false;
  await page.route('**/api/v1/**', async (route) => {
    const url = new URL(route.request().url());
    let data: any = { current_balance: 100 };
    if (url.pathname.endsWith('/rewards')) {
      const match = url.searchParams.get('q') === 'Thirteenth reward';
      searched ||= match;
      data = { data: Array.from({ length: match ? 1 : 12 }, (_, i) => ({
        id: String(i), name: match ? 'Thirteenth reward' : `Reward ${i + 1}`, points_cost: 50,
        category: 'gift_card', quantity_available: 10, image_url: null,
      })), total: match ? 1 : 13, totalPages: match ? 1 : 2 };
    }
    await route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/rewards');
  await expect(page.getByRole('heading', { name: 'Reward 1', exact: true })).toBeVisible();
  await page.getByPlaceholder('Search rewards...').fill('Thirteenth reward');
  await expect(page.getByRole('heading', { name: 'Thirteenth reward' })).toBeVisible();
  expect(searched).toBe(true);
  await expect(page.getByRole('button', { name: 'Next', exact: true })).toHaveCount(0);
});

for (const path of ['/leaderboard', '/analytics/managers', '/celebrations', '/challenges/existing']) {
  test(`${path} shows a retryable error rather than demo data or not found`, async ({ page }) => {
    await page.route('**/api/v1/**', (route) => route.fulfill({ status: 500, json: {
      success: false, error: { message: 'Unavailable', code: 'INTERNAL_ERROR' },
    } }));
    await page.goto(path);
    await expect(page.getByRole('alert').first()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Retry' }).first()).toBeVisible();
    await expect(page.getByText('Ananya Sharma', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Challenge not found.', { exact: true })).toHaveCount(0);
  });
}

test('analytics identifies failed panels and retains successful overview data', async ({ page }) => {
  await page.route('**/api/v1/**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (/departments|top-recognizers|top-recognized/.test(path)) {
      return route.fulfill({ status: 500, json: { success: false, error: { message: 'Unavailable' } } });
    }
    const data = path.endsWith('/overview') ? { totalKudos: 123, pointsDistributed: 0, badgesAwarded: 0, activePrograms: 0, totalRedemptions: 0, pointsRedeemed: 0 } : [];
    await route.fulfill({ json: { success: true, data } });
  });
  await page.goto('/analytics');
  await expect(page.getByText('123', { exact: true })).toBeVisible();
  await expect(page.getByRole('alert').first()).toContainText('Department Participation');
  await expect(page.getByText('No department data yet', { exact: true })).toHaveCount(0);
});
