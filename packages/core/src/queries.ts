import {
  and,
  asc,
  desc,
  eq,
  getTableColumns,
  gt,
  ilike,
  inArray,
  or,
  sql,
} from 'drizzle-orm';
import * as s from '@market/db';
import {
  ensure,
  driverSetup,
  canCancelOrder,
  type Actor,
} from './operations.js';
export function recentJobRuns(
  db: s.Database,
  includeEmpty = false,
  options: {
    name?: string;
    failed?: boolean;
    offset?: number;
  } = {},
) {
  return db
    .select({
      ...getTableColumns(s.backgroundJobRuns),
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(s.backgroundJobRuns)
    .where(
      s.networkWhere(
        db,
        s.backgroundJobRuns,
        and(
          options.name ? eq(s.backgroundJobRuns.name, options.name) : undefined,
          options.failed ? eq(s.backgroundJobRuns.status, 'failed') : undefined,
          includeEmpty
            ? undefined
            : or(
                eq(s.backgroundJobRuns.status, 'failed'),
                gt(s.backgroundJobRuns.impactedEntities, 0),
              ),
        ),
      ),
    )
    .orderBy(desc(s.backgroundJobRuns.startedAt), desc(s.backgroundJobRuns.id))
    .limit(20)
    .offset(options.offset ?? 0);
}
export async function orderDetails<T extends typeof s.orders.$inferSelect>(
  db: s.Database,
  rows: T[],
) {
  if (!rows.length) return [];
  const ids = rows.map((r) => r.id);
  const runs = await db
    .select()
    .from(s.marketRuns)
    .where(
      s.networkWhere(
        db,
        s.marketRuns,
        inArray(s.marketRuns.id, [...new Set(rows.map((r) => r.runId))]),
      ),
    );
  const items = await db
    .select()
    .from(s.orderItems)
    .where(
      s.networkWhere(db, s.orderItems, inArray(s.orderItems.orderId, ids)),
    );
  const events = await db
    .select()
    .from(s.orderEvents)
    .where(
      s.networkWhere(db, s.orderEvents, inArray(s.orderEvents.orderId, ids)),
    )
    .orderBy(asc(s.orderEvents.createdAt));
  const driverIds = [
    ...new Set(rows.flatMap((row) => (row.driverId ? [row.driverId] : []))),
  ];
  const drivers = driverIds.length
    ? await db
        .select({
          id: s.driverProfiles.userId,
          name: s.user.name,
          phone: s.driverProfiles.phone,
        })
        .from(s.driverProfiles)
        .innerJoin(s.user, eq(s.user.id, s.driverProfiles.userId))
        .where(
          s.networkWhere(
            db,
            s.driverProfiles,
            inArray(s.driverProfiles.userId, driverIds),
          ),
        )
    : [];
  return rows.map((order) => ({
    ...order,
    driver: drivers.find((driver) => driver.id === order.driverId) ?? null,
    run: runs.find((run) => run.id === order.runId)!,
    items: items.filter((i) => i.orderId === order.id),
    events: events.filter((e) => e.orderId === order.id),
  }));
}
export async function driverOrderDetail(
  db: s.Database,
  id: string,
  actor: Actor,
) {
  const [driver] = await db
    .select()
    .from(s.driverProfiles)
    .where(
      s.networkWhere(
        db,
        s.driverProfiles,
        eq(s.driverProfiles.userId, actor.id),
      ),
    );
  ensure(
    actor.admin || (driver && driverSetup(driver).ready),
    'Approved driver access required',
    'FORBIDDEN',
  );
  const [order] = await db
    .select()
    .from(s.orders)
    .where(s.networkWhere(db, s.orders, eq(s.orders.id, id)));
  ensure(
    order && (actor.admin || order.driverId === actor.id),
    'Order not found',
    'NOT_FOUND',
  );
  const [detail] = await orderDetails(db, [order]);
  const [market] = await db
    .select()
    .from(s.markets)
    .where(
      s.networkWhere(db, s.markets, eq(s.markets.id, detail!.run.marketId)),
    );
  const purchases = await db
    .select({
      itemId: s.orderItems.id,
      purchase: s.purchases,
      contactPhone: s.farms.contactPhone,
      notes: s.farms.notes,
    })
    .from(s.orderItems)
    .innerJoin(
      s.farms,
      s.networkWhere(db, s.farms, eq(s.farms.id, s.orderItems.farmId)),
    )
    .leftJoin(
      s.purchases,
      s.networkWhere(
        db,
        s.purchases,
        eq(s.purchases.orderItemId, s.orderItems.id),
      ),
    )
    .where(s.networkWhere(db, s.orderItems, eq(s.orderItems.orderId, id)));
  return {
    ...detail!,
    isOwnOrder: order.customerId === actor.id,
    market: market!,
    items: detail!.items.map((item) => ({
      ...item,
      purchase: purchases.find((p) => p.itemId === item.id)?.purchase ?? null,
      farmContactPhone:
        purchases.find((p) => p.itemId === item.id)?.contactPhone ?? '',
      farmNotes: purchases.find((p) => p.itemId === item.id)?.notes ?? '',
    })),
  };
}
export async function runDetail(db: s.Database, id: string, actor: Actor) {
  ensure(actor.admin, 'Administrator access required', 'FORBIDDEN');
  const [run] = await db
    .select()
    .from(s.marketRuns)
    .where(s.networkWhere(db, s.marketRuns, eq(s.marketRuns.id, id)));
  ensure(run, 'Run not found', 'NOT_FOUND');
  const rows = await db
    .select()
    .from(s.orders)
    .where(s.networkWhere(db, s.orders, eq(s.orders.runId, id)))
    .orderBy(asc(s.orders.createdAt), asc(s.orders.id));
  return { run, orders: await orderDetails(db, rows) };
}
function orderRows(
  db: s.Database,
  input: {
    customerId?: string;
    search?: string;
    runId?: string;
    statuses?: (typeof s.orderStatus.enumValues)[number][];
    limit?: number;
    offset?: number;
  },
) {
  const search = input.search;
  const term = '%' + (search || '').replace(/[\\%_]/g, '\\$&') + '%';
  const digits =
    search && /^[\d() .+-]+$/.test(search) ? search.replace(/\D/g, '') : '';
  return db
    .select({
      ...getTableColumns(s.orders),
      total: sql<number>`count(*) over ()`.mapWith(Number),
    })
    .from(s.orders)
    .where(
      s.networkWhere(
        db,
        s.orders,
        and(
          input.customerId
            ? eq(s.orders.customerId, input.customerId)
            : undefined,
          input.runId ? eq(s.orders.runId, input.runId) : undefined,
          search
            ? or(
                ilike(sql`${s.orders.id}::text`, term),
                ilike(s.orders.customerName, term),
                ilike(s.orders.address, term),
                digits
                  ? sql`regexp_replace(${s.orders.phone}, '[^0-9]', '', 'g') like ${'%' + digits + '%'}`
                  : undefined,
              )
            : undefined,
          input.statuses?.length
            ? inArray(s.orders.status, input.statuses)
            : undefined,
        ),
      ),
    )
    .orderBy(desc(s.orders.createdAt), desc(s.orders.id))
    .limit(input.limit ?? 100)
    .offset(input.offset ?? 0);
}
export async function listOrders(
  db: s.Database,
  input: Parameters<typeof orderRows>[1],
) {
  return orderDetails(db, await orderRows(db, input));
}
// Keep personal views identical for customers, drivers and administrators.
// Never spread full rows here. Staff notes, costs and audit events are private.
export function customerOrder(order: typeof s.orders.$inferSelect) {
  const {
    id,
    requestId,
    runId,
    status,
    customerName,
    phone,
    address,
    deliveryNotes,
    deliveryFeeCents,
    estimatedTotalCents,
    actualTotalCents,
    createdAt,
    deliveredAt,
  } = order;
  return {
    id,
    requestId,
    runId,
    status,
    customerName,
    phone,
    address,
    deliveryNotes,
    deliveryFeeCents,
    estimatedTotalCents,
    actualTotalCents,
    createdAt,
    deliveredAt,
  };
}

export async function customerOrders(
  db: s.Database,
  userId: string,
  options: Omit<Parameters<typeof listOrders>[1], 'customerId'>,
) {
  const rows = await orderRows(db, { ...options, customerId: userId });
  if (!rows.length) return [];
  const [runs, items] = await Promise.all([
    db
      .select({
        id: s.marketRuns.id,
        marketId: s.marketRuns.marketId,
        status: s.marketRuns.status,
        deliveryStartAt: s.marketRuns.deliveryStartAt,
        deliveryEndAt: s.marketRuns.deliveryEndAt,
        cutoffAt: s.marketRuns.cutoffAt,
      })
      .from(s.marketRuns)
      .where(
        s.networkWhere(
          db,
          s.marketRuns,
          inArray(s.marketRuns.id, [...new Set(rows.map((row) => row.runId))]),
        ),
      ),
    db
      .select({
        orderId: s.orderItems.orderId,
        name: s.orderItems.name,
        farmName: s.orderItems.farmName,
        unit: s.orderItems.unit,
        priceCents: s.orderItems.priceCents,
        quantity: s.orderItems.quantity,
        fulfilledQuantity: s.orderItems.fulfilledQuantity,
      })
      .from(s.orderItems)
      .where(
        s.networkWhere(
          db,
          s.orderItems,
          inArray(
            s.orderItems.orderId,
            rows.map((row) => row.id),
          ),
        ),
      ),
  ]);
  const now = new Date();
  return rows.map((order) => {
    const run = runs.find((run) => run.id === order.runId)!;
    return {
      ...customerOrder(order),
      run,
      canCancel: canCancelOrder(order, run, now),
      items: items
        .filter((item) => item.orderId === order.id)
        .map(({ orderId, ...item }) => item),
    };
  });
}

export function myOrders(
  db: s.Database,
  userId: string,
  statuses: (typeof s.orderStatus.enumValues)[number][] = [],
) {
  return customerOrders(db, userId, { statuses });
}
export type DriverView = 'available' | 'mine';
type ReadDb = Pick<s.Database, 'select'>;
const driverSummaryColumns = (actor: Actor) => ({
  isOwnOrder: sql<boolean>`${s.orders.customerId} = ${actor.id}`.as(
    'is_own_order',
  ),
  id: s.orders.id,
  runId: s.orders.runId,
  status: s.orders.status,
  driverId: s.orders.driverId,
  city: s.orders.city,
  postalCode: s.orders.postalCode,
  estimatedTotalCents: s.orders.estimatedTotalCents,
  deliveryFeeCents: s.orders.deliveryFeeCents,
  createdAt: s.orders.createdAt,
  itemCount:
    sql`coalesce((select sum(quantity) from order_items where order_id = ${s.orders.id}),0)`
      .mapWith(Number)
      .as('item_count'),
});
function driverOrderFilter(
  actor: Actor,
  input: { view: DriverView; runId?: string; marketId?: string },
) {
  return and(
    input.runId ? eq(s.orders.runId, input.runId) : undefined,
    input.marketId ? eq(s.marketRuns.marketId, input.marketId) : undefined,
    input.view === 'mine'
      ? eq(s.orders.driverId, actor.id)
      : and(
          eq(s.orders.status, 'placed'),
          sql`${s.orders.driverId} IS NULL`,
          eq(s.marketRuns.status, 'scheduled'),
          sql`${s.marketRuns.endsAt} > now()`,
        ),
  );
}
async function requireDriver(db: ReadDb, actor: Actor) {
  const [profile] = await db
    .select()
    .from(s.driverProfiles)
    .where(
      s.networkWhere(
        db,
        s.driverProfiles,
        eq(s.driverProfiles.userId, actor.id),
      ),
    );
  ensure(
    actor.globalAdmin || (profile && driverSetup(profile).ready),
    'Approved driver access required',
    'FORBIDDEN',
  );
}
export async function driverOrders(
  db: s.Database,
  actor: Actor,
  input: { view: DriverView; runId: string; limit: number; offset: number },
) {
  return db.transaction(
    async (tx) => {
      await requireDriver(tx, actor);
      const filter = driverOrderFilter(actor, input);
      const [count] = await tx
        .select({ total: sql<number>`count(*)::int` })
        .from(s.orders)
        .innerJoin(
          s.marketRuns,
          s.networkWhere(tx, s.marketRuns, eq(s.marketRuns.id, s.orders.runId)),
        )
        .where(s.networkWhere(tx, s.orders, filter));
      const items = await tx
        .select(driverSummaryColumns(actor))
        .from(s.orders)
        .innerJoin(
          s.marketRuns,
          s.networkWhere(tx, s.marketRuns, eq(s.marketRuns.id, s.orders.runId)),
        )
        .where(s.networkWhere(tx, s.orders, filter))
        .orderBy(asc(s.orders.createdAt), asc(s.orders.id))
        .limit(input.limit)
        .offset(input.offset);
      const total = count!.total,
        hasMore = input.offset + items.length < total;
      return {
        items,
        total,
        hasMore,
        nextOffset: hasMore ? input.offset + input.limit : null,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
export async function driverOrderGroups(
  db: s.Database,
  actor: Actor,
  input: {
    view: DriverView;
    marketId?: string;
    limit: number;
    offset: number;
    orderLimit: number;
  },
) {
  return db.transaction(
    async (tx) => {
      await requireDriver(tx, actor);
      const filter = driverOrderFilter(actor, input);
      const [count] = await tx
        .select({ total: sql<number>`count(distinct ${s.orders.runId})::int` })
        .from(s.orders)
        .innerJoin(
          s.marketRuns,
          s.networkWhere(tx, s.marketRuns, eq(s.marketRuns.id, s.orders.runId)),
        )
        .where(s.networkWhere(tx, s.orders, filter));
      const rows = await tx
        .select({
          run: s.marketRuns,
          market: s.markets,
          orderCount: sql<number>`count(*)::int`,
          priority: sql<number>`min(case when ${s.orders.status} in ('claimed','shopping','ready','out_for_delivery','delivery_failed') then 0 else 1 end)`,
        })
        .from(s.orders)
        .innerJoin(
          s.marketRuns,
          s.networkWhere(tx, s.marketRuns, eq(s.marketRuns.id, s.orders.runId)),
        )
        .innerJoin(
          s.markets,
          s.networkWhere(
            tx,
            s.markets,
            eq(s.markets.id, s.marketRuns.marketId),
          ),
        )
        .where(s.networkWhere(tx, s.orders, filter))
        .groupBy(s.marketRuns.id, s.markets.id)
        .orderBy(
          sql`min(case when ${s.orders.status} in ('claimed','shopping','ready','out_for_delivery','delivery_failed') then 0 else 1 end)`,
          asc(s.marketRuns.startsAt),
          asc(s.markets.id),
          asc(s.marketRuns.id),
        )
        .limit(input.limit + 1)
        .offset(input.offset);
      const hasMore = rows.length > input.limit,
        page = rows.slice(0, input.limit);
      const runIds = page.map((row) => row.run.id);
      // Rank within each date so a busy date cannot consume another date's order page.
      const ranked = tx
        .select({
          ...driverSummaryColumns(actor),
          position:
            sql<number>`row_number() over (partition by ${s.orders.runId} order by ${s.orders.createdAt},${s.orders.id})`.as(
              'position',
            ),
        })
        .from(s.orders)
        .innerJoin(
          s.marketRuns,
          s.networkWhere(tx, s.marketRuns, eq(s.marketRuns.id, s.orders.runId)),
        )
        .where(
          s.networkWhere(
            tx,
            s.orders,
            and(filter, inArray(s.orders.runId, runIds)),
          ),
        )
        .as('ranked_orders');
      const orderRows = runIds.length
        ? await tx
            .select()
            .from(ranked)
            .where(sql`${ranked.position} <= ${input.orderLimit}`)
            .orderBy(asc(ranked.runId), asc(ranked.position))
        : [];
      type OrderPage = {
        items: Omit<(typeof orderRows)[number], 'position'>[];
        total: number;
        hasMore: boolean;
        nextOffset: number | null;
      };
      const markets: {
        market: (typeof page)[number]['market'];
        orderCount: number;
        dates: { run: (typeof page)[number]['run']; page: OrderPage }[];
      }[] = [];
      for (const row of page) {
        let market = markets.find((group) => group.market.id === row.market.id);
        if (!market) {
          market = { market: row.market, orderCount: 0, dates: [] };
          markets.push(market);
        }
        market.orderCount += row.orderCount;
        const items = orderRows
          .filter((order) => order.runId === row.run.id)
          .map(({ position: _position, ...order }) => order);
        const more = items.length < row.orderCount;
        market.dates.push({
          run: row.run,
          page: {
            items,
            total: row.orderCount,
            hasMore: more,
            nextOffset: more ? input.orderLimit : null,
          },
        });
      }
      return {
        markets,
        totalGroups: count!.total,
        hasMore,
        nextOffset: hasMore ? input.offset + input.limit : null,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

export async function driverShoppingList(
  db: s.Database,
  actor: Actor,
  runId: string,
) {
  return db.transaction(
    async (tx) => {
      await requireDriver(tx, actor);
      const [location] = await tx
        .select({ run: s.marketRuns, market: s.markets })
        .from(s.marketRuns)
        .innerJoin(
          s.markets,
          s.networkWhere(
            tx,
            s.markets,
            eq(s.markets.id, s.marketRuns.marketId),
          ),
        )
        .where(s.networkWhere(tx, s.marketRuns, eq(s.marketRuns.id, runId)));
      ensure(location, 'Market date not found', 'NOT_FOUND');
      // This deliberately has no order-page limit: it is the driver's entire trip.
      const assigned = await tx
        .select()
        .from(s.orders)
        .where(
          s.networkWhere(
            tx,
            s.orders,
            and(
              eq(s.orders.runId, runId),
              eq(s.orders.driverId, actor.id),
              sql`${s.orders.status} <> 'cancelled'`,
            ),
          ),
        )
        .orderBy(asc(s.orders.createdAt), asc(s.orders.id));
      ensure(
        assigned.length,
        'No assigned orders for this market date',
        'NOT_FOUND',
      );
      const rows = await tx
        .select({ item: s.orderItems, purchase: s.purchases, farm: s.farms })
        .from(s.orderItems)
        .leftJoin(
          s.purchases,
          s.networkWhere(
            tx,
            s.purchases,
            eq(s.purchases.orderItemId, s.orderItems.id),
          ),
        )
        .innerJoin(
          s.farms,
          s.networkWhere(tx, s.farms, eq(s.farms.id, s.orderItems.farmId)),
        )
        .where(
          s.networkWhere(
            tx,
            s.orderItems,
            inArray(
              s.orderItems.orderId,
              assigned.map((order) => order.id),
            ),
          ),
        )
        .orderBy(asc(s.orderItems.name), asc(s.orderItems.id));
      // The first failure after dispatch holds the reason. Later events
      // (for example a handoff) can carry the same status with a different note.
      const failedIds = assigned
        .filter((order) => order.status === 'delivery_failed')
        .map((order) => order.id);
      const attempts = failedIds.length
        ? await tx
            .selectDistinctOn([s.orderEvents.orderId], {
              orderId: s.orderEvents.orderId,
              note: s.orderEvents.note,
            })
            .from(s.orderEvents)
            .where(
              s.networkWhere(
                tx,
                s.orderEvents,
                and(
                  inArray(s.orderEvents.orderId, failedIds),
                  eq(s.orderEvents.status, 'delivery_failed'),
                  sql`${s.orderEvents.createdAt} >= (
                    select max(dispatch.created_at) from ${s.orderEvents} dispatch
                    where dispatch.order_id = ${s.orderEvents.orderId}
                      and dispatch.network_id = ${s.orderEvents.networkId}
                      and dispatch.status = 'out_for_delivery'
                  )`,
                ),
              ),
            )
            .orderBy(s.orderEvents.orderId, asc(s.orderEvents.createdAt))
        : [];
      const orders = assigned.map((order) => ({
        id: order.id,
        isOwnOrder: order.customerId === actor.id,
        customerName: order.customerName,
        address: order.address,
        phone: order.phone,
        deliveryNotes: order.deliveryNotes,
        lastAttempt:
          attempts.find((attempt) => attempt.orderId === order.id)?.note ??
          null,
        status: order.status,
        actualTotalCents: order.actualTotalCents,
        cashCollectedCents: order.cashCollectedCents,
        cashRecordedAt: order.cashRecordedAt,
        cashNote: order.cashNote,
        items: rows
          .filter((row) => row.item.orderId === order.id)
          .map((row) => ({ ...row.item, purchase: row.purchase })),
      }));
      type Allocation = {
        orderId: string;
        orderItemId: string;
        customerName: string;
        isOwnOrder: boolean;
        status: (typeof orders)[number]['status'];
        quantity: number;
        purchasedQuantity: number | null;
        totalCostCents: number | null;
        purchaseUpdatedAt: string | null;
      };
      type Product = {
        inventoryId: string;
        name: string;
        unit: string;
        requestedQuantity: number;
        purchasedQuantity: number;
        remainingQuantity: number;
        shortageQuantity: number;
        totalCostCents: number;
        allocations: Allocation[];
      };
      const vendors: {
        farmId: string;
        name: string;
        location: string;
        phone: string;
        notes: string;
        items: Product[];
      }[] = [];
      for (const order of orders) {
        if (order.status === 'delivered') continue;
        for (const item of order.items) {
          const farm = rows.find((row) => row.item.id === item.id)!.farm;
          let vendor = vendors.find((group) => group.farmId === item.farmId);
          if (!vendor) {
            vendor = {
              farmId: item.farmId,
              name: item.farmName,
              location: item.farmLocation,
              phone: farm.contactPhone,
              notes: farm.notes,
              items: [],
            };
            vendors.push(vendor);
          }
          let product = vendor.items.find(
            (product) => product.inventoryId === item.inventoryId,
          );
          if (!product) {
            product = {
              inventoryId: item.inventoryId,
              name: item.name,
              unit: item.unit,
              requestedQuantity: 0,
              purchasedQuantity: 0,
              remainingQuantity: 0,
              shortageQuantity: 0,
              totalCostCents: 0,
              allocations: [],
            };
            vendor.items.push(product);
          }
          const bought =
            item.fulfilledQuantity ?? item.purchase?.quantity ?? null;
          product.requestedQuantity += item.quantity;
          product.purchasedQuantity += bought ?? 0;
          product.totalCostCents +=
            item.actualCostCents ?? item.purchase?.totalCostCents ?? 0;
          if (bought === null && ['claimed', 'shopping'].includes(order.status))
            product.remainingQuantity += item.quantity;
          else if (bought !== null)
            product.shortageQuantity += item.quantity - bought;
          product.allocations.push({
            orderId: order.id,
            orderItemId: item.id,
            customerName: order.customerName,
            isOwnOrder: order.isOwnOrder,
            status: order.status,
            quantity: item.quantity,
            purchasedQuantity: bought,
            totalCostCents:
              item.actualCostCents ?? item.purchase?.totalCostCents ?? null,
            purchaseUpdatedAt: item.purchase?.updatedAt.toISOString() ?? null,
          });
        }
      }
      vendors.sort(
        (a, b) =>
          a.name.localeCompare(b.name) || a.farmId.localeCompare(b.farmId),
      );
      for (const vendor of vendors)
        vendor.items.sort(
          (a, b) =>
            a.name.localeCompare(b.name) ||
            a.inventoryId.localeCompare(b.inventoryId),
        );
      return {
        ...location,
        orders,
        vendors,
        claimedOrderCount: orders.filter((order) => order.status === 'claimed')
          .length,
        shoppingOrderCount: orders.filter(
          (order) => order.status === 'shopping',
        ).length,
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}

// A single read model for the driver's current trip. The optional run ID also
// lets clients reopen a completed trip without mixing it into active work.
export async function driverWorkspace(
  db: s.Database,
  actor: Actor,
  runId?: string,
) {
  return db.transaction(
    async (tx) => {
      await requireDriver(tx, actor);
      const trips = await tx
        .select({
          run: s.marketRuns,
          market: s.markets,
          orderCount: sql<number>`count(*)::int`,
        })
        .from(s.orders)
        .innerJoin(
          s.marketRuns,
          s.networkWhere(tx, s.marketRuns, eq(s.marketRuns.id, s.orders.runId)),
        )
        .innerJoin(
          s.markets,
          s.networkWhere(
            tx,
            s.markets,
            eq(s.markets.id, s.marketRuns.marketId),
          ),
        )
        .where(
          s.networkWhere(
            tx,
            s.orders,
            and(
              eq(s.orders.driverId, actor.id),
              sql`(${s.orders.status} in ('claimed', 'shopping', 'ready', 'out_for_delivery', 'delivery_failed')
          or (${s.orders.status} = 'delivered' and ${s.orders.cashCollectedCents} < ${s.orders.actualTotalCents}))`,
            ),
          ),
        )
        .groupBy(s.marketRuns.id, s.markets.id)
        .orderBy(
          sql`min(case when ${s.orders.status} = 'claimed' then 1 else 0 end)`,
          asc(s.marketRuns.startsAt),
          asc(s.marketRuns.id),
        );
      const selected = runId ?? trips[0]?.run.id;
      if (!selected) return { trips, trip: null };
      const trip = await driverShoppingList(
        tx as unknown as s.Database,
        actor,
        selected,
      );
      const products = new Map<string, (typeof trip.orders)[number]['items']>();
      for (const order of trip.orders)
        for (const item of order.items) {
          const lines = products.get(item.inventoryId) ?? [];
          lines.push(item);
          products.set(item.inventoryId, lines);
        }
      const shoppingItemsRecorded = [...products.values()].filter((lines) =>
        lines.every(
          (item) => item.fulfilledQuantity !== null || item.purchase !== null,
        ),
      ).length;
      const deliveryOrders = trip.orders.filter((order) =>
        ['ready', 'out_for_delivery', 'delivery_failed', 'delivered'].includes(
          order.status,
        ),
      );
      const packingItems = deliveryOrders.flatMap((order) =>
        order.items.filter((item) => (item.fulfilledQuantity ?? 0) > 0),
      );
      const unpacked = deliveryOrders
        .filter((order) => order.status !== 'delivered')
        .some((order) =>
          order.items.some(
            (item) => (item.fulfilledQuantity ?? 0) > 0 && !item.packedAt,
          ),
        );
      const cashOutstandingCents = deliveryOrders.reduce(
        (sum, order) =>
          sum +
          Math.max(0, (order.actualTotalCents ?? 0) - order.cashCollectedCents),
        0,
      );
      const step =
        trip.claimedOrderCount || trip.shoppingOrderCount
          ? ('shop' as const)
          : unpacked
            ? ('pack' as const)
            : deliveryOrders.some((order) => order.status !== 'delivered') ||
                cashOutstandingCents
              ? ('deliver' as const)
              : ('complete' as const);
      const open =
        trip.run.startsAt <= new Date() &&
        trip.run.endsAt > new Date() &&
        trip.run.status !== 'cancelled';
      const [available] =
        trip.run.status === 'scheduled' && trip.run.endsAt > new Date()
          ? await tx
              .select({ count: sql<number>`count(*)::int` })
              .from(s.orders)
              .where(
                s.networkWhere(
                  tx,
                  s.orders,
                  and(
                    eq(s.orders.runId, selected),
                    eq(s.orders.status, 'placed'),
                    sql`${s.orders.driverId} is null`,
                  ),
                ),
              )
          : [];
      const teammates = actor.admin
        ? (
            await tx
              .select({ profile: s.driverProfiles, name: s.user.name })
              .from(s.driverProfiles)
              .innerJoin(s.user, eq(s.user.id, s.driverProfiles.userId))
              .where(
                s.networkWhere(
                  tx,
                  s.driverProfiles,
                  sql`${s.driverProfiles.userId} <> ${actor.id}`,
                ),
              )
              .orderBy(asc(s.user.name))
          )
            .filter((row) => driverSetup(row.profile).ready)
            .map((row) => ({ id: row.profile.userId, name: row.name }))
        : [];
      return {
        trips,
        trip: {
          ...trip,
          availableCount: available?.count ?? 0,
          teammates,
          progress: {
            step,
            ordersTotal: trip.orders.length,
            shoppingItemsTotal: products.size,
            shoppingItemsRecorded,
            packingItemsTotal: packingItems.length,
            packingItemsPacked: packingItems.filter((item) => item.packedAt)
              .length,
            deliveriesTotal: deliveryOrders.length,
            deliveriesCompleted: deliveryOrders.filter(
              (order) => order.status === 'delivered',
            ).length,
            cashOutstandingCents,
          },
          actions: {
            startShopping: trip.claimedOrderCount > 0 && open,
            finishShopping:
              trip.shoppingOrderCount > 0 &&
              trip.claimedOrderCount === 0 &&
              shoppingItemsRecorded === products.size,
          },
        },
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
}
