import type { TRPCClient } from '@trpc/client';
import type { AppRouter } from '@market/api/router';
import type { DriverScenario } from './mode';

type Client = TRPCClient<AppRouter>;
type Workspace = Awaited<ReturnType<Client['driver']['workspace']['query']>>;
type Trip = NonNullable<Workspace['trip']>;
type OrderGroups = Awaited<
  ReturnType<Client['driver']['orderGroups']['query']>
>;

const createdAt = '2026-06-01T17:00:00.000Z';
const market: Trip['market'] = {
  id: 'preview-market',
  networkId: 'preview-network',
  name: 'Oak Grove Farmers Market',
  address: 'Oak Grove Town Square',
  timezone: 'America/Los_Angeles',
  createdAt,
};
const run: Trip['run'] = {
  id: 'preview-run',
  marketId: market.id,
  networkId: market.networkId,
  scheduleId: null,
  startsAt: '2026-06-06T16:00:00.000Z',
  endsAt: '2026-06-06T20:00:00.000Z',
  cutoffAt: '2026-06-06T01:00:00.000Z',
  deliveryStartAt: '2026-06-06T20:00:00.000Z',
  deliveryEndAt: '2026-06-06T23:00:00.000Z',
  deliveryFeeCents: 600,
  status: 'scheduled',
  createdAt,
};
const availableOrders = ['00000001', '00000002'].map((id, index) => ({
  id,
  runId: run.id,
  status: 'placed' as const,
  driverId: null,
  isOwnOrder: false,
  city: 'Oak Grove',
  postalCode: '95000',
  itemCount: index + 2,
  estimatedTotalCents: 1400 + index * 400,
  deliveryFeeCents: run.deliveryFeeCents,
  createdAt,
}));
const orderGroups: OrderGroups = {
  markets: [
    {
      market,
      orderCount: availableOrders.length,
      dates: [
        {
          run,
          page: {
            items: availableOrders,
            total: availableOrders.length,
            hasMore: false,
            nextOffset: null,
          },
        },
      ],
    },
  ],
  totalGroups: 1,
  hasMore: false,
  nextOffset: null,
};

function workspace(scenario: DriverScenario): Workspace {
  if (scenario === 'empty') return { trips: [], trip: null };

  const shopping = scenario === 'shop';
  const packed = scenario === 'deliver';
  const farm = {
    farmId: 'preview-farm',
    name: 'Juniper Farm',
    location: 'East row, stall 4',
    phone: '',
    notes: '',
  };
  const orderId = '00000003';
  const item: Trip['orders'][number]['items'][number] = {
    id: 'preview-item',
    networkId: market.networkId,
    orderId,
    inventoryId: 'preview-oranges',
    farmId: farm.farmId,
    farmName: farm.name,
    farmLocation: farm.location,
    name: 'Navel oranges',
    unit: 'bag',
    quantity: 2,
    priceCents: 400,
    fulfilledQuantity: shopping ? null : 2,
    actualCostCents: shopping ? null : 500,
    packedAt: packed ? run.deliveryStartAt : null,
    purchase: null,
  };
  const order: Trip['orders'][number] = {
    id: orderId,
    customerName: 'Sam Chen',
    isOwnOrder: false,
    address: '42 Example Lane, Oak Grove',
    phone: '555-0100',
    deliveryNotes: 'Leave the bag by the front gate.',
    lastAttempt: null,
    status: shopping ? 'shopping' : 'ready',
    actualTotalCents: shopping ? null : 1400,
    cashCollectedCents: 0,
    cashRecordedAt: null,
    cashNote: '',
    items: [item],
  };
  return {
    trips: [{ market, run, orderCount: 1 }],
    trip: {
      market,
      run,
      orders: [order],
      availableCount: 0,
      teammates: [],
      vendors: [
        {
          ...farm,
          items: [
            {
              inventoryId: item.inventoryId,
              name: item.name,
              unit: item.unit,
              requestedQuantity: item.quantity,
              purchasedQuantity: item.fulfilledQuantity ?? 0,
              remainingQuantity: shopping ? item.quantity : 0,
              shortageQuantity: 0,
              totalCostCents: item.actualCostCents ?? 0,
              allocations: [
                {
                  orderId,
                  orderItemId: item.id,
                  customerName: order.customerName,
                  isOwnOrder: order.isOwnOrder,
                  status: order.status,
                  quantity: item.quantity,
                  purchasedQuantity: item.fulfilledQuantity,
                  totalCostCents: item.actualCostCents,
                  purchaseUpdatedAt: null,
                },
              ],
            },
          ],
        },
      ],
      claimedOrderCount: 0,
      shoppingOrderCount: shopping ? 1 : 0,
      progress: {
        step: scenario,
        ordersTotal: 1,
        shoppingItemsTotal: 1,
        shoppingItemsRecorded: shopping ? 0 : 1,
        packingItemsTotal: shopping ? 0 : 1,
        packingItemsPacked: packed ? 1 : 0,
        deliveriesTotal: shopping ? 0 : 1,
        deliveriesCompleted: 0,
        cashOutstandingCents: order.actualTotalCents ?? 0,
      },
      actions: { startShopping: false, finishShopping: false },
    },
  };
}

export function mockDriverFetch(
  scenario: DriverScenario,
  request: RequestInfo | URL,
  method?: string,
) {
  const url = request instanceof Request ? request.url : request;
  const requestMethod =
    method ?? (request instanceof Request ? request.method : 'GET');
  if (requestMethod !== 'GET')
    throw new Error('Changes are disabled in the preview.');

  const responses = {
    'driver.workspace': workspace(scenario),
    'driver.orderGroups': orderGroups,
    'markets.list': [market],
  };
  const { pathname } = new URL(url, window.location.origin);
  // httpBatchLink expects one result per procedure, in request order.
  return Response.json(
    pathname
      .slice('/trpc/'.length)
      .split(',')
      .map((procedure) => {
        if (!Object.hasOwn(responses, procedure))
          throw new Error(`No preview data for ${procedure}.`);
        return {
          result: { data: responses[procedure as keyof typeof responses] },
        };
      }),
  );
}
