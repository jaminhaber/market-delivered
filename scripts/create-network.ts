import { createDatabase, networks } from '@market/db';
import { provisionStorefront } from '@market/core/storefront-credentials';
import { networkInput } from '@market/core/networks';
const [slug, name, frontendOrigin] = process.argv.slice(2);
if (!slug || !name || !frontendOrigin || !process.env.DATABASE_URL)
  throw new Error(
    'Usage: npm run network:create -- slug "Business name" https://business.example',
  );
const input = networkInput.parse({ slug, name, frontendOrigin });
const encryptionSecret = process.env.STOREFRONT_ENCRYPTION_SECRET;
if (
  !encryptionSecret ||
  encryptionSecret.length < 32 ||
  encryptionSecret.startsWith('replace-with-') ||
  [
    process.env.STOREFRONT_PROXY_SECRET,
    process.env.BETTER_AUTH_SECRET,
    process.env.ADMIN_AUTH_SECRET,
    process.env.CRON_SECRET,
  ].includes(encryptionSecret)
)
  throw new Error(
    'Set a separate STOREFRONT_ENCRYPTION_SECRET matching the API before creating a network.',
  );
const { db, pool } = createDatabase(process.env.DATABASE_URL);
try {
  const network = await db.transaction(async (tx) => {
    const [created] = await tx.insert(networks).values(input).returning({
      id: networks.id,
      slug: networks.slug,
      frontendOrigin: networks.frontendOrigin,
    });
    await provisionStorefront(tx, created!.id, encryptionSecret);
    return created!;
  });
  console.log(JSON.stringify(network, null, 2));
  console.log(
    'Use this network ID on the storefront server. In the admin dashboard, choose Networks → Actions → Reveal once.',
  );
} finally {
  await pool.end();
}
