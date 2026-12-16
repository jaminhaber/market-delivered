import { useEffect, useState } from 'react';
import { rpc } from './api';
import { BagItems, directions, OrderPicker, Progress } from './Orders';
import { due, money, type Action, type Order, type Trip } from './ui';

const priority = ['out_for_delivery', 'ready', 'delivery_failed', 'delivered'];

export function Delivery({ trip, action }: { trip: Trip; action: Action }) {
  const { progress } = trip;
  const [stopId, setStopId] = useState<string>(
    () => history.state?.driverStop ?? '',
  );
  const stops = trip.orders
    .filter(
      (order) =>
        priority.includes(order.status) &&
        (order.status !== 'delivered' || due(order) > 0),
    )
    .sort((a, b) => priority.indexOf(a.status) - priority.indexOf(b.status));
  const stop = stops.find((order) => order.id === stopId) ?? stops[0];
  useEffect(() => {
    history.replaceState({ ...history.state, driverStop: stop?.id }, '');
    window.scrollTo(0, 0);
  }, [stop?.id]);
  if (!stop) return null;
  function next() {
    // A failed attempt or an unpaid delivery is still actionable. Prefer a fresh stop first.
    setStopId(stops.find((order) => order.id !== stop!.id)?.id ?? '');
  }
  return (
    <>
      <Progress
        value={progress.deliveriesCompleted}
        total={progress.deliveriesTotal}
        label={`${progress.deliveriesCompleted} of ${progress.deliveriesTotal} delivered`}
      >
        <OrderPicker
          orders={stops}
          selected={stop}
          label="Change stop"
          onSelect={setStopId}
          action={action}
        />
      </Progress>
      <Stop
        key={`${stop.id}:${stop.status}:${stop.cashRecordedAt}`}
        order={stop}
        action={action}
        next={next}
      />
      {stops.length > 1 && (
        <p className="route-total">
          {money(progress.cashOutstandingCents)} still due across {stops.length}{' '}
          orders
        </p>
      )}
    </>
  );
}

function Stop({
  order,
  action,
  next,
}: {
  order: Order;
  action: Action;
  next: () => void;
}) {
  const [mode, setMode] = useState<'stop' | 'confirm' | 'issue'>('stop');
  const [reason, setReason] = useState('');
  const { busy, act } = action;
  const delivered = order.status === 'delivered';
  const outstanding = due(order);
  const total = order.actualTotalCents!;
  async function complete(amountCents: number, note: string) {
    const input = {
      orderId: order.id,
      amountCents,
      note,
      expectedCashRecordedAt: order.cashRecordedAt,
    };
    if (
      await act(
        () =>
          delivered
            ? rpc.orders.recordCash.mutate(input)
            : rpc.driver.completeDelivery.mutate({
                ...input,
                expectedTotalCents: total,
              }),
        `${order.customerName} · ${delivered ? 'Cash updated' : 'Delivered'} · ${money(amountCents)} collected`,
      )
    )
      next();
  }
  return (
    <section className="panel delivery-card">
      <div className="split-line">
        <h2>{order.customerName}</h2>
        <span className="order-number">#{order.id.slice(0, 8)}</span>
      </div>
      {delivered ? (
        <p className="shortages">
          Already delivered · Balance due
          {order.cashNote && ` · ${order.cashNote}`}
        </p>
      ) : order.status === 'delivery_failed' ? (
        <p className="shortages">
          Retry delivery{order.lastAttempt && ` · ${order.lastAttempt}`}
        </p>
      ) : (
        order.status === 'out_for_delivery' && (
          <p className="on-way">On the way</p>
        )
      )}
      <p className="delivery-address">{order.address}</p>
      {mode === 'stop' && (
        <>
          {order.deliveryNotes && (
            <p className="delivery-notes">{order.deliveryNotes}</p>
          )}
          <div className="inline-actions contact-links">
            <a
              className="action-link"
              href={directions(order.address)}
              target="_blank"
              rel="noopener noreferrer"
            >
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M20 10c0 6-8 12-8 12S4 16 4 10a8 8 0 0 1 16 0Z" />
                <circle cx="12" cy="10" r="3" />
              </svg>
              Directions
            </a>
            <a className="action-link" href={`tel:${order.phone}`}>
              <svg viewBox="0 0 24 24" aria-hidden="true">
                <path d="M5 3h3l2 5-2.5 2.5a15 15 0 0 0 6 6L16 14l5 2v3a2 2 0 0 1-2 2C10.5 21 3 13.5 3 5a2 2 0 0 1 2-2Z" />
              </svg>
              Call customer
            </a>
          </div>
          {!delivered && (
            <div className="split-line stop-tools">
              <details>
                <summary>Bag contents</summary>
                <BagItems order={order} />
              </details>
              {order.status !== 'out_for_delivery' && (
                <button
                  className="quiet"
                  disabled={busy}
                  onClick={() =>
                    void act(
                      () =>
                        rpc.driver.deliver.mutate({
                          orderId: order.id,
                          status: 'out_for_delivery',
                        }),
                      `${order.customerName} · Out for delivery`,
                    )
                  }
                >
                  Mark on the way
                </button>
              )}
            </div>
          )}
        </>
      )}
      {mode !== 'issue' && (
        <>
          <p className="cash-due">
            Cash due <strong>{money(outstanding)}</strong>
          </p>
          {order.cashCollectedCents > 0 && (
            <p className="muted">
              {money(order.cashCollectedCents)} recorded of {money(total)}
            </p>
          )}
        </>
      )}
      {mode === 'stop' ? (
        <>
          <button disabled={busy} onClick={() => setMode('confirm')}>
            {delivered ? 'Review balance' : 'Confirm delivery'}
          </button>
          {!delivered && (
            <button
              className="quiet"
              disabled={busy}
              onClick={() => setMode('issue')}
            >
              Couldn’t deliver
            </button>
          )}
        </>
      ) : mode === 'confirm' ? (
        <>
          <p>
            {delivered
              ? 'Confirm the remaining cash was collected.'
              : `Confirm that ${order.customerName} received this bag.`}
          </p>
          <button
            disabled={busy}
            onClick={() => void complete(total, 'Collected in full')}
          >
            {delivered
              ? `Collected ${money(outstanding)}`
              : outstanding
                ? `Collected ${money(outstanding)} · Complete delivery`
                : 'Complete delivery'}
          </button>
          <button
            className="quiet"
            disabled={busy}
            onClick={() => setMode('stop')}
          >
            Go back
          </button>
          {outstanding > 0 && (
            <details>
              <summary>Different cash amount</summary>
              <form
                className="form-stack"
                onSubmit={(event) => {
                  event.preventDefault();
                  const data = new FormData(event.currentTarget);
                  void complete(
                    Math.round(Number(data.get('amount')) * 100),
                    String(data.get('note')).trim(),
                  );
                }}
              >
                <label>
                  Total cash collected ($)
                  <input
                    name="amount"
                    type="number"
                    inputMode="decimal"
                    min={order.cashCollectedCents / 100}
                    max={total / 100}
                    step="0.01"
                    required
                    disabled={busy}
                  />
                </label>
                <label>
                  Cash note
                  <input name="note" maxLength={500} required disabled={busy} />
                </label>
                <button className="secondary" disabled={busy}>
                  {delivered ? 'Save cash record' : 'Complete with this amount'}
                </button>
              </form>
            </details>
          )}
        </>
      ) : (
        <form
          className="form-stack"
          onSubmit={async (event) => {
            event.preventDefault();
            const ok = await act(
              () =>
                rpc.driver.reportDeliveryIssue.mutate({
                  orderId: order.id,
                  note: reason.trim(),
                }),
              `${order.customerName} · Saved for another attempt`,
            );
            if (ok) {
              setReason('');
              setMode('stop');
              next();
            }
          }}
        >
          <label>
            What happened?
            <textarea
              name="reason"
              rows={3}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              maxLength={500}
              required
              disabled={busy}
            />
          </label>
          <p>
            This keeps the order open for another attempt. No payment will be
            recorded.
          </p>
          <button disabled={busy || !reason.trim()}>
            Report delivery problem
          </button>
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={() => setMode('stop')}
          >
            Cancel
          </button>
        </form>
      )}
    </section>
  );
}
