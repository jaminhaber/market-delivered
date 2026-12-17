import { createTRPCClient, httpBatchLink } from '@trpc/client';
import type { AppRouter } from '@market/api/router';
import type { APIContext } from 'astro';
import { signVisitor, visitorHeader } from '@market/api/proxy-identity';
import { previewEnabled } from '../preview/mode';

export type Context = Pick<APIContext, 'request' | 'url' | 'clientAddress'>;

export function visitorHeaders(
  context: Context,
  networkId: string,
  method: string,
  path: string,
): Record<string, string> {
  const secret =
    process.env.STOREFRONT_PROXY_SECRET ||
    import.meta.env.STOREFRONT_PROXY_SECRET;
  if (!secret) {
    if (import.meta.env.PROD && process.env.VERCEL === '1')
      throw new Error('The shop is temporarily unavailable.');
    return {};
  }
  const ip =
    process.env.VERCEL === '1'
      ? context.request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
        context.clientAddress
      : context.clientAddress;
  return { [visitorHeader]: signVisitor(secret, networkId, method, path, ip) };
}
export function marketConfig() {
  if (previewEnabled)
    throw new Error('This page is unavailable in the Silverstreak preview.');
  const value =
    process.env.MARKET_API_ORIGIN || import.meta.env.MARKET_API_ORIGIN;
  const networkId =
    process.env.SILVERSTREAK_NETWORK_ID ||
    import.meta.env.SILVERSTREAK_NETWORK_ID;
  if (!value || !networkId)
    throw new Error('The shop is not configured yet. Please check back soon.');
  const origin = new URL(value);
  if (
    !['http:', 'https:'].includes(origin.protocol) ||
    origin.username ||
    origin.password ||
    origin.pathname !== '/' ||
    origin.search ||
    origin.hash ||
    (import.meta.env.PROD && origin.protocol !== 'https:')
  )
    throw new Error('The shop is temporarily unavailable.');
  return { origin: origin.origin, networkId };
}
export function marketApi(context: Context) {
  const config = marketConfig();
  return createTRPCClient<AppRouter>({
    links: [
      httpBatchLink({
        url: config.origin + '/trpc',
        headers: {
          'x-network-id': config.networkId,
          cookie: context.request.headers.get('cookie') || '',
          origin: context.url.origin,
        },
        fetch: (url, options) => {
          const headers = new Headers(options?.headers);
          for (const [key, value] of Object.entries(
            visitorHeaders(
              context,
              config.networkId,
              options?.method || 'GET',
              new URL(String(url)).pathname,
            ),
          ))
            headers.set(key, value);
          return fetch(url, {
            ...options,
            headers,
            signal: AbortSignal.timeout(15_000),
          });
        },
      }),
    ],
  });
}
export async function authRequest(
  context: Context,
  path: string,
  body: Record<string, unknown>,
  invite = '',
) {
  const config = marketConfig();
  return fetch(config.origin + '/api/auth/' + path, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      cookie: context.request.headers.get('cookie') || '',
      origin: context.url.origin,
      'x-network-id': config.networkId,
      ...visitorHeaders(context, config.networkId, 'POST', '/api/auth/' + path),
      ...(invite ? { 'x-invite-token': invite } : {}),
    },
    body: JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(15_000),
  });
}
export function redirectAfterAuth(response: Response, destination: string) {
  const headers = new Headers({
    location: destination,
    'Cache-Control': 'no-store',
  });
  for (const cookie of response.headers.getSetCookie())
    headers.append('set-cookie', cookie);
  return new Response(null, { status: 303, headers });
}
export function messageFor(error: unknown) {
  const message = error instanceof Error ? error.message : '';
  if (/not a member of this network/i.test(message))
    return 'This account does not have access to Silverstreak yet. Use your invitation to join.';
  if (
    !message ||
    /Network not found|X-Network-Id|frontend origin|fetch failed|Failed to fetch/i.test(
      message,
    )
  )
    return 'The shop is temporarily unavailable. Please try again shortly.';
  return message;
}
export function orderItemLabel(item: {
  name: string;
  unit: string;
  quantity: number;
  fulfilledQuantity: number | null;
}) {
  const amount = item.fulfilledQuantity ?? item.quantity;
  return item.unit === 'lb'
    ? `${amount} lb ${item.name}`
    : `${amount} × ${item.name}`;
}
export const money = (cents: number) =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(
    cents / 100,
  );
export const dateLabel = (date: string, timezone: string) =>
  new Intl.DateTimeFormat('en-US', {
    dateStyle: 'full',
    timeStyle: 'short',
    timeZone: timezone,
  }).format(new Date(date));
