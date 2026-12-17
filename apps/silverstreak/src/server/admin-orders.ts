import type { OrderStatus } from '@market/api/router';
import type { Admin } from './admin-workspace';
import { nonCancelledOrderStatuses } from './order-statuses';
export type Order = Awaited<ReturnType<Admin['orders']['query']>>[number];
export type Driver = Awaited<ReturnType<Admin['drivers']['query']>>[number];
export const orderViews = {
  all: 'All orders',
  unassigned: 'Unassigned',
  progress: 'In progress',
  issues: 'Needs attention',
  delivered: 'Delivered',
};
export const orderStatuses: Record<OrderStatus, string> = {
  placed: 'Placed',
  claimed: 'Claimed',
  shopping: 'Shopping',
  ready: 'Ready',
  out_for_delivery: 'Out for delivery',
  delivered: 'Delivered',
  delivery_failed: 'Delivery failed',
  unavailable: 'Unavailable',
  cancelled: 'Cancelled',
};
export function statuses(
  view: keyof typeof orderViews,
  includeCancelled: boolean,
): OrderStatus[] {
  switch (view) {
    case 'unassigned':
      return ['placed'];
    case 'progress':
      return ['claimed', 'shopping', 'ready', 'out_for_delivery'];
    case 'issues':
      return ['delivery_failed', 'unavailable'];
    case 'delivered':
      return ['delivered'];
    default:
      return includeCancelled ? [] : nonCancelledOrderStatuses;
  }
}
