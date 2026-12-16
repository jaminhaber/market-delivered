import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, queryClient, type rpc } from './api';

export type Trip = NonNullable<
  Awaited<ReturnType<typeof rpc.driver.workspace.query>>['trip']
>;
export type Order = Trip['orders'][number];
export type Action = ReturnType<typeof useAction>;

const currency = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});
export const money = (cents: number) => currency.format(cents / 100);
export const when = (date: string | Date, timezone?: string) =>
  new Intl.DateTimeFormat('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: timezone,
  }).format(new Date(date));

export function windowLabel(start: string, end: string, timeZone: string) {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).formatRange(new Date(start), new Date(end));
}
export const count = (n: number, noun: string) =>
  `${n} ${noun}${n === 1 ? '' : noun === 'bunch' ? 'es' : 's'}`;
export const units = (n: number, unit: string) =>
  ['each', 'lb', 'oz'].includes(unit) ? `${n} ${unit}` : count(n, unit);
export const due = (order: Order) =>
  (order.actualTotalCents ?? 0) - order.cashCollectedCents;
export function statusLabel(order: Order) {
  if (order.status === 'delivery_failed') return 'Retry delivery';
  if (order.status === 'delivered' && due(order) > 0) return 'Balance due';
  if (order.status === 'ready')
    return order.items.some((item) => item.fulfilledQuantity && !item.packedAt)
      ? 'To pack'
      : 'Packed';
  return order.status.replaceAll('_', ' ');
}

export function useAction() {
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  useEffect(() => {
    if (!message) return;
    const timeout = window.setTimeout(() => setMessage(''), 5000);
    return () => window.clearTimeout(timeout);
  }, [message]);
  function clear() {
    setError('');
    setMessage('');
  }
  async function act(fn: () => Promise<unknown>, success = '') {
    if (pending.current) return false;
    if (!navigator.onLine) {
      setError('You’re offline. Reconnect, then try again.');
      return false;
    }
    pending.current = true;
    clear();
    setBusy(true);
    try {
      await fn();
      await queryClient.invalidateQueries({ queryKey: api.driver.pathKey() });
      setMessage(success);
      return true;
    } catch (e) {
      const reason = e instanceof Error ? e.message : '';
      setError(
        !reason || /fetch|network|load failed|json/i.test(reason)
          ? 'Couldn’t confirm the change. Check your connection and review the trip before trying again.'
          : reason,
      );
      // Another driver may have taken an order, or a response may have been lost.
      void queryClient.invalidateQueries({ queryKey: api.driver.pathKey() });
      return false;
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }
  return {
    act,
    busy,
    clear,
    setMessage,
    notice: (
      <>
        {error && (
          <div role="alert" className="notice error">
            {error}{' '}
            <button className="quiet" onClick={clear}>
              Dismiss
            </button>
          </div>
        )}
        {message && (
          <div role="status" className="notice success">
            {message}
          </div>
        )}
      </>
    ),
  };
}

export function Panel({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="panel">
      <h2>{title}</h2>
      {children}
    </section>
  );
}
export function Loading() {
  return (
    <div role="status" className="state">
      Loading your trip…
    </div>
  );
}
export function ErrorState({ error }: { error: unknown }) {
  return (
    <p role="alert" className="notice error">
      {error instanceof Error
        ? error.message
        : 'Unable to load. Please try again.'}
    </p>
  );
}
