import { and, asc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import * as s from '@market/db';
import { z } from 'zod';
import {
  assetImageSelect,
  produceAssetJoin,
  type ImagesConfig,
} from './assets.js';

export function availableMarketRuns(db: s.Database) {
  return db
    .select({
      id: s.marketRuns.id,
      marketId: s.marketRuns.marketId,
      marketName: s.markets.name,
      marketAddress: s.markets.address,
      timezone: s.markets.timezone,
      startsAt: s.marketRuns.startsAt,
      endsAt: s.marketRuns.endsAt,
      cutoffAt: s.marketRuns.cutoffAt,
      deliveryStartAt: s.marketRuns.deliveryStartAt,
      deliveryEndAt: s.marketRuns.deliveryEndAt,
      deliveryFeeCents: s.marketRuns.deliveryFeeCents,
      status: s.marketRuns.status,
    })
    .from(s.marketRuns)
    .innerJoin(
      s.markets,
      s.networkWhere(db, s.markets, eq(s.marketRuns.marketId, s.markets.id)),
    )
    .where(
      s.networkWhere(
        db,
        s.marketRuns,
        sql`${s.marketRuns.cutoffAt} > now() AND ${s.marketRuns.startsAt} <= now() + interval '14 days' AND ${s.marketRuns.status} = 'scheduled'`,
      ),
    )
    .orderBy(asc(s.marketRuns.startsAt))
    .limit(100);
}

export const availableQuantity =
  sql`${s.inventory.quantity} - ${s.inventory.reservedQuantity}`.mapWith(
    Number,
  );

export function marketInventory(
  db: s.Database,
  runIds: string[],
  images?: ImagesConfig,
) {
  return db
    .select({
      id: s.inventory.id,
      runId: s.inventory.runId,
      produceId: s.produce.id,
      image: assetImageSelect(images),
      name: s.produce.name,
      description: s.produce.description,
      category: s.produce.category,
      unit: s.produce.unit,
      priceCents: s.inventory.priceCents,
      quantity: s.inventory.quantity,
      reservedQuantity: s.inventory.reservedQuantity,
      availableQuantity,
      active: s.inventory.active,
      source: s.farms.name,
    })
    .from(s.inventory)
    .innerJoin(
      s.produce,
      s.networkWhere(db, s.produce, eq(s.produce.id, s.inventory.produceId)),
    )
    .innerJoin(
      s.farms,
      s.networkWhere(db, s.farms, eq(s.farms.id, s.produce.farmId)),
    )
    .leftJoin(s.assets, produceAssetJoin(db))
    .where(
      s.networkWhere(
        db,
        s.inventory,
        and(
          inArray(s.inventory.runId, runIds),
          eq(s.inventory.active, true),
          eq(s.farms.active, true),
        ),
      ),
    )
    .orderBy(asc(s.produce.name));
}

export const produceFilters = z.object({
  search: z.string().trim().max(100).default(''),
  category: z.enum(s.produceCategory.enumValues).optional(),
  farmId: z.uuid().optional(),
});
export const adminProduceFilters = produceFilters.extend({
  id: z.uuid().optional(),
  missingImage: z.boolean().default(false),
  offset: z.number().int().min(0).max(1_000_000).default(0),
  limit: z.number().int().min(1).max(100).default(25),
});

function produceSelection(images?: ImagesConfig) {
  return {
    id: s.produce.id,
    name: s.produce.name,
    description: s.produce.description,
    category: s.produce.category,
    unit: s.produce.unit,
    image: assetImageSelect(images),
    farm: { id: s.farms.id, name: s.farms.name, location: s.farms.location },
  };
}

function matchingProduce(
  db: s.Database,
  input: z.infer<typeof produceFilters>,
) {
  const search = '%' + input.search.replace(/[\\%_]/g, '\\$&') + '%';
  return s.networkWhere(
    db,
    s.produce,
    and(
      input.farmId ? eq(s.produce.farmId, input.farmId) : undefined,
      input.category ? eq(s.produce.category, input.category) : undefined,
      input.search
        ? or(ilike(s.produce.name, search), ilike(s.farms.name, search))
        : undefined,
    ),
  );
}

export function listProduce(
  db: s.Database,
  input: z.infer<typeof produceFilters>,
  images?: ImagesConfig,
) {
  return db
    .select({
      ...produceSelection(images),
      priceCents: s.produce.priceCents,
      availableQuantity: s.produce.availableQuantity,
    })
    .from(s.produce)
    .leftJoin(s.assets, produceAssetJoin(db))
    .innerJoin(
      s.farms,
      s.networkWhere(db, s.farms, eq(s.produce.farmId, s.farms.id)),
    )
    .where(matchingProduce(db, input))
    .orderBy(asc(s.produce.name), asc(s.produce.id))
    .limit(100);
}

export function listAdminProduce(
  db: s.Database,
  input: z.infer<typeof adminProduceFilters>,
  images?: ImagesConfig,
) {
  // Preview both inventory constraints. updateProduce still checks under the row lock.
  const stock = db
    .select({ id: s.inventory.id })
    .from(s.inventory)
    .where(
      s.networkWhere(db, s.inventory, eq(s.inventory.produceId, s.produce.id)),
    );
  const template = db
    .select({ id: s.scheduleInventory.scheduleId })
    .from(s.scheduleInventory)
    .where(
      s.networkWhere(
        db,
        s.scheduleInventory,
        eq(s.scheduleInventory.produceId, s.produce.id),
      ),
    );
  return db
    .select({
      ...produceSelection(images),
      updatedAt: s.produce.updatedAt,
      farmActive: s.farms.active,
      hasInventory: sql<boolean>`exists (${stock}) or exists (${template})`,
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(s.produce)
    .leftJoin(s.assets, produceAssetJoin(db))
    .innerJoin(
      s.farms,
      s.networkWhere(db, s.farms, eq(s.produce.farmId, s.farms.id)),
    )
    .where(
      and(
        matchingProduce(db, input),
        input.id ? eq(s.produce.id, input.id) : undefined,
        input.missingImage ? isNull(s.assets.id) : undefined,
      ),
    )
    .orderBy(asc(s.produce.name), asc(s.farms.name), asc(s.produce.id))
    .limit(input.limit)
    .offset(input.offset);
}
