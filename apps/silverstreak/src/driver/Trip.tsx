import { useEffect, useState } from 'react';
import { rpc } from './api';
import {
  count,
  due,
  money,
  Panel,
  statusLabel,
  windowLabel,
  type Action,
  type Trip,
} from './ui';
import { Shopping } from './Shopping';
import { BagItems, Progress, directions, OrderPicker } from './Orders';
import { Delivery } from './Delivery';

const steps = ['shop', 'pack', 'deliver'] as const;
type Step = (typeof steps)[number];
type Props = {
  trip: Trip;
  action: Action;
  onFindOrders: () => void;
  onReleased: () => void;
};

export function TripWorkspace({
  trip,
  action,
  onFindOrders,
  onReleased,
}: Props) {
  const { busy, act } = action;
  const { run, market, progress, orders } = trip;
  const [view, setView] = useState<Step | null>(null);
  const [bagId, setBagId] = useState('');
  const current = view ?? progress.step;
  const bags = orders.filter((order) =>
    ['ready', 'out_for_delivery', 'delivery_failed'].includes(order.status),
  );
  const unpacked = bags.filter((order) =>
    order.items.some((item) => item.fulfilledQuantity && !item.packedAt),
  );
  const bag = unpacked.find((order) => order.id === bagId) ?? unpacked[0];
  const unavailable = orders.filter(
    (order) => order.status === 'unavailable',
  ).length;
  const collected = orders.reduce(
    (sum, order) => sum + order.cashCollectedCents,
    0,
  );
  useEffect(() => {
    setView(null);
    window.scrollTo(0, 0);
  }, [progress.step]);
  useEffect(() => {
    if (current === 'pack' && bag) window.scrollTo(0, 0);
  }, [current, bag?.id]);

  return (
    <>
      <header className="trip-heading">
        <h1>{market.name}</h1>
        {current === 'shop' && (
          <a
            className="text-link"
            href={directions(market.address)}
            target="_blank"
            rel="noopener noreferrer"
          >
            {market.address}
          </a>
        )}
        {current === 'shop' && (
          <p>Shop {windowLabel(run.startsAt, run.endsAt, market.timezone)}</p>
        )}
        <p>
          Deliver{' '}
          {windowLabel(run.deliveryStartAt, run.deliveryEndAt, market.timezone)}
        </p>
      </header>
      {progress.step !== 'complete' && (
        <nav className="trip-steps" aria-label="Trip progress">
          {steps.map((step, index) => (
            <button
              key={step}
              aria-current={current === step ? 'step' : undefined}
              disabled={
                busy ||
                (progress.step !== 'complete' &&
                  index > steps.indexOf(progress.step))
              }
              onClick={() => setView(step)}
            >
              <span>{index + 1}</span>{' '}
              {step === 'shop' ? 'Shop' : step === 'pack' ? 'Pack' : 'Deliver'}
            </button>
          ))}
        </nav>
      )}
      {trip.availableCount > 0 && (
        <button
          className="available-link"
          disabled={busy}
          onClick={onFindOrders}
        >
          {count(trip.availableCount, 'unclaimed order')} for this market date
        </button>
      )}
      {current === 'complete' && (
        <Panel title="Trip complete">
          {progress.deliveriesTotal > 0 ? (
            <p>
              {progress.deliveriesCompleted}{' '}
              {progress.deliveriesCompleted === 1 ? 'delivery' : 'deliveries'}{' '}
              complete · {money(collected)} collected
            </p>
          ) : (
            <p>No bags to deliver.</p>
          )}
          {unavailable > 0 && (
            <p>{count(unavailable, 'unavailable order')} · No charge</p>
          )}
          <p>No cash outstanding for your orders.</p>
          <button onClick={onFindOrders}>Find orders</button>
        </Panel>
      )}
      {current === 'shop' && (
        <>
          <Progress
            label={`${count(orders.length, 'order')} · ${progress.shoppingItemsRecorded} of ${count(progress.shoppingItemsTotal, 'item')} recorded`}
            value={progress.shoppingItemsRecorded}
            total={progress.shoppingItemsTotal}
          />
          <Shopping trip={trip} action={action} />
        </>
      )}
      {current === 'pack' && (
        <>
          <Progress
            label={`${progress.deliveriesTotal - unpacked.length} of ${count(progress.deliveriesTotal, 'bag')} packed`}
            value={progress.deliveriesTotal - unpacked.length}
            total={progress.deliveriesTotal}
          >
            {bag && (
              <OrderPicker
                orders={unpacked}
                selected={bag}
                action={action}
                label="Change bag"
                onSelect={setBagId}
              />
            )}
          </Progress>
          {bag ? (
            <Panel title={`Pack ${bag.customerName}’s bag`}>
              <p>
                #{bag.id.slice(0, 8)} · {bag.address}
              </p>
              <BagItems order={bag} />
              <button
                disabled={busy}
                onClick={() =>
                  void act(
                    () => rpc.driver.packOrder.mutate({ orderId: bag.id }),
                    `Packed for ${bag.customerName}`,
                  )
                }
              >
                Bag packed
              </button>
            </Panel>
          ) : (
            <Panel title="All bags packed">
              <button onClick={() => setView('deliver')}>
                Continue to delivery
              </button>
            </Panel>
          )}
          {unavailable > 0 && (
            <p>
              {count(unavailable, 'unavailable order')} · No bag or payment
              needed.
            </p>
          )}
        </>
      )}
      {trip.teammates.length > 0 &&
        (bags.length > 0 || trip.claimedOrderCount > 0) && (
          <Handoff trip={trip} action={action} onReleased={onReleased} />
        )}
      {current === 'deliver' && <Delivery trip={trip} action={action} />}
      <details className="trip-details">
        <summary>View orders ({orders.length})</summary>
        {orders.map((order) => (
          <article className="order-overview" key={order.id}>
            <div className="split-line">
              <h3>{order.customerName}</h3>
              <strong>{statusLabel(order)}</strong>
            </div>
            <p>
              #{order.id.slice(0, 8)} · {order.address}
            </p>
            <BagItems
              order={order}
              packing={order.status === 'ready' ? action : undefined}
            />
            {order.actualTotalCents !== null &&
              order.status !== 'unavailable' && (
                <p>
                  Total {money(order.actualTotalCents)} · Collected{' '}
                  {money(order.cashCollectedCents)} · Due {money(due(order))}
                </p>
              )}
            {order.status === 'claimed' && (
              <button
                disabled={busy}
                className="secondary"
                onClick={() =>
                  void act(async () => {
                    await rpc.driver.release.mutate({ id: order.id });
                    onReleased();
                  }, 'Order released')
                }
              >
                Release order for {order.customerName}
              </button>
            )}
          </article>
        ))}
      </details>
      {progress.step !== 'complete' && (
        <button
          className="quiet find-more"
          disabled={busy}
          onClick={onFindOrders}
        >
          Find more orders
        </button>
      )}
    </>
  );
}

function Handoff({
  trip,
  action,
  onReleased,
}: Pick<Props, 'trip' | 'action' | 'onReleased'>) {
  const [driverId, setDriverId] = useState(
    trip.teammates.length === 1 ? trip.teammates[0]!.id : '',
  );
  const [orderId, setOrderId] = useState('');
  const driver = trip.teammates.find((person) => person.id === driverId);
  const orders = trip.orders.filter((order) =>
    ['claimed', 'ready', 'out_for_delivery', 'delivery_failed'].includes(
      order.status,
    ),
  );
  const selected = orders.find((order) => order.id === orderId);
  return (
    <details className="trip-details">
      <summary>Hand off an order</summary>
      <p>
        The order moves to the other driver’s trip. For a packed order, give
        them the bag before confirming.
      </p>
      <label>
        Driver
        <select
          disabled={action.busy}
          value={driver?.id ?? ''}
          onChange={(event) => {
            setDriverId(event.target.value);
            setOrderId('');
          }}
        >
          <option value="">Choose a driver</option>
          {trip.teammates.map((person) => (
            <option key={person.id} value={person.id}>
              {person.name}
            </option>
          ))}
        </select>
      </label>
      {orders.map((order) => (
        <div className="handoff-row" key={order.id}>
          <strong>
            {order.customerName} · #{order.id.slice(0, 8)}
          </strong>
          <p>
            {order.address} · {statusLabel(order)}
          </p>
          {selected === order && driver ? (
            <div className="inline-actions">
              <button
                disabled={action.busy}
                onClick={() =>
                  void action.act(async () => {
                    await rpc.driver.handoff.mutate({
                      orderId: order.id,
                      driverId: driver.id,
                    });
                    onReleased();
                  }, `${order.customerName}’s order moved to ${driver.name}.`)
                }
              >
                Confirm handoff to {driver.name}
              </button>
              <button
                className="quiet"
                disabled={action.busy}
                onClick={() => setOrderId('')}
              >
                Cancel
              </button>
            </div>
          ) : (
            <button
              className="secondary"
              disabled={action.busy || !driver}
              onClick={() => setOrderId(order.id)}
            >
              Hand off {order.customerName}’s order
            </button>
          )}
        </div>
      ))}
    </details>
  );
}
