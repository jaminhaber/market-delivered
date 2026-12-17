import { createHash } from 'node:crypto';
import type * as s from '@market/db';

// Compare only editable fields. Customer reservations change independently of
// stock edits and are rechecked under the market date lock.
function version(...values: unknown[]) {
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}

export function marketVersion(market: typeof s.markets.$inferSelect) {
  return version(market.id, market.name, market.address, market.timezone);
}
export function scheduleVersion(row: typeof s.marketSchedules.$inferSelect) {
  return version(
    row.id,
    row.marketId,
    row.weekday,
    row.opensMinute,
    row.closesMinute,
    row.cutoffMinutes,
    row.deliveryDelayMinutes,
    row.deliveryDurationMinutes,
    row.deliveryFeeCents,
    row.skipThanksgiving,
    row.active,
  );
}
export function stockVersion(
  row: Pick<
    typeof s.inventory.$inferSelect,
    'id' | 'quantity' | 'priceCents' | 'active'
  >,
) {
  return version(row.id, row.quantity, row.priceCents, row.active);
}
