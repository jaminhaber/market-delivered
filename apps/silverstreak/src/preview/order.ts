import type { PublicInventory } from '@market/api/router';

export const previewDeliveryDetails = {
  street: '123 Sample Street',
  unit: '',
  city: 'Los Angeles',
  region: 'CA',
  postalCode: '90026',
  phone: '323-555-0100',
  deliveryNotes: '',
};

export function previewOrderCatalog(): PublicInventory {
  const now = Date.now();
  const cutoffAt = new Date(now + 12 * 3600000).toISOString();
  const startsAt = new Date(now + 24 * 3600000).toISOString();
  const endsAt = new Date(now + 29 * 3600000).toISOString();
  const runId = 'preview-market-run';
  const orangesImage = '/images/silverstreak-oranges.png';
  return {
    runs: [
      {
        id: runId,
        marketId: 'preview-market',
        marketName: 'Silver Lake Farmers Market',
        marketAddress: '3700 Sunset Blvd., Los Angeles, CA 90026',
        timezone: 'America/Los_Angeles',
        startsAt,
        endsAt,
        cutoffAt,
        deliveryStartAt: startsAt,
        deliveryEndAt: endsAt,
        deliveryFeeCents: 500,
        status: 'scheduled',
      },
    ],
    inventory: [
      {
        id: 'preview-oranges',
        runId,
        produceId: 'preview-produce-oranges',
        image: {
          id: 'preview-oranges-image',
          altText: 'Navel oranges',
          thumbnail: orangesImage,
          card: orangesImage,
          detail: orangesImage,
        },
        name: 'Navel oranges',
        description: 'Sweet, seedless oranges.',
        category: 'Fruit',
        unit: 'lb',
        priceCents: 350,
        availableQuantity: 30,
        active: true,
        source: 'Demo Citrus Orchard',
      },
    ],
  };
}
