import { encrypt } from '@market/core/credential-encryption';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { sql } from 'drizzle-orm';

import {
  createDatabase,
  runMigrations,
  storefrontCredentials,
  networks,
} from '../packages/db/src/index.js';
const master = 'only-for-tests-independent-platform-key-0123456789';
const silverSecret = 'only-for-integration-tests-unique-proxy-secret';
const silverId = '00000000-0000-4000-8000-000000000002';
const databaseURL =
  process.env.E2E_DATABASE_URL ??
  'postgresql://market:market@localhost:5433/market_delivered_e2e';
if (!new URL(databaseURL).pathname.endsWith('_e2e'))
  throw new Error(
    'E2E_DATABASE_URL must name an isolated database ending in _e2e',
  );
const { db, pool } = createDatabase(databaseURL);
try {
  // Only the explicitly isolated *_e2e database is reset. Exercise the complete
  // migration history on every run.
  await db.transaction(async (tx) => {
    await tx.execute(
      sql`select pg_advisory_xact_lock(hashtext('market-delivered:migrations'))`,
    );
    await tx.execute(sql`DROP SCHEMA IF EXISTS drizzle CASCADE`);
    await tx.execute(sql`DROP SCHEMA IF EXISTS public CASCADE`);
    await tx.execute(sql`CREATE SCHEMA public`);
  });
  await runMigrations(
    db,
    fileURLToPath(new URL('../packages/db/drizzle', import.meta.url)),
  );
  // Explicit test fixture only; application migrations create no networks.
  await db.insert(networks).values({
    id: '00000000-0000-4000-8000-000000000001',
    name: 'Ojai',
    emailFrom: 'ojai@example.test',
    slug: 'ojai',
    frontendOrigin: 'http://localhost:5180',
    location: {
      city: 'Ojai',
      region: 'CA',
      postalCode: '93023',
      timezone: 'America/Los_Angeles',
      autocompleteBias: {
        latitude: 34.448,
        longitude: -119.243,
        radiusMeters: 30000,
      },
    },
  });
  await db.insert(networks).values([
    {
      id: silverId,
      name: 'Silverstreak',
      emailFrom: 'silverstreak@example.test',
      slug: 'silverstreak',
      frontendOrigin: 'http://localhost:4322',
    },
    {
      id: '00000000-0000-4000-8000-000000000003',
      name: 'Partner',
      slug: 'partner',
      frontendOrigin: 'http://localhost:4333',
    },
  ]);
  await db.insert(storefrontCredentials).values({
    networkId: silverId,
    secretEncrypted: encrypt(
      'storefront-proxy',
      master,
      silverId,
      silverSecret,
    ),
    revealedAt: new Date(),
  });
} finally {
  await pool.end();
}
const env = {
  ...process.env,
  NODE_ENV: 'test',
  DATABASE_URL: databaseURL,
  API_PORT: '5180',
  ADMIN_PORT: '5190',
  ADMIN_ORIGIN: 'http://localhost:5190',
  ADMIN_AUTH_SECRET: 'e2e-admin-only-secret-not-for-production-123456789',
  BETTER_AUTH_SECRET: 'e2e-only-secret-never-use-in-production-123456789',
  STOREFRONT_ENCRYPTION_SECRET: master,
  STOREFRONT_PROXY_SECRET: silverSecret,
  RESEND_API_KEY: '',
  GOOGLE_MAPS_API_KEY: '',
  JOBS_WORKER_DISABLED: '1',
  CRON_SECRET: 'e2e-only-cron-secret-not-for-production-123456789',
  EMAIL_FROM: '',
  SILVERSTREAK_PORT: '4322',
  MARKET_API_ORIGIN: 'http://127.0.0.1:5180',
  SILVERSTREAK_NETWORK_ID: '00000000-0000-4000-8000-000000000002',
};
// Test configuration is explicit: do not reload the developer's .env or use
// their Cloudflare account in the dashboard upload checks.
for (const key of [
  'CLOUDFLARE_ACCOUNT_ID',
  'CLOUDFLARE_IMAGES_API_TOKEN',
  'CLOUDFLARE_IMAGES_DELIVERY_HASH',
])
  delete (env as NodeJS.ProcessEnv)[key];
const child = spawn(
  'npm',
  [
    'exec',
    '--',
    'concurrently',
    '-k',
    'npm run dev -w @market/api',
    'npm run dev -w @market/admin',
    'npm run dev -w @market/silverstreak',
  ],
  { env, stdio: 'inherit' },
);
for (const signal of ['SIGTERM', 'SIGINT'] as const)
  process.on(signal, () => child.kill(signal));
child.on('exit', (code) => {
  process.exitCode = code ?? 0;
});
