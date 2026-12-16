import { lookupZipCoordinates } from './zip-codes.js';
import { addressInput } from './addresses.js';
import { encrypt, decrypt } from './credential-encryption.js';
import { provisionStorefront } from './storefront-credentials.js';
import { and, eq, asc, sql, isNull } from 'drizzle-orm';
import * as s from '@market/db';
import { z } from 'zod';
import { ensure } from './operations.js';
import type { EmailConfig } from './email.js';

const optionalEmail = z.string().trim().email().max(254).optional();
export const networkInput = z.object({
  emailFrom: optionalEmail.describe(
    'Verified business sender. Configure before sending account or invitation emails.',
  ),
  emailReplyTo: optionalEmail,
  supportEmail: optionalEmail,
  name: z.string().trim().min(2).max(150),
  frontendOrigin: z
    .url()
    .refine((value) => {
      const url = new URL(value);
      return (
        !url.username &&
        !url.password &&
        url.pathname === '/' &&
        !url.search &&
        !url.hash &&
        (url.protocol === 'https:' ||
          (url.protocol === 'http:' &&
            ['localhost', '127.0.0.1'].includes(url.hostname)))
      );
    }, 'Use an HTTPS frontend origin, or an HTTP loopback origin for development')
    .transform((value) => new URL(value).origin)
    .optional(),
  slug: z
    .string()
    .min(2)
    .max(80)
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
});
export const locationInput = z.object({
  city: z.string().trim().min(1).max(100).nullable().optional(),
  region: addressInput.shape.region.nullable().optional(),
  postalCode: addressInput.shape.postalCode.nullable().optional(),
  timezone: z
    .string()
    .trim()
    .refine((value) => {
      try {
        new Intl.DateTimeFormat('en', { timeZone: value });
        return true;
      } catch {
        return false;
      }
    }, 'Enter a valid IANA timezone')
    .nullable()
    .optional(),
  autocompleteBias: z
    .object({
      postalCode: z
        .string()
        .trim()
        .regex(/^\d{5}$/, 'Enter a five-digit US ZIP code'),
      radiusMeters: z.number().int().min(1).max(50000),
    })
    .strict()
    .nullable()
    .optional()
    .describe(
      'Search center ZIP code and radius. Coordinates are resolved on the server; null clears the bias.',
    ),
});
export const networkSettingsInput = z
  .object({
    slug: networkInput.shape.slug
      .optional()
      .describe('Network slug. Only global administrators can change it.'),
    frontendOrigin: networkInput.shape.frontendOrigin,
    supportEmail: networkInput.shape.supportEmail
      .nullable()
      .describe(
        'Optional support contact for network records. This does not route email or control storefront pages.',
      ),
    supportPhone: z
      .string()
      .trim()
      .max(40)
      .regex(/^[+0-9(). -]+$/)
      .refine(
        (v) => (v.match(/\d/g) || []).length >= 7,
        'Enter a phone number with at least seven digits',
      )
      .nullable()
      .optional()
      .describe('Public support phone number; null clears it.'),
    contactUrl: z
      .string()
      .trim()
      .url()
      .max(2000)
      .refine((value) => {
        try {
          const url = new URL(value);
          return url.protocol === 'https:' && !url.username && !url.password;
        } catch {
          return false;
        }
      }, 'Use an HTTPS contact link without credentials')
      .nullable()
      .optional(),
    location: locationInput
      .nullable()
      .optional()
      .describe(
        'US address and new-market timezone defaults, plus an optional Places search bias. Supplied fields merge; null clears all defaults. This does not restrict delivery eligibility.',
      ),
    emailReplyTo: networkInput.shape.emailReplyTo
      .nullable()
      .describe(
        'Optional reply-to override for app emails. Defaults to the sender.',
      ),
    name: z
      .string()
      .trim()
      .min(2)
      .max(150)
      .optional()
      .describe('Business name used in platform records and email identity.'),
    emailFrom: networkInput.shape.emailFrom.nullable(),
    emailKey: z
      .string()
      .trim()
      .min(1)
      .max(500)
      .nullable()
      .optional()
      .describe(
        'Write-only Resend API key for invitations only, encrypted at rest. null restores the platform key. Responses only return hasEmailKey.',
      ),
  })
  .refine(
    (v) => Object.values(v).some((value) => value !== undefined),
    'Provide at least one setting',
  );
export const membershipInput = z.object({
  email: z.email().toLowerCase(),
  role: z.enum(['member', 'network_admin']),
});
export const publicNetworkColumns = {
  id: s.networks.id,
  name: s.networks.name,
  slug: s.networks.slug,
};
export const networkColumns = {
  ...publicNetworkColumns,
  frontendOrigin: s.networks.frontendOrigin,
  supportEmail: s.networks.supportEmail,
  supportPhone: s.networks.supportPhone,
  contactUrl: s.networks.contactUrl,
  location: s.networks.location,
  emailReplyTo: s.networks.emailReplyTo,
  emailFrom: s.networks.emailFrom,
  hasEmailKey: sql<boolean>`${s.networks.emailKeyEncrypted} IS NOT NULL`,
  createdAt: s.networks.createdAt,
};
export async function permissions(
  db: s.Database,
  userId: string,
  networkId?: string,
) {
  const [global] = await db
    .select()
    .from(s.userRoles)
    .where(
      and(eq(s.userRoles.userId, userId), eq(s.userRoles.role, 'global_admin')),
    );
  const [membership] = networkId
    ? await db
        .select()
        .from(s.networkMemberships)
        .where(
          and(
            eq(s.networkMemberships.userId, userId),
            eq(s.networkMemberships.networkId, networkId),
          ),
        )
    : [];
  return {
    globalAdmin: !!global,
    networkAdmin: membership?.role === 'network_admin',
    member: !!membership,
  };
}
export async function findNetwork(db: s.Database, selector?: string) {
  if (!selector) return null;
  const [network] = await db
    .select(networkColumns)
    .from(s.networks)
    .where(
      and(
        isNull(s.networks.deletedAt),
        selector
          ? /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
              selector,
            )
            ? eq(s.networks.id, selector)
            : eq(s.networks.slug, selector)
          : undefined,
      ),
    )
    .orderBy(asc(s.networks.createdAt), asc(s.networks.id))
    .limit(1);
  if (selector) ensure(network, 'Network not found', 'NOT_FOUND');
  return network ?? null;
}
export async function resolveNetwork(db: s.Database, selector?: string) {
  const network = await findNetwork(db, selector);
  ensure(network, 'Network not found', 'NOT_FOUND');
  return network;
}
// Authentication always uses the platform provider. Only invitations may
// load a separate provider key for this business.
export function networkMailIdentity(network: {
  name: string;
  emailFrom?: string | null;
  emailReplyTo?: string | null;
}) {
  return {
    appName: network.name,
    emailFrom: network.emailFrom || undefined,
    emailReplyTo: network.emailReplyTo || network.emailFrom || undefined,
  };
}
export async function networkEmailConfig(
  db: s.Database,
  networkId: string,
  defaults: EmailConfig & { secret: string },
): Promise<EmailConfig> {
  const [n] = await db
    .select()
    .from(s.networks)
    .where(eq(s.networks.id, networkId));
  ensure(n, 'Network not found', 'NOT_FOUND');
  return {
    production: defaults.production,
    ...networkMailIdentity(n),
    resendKey: n.emailKeyEncrypted
      ? decrypt(
          'network-email',
          defaults.secret,
          networkId,
          n.emailKeyEncrypted,
        )
      : defaults.resendKey,
  };
}
export function networkOperations(
  db: s.Database,
  actor: { id: string; globalAdmin?: boolean; networkAdmin?: boolean },
  selectedNetworkId: string | null,
  secret: string,
) {
  function admin() {
    ensure(selectedNetworkId, 'Network not found', 'NOT_FOUND');
    ensure(
      actor.globalAdmin || actor.networkAdmin,
      'Network administrator access required',
      'FORBIDDEN',
    );
    return selectedNetworkId;
  }
  function global() {
    ensure(
      actor.globalAdmin,
      'Global administrator access required',
      'FORBIDDEN',
    );
  }
  async function audit(tx: s.Database, action: string, targetId: string) {
    await tx.insert(s.auditEvents).values({
      networkId: selectedNetworkId,
      actorId: actor.id,
      action,
      targetId,
    });
  }
  return {
    async list() {
      global();
      return db
        .select(networkColumns)
        .from(s.networks)
        .where(isNull(s.networks.deletedAt))
        .orderBy(asc(s.networks.name));
    },
    async create(
      input: z.infer<typeof networkInput>,
      storefrontEncryptionSecret: string,
    ) {
      global();
      return db.transaction(async (tx) => {
        const [n] = await tx
          .insert(s.networks)
          .values(input)
          .returning(networkColumns);
        await provisionStorefront(tx, n!.id, storefrontEncryptionSecret);
        await tx.insert(s.auditEvents).values({
          networkId: n!.id,
          actorId: actor.id,
          action: 'network.created',
          targetId: n!.id,
        });
        return n!;
      });
    },
    async get() {
      const networkId = admin();
      return resolveNetwork(db, networkId);
    },
    async update(input: z.infer<typeof networkSettingsInput>) {
      const networkId = admin();
      // These settings determine where account links go and who sends them.
      if (
        input.slug !== undefined ||
        input.frontendOrigin !== undefined ||
        input.emailFrom !== undefined ||
        input.emailKey !== undefined ||
        input.emailReplyTo !== undefined ||
        input.supportEmail !== undefined
      )
        global();
      const { autocompleteBias: bias, ...locationDefaults } =
        input.location || {};
      let location: Partial<s.NetworkLocation> | null | undefined =
        input.location === null
          ? null
          : input.location === undefined
            ? undefined
            : locationDefaults;
      if (bias === null) location = { ...location, autocompleteBias: null };
      if (bias) {
        const [current] = await db
          .select({ location: s.networks.location })
          .from(s.networks)
          .where(eq(s.networks.id, networkId));
        ensure(current, 'Network not found', 'NOT_FOUND');
        const saved = current.location.autocompleteBias;
        const center =
          saved?.postalCode === bias.postalCode
            ? { latitude: saved.latitude, longitude: saved.longitude }
            : await lookupZipCoordinates(bias.postalCode);
        location = {
          ...input.location,
          autocompleteBias: { ...bias, ...center },
        };
      }
      return db.transaction(async (tx) => {
        const [n] = await tx
          .update(s.networks)
          .set({
            ...(input.slug !== undefined ? { slug: input.slug } : {}),
            ...(input.frontendOrigin !== undefined
              ? { frontendOrigin: input.frontendOrigin }
              : {}),
            ...(input.supportEmail !== undefined
              ? { supportEmail: input.supportEmail }
              : {}),
            ...(input.supportPhone !== undefined
              ? { supportPhone: input.supportPhone }
              : {}),
            ...(input.contactUrl !== undefined
              ? { contactUrl: input.contactUrl }
              : {}),
            ...(input.emailReplyTo !== undefined
              ? { emailReplyTo: input.emailReplyTo }
              : {}),
            ...(location !== undefined
              ? {
                  location:
                    location === null
                      ? {}
                      : sql`coalesce(${s.networks.location}, '{}'::jsonb) || ${JSON.stringify(location)}::jsonb`,
                }
              : {}),
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.emailFrom !== undefined
              ? { emailFrom: input.emailFrom || null }
              : {}),
            ...(input.emailKey !== undefined
              ? {
                  emailKeyEncrypted:
                    input.emailKey === null
                      ? null
                      : encrypt(
                          'network-email',
                          secret,
                          networkId,
                          input.emailKey,
                        ),
                }
              : {}),
          })
          .where(eq(s.networks.id, networkId))
          .returning(networkColumns);
        await audit(tx as unknown as s.Database, 'network.updated', networkId);
        return n!;
      });
    },
    async members() {
      const networkId = admin();
      return db
        .select({
          userId: s.user.id,
          email: s.user.email,
          name: s.user.name,
          role: s.networkMemberships.role,
        })
        .from(s.networkMemberships)
        .innerJoin(s.user, eq(s.user.id, s.networkMemberships.userId))
        .where(eq(s.networkMemberships.networkId, networkId));
    },
    async setMember(input: z.infer<typeof membershipInput>) {
      const networkId = admin();
      return db.transaction(async (tx) => {
        // Serialize membership changes so concurrent demotions cannot remove every admin.
        await tx.execute(
          sql`select id from networks where id = ${networkId} for update`,
        );
        const [person] = await tx
          .select()
          .from(s.user)
          .where(eq(s.user.email, input.email));
        ensure(
          person,
          'Invite this person to sign up before assigning membership',
          'NOT_FOUND',
        );
        const [existing] = await tx
          .select()
          .from(s.networkMemberships)
          .where(
            and(
              eq(s.networkMemberships.networkId, networkId),
              eq(s.networkMemberships.userId, person.id),
            ),
          );
        ensure(
          actor.globalAdmin || existing,
          'Network administrators can only manage existing network members',
          'FORBIDDEN',
        );
        if (existing?.role === 'network_admin' && input.role === 'member') {
          const admins = await tx
            .select()
            .from(s.networkMemberships)
            .where(
              and(
                eq(s.networkMemberships.networkId, networkId),
                eq(s.networkMemberships.role, 'network_admin'),
              ),
            );
          ensure(
            admins.length > 1 || actor.globalAdmin,
            'A network must retain an administrator',
            'CONFLICT',
          );
        }
        await tx
          .insert(s.networkMemberships)
          .values({ networkId, userId: person.id, role: input.role })
          .onConflictDoUpdate({
            target: [
              s.networkMemberships.networkId,
              s.networkMemberships.userId,
            ],
            set: { role: input.role },
          });
        await tx
          .insert(s.customerProfiles)
          .values({ networkId, userId: person.id })
          .onConflictDoNothing();
        await audit(
          tx as unknown as s.Database,
          'network.member_updated',
          person.id,
        );
        return { success: true };
      });
    },
  };
}
