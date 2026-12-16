import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import {
  CLOSE_MARKETS_JOB,
  MARKET_RUNS_JOB,
  NetworkJobError,
  nextMarketClose,
  runMarketRunsJob,
  runCloseMarketsJob,
  type Database,
} from '@market/db';
import { getMarketCloseCache } from './market-close-cache.js';

export async function generateMarketRuns(
  db: Database,
  source: 'cron' | 'admin',
) {
  try {
    const result = await runMarketRunsJob(db, source);
    if (result.runsCreated) await getMarketCloseCache()?.invalidate();
    return result;
  } catch (error) {
    // Other networks may have committed new dates before one failed.
    await getMarketCloseCache()?.invalidate();
    throw error;
  }
}

export function registerJobs(
  server: FastifyInstance,
  db: Database,
  secret?: string,
  prepareDatabase?: () => Promise<void>,
) {
  const closeCache = getMarketCloseCache();
  for (const [path, job, run] of [
    ['/internal/jobs/market-runs', MARKET_RUNS_JOB, generateMarketRuns],
    ['/internal/jobs/close-markets', CLOSE_MARKETS_JOB, runCloseMarketsJob],
  ] as const)
    server.get(path, async (request, reply) => {
      reply.header('Cache-Control', 'no-store');
      if (!secret)
        return reply
          .code(503)
          .send({ error: 'Scheduled jobs are not configured' });
      const digest = (value: string) =>
        createHash('sha256').update(value).digest();
      if (
        !timingSafeEqual(
          digest(request.headers.authorization ?? ''),
          digest(`Bearer ${secret}`),
        )
      )
        return reply.code(401).send({ error: 'Unauthorized' });
      const closing = job === CLOSE_MARKETS_JOB;
      if (closing && (await closeCache?.canSkip())) {
        const result = {
          id: null,
          status: 'skipped',
          skippedNetworkIds: [],
          ordersCancelled: 0,
          runsClosed: 0,
          impactedEntities: 0,
        };
        server.log.info({ job, reason: 'not-due' }, 'Scheduled job skipped');
        return result;
      }
      try {
        await prepareDatabase?.();
        const result = await run(db, 'cron');
        if (closing && !result.skippedNetworkIds?.length)
          await closeCache?.refresh(() => nextMarketClose(db));
        server.log.info({ job, ...result }, 'Scheduled job finished');
        return result;
      } catch (error) {
        if (!(error instanceof NetworkJobError)) throw error;
        const { failedNetworkIds, skippedNetworkIds } = error;
        server.log.error(
          { job, err: error, failedNetworkIds, skippedNetworkIds },
          'Scheduled job failed',
        );
        return reply
          .code(500)
          .send({ status: 'failed', failedNetworkIds, skippedNetworkIds });
      }
    });
}
