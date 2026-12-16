import {
  networkValues,
  networkDatabase,
  databaseNetworkId,
} from './network-scope.js';
import { networks } from './network-schema.js';
import { closeExpiredMarkets } from './close-markets.js';
import { sql, isNull } from 'drizzle-orm';
import type { Database } from './index.js';
import { backgroundJobRuns } from './market-schema.js';
import { ensureUpcomingRuns } from './recurrence.js';

export class NetworkJobError extends AggregateError {
  constructor(
    readonly failedNetworkIds: string[],
    readonly skippedNetworkIds: string[],
    causes: unknown[],
  ) {
    super(
      causes,
      `Job failed for networks ${failedNetworkIds.join(', ')}. Skipped networks ${skippedNetworkIds.join(', ') || 'none'}.`,
    );
  }
}

// Each tenant runs in its own transaction. Finish the sweep before reporting
// failures so one misconfigured market cannot starve later tenants.
async function sweep<T extends { status: 'skipped' | 'succeeded' }>(
  db: Database,
  run: (scoped: Database) => Promise<T>,
) {
  const all = await db
    .select({ id: networks.id })
    .from(networks)
    .where(isNull(networks.deletedAt))
    .orderBy(networks.createdAt, networks.id);
  const results: T[] = [];
  const failedNetworkIds: string[] = [];
  const causes: unknown[] = [];
  const skippedNetworkIds: string[] = [];
  for (const { id } of all) {
    try {
      const result = await run(networkDatabase(db, id, ''));
      results.push(result);
      if (result.status === 'skipped') skippedNetworkIds.push(id);
    } catch (error) {
      failedNetworkIds.push(id);
      causes.push(error);
    }
  }
  if (failedNetworkIds.length)
    throw new NetworkJobError(failedNetworkIds, skippedNetworkIds, causes);
  return { results, skippedNetworkIds };
}

export const MARKET_RUNS_JOB = 'generate-market-runs';
export async function runMarketRunsJob(
  db: Database,
  source: 'cron' | 'cli' | 'admin' | 'worker',
  asOf = new Date(),
): Promise<{
  id: string | null;
  status: 'skipped' | 'succeeded';
  skippedNetworkIds?: string[];
  schedulesProcessed: number;
  runsCreated: number;
  impactedEntities: number;
}> {
  if (!databaseNetworkId(db)) {
    const { results, skippedNetworkIds } = await sweep(db, (scoped) =>
      runMarketRunsJob(scoped, source, asOf),
    );
    return {
      id: results.find((r) => r.id)?.id ?? null,
      status:
        skippedNetworkIds.length || !results.length ? 'skipped' : 'succeeded',
      skippedNetworkIds,
      schedulesProcessed: results.reduce((n, r) => n + r.schedulesProcessed, 0),
      runsCreated: results.reduce((n, r) => n + r.runsCreated, 0),
      impactedEntities: results.reduce((n, r) => n + r.impactedEntities, 0),
    };
  }
  const startedAt = new Date();
  try {
    return await db.transaction(async (tx) => {
      // Transaction-scoped lock works across API processes and serverless instances.
      const {
        rows: [lock],
      } = await tx.execute<{ acquired: boolean }>(
        sql`SELECT pg_try_advisory_xact_lock(hashtext(${MARKET_RUNS_JOB}),hashtext(${databaseNetworkId(db)!})) AS acquired`,
      );
      if (!lock!.acquired) {
        return {
          id: null,
          status: 'skipped' as const,
          schedulesProcessed: 0,
          runsCreated: 0,
          impactedEntities: 0,
        };
      }
      const summary = await ensureUpcomingRuns(tx, asOf);
      // Count changed market dates and orders, not checks, locks, or log rows.
      const impactedEntities = summary.runsCreated;
      const [attempt] =
        impactedEntities > 0
          ? await tx
              .insert(backgroundJobRuns)
              .values(
                networkValues(tx, {
                  name: MARKET_RUNS_JOB,
                  source,
                  status: 'succeeded',
                  startedAt,
                  finishedAt: new Date(),
                  ...summary,
                  impactedEntities,
                }),
              )
              .returning({ id: backgroundJobRuns.id })
          : [];
      return {
        id: attempt?.id ?? null,
        status: 'succeeded' as const,
        ...summary,
        impactedEntities,
      };
    });
  } catch (error) {
    await db.insert(backgroundJobRuns).values(
      networkValues(db, {
        name: MARKET_RUNS_JOB,
        source,
        status: 'failed',
        startedAt,
        finishedAt: new Date(),
        error: 'Market run generation failed; see worker/API logs.',
      }),
    );
    throw error;
  }
}

export const CLOSE_MARKETS_JOB = 'close-expired-markets';
export async function runCloseMarketsJob(
  db: Database,
  source: 'cron' | 'cli' | 'worker',
  asOf = new Date(),
): Promise<{
  id: string | null;
  status: 'skipped' | 'succeeded';
  skippedNetworkIds?: string[];
  ordersCancelled: number;
  runsClosed: number;
  impactedEntities: number;
}> {
  if (!databaseNetworkId(db)) {
    const { results, skippedNetworkIds } = await sweep(db, (scoped) =>
      runCloseMarketsJob(scoped, source, asOf),
    );
    return {
      id: results.find((r) => r.id)?.id ?? null,
      status:
        skippedNetworkIds.length || !results.length ? 'skipped' : 'succeeded',
      skippedNetworkIds,
      ordersCancelled: results.reduce((n, r) => n + r.ordersCancelled, 0),
      runsClosed: results.reduce((n, r) => n + r.runsClosed, 0),
      impactedEntities: results.reduce((n, r) => n + r.impactedEntities, 0),
    };
  }
  const startedAt = new Date();
  try {
    return await db.transaction(async (tx) => {
      const {
        rows: [lock],
      } = await tx.execute<{ acquired: boolean }>(
        sql`SELECT pg_try_advisory_xact_lock(hashtext(${CLOSE_MARKETS_JOB}),hashtext(${databaseNetworkId(db)!})) AS acquired`,
      );
      if (!lock!.acquired) {
        return {
          id: null,
          status: 'skipped' as const,
          ordersCancelled: 0,
          runsClosed: 0,
          impactedEntities: 0,
        };
      }
      const summary = await closeExpiredMarkets(tx, asOf);
      const impactedEntities = summary.runsClosed + summary.ordersCancelled;
      const [attempt] =
        impactedEntities > 0
          ? await tx
              .insert(backgroundJobRuns)
              .values(
                networkValues(tx, {
                  name: CLOSE_MARKETS_JOB,
                  source,
                  status: 'succeeded',
                  startedAt,
                  finishedAt: new Date(),
                  ...summary,
                  impactedEntities,
                }),
              )
              .returning({ id: backgroundJobRuns.id })
          : [];
      return {
        id: attempt?.id ?? null,
        status: 'succeeded' as const,
        ...summary,
        impactedEntities,
      };
    });
  } catch (error) {
    await db.insert(backgroundJobRuns).values(
      networkValues(db, {
        name: CLOSE_MARKETS_JOB,
        source,
        status: 'failed',
        startedAt,
        finishedAt: new Date(),
        error: 'Market closing failed; see worker/API logs.',
      }),
    );
    throw error;
  }
}
