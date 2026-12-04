import { expect, test } from '@playwright/test';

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
      await expect(liveSlip).toBeHidden();
      await expect(decrease).toBeHidden();
      await expect(quantity).toBeHidden();
      await increase.click();
      await expect(quantity).toHaveValue('1');
      await expect(
        liveSlip.getByRole('row', { name: /Estimated total.*\$8\.50/ }),
      ).toBeVisible();
      await increase.press('Enter');
      await expect(quantity).toHaveValue('2');
      await expect(
        liveSlip.getByRole('row', { name: /Estimated total.*\$12\.00/ }),
      ).toBeVisible();
      await decrease.click();
      await decrease.click();
      await expect(decrease).toBeHidden();
      await expect(quantity).toBeHidden();
      await expect(liveSlip).toBeHidden();
      await expect(increase).toBeFocused();
      await increase.click();
      await quantity.fill('30');
      await expect(increase).toBeDisabled();
      await quantity.fill('2');
      await expect(increase).toBeEnabled();
      expect(
        await page.evaluate(() => document.documentElement.scrollWidth),
      ).toBeLessThanOrEqual(width);
      await page.getByRole('button', { name: 'Review order' }).click();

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
        items.getByRole('row', { name: /Navel oranges.*2.*\$7\.00/ }),
      ).toBeVisible();
      await expect(
        items.getByRole('row', { name: /Estimated total.*\$12\.00/ }),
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
      await expect(quantity).toHaveValue('2');
      await expect(liveSlip).toBeVisible();
    });
  }
}
