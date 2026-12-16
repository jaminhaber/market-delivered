import { useEffect, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from './api';
import { AvailableOrders } from './AvailableOrders';
import { TripWorkspace } from './Trip';
import { count, ErrorState, Loading, Panel, useAction, when } from './ui';

export function Driver() {
  const [runId, setRunId] = useState<string | undefined>(
    () => history.state?.driverRun,
  );
  const [finding, setFinding] = useState(false);
  const [offline, setOffline] = useState(!navigator.onLine);
  const action = useAction();
  const workspace = useQuery(
    api.driver.workspace.queryOptions(
      { runId },
      {
        refetchInterval: 15000,
        staleTime: 0,
        placeholderData: keepPreviousData,
        retry: (attempt, error) => !error.data?.code && attempt < 1,
      },
    ),
  );
  const trip = workspace.data?.trip;
  const trips = workspace.data?.trips ?? [];
  const missing = workspace.error?.data?.code === 'NOT_FOUND';
  const denied = ['UNAUTHORIZED', 'FORBIDDEN'].includes(
    workspace.error?.data?.code ?? '',
  );
  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  useEffect(() => {
    // Keep the active market date when the browser restores this page from Maps.
    history.replaceState({ ...history.state, driverRun: runId }, '');
    if (runId && missing) {
      setRunId(undefined);
      action.setMessage('No orders remain assigned to you on that date.');
    } else if (
      !runId &&
      trip &&
      !workspace.isPlaceholderData &&
      !workspace.isFetching &&
      !workspace.isError
    )
      setRunId(trip.run.id);
  }, [
    runId,
    trip?.run.id,
    missing,
    workspace.isPlaceholderData,
    workspace.isFetching,
    workspace.isError,
  ]);

  function showOrders(show: boolean) {
    action.clear();
    setFinding(show);
    window.scrollTo(0, 0);
  }
  const loading =
    workspace.isPending ||
    missing ||
    (runId && workspace.isPlaceholderData && trip?.run.id !== runId);
  return (
    <div className="workspace">
      {offline ? (
        <p role="alert" className="notice error">
          You’re offline. Reconnect to save changes.
        </p>
      ) : (
        workspace.isRefetchError &&
        trip &&
        !denied &&
        !missing && (
          <div className="notice error" role="alert">
            Showing the last saved trip.{' '}
            <button className="quiet" onClick={() => void workspace.refetch()}>
              Retry update
            </button>
          </div>
        )
      )}
      {action.notice}
      {finding && (
        <AvailableOrders
          action={action}
          onBack={() => showOrders(false)}
          onClaimed={(id) => {
            setRunId(id);
            setFinding(false);
            window.scrollTo(0, 0);
          }}
        />
      )}
      {/* Keep unsaved shopping entries mounted during a trip to Find orders. */}
      <div hidden={finding}>
        {denied || (workspace.isLoadingError && !missing) ? (
          <>
            <ErrorState error={workspace.error} />
            {denied ? (
              <a className="text-link" href="/account">
                Go to your account
              </a>
            ) : (
              <button
                className="secondary"
                onClick={() => void workspace.refetch()}
              >
                Reload my trip
              </button>
            )}
          </>
        ) : loading ? (
          <Loading />
        ) : !trip ? (
          <>
            <h1>Your trip</h1>
            <Panel title="No active trip">
              <p>
                Claim a market date to shop together, or select individual
                orders to split the work.
              </p>
              <button disabled={action.busy} onClick={() => showOrders(true)}>
                Find orders
              </button>
            </Panel>
          </>
        ) : (
          <>
            {trips.some((item) => item.run.id !== trip.run.id) && (
              <label className="driver-market-filter">
                Your trips
                <select
                  disabled={action.busy}
                  value={trip.run.id}
                  onChange={(event) => {
                    setRunId(event.target.value);
                    action.clear();
                  }}
                >
                  {!trips.some((item) => item.run.id === trip.run.id) && (
                    <option value={trip.run.id}>
                      {trip.market.name} · completed
                    </option>
                  )}
                  {trips.map((item) => (
                    <option value={item.run.id} key={item.run.id}>
                      {item.market.name} ·{' '}
                      {when(item.run.startsAt, item.market.timezone)} ·{' '}
                      {count(item.orderCount, 'order')}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <TripWorkspace
              key={trip.run.id}
              trip={trip}
              action={action}
              onFindOrders={() => showOrders(true)}
              onReleased={() => {
                if (trip.orders.length === 1) setRunId(undefined);
              }}
            />
          </>
        )}
      </div>
    </div>
  );
}
