import { adminForm } from './admin';
import type { Admin } from './admin-workspace';

export type Market = Awaited<ReturnType<Admin['markets']['query']>>[number];
export type Hours = Awaited<ReturnType<Admin['schedules']['query']>>[number];
export const marketViews = {
  all: 'All markets',
  active: 'Active',
  paused: 'Paused',
  empty: 'No weekly hours',
};
export const days = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
];
export function clockTime(minutes: number) {
  return `${String(Math.floor(minutes / 60) % 24).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}
export function timeLabel(minutes: number) {
  const h = Math.floor(minutes / 60);
  return `${h % 12 || 12}:${String(minutes % 60).padStart(2, '0')} ${h % 24 >= 12 ? 'pm' : 'am'}`;
}
export function scheduleState(
  hours: Hours[],
): Exclude<keyof typeof marketViews, 'all'> {
  return !hours.length
    ? 'empty'
    : hours.some((row) => row.schedule.active)
      ? 'active'
      : 'paused';
}

export async function marketForm(request: Request) {
  const { field, form, numeric, cents, minute, intent } = await adminForm(
    request,
    ['market', 'schedule'],
  );
  const id = field('marketId');
  const expectedVersion = field('expectedVersion');
  const weekday = numeric('weekday');
  async function save(api: Admin) {
    if (intent === 'market') {
      const name = field('name').trim();
      const address = field('address').trim();
      const timezone = field('timezone').trim();
      if (name.length < 2 || address.length < 5)
        throw new Error('Enter a market name and a complete address.');
      try {
        new Intl.DateTimeFormat('en-US', { timeZone: timezone });
      } catch {
        throw new Error(
          'Choose a valid time zone, such as America/Los_Angeles.',
        );
      }
      const input = { name, address, timezone };
      const market = id
        ? await api.updateMarket.mutate({ id, ...input, expectedVersion })
        : await api.createMarket.mutate(input);
      return { savedMarket: market.id };
    }
    const opensMinute = minute('opens');
    const closesMinute = field('closes') === '00:00' ? 1440 : minute('closes');
    const deliveryDelayMinutes = numeric('delay');
    const cutoffMinutes = Math.round(numeric('cutoffHours') * 60);
    const deliveryDurationMinutes = Math.round(numeric('deliveryHours') * 60);
    if (!/^[0-6]$/.test(field('weekday'))) throw new Error('Choose a weekday.');
    if (
      !Number.isInteger(opensMinute) ||
      !Number.isInteger(closesMinute) ||
      closesMinute <= opensMinute
    )
      throw new Error(
        'Choose a closing time after opening. For midnight, choose 12:00 am.',
      );
    if (
      !field('delay') ||
      !Number.isInteger(deliveryDelayMinutes) ||
      deliveryDelayMinutes < 0 ||
      deliveryDelayMinutes >= closesMinute - opensMinute
    )
      throw new Error('Delivery must start while the market is open.');
    if (
      !field('cutoffHours') ||
      !Number.isFinite(cutoffMinutes) ||
      cutoffMinutes < 0 ||
      cutoffMinutes > 10080 ||
      !Number.isFinite(deliveryDurationMinutes) ||
      deliveryDurationMinutes < 1 ||
      deliveryDurationMinutes > 1440
    )
      throw new Error(
        'Use a cutoff of 0 to 168 hours and a delivery window of 1 minute to 24 hours.',
      );
    if (
      !field('fee') ||
      !Number.isFinite(cents('fee')) ||
      cents('fee') < 0 ||
      cents('fee') > 100000
    )
      throw new Error('Enter a delivery fee between $0 and $1,000.');
    const saved = await api.saveSchedule.mutate({
      marketId: id,
      weekday,
      opensMinute,
      closesMinute,
      cutoffMinutes,
      deliveryDelayMinutes,
      deliveryDurationMinutes,
      deliveryFeeCents: cents('fee'),
      active: form.has('active'),
      skipThanksgiving: form.has('skipThanksgiving'),
      expectedVersion: expectedVersion || null,
    });
    // The hours are already committed even if generating additional dates fails.
    const result: Record<string, string> = { savedMarket: id, hours: saved.id };
    if (saved.active) {
      try {
        const job = await api.runSchedulingJob.mutate();
        if (job.status === 'skipped') result.retry = '1';
      } catch {
        result.retry = '1';
      }
    }
    return result;
  }
  return { id, intent, expectedVersion, weekday, field, save };
}
export type MarketForm = Awaited<ReturnType<typeof marketForm>>;
