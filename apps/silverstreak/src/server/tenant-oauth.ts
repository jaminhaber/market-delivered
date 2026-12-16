import type { APIContext } from 'astro';
import { marketConfig, visitorHeaders } from './market';

export async function proxyTenantOAuth(context: APIContext) {
  const { url, request } = context;
  const { origin, networkId } = marketConfig();
  const path = '/networks/' + networkId + '/oauth/auth';
  const discovery =
    url.pathname === '/.well-known/oauth-authorization-server' + path;
  if (
    origin === url.origin ||
    context.params.networkId !== networkId ||
    (!discovery && !url.pathname.startsWith(path + '/'))
  )
    return new Response(null, { status: 404 });
  const headers = new Headers({
    'x-network-id': networkId,
    ...visitorHeaders(context, networkId, request.method, url.pathname),
  });
  for (const key of [
    'accept',
    'origin',
    'content-type',
    'cookie',
    'authorization',
    'access-control-request-method',
    'access-control-request-headers',
  ]) {
    const value = request.headers.get(key);
    if (value) headers.set(key, value);
  }
  const response = await fetch(origin + url.pathname + url.search, {
    method: request.method,
    headers,
    redirect: 'manual',
    body: request.method === 'POST' ? await request.text() : undefined,
    signal: AbortSignal.timeout(15000),
  });
  const outgoing = new Headers({
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  });
  for (const key of [
    'content-type',
    'location',
    'vary',
    'access-control-allow-origin',
    'access-control-allow-headers',
    'access-control-allow-methods',
    'access-control-expose-headers',
    'retry-after',
    'www-authenticate',
  ]) {
    const value = response.headers.get(key);
    if (value) outgoing.set(key, value);
  }
  for (const cookie of response.headers.getSetCookie())
    outgoing.append('set-cookie', cookie);
  return new Response(response.body, {
    status: response.status,
    headers: outgoing,
  });
}
