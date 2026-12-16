import { createHash } from 'node:crypto';

// A comparison key for the exact terms shown at review. The database remains
// authoritative for prices, stock, address and timing on every new order.
export function checkoutReview(
  run: {
    id: string;
    deliveryFeeCents: number;
    deliveryStartAt: Date | string;
    deliveryEndAt: Date | string;
  },
  name: string,
  profile: {
    phone: string;
    street: string;
    unit: string;
    city: string;
    region: string;
    postalCode: string;
    deliveryNotes: string;
  },
  items: readonly {
    inventoryId: string;
    quantity: number;
    priceCents: number;
    name: string;
    unit: string;
  }[],
) {
  const lines = [...items]
    .sort((a, b) => a.inventoryId.localeCompare(b.inventoryId))
    .map((i) => [i.inventoryId, i.quantity, i.priceCents, i.name, i.unit]);
  return createHash('sha256')
    .update(
      JSON.stringify([
        run.id,
        run.deliveryFeeCents,
        +new Date(run.deliveryStartAt),
        +new Date(run.deliveryEndAt),
        name,
        profile.phone,
        profile.street,
        profile.unit,
        profile.city,
        profile.region,
        profile.postalCode,
        profile.deliveryNotes,
        lines,
      ]),
    )
    .digest('hex');
}
