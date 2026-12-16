import { createHmac, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export const visitorHeader = 'x-md-visitor';

// Only a configured storefront server can attest to its ingress address.
// Bind the proof to the tenant, method and path. Never copy browser headers.
export function signVisitor(
  secret: string,
  networkId: string,
  method: string,
  path: string,
  ip: string,
  now = Date.now(),
) {
  if (secret.length < 32 || !isIP(ip))
    throw new Error('Invalid storefront proxy configuration');
  const mac = createHmac('sha256', secret)
    .update(JSON.stringify([networkId, method, path, ip, now]))
    .digest('base64url');
  return [ip, now, mac].join('|');
}

function visitorFields(header: string) {
  const [ip, timestamp] = header.split('|');
  const now = Number(timestamp);
  if (
    ip &&
    isIP(ip) &&
    Number.isSafeInteger(now) &&
    Math.abs(Date.now() - now) <= 60_000
  )
    return { ip, now };
}

// A credential can assert visitor addresses only for its own storefront.
export function isStorefrontProof(
  networkId: string,
  path: string,
  proof: string,
) {
  if (
    !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(
      networkId,
    )
  )
    return false;
  if (!/^[0-9a-fA-F:.]{2,45}\|\d{13}\|[\w-]{43}$/.test(proof)) return false;
  return (
    !!visitorFields(proof) &&
    (path.startsWith('/trpc/') ||
      path.startsWith('/api/auth/') ||
      path === '/api/public/networks/' + networkId + '/inventory' ||
      path.startsWith('/networks/' + networkId + '/oauth/auth/') ||
      path ===
        '/.well-known/oauth-authorization-server/networks/' +
          networkId +
          '/oauth/auth')
  );
}

export function verifiedVisitor(
  secret: string | undefined,
  networkId: string | undefined,
  method: string,
  path: string,
  header: string | undefined,
) {
  if (!secret || secret.length < 32 || !networkId || !header) return;
  const fields = visitorFields(header);
  if (!fields) return;
  const { ip, now } = fields;
  const expected = Buffer.from(
    signVisitor(secret, networkId, method, path, ip, now),
  );
  const supplied = Buffer.from(header);
  if (
    expected.length === supplied.length &&
    timingSafeEqual(expected, supplied)
  )
    return ip;
}
