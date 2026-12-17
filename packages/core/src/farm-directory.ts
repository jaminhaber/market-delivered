import { createHash } from 'node:crypto';
import {
  and,
  asc,
  count,
  eq,
  getTableColumns,
  ilike,
  or,
  sql,
} from 'drizzle-orm';
import { z } from 'zod';
import * as s from '@market/db';

export const farmListInput = z.object({
  id: z.uuid().optional(),
  view: z
    .enum(['all', 'active', 'inactive', 'empty', 'missingPhone'])
    .default('all'),
  search: z.string().trim().max(150).default(''),
  limit: z.number().int().min(1).max(100).default(25),
  offset: z.number().int().min(0).max(1_000_000).default(0),
});

// Farms have no update timestamp. Compare the editable values, independently
// of changes to the number of listings, before replacing a farm's details.
export function farmVersion(farm: typeof s.farms.$inferSelect) {
  const { id, name, location, contactPhone, notes, active } = farm;
  return createHash('sha256')
    .update(JSON.stringify([id, name, location, contactPhone, notes, active]))
    .digest('hex');
}

export async function listFarms(
  db: s.Database,
  input: z.infer<typeof farmListInput>,
) {
  const { id, search, view } = input;
  const term = '%' + search.replace(/[\\%_]/g, '\\$&') + '%';
  const digits = /^[\d()\s+.-]+$/.test(search) ? search.replace(/\D/g, '') : '';
  const listings = count(s.produce.id);
  const rows = await db
    .select({
      ...getTableColumns(s.farms),
      produceCount: listings,
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(s.farms)
    .leftJoin(
      s.produce,
      s.networkWhere(db, s.produce, eq(s.produce.farmId, s.farms.id)),
    )
    .where(
      s.networkWhere(
        db,
        s.farms,
        and(
          id ? eq(s.farms.id, id) : undefined,
          view === 'active' || view === 'inactive'
            ? eq(s.farms.active, view === 'active')
            : undefined,
          view === 'missingPhone' ? eq(s.farms.contactPhone, '') : undefined,
          search
            ? or(
                ilike(s.farms.name, term),
                ilike(s.farms.location, term),
                digits
                  ? sql`regexp_replace(${s.farms.contactPhone}, '[^0-9]', '', 'g') like ${'%' + digits + '%'}`
                  : undefined,
              )
            : undefined,
        ),
      ),
    )
    .groupBy(s.farms.id)
    .having(view === 'empty' ? eq(listings, 0) : undefined)
    .orderBy(asc(s.farms.name), asc(s.farms.id))
    .limit(input.limit)
    .offset(input.offset);
  return rows.map((farm) => ({ ...farm, version: farmVersion(farm) }));
}
