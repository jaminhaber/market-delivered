import { randomBytes, randomUUID } from 'node:crypto';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { TRPCError } from '@trpc/server';
import { z } from 'zod';
import {
  auditEvents,
  networks,
  storefrontCredentials as keys,
  type Database,
} from '@market/db';
import { encrypt, decrypt } from './credential-encryption.js';

const cacheMs = 5000;
const overlapMs = 15 * 60_000;
const newSecret = () => randomBytes(32).toString('hex');

// Provision in the network creation transaction. Neither CLI output nor MCP
// conversations should contain the credential, even at creation time.
export async function provisionStorefront(
  db: Pick<Database, 'insert'>,
  networkId: string,
  master: string,
) {
  await db.insert(keys).values({
    networkId,
    secretEncrypted: encrypt(
      'storefront-proxy',
      master,
      networkId,
      newSecret(),
    ),
  });
}

export const changeCredential = z.object({
  networkId: z.uuid(),
  revision: z.uuid().nullable(),
  action: z.enum(['generate', 'reveal', 'rotate', 'revoke']),
});

type Stored = typeof keys.$inferSelect;
function state(row?: Stored) {
  if (!row) return 'missing';
  if (!row.secretEncrypted) return 'revoked';
  return row.revealedAt ? 'active' : 'pending';
}

export function createStorefrontCredentials(db: Database, master: string) {
  const unwrap = (id: string, value: string) =>
    decrypt('storefront-proxy', master, id, value);
  const cache = new Map<
    string,
    { expires: number; read: Promise<Stored | undefined> }
  >();
  async function lookup(networkId: string) {
    const now = Date.now();
    const hit = cache.get(networkId);
    if (hit && hit.expires > now) return hit.read;
    // Bound both positive and negative lookups and coalesce concurrent reads.
    if (cache.size >= 512) cache.delete(cache.keys().next().value!);
    const read = db
      .select({ entry: keys })
      .from(keys)
      .innerJoin(networks, eq(networks.id, keys.networkId))
      .where(and(eq(keys.networkId, networkId), isNull(networks.deletedAt)))
      .then((rows) => rows[0]?.entry);
    cache.set(networkId, { expires: now + cacheMs, read });
    try {
      return await read;
    } catch (error) {
      if (cache.get(networkId)?.read === read) cache.delete(networkId);
      throw error;
    }
  }
  return {
    // Only encrypted data is cached. Check the overlap deadline on every use.
    async resolve(networkId: string) {
      const row = await lookup(networkId);
      if (!row?.secretEncrypted || !row.revealedAt) return [];
      const active = [unwrap(networkId, row.secretEncrypted)];
      if (
        row.previousEncrypted &&
        row.previousExpiresAt &&
        row.previousExpiresAt.getTime() > Date.now()
      )
        active.push(unwrap(networkId, row.previousEncrypted));
      return active;
    },
    list() {
      return db
        .select({
          id: networks.id,
          name: networks.name,
          slug: networks.slug,
          frontendOrigin: networks.frontendOrigin,
          emailFrom: networks.emailFrom,
          revision: keys.revision,
          updatedAt: keys.updatedAt,
          previousExpiresAt: keys.previousExpiresAt,
          status: sql<ReturnType<typeof state>>`case
          when ${keys.networkId} is null then 'missing'
          when ${keys.secretEncrypted} is null then 'revoked'
          when ${keys.revealedAt} is null then 'pending'
          else 'active' end`,
        })
        .from(networks)
        .leftJoin(keys, eq(networks.id, keys.networkId))
        .where(isNull(networks.deletedAt))
        .orderBy(networks.name, networks.id);
    },
    async change(
      actorId: string,
      { networkId, revision, action }: z.infer<typeof changeCredential>,
    ) {
      const result = await db.transaction(async (tx) => {
        // Lock the network even for legacy rows with no credential yet.
        const [network] = await tx
          .select({ id: networks.id })
          .from(networks)
          .where(and(eq(networks.id, networkId), isNull(networks.deletedAt)))
          .for('update');
        if (!network)
          throw new TRPCError({
            code: 'NOT_FOUND',
            message: 'Network not found.',
          });
        const [current] = await tx
          .select()
          .from(keys)
          .where(eq(keys.networkId, networkId));
        const status = state(current);
        const allowed = {
          generate: status === 'missing' || status === 'revoked',
          reveal: status === 'pending',
          rotate: status === 'active',
          revoke: status === 'pending' || status === 'active',
        };
        if ((current?.revision ?? null) !== revision || !allowed[action])
          throw new TRPCError({
            code: 'CONFLICT',
            message:
              'The credential changed. Refresh the list before trying again.',
          });
        const now = new Date();
        const secret =
          action === 'revoke'
            ? null
            : action === 'reveal'
              ? unwrap(networkId, current!.secretEncrypted!)
              : newSecret();
        const values = {
          revision: randomUUID(),
          updatedAt: now,
          secretEncrypted: secret
            ? encrypt('storefront-proxy', master, networkId, secret)
            : null,
          revealedAt: secret ? now : null,
          previousEncrypted:
            action === 'rotate' ? current!.secretEncrypted : null,
          previousExpiresAt:
            action === 'rotate' ? new Date(now.getTime() + overlapMs) : null,
        };
        await tx
          .insert(keys)
          .values({ networkId, ...values })
          .onConflictDoUpdate({ target: keys.networkId, set: values });
        await tx.insert(auditEvents).values({
          networkId,
          actorId,
          action: 'storefront.credential.' + action,
          targetId: networkId,
        });
        return { secret, previousExpiresAt: values.previousExpiresAt };
      });
      cache.delete(networkId);
      return result;
    },
  };
}

export type StorefrontCredentials = ReturnType<
  typeof createStorefrontCredentials
>;
