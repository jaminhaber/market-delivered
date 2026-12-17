import { directoryPage, directoryUrl } from './admin-directory';
import type { AdminApi } from './admin';

export type Admin = AdminApi['admin'];
export type MarketDate = Awaited<
  ReturnType<Admin['marketDates']['query']>
>[number];

export function dateOptions(dates: MarketDate[]) {
  const now = new Date();
  const open: MarketDate[] = [];
  const closed: MarketDate[] = [];
  for (const date of dates) {
    (date.status === 'scheduled' && new Date(date.cutoffAt) > now
      ? open
      : closed
    ).push(date);
  }
  return [...open, ...closed.reverse()];
}
export function shortDate(value: string, timeZone: string, withTime = false) {
  return new Intl.DateTimeFormat('en-US', {
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    timeZone,
    ...(withTime ? ({ hour: 'numeric', minute: '2-digit' } as const) : {}),
  }).format(new Date(value));
}
export function dateOption(date: MarketDate) {
  return `${shortDate(date.startsAt, date.timezone, true)} · ${date.name}${date.status !== 'scheduled' ? ' · ' + date.status : ''}`;
}

export function adminFilters<V extends Record<string, string>>(
  path: '/admin/orders' | '/admin/inventory' | '/admin/jobs' | '/admin/markets',
  params: URLSearchParams,
  views: V,
  keep: Record<string, string> = {},
) {
  const value = params.get('view');
  const view = (
    value && Object.hasOwn(views, value) ? value : 'all'
  ) as keyof V & string;
  const search =
    path === '/admin/jobs' ? '' : params.get('q')?.trim().slice(0, 150) || '';
  const limit = path === '/admin/jobs' ? 20 : 25;
  // Keep bookmarks from the old Orders list, which used 50-row offsets.
  const oldOffset = Number(params.get('offset'));
  const { page, offset } = directoryPage(
    path === '/admin/orders' &&
      !params.has('page') &&
      oldOffset > 0 &&
      oldOffset % limit === 0
      ? new URLSearchParams({ page: String(1 + oldOffset / limit) })
      : params,
    limit,
  );
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(keep))
    if (value) query.set(key, value);
  if (view !== 'all') query.set('view', view);
  if (search) query.set('q', search);
  if (offset) query.set('page', String(page));
  const url = directoryUrl(path, query);
  return {
    view,
    search,
    limit,
    offset,
    page,
    url,
    filtered: !!search || view !== 'all',
  };
}

export function matches(search: string, ...values: string[]) {
  const term = search.toLowerCase();
  return values.some((value) => value.toLowerCase().includes(term));
}
export type Draft = (name: string) => string;

// Links from another tab should reveal the matching row without reordering
// the list or duplicating it when the administrator pages forward.
export function pageContaining(
  index: number,
  requested: number,
  limit: number,
) {
  const page = index < 0 ? requested : Math.floor(index / limit) + 1;
  return { page, offset: (page - 1) * limit };
}
