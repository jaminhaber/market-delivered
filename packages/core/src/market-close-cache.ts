import { randomUUID } from 'node:crypto';
import { getCache, type RuntimeCache } from '@vercel/functions';

// Bound the effect of out-of-band writes and missed invalidations. The deadline
// is checked explicitly even if the cache returns an entry past its TTL.
const ttl = 60 * 60;
const tag = 'market-delivered:close-markets';
const versionKey = 'schedule-version';

export function createMarketCloseCache(cache: RuntimeCache) {
  return {
    async canSkip() {
      try {
        const version = await cache.get(versionKey);
        if (typeof version !== 'string') return false;
        const until = await cache.get(version);
        const now = Date.now();
        return (
          typeof until === 'number' && now < until && until <= now + ttl * 1000
        );
      } catch {
        console.warn('Market close cache unavailable. Checking Postgres.');
        return false;
      }
    },
    async refresh(readNext: () => Promise<Date | null>) {
      try {
        // Publish the version BEFORE reading Postgres. If an edit commits
        // during the read, invalidation makes this result unreachable.
        const version = randomUUID();
        const limit = Date.now() + ttl * 1000;
        await cache.set(versionKey, version, { ttl, tags: [tag] });
        const next = await readNext();
        const until = Math.min(next?.getTime() ?? limit, limit);
        if (until > Date.now())
          await cache.set(version, until, {
            ttl,
            tags: [tag],
            name: 'next-market-close',
          });
      } catch {
        console.warn('Could not cache the next market close.');
      }
    },
    async invalidate() {
      try {
        await cache.expireTag(tag);
      } catch {
        // A cache outage must not turn an already committed edit into a failure.
        console.warn(
          'Could not expire the market close tag. Clearing locally.',
        );
        await cache.delete(versionKey).catch(() => {
          console.warn('Market close cache will refresh on expiry.');
        });
      }
    },
  };
}

export function getMarketCloseCache() {
  // Workers and CLI jobs have no shared cache. Each production deployment
  // starts with a fresh check, but schedule edits invalidate all deployments.
  if (process.env.VERCEL !== '1' || process.env.VERCEL_ENV !== 'production')
    return;
  try {
    return createMarketCloseCache(
      getCache({ namespace: `${tag}:${process.env.VERCEL_DEPLOYMENT_ID}` }),
    );
  } catch {
    console.warn('Market close cache unavailable. Using Postgres.');
  }
}
