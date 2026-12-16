import { useQuery } from '@tanstack/react-query';
import { ExternalLink, Plus, RefreshCw, Search } from 'lucide-react';
import { Fragment, useState, useSyncExternalStore } from 'react';
import { api } from './api';
import { NetworkActions } from './NetworkActions';
import { NetworkEditor } from './NetworkEditor';
import { NetworkStatistics, number } from './NetworkStatistics';
import {
  CredentialDialog,
  type Action,
  type Storefront,
} from './StorefrontCredentials';
import { ErrorState, Loading } from './ui';

type Selection =
  | { kind: 'editor'; store?: Storefront }
  | { kind: 'secret'; store: Storefront; action: Action };

const statuses = {
  missing: 'Not set',
  pending: 'Ready to reveal',
  active: 'Issued',
  revoked: 'Revoked',
};

// Keep full-width rows aligned with the columns present at each breakpoint.
const phone = window.matchMedia('(max-width: 640px)');
const narrow = window.matchMedia('(max-width: 780px)');
function subscribeLayout(notify: () => void) {
  phone.addEventListener('change', notify);
  narrow.addEventListener('change', notify);
  return () => {
    phone.removeEventListener('change', notify);
    narrow.removeEventListener('change', notify);
  };
}
function columnCount() {
  return phone.matches ? 3 : narrow.matches ? 5 : 6;
}

function StorefrontLink({ origin }: { origin: string | null }) {
  if (!origin || !/^https?:\/\//i.test(origin))
    return <span className="muted">{origin || '—'}</span>;
  return (
    <a
      className="storefront-link"
      href={origin}
      title={origin}
      target="_blank"
      rel="noopener noreferrer"
    >
      {origin.replace(/^https?:\/\//i, '')}
      <ExternalLink size={13} aria-hidden="true" />
    </a>
  );
}

export function GlobalAdmin() {
  const columns = useSyncExternalStore(subscribeLayout, columnCount);
  const list = useQuery(
    api.storefronts.list.queryOptions(undefined, { staleTime: 0 }),
  );
  const stats = useQuery(api.networks.statistics.queryOptions());
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);
  const [selection, select] = useState<Selection | null>(null);

  const term = search.trim().toLowerCase();
  const networks = list.data ?? [];
  const rows = networks.filter((store) =>
    [store.name, store.slug, store.frontendOrigin, store.id].some((value) =>
      value?.toLowerCase().includes(term),
    ),
  );
  const byId = new Map(stats.data?.map((item) => [item.id, item]));

  function refresh() {
    void list.refetch();
    void stats.refetch();
  }

  return (
    <>
      <div className="network-toolbar">
        <h1 id="networks">Networks</h1>
        <label className="network-search">
          <Search size={16} aria-hidden="true" />
          <input
            type="search"
            aria-label="Search networks"
            placeholder="Search networks"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <button
          className="secondary refresh"
          title="Refresh networks"
          aria-label="Refresh networks"
          disabled={list.isFetching || stats.isFetching}
          onClick={refresh}
        >
          <RefreshCw size={16} aria-hidden="true" />
        </button>
        <button
          className="add-network"
          onClick={() => select({ kind: 'editor' })}
        >
          <Plus size={17} aria-hidden="true" />
          Add network
        </button>
      </div>
      {list.error && <ErrorState error={list.error} />}
      {stats.isError && (
        <p role="alert" className="notice error">
          Statistics unavailable. Refresh networks to retry.
        </p>
      )}
      {list.isPending ? (
        <Loading />
      ) : (
        list.data && (
          <table className="networks" aria-labelledby="networks">
            <thead>
              <tr>
                <th scope="col">Network</th>
                {columns === 6 && (
                  <th scope="col" className="origin">
                    Storefront
                  </th>
                )}
                {columns > 3 && (
                  <>
                    <th scope="col" className="count">
                      Members
                    </th>
                    <th scope="col" className="count">
                      Orders
                    </th>
                  </>
                )}
                <th scope="col" className="secret">
                  {columns === 3 ? 'Secret' : 'Storefront secret'}
                </th>
                <th scope="col" className="actions">
                  Actions
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={columns} className="no-results" role="status">
                    {term ? 'No matching networks.' : 'No networks yet.'}
                  </td>
                </tr>
              )}
              {rows.map((store) => {
                const metrics = byId.get(store.id);
                const showStats = expanded === store.id;
                const expires = store.previousExpiresAt;
                return (
                  <Fragment key={store.id}>
                    <tr className="network-row">
                      <th scope="row">
                        {store.name}
                        {columns < 6 && store.frontendOrigin && (
                          <div className="mobile-origin">
                            <StorefrontLink origin={store.frontendOrigin} />
                          </div>
                        )}
                      </th>
                      {columns === 6 && (
                        <td className="origin">
                          <StorefrontLink origin={store.frontendOrigin} />
                        </td>
                      )}
                      {columns > 3 && (
                        <>
                          <td className="count">
                            {metrics ? number.format(metrics.members) : '—'}
                          </td>
                          <td className="count">
                            {metrics ? number.format(metrics.orders) : '—'}
                          </td>
                        </>
                      )}
                      <td className="secret">
                        <span
                          className={'secret-status ' + store.status}
                          title={
                            store.updatedAt
                              ? new Date(store.updatedAt).toLocaleString()
                              : undefined
                          }
                        >
                          {statuses[store.status]}
                        </span>
                        {expires && Date.parse(expires) > Date.now() && (
                          <small className="muted">
                            Previous secret expires{' '}
                            {new Date(expires).toLocaleString()}.
                          </small>
                        )}
                      </td>
                      <td className="actions">
                        <NetworkActions
                          store={store}
                          expanded={showStats}
                          toggleStats={() =>
                            setExpanded(showStats ? null : store.id)
                          }
                          edit={() => select({ kind: 'editor', store })}
                          changeSecret={(action) =>
                            select({ kind: 'secret', store, action })
                          }
                        />
                      </td>
                    </tr>
                    {showStats && (
                      <tr>
                        <td className="expanded" colSpan={columns}>
                          {metrics && stats.data ? (
                            <NetworkStatistics
                              network={metrics}
                              all={stats.data}
                              close={() => setExpanded(null)}
                            />
                          ) : stats.isFetching ? (
                            <Loading />
                          ) : (
                            <span>
                              Statistics unavailable. Refresh networks to retry.
                            </span>
                          )}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
            </tbody>
          </table>
        )
      )}
      {selection?.kind === 'editor' && (
        <NetworkEditor
          store={selection.store}
          networks={networks}
          done={() => select(null)}
          saved={() => {
            select(null);
            setSearch('');
            refresh();
          }}
        />
      )}
      {selection?.kind === 'secret' && (
        <CredentialDialog
          {...selection}
          done={() => select(null)}
          refresh={() => void list.refetch()}
        />
      )}
    </>
  );
}
