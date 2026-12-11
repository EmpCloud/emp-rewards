import { expect, test } from '@playwright/test';

for (const theme of ['light', 'dark']) {
  for (const width of [1440, 390]) {
    test(`catalog images and badges in ${theme} mode at ${width}px`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.addInitScript((theme) => {
        localStorage.setItem('theme', theme);
        localStorage.setItem('access_token', 'catalog-ui-test');
        localStorage.setItem('user', JSON.stringify({
          id: 1, role: 'org_admin', firstName: 'Test', lastName: 'User',
        }));
      }, theme);

      await page.route('**/api/v1/**', async (route) => {
        const path = new URL(route.request().url()).pathname;
        let data: unknown = {};
        if (path.endsWith('/rewards')) {
          data = {
            data: [
              { id: 'missing', name: 'Missing image', image_url: null, description: 'A longer description that wraps onto multiple lines in a reward card.' },
              { id: 'broken', name: 'Broken image', image_url: '/broken-reward.png', description: 'Short description' },
              { id: 'valid', name: 'Valid image', image_url: '/valid-reward.svg', description: null },
            ].map((reward) => ({ ...reward, category: 'gift_card', points_cost: 50, quantity_available: 10 })),
            totalPages: 1,
          };
        } else if (path.endsWith('/points/balance')) {
          data = { current_balance: 100 };
        }
        await route.fulfill({ json: { success: true, data } });
      });
      await page.route('**/broken-reward.png', (route) => route.fulfill({ status: 404, body: '' }));
      await page.route('**/valid-reward.svg', (route) => route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="160"><rect width="400" height="160" fill="orange"/></svg>',
      }));

      await page.goto('/rewards');
      const cards = page.locator('.group').filter({ has: page.getByRole('button', { name: 'Redeem', exact: true }) });
      await expect(cards).toHaveCount(3);
      await expect(cards.nth(0).locator('.lucide-gift')).toBeVisible();
      await expect(cards.nth(1).locator('.lucide-gift')).toBeVisible();
      await expect(cards.nth(1).locator('img')).toHaveCount(0);
      await expect(cards.nth(2).getByRole('img', { name: 'Valid image' })).toBeVisible();

      const badge = cards.nth(0).getByText('Gift Card', { exact: true });
      const contrast = await badge.evaluate((element) => {
        const style = getComputedStyle(element);
        const luminance = (color: string) => {
          const channels = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map((value) => {
            const s = value / 255;
            return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return channels[0] * 0.2126 + channels[1] * 0.7152 + channels[2] * 0.0722;
        };
        const values = [luminance(style.color), luminance(style.backgroundColor)].sort((a, b) => b - a);
        return (values[0] + 0.05) / (values[1] + 0.05);
      });
      expect(contrast).toBeGreaterThanOrEqual(4.5);

      if (width === 1440) {
        const buttons = await cards.getByRole('button', { name: 'Redeem', exact: true }).all();
        const positions = await Promise.all(buttons.map(async (button) => (await button.boundingBox())!.y));
        expect(Math.max(...positions) - Math.min(...positions)).toBeLessThan(1);
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
}
