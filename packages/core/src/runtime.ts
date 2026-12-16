import { fileURLToPath } from 'node:url';
import { createDatabase, runMigrations, type Database } from '@market/db';
import { attachDatabasePool } from '@vercel/functions';
import { parseEnvironment } from './config.js';
import { cachedRead } from './read-cache.js';
import type { FastifyInstance } from 'fastify';

export async function startServer(
  create: (
    db: Database,
    env: ReturnType<typeof parseEnvironment>,
    prepareDatabase: () => Promise<void>,
  ) => Promise<FastifyInstance>,
) {
  const env = parseEnvironment(process.env);
  const { db, pool } = createDatabase(env.DATABASE_URL);
  if (process.env.VERCEL === '1') attachDatabasePool(pool);
  pool.on('error', () => console.error('Unexpected database pool error'));
  try {
    // A cold Vercel instance may only handle a cached cron check. Share one
    // migration promise on first use and allow a retry if migration fails.
    const prepareDatabase = cachedRead(
      () =>
        runMigrations(
          db,
          fileURLToPath(
            new URL('../../../packages/db/drizzle', import.meta.url),
          ),
        ),
      Infinity,
    );
    if (process.env.VERCEL !== '1') await prepareDatabase();
    const server = await create(db, env, prepareDatabase);
    server.addHook('onClose', async () => {
      await pool.end();
    });
    for (const signal of ['SIGINT', 'SIGTERM'] as const)
      process.once(signal, () => {
        void server.close().catch(() => {
          process.exitCode = 1;
        });
      });
    // Vercel captures this listener; do not await listen during module import.
    void server
      .listen({
        host: env.API_HOST,
        port: env.API_PORT,
      })
      .catch(async (error: unknown) => {
        server.log.error(error);
        await server.close();
        process.exitCode = 1;
      });
    return server;
  } catch (error) {
    await pool.end();
    throw error;
  }
}
