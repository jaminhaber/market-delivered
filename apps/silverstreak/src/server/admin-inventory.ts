import { adminForm } from './admin';
import { POUND_STEP } from '@market/api/quantities';
import type { Admin } from './admin-workspace';
export type Stock = Awaited<ReturnType<Admin['inventory']['query']>>[number];
export type CatalogItem = Awaited<
  ReturnType<Admin['inventoryCatalog']['query']>
>[number];
export const inventoryViews = {
  all: 'All items',
  available: 'Available',
  reserved: 'Reserved',
  sold: 'Sold out',
  hidden: 'Hidden',
};
export function availability(item: Stock, produce?: CatalogItem) {
  return !item.active || !produce?.farmActive
    ? 'hidden'
    : item.availableQuantity > 0
      ? 'available'
      : 'sold';
}
export async function stockForm(request: Request) {
  const { form, field, numeric, cents } = await adminForm(request, [
    'inventory',
  ]);
  const runId = field('runId');
  const produceId = field('produceId');
  const expectedVersion = field('expectedVersion') || null;
  const price = field('price');
  const quantity = field('quantity');
  const draft = {
    price,
    quantity,
    active: form.has('active'),
    repeat: form.has('repeat'),
  };
  async function save(api: Admin) {
    if (!produceId) throw new Error('Choose produce to add to this date.');
    if (
      !/^\d*(?:\.\d{1,2})?$/.test(price) ||
      !price ||
      numeric('price') > 10000
    )
      throw new Error(
        'Enter a price from $0 to $10,000 with up to two decimal places.',
      );
    const amount = numeric('quantity');
    if (
      !quantity.trim() ||
      amount < 0 ||
      amount > 100000 ||
      amount % POUND_STEP !== 0
    )
      throw new Error(
        'Enter a quantity from 0 to 100,000. Use quarter-pound increments for items sold by weight.',
      );
    return api.saveInventory.mutate({
      runId,
      produceId,
      expectedVersion,
      quantity: amount,
      priceCents: cents('price'),
      active: draft.active,
      repeat: draft.repeat,
    });
  }
  return { runId, produceId, expectedVersion, draft, save };
}
export type StockDraft = Awaited<ReturnType<typeof stockForm>>['draft'];
