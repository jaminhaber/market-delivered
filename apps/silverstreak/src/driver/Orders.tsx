import { rpc } from './api';
import { due, money, statusLabel, units, type Action, type Order } from './ui';

export function Progress({
  label,
  value,
  total,
  children,
}: {
  label: string;
  value: number;
  total: number;
  children?: React.ReactNode;
}) {
  return (
    <div className="trip-progress">
      <strong>{label}</strong>
      {children}
      <progress aria-label={label} value={value} max={Math.max(total, 1)} />
    </div>
  );
}

export function OrderPicker({
  orders,
  selected,
  action,
  label,
  onSelect,
}: {
  orders: Order[];
  selected: Order;
  action: Action;
  label: string;
  onSelect: (id: string) => void;
}) {
  if (orders.length < 2) return null;
  return (
    <details className="order-picker" key={selected.id}>
      <summary>{label}</summary>
      {orders
        .filter((order) => order.id !== selected.id)
        .map((order) => (
          <button
            key={order.id}
            className="secondary"
            disabled={action.busy}
            onClick={() => onSelect(order.id)}
          >
            <strong>
              {order.customerName} · #{order.id.slice(0, 8)}
            </strong>
            <span>{order.address}</span>
            <small>
              {statusLabel(order)} · {money(due(order))} due
            </small>
          </button>
        ))}
    </details>
  );
}

export const directions = (address: string) =>
  `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(address)}`;

export function BagItems({
  order,
  packing,
}: {
  order: Order;
  packing?: Action;
}) {
  return (
    <ul className="bag-items">
      {order.items.map((item) => {
        const quantity =
          item.fulfilledQuantity ?? item.purchase?.quantity ?? item.quantity;
        const contents = (
          <span>
            <strong>
              {item.name} · {units(quantity, item.unit)}
            </strong>
            <small>
              {item.farmName}
              {quantity < item.quantity &&
                ` · ${units(item.quantity - quantity, item.unit)} unavailable`}
            </small>
          </span>
        );
        return (
          <li key={item.id} className={quantity === 0 ? 'muted' : ''}>
            {packing && quantity > 0 ? (
              <label>
                <input
                  type="checkbox"
                  checked={!!item.packedAt}
                  disabled={packing.busy}
                  aria-label={`${item.name} packed for ${order.customerName}`}
                  onChange={(event) => {
                    const packed = event.target.checked;
                    void packing.act(
                      () =>
                        rpc.driver.setPacked.mutate({
                          orderId: order.id,
                          orderItemId: item.id,
                          packed,
                        }),
                      packed ? 'Item packed' : 'Bag reopened',
                    );
                  }}
                />
                {contents}
              </label>
            ) : (
              contents
            )}
          </li>
        );
      })}
    </ul>
  );
}
