import { useState } from 'react';
import { quantityStep } from '@market/api/quantities';
import { rpc } from './api';
import { count, money, units, type Action, type Trip, when } from './ui';

type Product = Trip['vendors'][number]['items'][number];

export function Shopping({ trip, action }: { trip: Trip; action: Action }) {
  const { act, busy } = action;
  const { claimedOrderCount, shoppingOrderCount, progress, run, market } = trip;
  const [editing, setEditing] = useState<string[]>([]);
  const hasEdits = trip.vendors.some((vendor) =>
    vendor.items.some(
      (product) =>
        editing.includes(product.inventoryId) &&
        product.allocations.some((line) => line.status === 'shopping'),
    ),
  );
  const remaining =
    progress.shoppingItemsTotal - progress.shoppingItemsRecorded;
  const closed = new Date(run.endsAt) <= new Date();
  const shortages = trip.orders.filter(
    (order) =>
      order.status === 'shopping' &&
      order.items.some(
        (item) => item.purchase && item.purchase.quantity < item.quantity,
      ),
  );
  if (!claimedOrderCount && !shoppingOrderCount)
    return <p>Shopping complete. See the final quantities in View orders.</p>;

  return (
    <>
      {claimedOrderCount > 0 && (
        <section className="panel">
          <h2>
            {shoppingOrderCount
              ? count(claimedOrderCount, 'new order')
              : 'Ready to shop?'}
          </h2>
          <p>
            {!trip.actions.startShopping
              ? closed
                ? 'The market has closed. Orders that haven’t started shopping will be cancelled.'
                : `Shopping opens ${when(run.startsAt, market.timezone)}. You can review the list now.`
              : shoppingOrderCount
                ? 'Add these orders to your shopping list before recording more purchases.'
                : 'Use one phone to record purchases for the group. Release any orders you want someone else to shop before starting.'}
          </p>
          <button
            disabled={busy || !trip.actions.startShopping}
            onClick={() =>
              void act(
                () => rpc.driver.startShoppingBatch.mutate({ runId: run.id }),
                'Shopping started',
              )
            }
          >
            {shoppingOrderCount ? 'Add to shopping list' : 'Start shopping'}
          </button>
        </section>
      )}
      {trip.vendors.map((vendor) => {
        const items = vendor.items.filter((product) =>
          product.allocations.some(
            (line) => line.status === 'claimed' || line.status === 'shopping',
          ),
        );
        if (!items.length) return null;
        return (
          <section
            key={vendor.farmId}
            className="panel shopping-vendor"
            aria-label={`Vendor ${vendor.name}`}
          >
            <header className="split-line">
              <div>
                <h2>{vendor.name}</h2>
                <p>{vendor.location}</p>
              </div>
              {vendor.phone && (
                <a className="text-link" href={`tel:${vendor.phone}`}>
                  Call vendor
                </a>
              )}
            </header>
            {vendor.notes && <p className="muted">{vendor.notes}</p>}
            {items.map((product) => {
              const lines = product.allocations.filter(
                (line) => line.status === 'shopping',
              );
              const requested = product.allocations.reduce(
                (sum, line) =>
                  sum +
                  (['claimed', 'shopping'].includes(line.status)
                    ? line.quantity
                    : 0),
                0,
              );
              const id = product.inventoryId;
              return (
                <article
                  className="combined-product"
                  key={id}
                  aria-label={`Shopping item ${product.name}`}
                >
                  <h3 className="split-line">
                    {product.name} <span>{units(requested, product.unit)}</span>
                  </h3>
                  {!!lines.length && (
                    <PurchaseForm
                      key={lines
                        .map(
                          (line) =>
                            `${line.orderItemId}:${line.purchaseUpdatedAt}`,
                        )
                        .join('|')}
                      product={{ ...product, allocations: lines }}
                      runId={run.id}
                      action={action}
                      locked={claimedOrderCount > 0}
                      editing={editing.includes(id)}
                      onEdit={(open) =>
                        setEditing((ids) =>
                          open
                            ? [...ids, id]
                            : ids.filter((item) => item !== id),
                        )
                      }
                    />
                  )}
                </article>
              );
            })}
          </section>
        );
      })}
      {shoppingOrderCount > 0 && (
        <section className="trip-next-action">
          {shortages.length > 0 && (
            <div className="shortages">
              <strong>Shortages · {count(shortages.length, 'order')}</strong>
              {shortages.map((order) => (
                <p key={order.id}>
                  {order.customerName} ·{' '}
                  {order.items
                    .filter(
                      (item) =>
                        item.purchase && item.purchase.quantity < item.quantity,
                    )
                    .map(
                      (item) =>
                        `${item.name} (${item.purchase!.quantity} of ${item.quantity})`,
                    )
                    .join(', ')}
                  {order.items.every((item) => item.purchase?.quantity === 0) &&
                    ' · No delivery or fee'}
                </p>
              ))}
            </div>
          )}
          <p>
            {claimedOrderCount
              ? 'Add or release the new orders first.'
              : hasEdits
                ? 'Save or cancel your edits first.'
                : remaining
                  ? `Record ${count(remaining, 'more item')}. Mark sold-out items unavailable.`
                  : 'Check quantities before finishing. This sets the final customer totals.'}
          </p>
          <button
            disabled={busy || !trip.actions.finishShopping || hasEdits}
            onClick={() =>
              void act(
                () => rpc.driver.finishShoppingBatch.mutate({ runId: run.id }),
                'Shopping complete',
              )
            }
          >
            Finish shopping
          </button>
        </section>
      )}
    </>
  );
}

function PurchaseForm({
  product,
  runId,
  action,
  locked,
  editing,
  onEdit,
}: {
  product: Product;
  runId: string;
  action: Action;
  locked: boolean;
  editing: boolean;
  onEdit: (open: boolean) => void;
}) {
  const { busy, act } = action;
  const lines = product.allocations;
  const step = quantityStep(product.unit);
  const inputMode = product.unit === 'lb' ? 'decimal' : 'numeric';
  const saved = lines.filter((line) => line.purchasedQuantity !== null);
  const allRecorded = saved.length === lines.length;
  const purchased = saved.reduce((n, line) => n + line.purchasedQuantity!, 0);
  const paid = saved.reduce((n, line) => n + (line.totalCostCents ?? 0), 0);
  const requested = lines.reduce((n, line) => n + line.quantity, 0);
  const initial = Object.fromEntries(
    lines.map((line) => [
      line.orderItemId,
      String(line.purchasedQuantity ?? line.quantity),
    ]),
  );
  const sum = (values: Record<string, string>) =>
    String(Object.values(values).reduce((n, value) => n + Number(value), 0));
  const [allocations, setAllocations] =
    useState<Record<string, string>>(initial);
  const [quantity, setQuantity] = useState(() => sum(initial));
  const [cost, setCost] = useState(
    allRecorded && purchased ? (paid / 100).toFixed(2) : '',
  );
  const zero = quantity !== '' && Number(quantity) === 0;
  const shortage = quantity !== '' && Number(quantity) < requested;
  const [showSplit, setShowSplit] = useState(false);
  function suggest(value: string) {
    setQuantity(value);
    if (value === '') return;
    let remaining = Number(value);
    const next: Record<string, string> = {};
    for (const line of lines) {
      const qty = Math.max(0, Math.min(line.quantity, remaining));
      next[line.orderItemId] = String(qty);
      remaining -= qty;
    }
    setAllocations(next);
    setShowSplit(Number(value) < requested);
  }
  async function save(unavailable: boolean) {
    const ok = await act(
      () =>
        rpc.driver.combinedPurchase.mutate({
          runId,
          inventoryId: product.inventoryId,
          quantity: unavailable ? 0 : Number(quantity),
          totalCostCents: unavailable ? 0 : Math.round(Number(cost) * 100),
          allocations: lines.map((line) => ({
            orderItemId: line.orderItemId,
            quantity: unavailable ? 0 : Number(allocations[line.orderItemId]),
            expectedPurchaseUpdatedAt: line.purchaseUpdatedAt,
          })),
        }),
      `${product.name} · ${unavailable ? 'Unavailable' : 'Purchase saved'}`,
    );
    if (ok) onEdit(false);
  }
  if (allRecorded && !editing)
    return (
      <div className="split-line saved-purchase">
        <span>
          {purchased
            ? `Saved · ${units(purchased, product.unit)} · ${money(paid)}`
            : 'Unavailable'}
          {purchased > 0 && purchased < requested && (
            <small>{units(requested - purchased, product.unit)} short</small>
          )}
        </span>
        <button
          className="quiet"
          disabled={busy || locked}
          onClick={() => onEdit(true)}
        >
          Edit purchase
        </button>
      </div>
    );
  return (
    <form
      className="form-stack"
      onSubmit={(event) => {
        event.preventDefault();
        void save(zero);
      }}
    >
      {saved.length > 0 && !allRecorded && (
        <p className="shortages">
          Already saved {units(purchased, product.unit)} for {money(paid)}.
          Enter the combined cost including the new orders.
        </p>
      )}
      <div className="combined-purchase-fields">
        <label>
          {product.unit === 'lb' ? 'Weight (lb)' : 'Quantity bought'}
          <input
            aria-label={`Combined quantity for ${product.name}`}
            type="number"
            inputMode={inputMode}
            min={0}
            max={requested}
            step={step}
            required
            value={quantity}
            disabled={busy || locked}
            onChange={(event) => suggest(event.target.value)}
          />
        </label>
        <label>
          Total cost ($)
          <input
            aria-label={`Combined cost for ${product.name}`}
            type="number"
            inputMode="decimal"
            min={0}
            max={1000000}
            step="0.01"
            required
            value={zero ? '0' : cost}
            disabled={busy || locked || zero}
            onChange={(event) => setCost(event.target.value)}
          />
        </label>
      </div>
      {lines.length > 1 && (
        <details
          open={showSplit}
          onToggle={(event) => setShowSplit(event.currentTarget.open)}
        >
          <summary>
            {shortage
              ? `${units(requested - Number(quantity), product.unit)} short · Check split`
              : 'Adjust by customer'}
          </summary>
          <p className="muted">
            Earlier orders are filled first. Adjust each customer’s quantity to
            change the total bought.
          </p>
          {lines.map((line) => (
            <label className="purchase-allocation" key={line.orderItemId}>
              <span>
                {line.customerName}
                {line.isOwnOrder && ' (Your order)'}
                <small>
                  #{line.orderId.slice(0, 8)} ·{' '}
                  {units(line.quantity, product.unit)} requested
                </small>
              </span>
              <input
                aria-label={`Allocate ${product.name} to order ${line.orderId.slice(0, 8)}`}
                type="number"
                inputMode={inputMode}
                min={0}
                max={line.quantity}
                step={step}
                required
                value={allocations[line.orderItemId]}
                disabled={busy || locked}
                onChange={(event) => {
                  const next = {
                    ...allocations,
                    [line.orderItemId]: event.target.value,
                  };
                  setAllocations(next);
                  setQuantity(sum(next));
                }}
              />
            </label>
          ))}
        </details>
      )}
      <div className="inline-actions">
        <button disabled={busy || locked}>
          {zero ? 'Save as unavailable' : 'Record purchase'}
        </button>
        {!zero && !saved.length && (
          <button
            type="button"
            className="secondary"
            disabled={busy || locked}
            onClick={() => void save(true)}
          >
            Unavailable
          </button>
        )}
        {editing && (
          <button
            type="button"
            className="quiet"
            disabled={busy}
            onClick={() => {
              setAllocations(initial);
              setQuantity(sum(initial));
              setCost(purchased ? (paid / 100).toFixed(2) : '');
              onEdit(false);
            }}
          >
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}
