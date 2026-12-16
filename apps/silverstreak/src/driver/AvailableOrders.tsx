import { useEffect, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { api, rpc } from './api';
import {
  ErrorState,
  Loading,
  money,
  type Action,
  when,
  windowLabel,
  count,
} from './ui';
type DriverMarketGroup = Awaited<
  ReturnType<typeof rpc.driver.orderGroups.query>
>['markets'][number];
type DriverDateGroup = DriverMarketGroup['dates'][number];

const pageSize = 100; // Maximum atomic claim batch.

export function AvailableOrders({
  action,
  onBack,
  onClaimed,
}: {
  action: Action;
  onBack: () => void;
  onClaimed: (runId: string) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [marketId, setMarketId] = useState('');
  const markets = useQuery(api.markets.list.queryOptions());
  const orders = useQuery(
    api.driver.orderGroups.queryOptions(
      {
        view: 'available',
        marketId: marketId || undefined,
        limit: 5,
        offset,
        orderLimit: pageSize,
      },
      { refetchInterval: 15000, staleTime: 0 },
    ),
  );
  const { act, busy } = action;
  function changePage(next: number) {
    setOffset(next);
  }
  useEffect(() => {
    const total = orders.data?.totalGroups;
    if (total !== undefined && offset > 0 && offset >= total)
      changePage(Math.max(0, Math.floor((total - 1) / 5) * 5));
  }, [orders.data?.totalGroups, offset]);
  async function claim(runId: string, orderIds: string[]) {
    let result = '';
    const ok = await act(async () => {
      const { results } = await rpc.driver.claimBatch.mutate({
        runId,
        orderIds,
      });
      const failed = results.filter((row) => row.status === 'failed');
      const taken = results.length - failed.length;
      if (!taken)
        throw new Error(failed[0]?.message || 'No orders could be claimed.');
      result =
        `${count(taken, 'order')} on your trip.` +
        (failed.length
          ? ` ${failed.length} no longer available. Check your list.`
          : '');
    });
    if (ok) {
      onClaimed(runId);
      action.setMessage(result);
    }
  }
  return (
    <>
      <button className="quiet" disabled={busy} onClick={onBack}>
        Back to my trip
      </button>
      <div className="page-heading">
        <h1>Find orders</h1>
        <p>
          Claim the whole date for one shopping list, or select orders to split
          the work.
        </p>
      </div>
      {(markets.data?.length ?? 0) > 1 && (
        <label className="driver-market-filter">
          Filter by market
          <select
            value={marketId}
            disabled={busy}
            onChange={(event) => {
              setMarketId(event.target.value);
              changePage(0);
            }}
          >
            <option value="">All markets</option>
            {markets.data?.map((market) => (
              <option key={market.id} value={market.id}>
                {market.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {orders.isPending ? (
        <Loading />
      ) : orders.isError ? (
        <>
          <ErrorState error={orders.error} />
          <button onClick={() => void orders.refetch()}>Retry</button>
        </>
      ) : (
        <div className="driver-market-list">
          {!orders.data.markets.length && (
            <section className="panel">
              <h2>No orders available</h2>
              <p>Check back soon for orders from your local markets.</p>
            </section>
          )}
          {orders.data.markets.map(({ market, dates }) => (
            <section
              key={market.id}
              className="driver-market"
              aria-label={market.name}
            >
              <header className="driver-market-heading">
                <h2>{market.name}</h2>
                <p>{market.address}</p>
              </header>
              {dates.map((date) => (
                <DriverDate
                  key={date.run.id}
                  market={market}
                  date={date}
                  busy={busy}
                  onClaimBatch={claim}
                />
              ))}
            </section>
          ))}
          {(offset > 0 || orders.data.hasMore) && (
            <div className="inline-actions">
              <button
                className="secondary"
                disabled={busy || offset === 0}
                onClick={() => changePage(Math.max(0, offset - 5))}
              >
                Previous dates
              </button>
              <button
                className="secondary"
                disabled={busy || !orders.data.hasMore}
                onClick={() => changePage(orders.data!.nextOffset!)}
              >
                More dates
              </button>
            </div>
          )}
        </div>
      )}
    </>
  );
}

function DriverDate({
  market,
  date,
  busy,
  onClaimBatch,
}: {
  market: DriverMarketGroup['market'];
  date: DriverDateGroup;
  busy: boolean;
  onClaimBatch: (runId: string, ids: string[]) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [checked, setChecked] = useState<string[]>([]);
  function toggle(ids: string[], on: boolean) {
    setChecked((previous) => {
      const current = previous.filter((id) =>
        items.some((order) => order.id === id),
      );
      return on
        ? [...new Set([...current, ...ids])]
        : current.filter((id) => !ids.includes(id));
    });
  }
  const run = date.run;
  const pageQuery = useQuery(
    api.driver.orders.queryOptions(
      { runId: run.id, view: 'available', limit: pageSize, offset },
      { enabled: offset > 0, refetchInterval: 15000, staleTime: 0 },
    ),
  );
  const page = offset === 0 ? date.page : pageQuery.data;
  useEffect(() => {
    const total = page?.total;
    if (total !== undefined && offset > 0 && offset >= total)
      setOffset(Math.max(0, Math.floor((total - 1) / pageSize) * pageSize));
  }, [page?.total, offset]);
  const items = page?.items ?? [];
  const ids = items.map((order) => order.id);
  const chosen = items.filter((order) => checked.includes(order.id));
  // Polling must never silently turn a specific selection into "claim all".
  const changed = chosen.length !== checked.length;
  const all = items.length > 0 && chosen.length === items.length;
  function changePage(next: number) {
    setChecked([]);
    setOffset(next);
  }
  return (
    <section
      className="driver-market-date"
      key={run.id}
      aria-label={`${market.name} on ${when(run.startsAt, market.timezone)}`}
    >
      <div className="driver-date-heading">
        <h3>{windowLabel(run.startsAt, run.endsAt, market.timezone)}</h3>
        <p>
          Deliver{' '}
          {windowLabel(run.deliveryStartAt, run.deliveryEndAt, market.timezone)}
        </p>
        <p>
          {count(page?.total ?? date.page.total, 'order')} available
          {page &&
            page.total > items.length &&
            ` · Showing ${offset + 1}–${offset + items.length}`}
        </p>
      </div>
      {offset > 0 && pageQuery.isPending ? (
        <Loading />
      ) : offset > 0 && pageQuery.isError ? (
        <>
          <ErrorState error={pageQuery.error} />
          <button onClick={() => void pageQuery.refetch()}>Retry</button>
        </>
      ) : (
        items.length > 0 && (
          <>
            {changed && (
              <p role="alert" className="shortages">
                Some selected orders are no longer available. Review your
                selection before claiming.
              </p>
            )}
            <div className="driver-claim-bar">
              <button
                disabled={busy || changed}
                onClick={() =>
                  onClaimBatch(
                    run.id,
                    chosen.length ? chosen.map((order) => order.id) : ids,
                  )
                }
              >
                {changed
                  ? 'Selection changed'
                  : checked.length
                    ? `Claim selected (${chosen.length})`
                    : page?.total !== items.length
                      ? `Claim ${items.length} shown`
                      : items.length === 1
                        ? 'Claim order'
                        : `Claim all ${items.length} orders`}
              </button>
              {checked.length > 0 && (
                <button
                  className="quiet"
                  disabled={busy}
                  onClick={() => setChecked([])}
                >
                  Clear
                </button>
              )}
            </div>
            <label className="driver-select-all">
              <input
                type="checkbox"
                disabled={busy}
                checked={all}
                ref={(element) => {
                  if (element)
                    element.indeterminate = chosen.length > 0 && !all;
                }}
                onChange={(event) => toggle(ids, event.target.checked)}
              />
              Select all shown orders
            </label>
            {items.map((order) => (
              <label className="driver-order-row" key={order.id}>
                <input
                  type="checkbox"
                  aria-label={`Select order ${order.id.slice(0, 8)}`}
                  disabled={busy}
                  checked={checked.includes(order.id)}
                  onChange={(event) => toggle([order.id], event.target.checked)}
                />
                <span>
                  <strong>
                    {order.city} {order.postalCode}
                  </strong>
                  {order.isOwnOrder && ' · Your order'}
                  <small>
                    #{order.id.slice(0, 8)} · {count(order.itemCount, 'unit')}
                  </small>
                </span>
                <span>
                  {money(order.estimatedTotalCents)}
                  <small>estimate</small>
                </span>
              </label>
            ))}
          </>
        )
      )}
      {(offset > 0 || page?.hasMore) && (
        <div className="driver-date-pagination">
          <button
            className="secondary"
            disabled={busy || offset === 0}
            onClick={() => changePage(Math.max(0, offset - pageSize))}
          >
            Previous orders
          </button>
          <button
            className="secondary"
            disabled={
              busy || !page?.hasMore || (pageQuery.isFetching && offset > 0)
            }
            onClick={() => changePage(page!.nextOffset!)}
          >
            More orders
          </button>
        </div>
      )}
    </section>
  );
}
