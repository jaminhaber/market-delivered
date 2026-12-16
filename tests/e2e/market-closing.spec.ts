import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { test, expect } from '@playwright/test';
import { eq, sql } from 'drizzle-orm';
import {
  CLOSE_MARKETS_JOB,
  createDatabase,
  marketRuns,
  networkDatabase,
  networks,
  nextMarketClose,
  runMigrations,
  user,
} from '@market/db';
import {
  getMarketCloseCache,
  createMarketCloseCache,
} from '@market/core/market-close-cache';
import { operations, scheduleInput } from '@market/core/operations';
import { createServer } from '@market/core/server';
import { registerMcp } from '@market/mcp';

test('closing skips Postgres on cold starts, respects deadlines and retries skipped networks', async () => {
  const url = new URL(
    process.env.E2E_DATABASE_URL ??
      'postgresql://market:market@localhost:5433/market_delivered_e2e',
  );
  if (!url.pathname.endsWith('_e2e'))
    throw new Error('Expected a test database');
  const parent = createDatabase(url.href);
  const name = 'closing_' + randomUUID().replaceAll('-', '') + '_e2e';
  await parent.pool.query(`CREATE DATABASE "${name}"`);
  url.pathname = '/' + name;
  const { db, pool } = createDatabase(url.href);
  const env = process.env;
  const now = Date.now;
  const servers: Awaited<ReturnType<typeof createServer>>[] = [];
  let prepares = 0;
  let connections = 0;
  pool.on('acquire', () => connections++);
  const secret = 'test-only-cron-credentials-for-closing';
  const start = async () => {
    const server = await createServer(
      db,
      {
        cronSecret: secret,
        secret: 'only-for-business-tests-0123456789',
        adminSecret: 'only-for-admin-tests-0123456789abcdef',
        adminOrigin: 'http://localhost:5190',
        storefrontEncryptionSecret: 'only-for-platform-tests-0123456789',
      },
      registerMcp,
      async () => {
        prepares++;
      },
    );
    server.log.level = 'silent';
    servers.push(server);
    return server;
  };
  const tick = (
    server: Awaited<ReturnType<typeof start>>,
    job = 'close-markets',
  ) =>
    server.inject({
      method: 'GET',
      url: '/internal/jobs/' + job,
      headers: {
        authorization: 'Bearer ' + secret,
        origin: 'https://example.test',
      },
    });
  try {
    // Exercise the SDK's local cache without contacting Vercel.
    process.env = {
      ...env,
      VERCEL: '1',
      VERCEL_ENV: 'production',
      VERCEL_DEPLOYMENT_ID: name,
      RUNTIME_CACHE_DISABLE_BUILD_CACHE: 'true',
    };
    await runMigrations(
      db,
      fileURLToPath(new URL('../../packages/db/drizzle', import.meta.url)),
    );
    const networkId = randomUUID();
    const other = randomUUID();
    await db.insert(networks).values([
      { id: networkId, slug: 'one', name: 'One' },
      { id: other, slug: 'two', name: 'Two' },
    ]);
    const actor = {
      id: randomUUID(),
      name: 'Admin',
      email: 'admin@example.test',
      admin: true,
    };
    await db
      .insert(user)
      .values({ id: actor.id, name: actor.name, email: actor.email });
    const ops = operations(networkDatabase(db, networkId, actor.id), actor);
    const market = await ops.createMarket({
      name: 'One',
      address: '100 Main St',
      timezone: 'UTC',
    });
    const first = await start();
    expect((await tick(first)).json().status).toBe('succeeded');
    const baseline = { prepares, connections };
    const cold = await start();
    expect((await cold.inject('/internal/jobs/close-markets')).statusCode).toBe(
      401,
    );
    expect((await tick(cold)).json()).toMatchObject({
      status: 'skipped',
      impactedEntities: 0,
    });
    expect({ prepares, connections }).toEqual(baseline);
    expect((await cold.inject('/ready')).statusCode).toBe(200);
    expect(prepares).toBe(baseline.prepares + 1);
    expect(connections).toBeGreaterThan(baseline.connections);

    const at = (minutes: number) =>
      new Date(now() + minutes * 60_000).toISOString();
    const input = {
      marketId: market.id,
      startsAt: at(10),
      endsAt: at(40),
      cutoffAt: at(5),
      deliveryStartAt: at(12),
      deliveryEndAt: at(50),
      deliveryFeeCents: 0,
    };
    const run = await ops.scheduleRun(input);
    expect((await tick(first)).json().status).toBe('succeeded');
    const edited = await ops.updateRun(run.id, { ...input, endsAt: at(20) });
    expect((await tick(cold)).json().status).toBe('succeeded');
    const cache = getMarketCloseCache()!;
    Date.now = () => +edited.endsAt - 1;
    expect(await cache.canSkip()).toBe(true);
    Date.now = () => +edited.endsAt;
    expect(await cache.canSkip()).toBe(false);
    Date.now = now;

    await ops.cancelRun(run.id);
    expect(await cache.canSkip()).toBe(false);
    expect(await nextMarketClose(db)).toBeNull();
    await db.transaction(async (tx) => {
      await tx.execute(
        sql`select pg_advisory_xact_lock(hashtext(${CLOSE_MARKETS_JOB}),hashtext(${other}))`,
      );
      expect((await tick(first)).json().skippedNetworkIds).toEqual([other]);
      expect(await cache.canSkip()).toBe(false);
    });
    expect((await tick(first)).json().status).toBe('succeeded');
    await ops.saveSchedule(
      scheduleInput.parse({
        marketId: market.id,
        weekday: 1,
        opensMinute: 540,
        closesMinute: 720,
      }),
    );
    expect(await cache.canSkip()).toBe(false);
    await tick(cold);
    expect((await tick(first, 'market-runs')).json().runsCreated).toBe(4);
    expect(await cache.canSkip()).toBe(false);

    const second = operations(networkDatabase(db, other, actor.id), actor);
    const secondMarket = await second.createMarket({
      name: 'Two',
      address: '200 Main St',
      timezone: 'UTC',
    });
    const due = await second.scheduleRun({
      ...input,
      marketId: secondMarket.id,
    });
    await db
      .update(marketRuns)
      .set({
        startsAt: new Date(at(-30)),
        endsAt: new Date(at(-10)),
        cutoffAt: new Date(at(-40)),
        deliveryStartAt: new Date(at(-25)),
        deliveryEndAt: new Date(at(-5)),
      })
      .where(eq(marketRuns.id, due.id));
    await cache.refresh(() => nextMarketClose(db));
    expect(await cache.canSkip()).toBe(false);
    expect((await tick(cold)).json().runsClosed).toBe(1);
    expect(await cache.canSkip()).toBe(true);
    Date.now = () => now() + 3_601_000;
    expect(await cache.canSkip()).toBe(false);
    Date.now = now;
    await cache.refresh(() => nextMarketClose(db));
    process.env.VERCEL_DEPLOYMENT_ID = randomUUID();
    expect(await getMarketCloseCache()!.canSkip()).toBe(false);
  } finally {
    Date.now = now;
    process.env = env;
    for (const server of servers) await server.close();
    await pool.end();
    await parent.pool.query(`DROP DATABASE "${name}"`);
    await parent.pool.end();
  }
});

test('cache errors, corrupt deadlines and invalidations during refresh cannot hide a due close', async () => {
  const entries = new Map<string, unknown>();
  const cache = createMarketCloseCache({
    async get(key) {
      return entries.get(key);
    },
    async set(key, value) {
      entries.set(key, value);
    },
    async delete(key) {
      entries.delete(key);
    },
    async expireTag() {
      entries.clear();
    },
  });
  entries.set('schedule-version', 'old');
  entries.set('old', Number.MAX_SAFE_INTEGER);
  expect(await cache.canSkip()).toBe(false);
  await cache.refresh(async () => {
    await cache.invalidate();
    return null;
  });
  expect(entries.size).toBe(1);
  expect(await cache.canSkip()).toBe(false);
  const unavailable = createMarketCloseCache({
    async get() {
      throw new Error('offline');
    },
    async set() {},
    async delete() {},
    async expireTag() {},
  });
  expect(await unavailable.canSkip()).toBe(false);
});
