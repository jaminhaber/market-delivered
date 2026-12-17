import { expect, test } from '@playwright/test';

test('mobile catalog labels fit beside a photo before and after adding an item', async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 740 });
  await page.goto('/order?profile=complete');
  const item = page
    .locator('.catalog-item')
    .filter({ hasText: 'Navel oranges' });
  await expect(item.locator('.produce-photo')).toBeVisible();
  await page.evaluate(() => document.fonts.ready);

  async function checkLabels() {
    for (const selector of ['h3', '.produce-price']) {
      const lines = await item.locator(selector).evaluate((el) => {
        const lineHeight = parseFloat(getComputedStyle(el).lineHeight);
        return Math.round(el.getBoundingClientRect().height / lineHeight);
      });
      expect(lines, selector).toBe(1);
    }
  }

  await checkLabels();
  await item.getByRole('button', { name: /Increase quantity/ }).click();
  await expect(item.getByRole('spinbutton')).toBeVisible();
  await checkLabels();
});

for (const profile of ['complete', 'incomplete'] as const) {
  for (const width of [320, 1440]) {
    test(`order review with ${profile} profile at ${width}px`, async ({
      page,
    }, testInfo) => {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/order?profile=${profile}`);
      const quantity = page.getByRole('spinbutton', {
        name: 'Quantity for Navel oranges',
      });
      const increase = page.getByRole('button', {
        name: 'Increase quantity for Navel oranges',
      });
      const decrease = page.getByRole('button', {
        name: 'Decrease quantity for Navel oranges',
      });
      const liveSlip = page.locator('[data-live-delivery-fee]');
      const review = page.getByRole('button', { name: 'Review order' });
      await expect(liveSlip).toBeHidden();
      await expect(review).toBeHidden();
      await expect(decrease).toBeHidden();
      await expect(quantity).toBeHidden();
      await expect(increase).toContainText('¼ lb');
      await increase.click();
      await expect(quantity).toHaveValue('0.25');
      await expect(quantity).toHaveAttribute('inputmode', 'decimal');
      await expect(review).toBeVisible();
      if (width === 320) await expect(review).toBeInViewport({ ratio: 1 });
      await expect(liveSlip.locator('tr.blank:visible')).toHaveCount(4);
      await expect(
        liveSlip.getByRole('row', { name: /Estimated total.*\$5\.88/ }),
      ).toBeVisible();
      await increase.press('Enter');
      await expect(quantity).toHaveValue('0.5');
      await expect(
        liveSlip.getByRole('row', { name: /Estimated total.*\$6\.75/ }),
      ).toBeVisible();
      await decrease.click();
      await decrease.press('Enter');
      await expect(decrease).toBeHidden();
      await expect(quantity).toBeHidden();
      await expect(liveSlip).toBeHidden();
      await expect(review).toBeHidden();
      await expect(increase).toBeFocused();
      await increase.click();
      await quantity.fill('0.3');
      await expect(liveSlip).toBeHidden();
      await quantity.clear();
      await quantity.pressSequentially('0.75');
      await expect(quantity).toHaveValue('0.75');
      await quantity.fill('30');
      await expect(increase).toBeDisabled();
      await quantity.fill('1.25');
      await expect(increase).toBeEnabled();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await review.click();

      const slip = page.getByRole('region', {
        name: 'Silverstreak order summary for Silver Lake Farmers Market',
      });
      const title = slip.getByRole('heading', { name: 'Silverstreak Produce' });
      await expect(title).toBeVisible();
      await page.evaluate(() => document.fonts.ready);
      expect(await title.evaluate((el) => el.scrollWidth)).toBeLessThanOrEqual(
        await title.evaluate((el) => el.clientWidth),
      );
      await expect(slip.getByText(/^Delivery · /)).toBeVisible();
      const items = slip.getByRole('table', { name: 'Itemized order' });
      await expect(
        items.getByRole('row', { name: /Navel oranges.*1\.25.*\$4\.38/ }),
      ).toBeVisible();
      await expect(
        items.getByRole('row', { name: /Estimated total.*\$9\.38/ }),
      ).toBeVisible();

      if (profile === 'complete') {
        await expect(slip.getByText('Name', { exact: true })).toBeVisible();
        await expect(slip.getByText('Address', { exact: true })).toBeVisible();
        const name = slip.getByText('Alex Rivera', { exact: true });
        const street = slip.getByText('123 Sample Street', { exact: true });
        const locality = slip.getByText('Los Angeles, CA 90026', {
          exact: true,
        });
        await expect(name).toBeVisible();
        await expect(street).toBeVisible();
        await expect(locality).toBeVisible();
        expect((await street.boundingBox())!.y).toBeGreaterThan(
          (await name.boundingBox())!.y,
        );
        expect((await locality.boundingBox())!.y).toBeGreaterThan(
          (await street.boundingBox())!.y,
        );
      } else {
        await expect(slip.getByText('Address', { exact: true })).toHaveCount(0);
        await expect(page.getByRole('alert')).toContainText(
          'Save your delivery address',
        );
      }
      await expect(
        page.getByRole('button', { name: /Confirm and place order/ }),
      ).toBeDisabled();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);

      await testInfo.attach('order review', {
        body: await page.screenshot({ fullPage: true }),
        contentType: 'image/png',
      });

      await page.getByRole('button', { name: 'Edit order' }).click();
      await expect(quantity).toHaveValue('1.25');
      await expect(liveSlip).toBeVisible();
      await expect(review).toBeVisible();
    });
  }
}

test('the invoice and separate review button stay visible while browsing', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.goto('/order?profile=complete');
  // The preview catalog only has one product.
  await page.addStyleTag({ content: '.catalog { min-height: 300vh; }' });
  await page.getByRole('button', { name: /Increase quantity/ }).click();
  await page.evaluate(() => document.fonts.ready);

  const slip = page.locator('[data-live-delivery-fee]');
  const review = page.getByRole('button', { name: 'Review order' });
  await page.evaluate(() => window.scrollTo(0, 600));
  await expect(slip).toBeInViewport({ ratio: 0.99 });
  await expect(review).toBeInViewport({ ratio: 0.99 });
  const card = (await slip.boundingBox())!;
  const button = (await review.boundingBox())!;
  expect(button.y).toBeGreaterThan(card.y + card.height);

  await page.evaluate(() => window.scrollBy(0, 400));
  expect((await slip.boundingBox())!.y).toBeCloseTo(card.y, 0);
  expect((await review.boundingBox())!.y).toBeCloseTo(button.y, 0);
});
