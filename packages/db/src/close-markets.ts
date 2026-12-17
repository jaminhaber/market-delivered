import { networkWhere, networkValues } from './network-scope.js';
import { and, asc, eq, inArray, isNull, min, sql } from 'drizzle-orm';
import type { Database } from './index.js';
import { networks } from './network-schema.js';
import {
  inventory,
  marketRuns,
  orderEvents,
  orderItems,
  orders,
} from './market-schema.js';

export const pendingOrderStatuses = ['placed', 'claimed'] as const;

// An unfinished delivery can leave an expired run open. Keep checking it until
// the closing transaction can complete it, even if no future dates exist.
const needsClosing = sql`(${marketRuns.status} IN ('scheduled','shopping','delivering') OR EXISTS (SELECT 1 FROM ${orders} WHERE ${orders.runId} = ${marketRuns.id} AND ${orders.status} IN ('placed','claimed')))`;

// The platform cron needs a single deadline across all non-deleted networks.
export async function nextMarketClose(db: Database) {
  const [row] = await db
    .select({ endsAt: min(marketRuns.endsAt) })
    .from(marketRuns)
    .innerJoin(networks, eq(networks.id, marketRuns.networkId))
    .where(and(isNull(networks.deletedAt), needsClosing));
  return row!.endsAt;
}

export async function closeExpiredMarkets(
  db: Pick<Database, 'transaction'>,
  asOf = new Date(),
) {
  return db.transaction(async (tx) => {
    // All checkout/fulfillment writes lock the run first. Use the same order here.
    const runs = await tx
      .select()
      .from(marketRuns)
      .where(
        networkWhere(
          tx,
          marketRuns,
          and(sql`${marketRuns.endsAt} <= ${asOf}`, needsClosing),
        ),
      )
      .orderBy(asc(marketRuns.id))
      .for('update');
    let ordersCancelled = 0;
    let runsClosed = 0;
    for (const run of runs) {
      const cancelled = await tx
        .update(orders)
        .set({
          status: 'cancelled',
          // Preserve collected cash and its original charge for manual reconciliation.
          actualTotalCents: sql`CASE WHEN ${orders.cashCollectedCents} = 0 THEN 0 ELSE ${orders.actualTotalCents} END`,
        })
        .where(
          networkWhere(
            tx,
            orders,
            and(
              eq(orders.runId, run.id),
              inArray(orders.status, [...pendingOrderStatuses]),
            ),
          ),
        )
        .returning({ id: orders.id });
      ordersCancelled += cancelled.length;
      if (cancelled.length) {
        const ids = cancelled.map((order) => order.id);
        const quantities = await tx
          .select({
            inventoryId: orderItems.inventoryId,
            quantity: sql`sum(${orderItems.quantity})`.mapWith(Number),
          })
          .from(orderItems)
          .where(networkWhere(tx, orderItems, inArray(orderItems.orderId, ids)))
          .groupBy(orderItems.inventoryId);
        for (const row of quantities)
          await tx
            .update(inventory)
            .set({
              reservedQuantity: sql`greatest(0, ${inventory.reservedQuantity} - ${row.quantity})`,
            })
            .where(
              networkWhere(tx, inventory, eq(inventory.id, row.inventoryId)),
            );
        await tx.insert(orderEvents).values(
          networkValues(
            tx,
            ids.map((orderId) => ({
              networkId: run.networkId,
              orderId,
              actorId: null,
              status: 'cancelled' as const,
              note: 'Automatically cancelled: the market closed before shopping started.',
              createdAt: asOf,
            })),
          ),
        );
      }
      const [active] = await tx
        .select({ id: orders.id })
        .from(orders)
        .where(
          networkWhere(
            tx,
            orders,
            and(
              eq(orders.runId, run.id),
              inArray(orders.status, [
                'shopping',
                'ready',
                'out_for_delivery',
                'delivery_failed',
              ]),
            ),
          ),
        )
        .limit(1);
      if (active) continue;
      await tx
        .update(marketRuns)
        .set({ status: 'completed' })
        .where(networkWhere(tx, marketRuns, eq(marketRuns.id, run.id)));
      runsClosed++;
    }
    return { ordersCancelled, runsClosed };
  });
}
