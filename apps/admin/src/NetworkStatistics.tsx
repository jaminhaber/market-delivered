import { X } from 'lucide-react';
import type { rpc } from './api';

type Statistics = Awaited<ReturnType<typeof rpc.networks.statistics.query>>;

const metrics = [
  ['members', 'Memberships'],
  ['vendors', 'Active vendors'],
  ['products', 'Products'],
  ['markets', 'Markets'],
  ['upcomingRuns', 'Upcoming runs'],
  ['orders', 'Orders'],
  ['delivered', 'Delivered orders'],
  ['orderValueCents', 'Order value'],
] as const;
export const number = new Intl.NumberFormat('en-US');
const money = new Intl.NumberFormat('en-US', {
  style: 'currency',
  currency: 'USD',
});

export function NetworkStatistics({
  network,
  all,
  close,
}: {
  network: Statistics[number];
  all: Statistics;
  close: () => void;
}) {
  return (
    <section
      className="statistics"
      aria-label={'Statistics for ' + network.name}
    >
      <button className="quiet" aria-label="Close statistics" onClick={close}>
        <X size={18} />
      </button>
      <table>
        <thead>
          <tr>
            <th scope="col">All time</th>
            <th scope="col">{network.name}</th>
            <th scope="col">All networks ({all.length})</th>
          </tr>
        </thead>
        <tbody>
          {metrics.map(([key, label]) => {
            const format = (value: number) =>
              key === 'orderValueCents'
                ? money.format(value / 100)
                : number.format(value);
            return (
              <tr key={key}>
                <th scope="row">{label}</th>
                <td>{format(network[key])}</td>
                <td>{format(all.reduce((sum, item) => sum + item[key], 0))}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="muted">
        Memberships count once per network. Order value includes fees, uses
        estimates until totals are final and excludes cancelled orders.
      </p>
    </section>
  );
}
