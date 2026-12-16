import { resolveNetwork, permissions } from './networks.js';
import { createEmailSender } from './email.js';
import { createHash } from 'node:crypto';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import { setSessionCookie } from 'better-auth/cookies';
import { and, eq, gt, isNull } from 'drizzle-orm';
import {
  invitations,
  customerProfiles,
  driverProfiles,
  networkMemberships,
} from '@market/db';
import { betterAuth } from 'better-auth';
import { drizzleAdapter } from '@better-auth/drizzle-adapter';
import { webOrigins } from './origins.js';
import { CLIENT_IP_HEADER } from './client-ip.js';
import * as oauthSchema from '@market/db';
import { oauthPlugins, checkOAuthRequest, type McpOAuth } from './oauth.js';
import {
  account,
  rateLimit,
  session,
  user,
  verification,
  type Database,
} from '@market/db';
export type AuthConfig = {
  secret: string;
  baseURL: string;
  basePath?: string;
  webOrigin: string;
  resendKey?: string;
  emailFrom?: string;
  appName?: string;
  emailReplyTo?: string;
  production?: boolean;
  networkId?: string;
  surface?: 'business' | 'admin' | 'oauth';
  cookiePrefix?: string;
  oauth?: McpOAuth;
};
export function createAuth(db: Database, config: AuthConfig) {
  const sendEmail = createEmailSender(config);
  const appName = (config.appName || 'Market Delivered').replace(
    /[\r\n]/g,
    ' ',
  );
  const networkId = config.networkId ?? config.oauth?.networkId;
  const scope = JSON.stringify([
    config.surface,
    networkId,
    config.baseURL,
    config.basePath,
  ]);
  const resetKey = (identifier: string) =>
    createHash('sha256').update(scope).update(identifier).digest('hex');
  async function eligible(
    person: { id: string; email: string },
    request?: Request,
  ) {
    const access = await permissions(db, person.id, networkId);
    if (!networkId) return config.surface !== 'admin' || access.globalAdmin;
    if (config.oauth) return access.networkAdmin;
    if (access.member) return true;
    // An existing account may need recovery before accepting its first invitation.
    const token = request?.headers.get('x-invite-token');
    if (!token) return false;
    const [invite] = await db
      .select({ id: invitations.id })
      .from(invitations)
      .where(
        and(
          eq(invitations.networkId, networkId),
          eq(invitations.email, person.email.toLowerCase()),
          eq(
            invitations.tokenHash,
            createHash('sha256').update(token).digest('hex'),
          ),
          isNull(invitations.usedAt),
          isNull(invitations.revokedAt),
          gt(invitations.expiresAt, new Date()),
        ),
      );
    return !!invite;
  }
  return betterAuth({
    verification: {
      storeIdentifier: {
        default: 'plain',
        overrides: {
          'reset-password:': {
            hash: async (identifier) => resetKey(identifier),
          },
        },
      },
    },

    appName,
    secret: config.secret,
    advanced: {
      cookiePrefix: config.cookiePrefix || 'md-business',
      useSecureCookies: !!config.production,
      // The HTTP boundary overwrites this header with the socket/platform
      // address before Better Auth can read it.
      ipAddress: { ipAddressHeaders: [CLIENT_IP_HEADER] },
    },
    baseURL: config.baseURL,
    basePath: config.basePath,
    trustedOrigins: webOrigins(config),
    plugins: config.oauth ? oauthPlugins(config.oauth) : [],
    database: drizzleAdapter(db, {
      provider: 'pg',
      schema: {
        ...oauthSchema,
        user,
        session,
        account,
        verification,
        rateLimit,
      },
    }),
    hooks: {
      before: createAuthMiddleware(async (ctx) => {
        if (config.oauth) await checkOAuthRequest(ctx, config.oauth);
        if (
          networkId &&
          !config.emailFrom &&
          (config.production || config.resendKey) &&
          ['/request-password-reset', '/send-verification-email'].includes(
            ctx.path,
          )
        )
          throw new APIError('SERVICE_UNAVAILABLE', {
            message:
              'Account email is temporarily unavailable. Please contact support.',
          });
        if (ctx.path !== '/reset-password') return;
        const token = ctx.body?.token || ctx.query?.token;
        if (typeof token !== 'string') return;
        const reset = await ctx.context.internalAdapter.findVerificationValue(
          `reset-password:${token}`,
        );
        // The adapter also reads legacy plaintext keys. Never accept an unscoped reset.
        if (!reset || reset.identifier !== resetKey(`reset-password:${token}`))
          throw new APIError('BAD_REQUEST', {
            message: 'Invalid or expired reset link.',
          });
        return { context: { context: { passwordResetUserId: reset.value } } };
      }),
      after: createAuthMiddleware(async (ctx) => {
        if (ctx.path === '/sign-up/email') {
          const result = ctx.context.returned as {
            token?: string | null;
            user?: { id: string; emailVerified: boolean };
          } | null;
          if (result?.token || !result?.user?.emailVerified) return;
          const person = await ctx.context.internalAdapter.findUserById(
            result.user.id,
          );
          if (!person?.emailVerified) return;
          const freshSession = await ctx.context.internalAdapter.createSession(
            person.id,
          );
          if (!freshSession)
            throw new APIError('INTERNAL_SERVER_ERROR', {
              message: 'Unable to sign in after accepting invitation.',
            });
          await setSessionCookie(ctx, { session: freshSession, user: person });
          return ctx.json({ ...result, token: freshSession.token });
        }
        if (ctx.path !== '/reset-password') return;
        const result = ctx.context.returned;
        if (
          !result ||
          typeof result !== 'object' ||
          !('status' in result) ||
          result.status !== true
        )
          return;
        const userId = (
          ctx.context as typeof ctx.context & {
            passwordResetUserId?: string;
          }
        ).passwordResetUserId;
        if (!userId) return;
        const person = await ctx.context.internalAdapter.findUserById(userId);
        if (!person || (config.production && !person.emailVerified)) return;
        const freshSession =
          await ctx.context.internalAdapter.createSession(userId);
        if (!freshSession)
          throw new APIError('INTERNAL_SERVER_ERROR', {
            message: 'Unable to sign in after password reset.',
          });
        await setSessionCookie(ctx, { session: freshSession, user: person });
      }),
    },
    databaseHooks: {
      session: {
        create: {
          before: async (session) => {
            if (config.oauth?.networkId) {
              const access = await permissions(
                db,
                session.userId,
                config.oauth.networkId,
              );
              if (!access.globalAdmin && !access.networkAdmin)
                throw new APIError('FORBIDDEN', {
                  message: 'Network administrator access required.',
                });
            }
            if (
              config.surface === 'admin' &&
              !(await permissions(db, session.userId)).globalAdmin
            )
              throw new APIError('FORBIDDEN', {
                message: 'Global administrator access required.',
              });
            return { data: session };
          },
        },
      },
      user: {
        create: {
          before: async (person, context) => {
            const token = context?.headers?.get('x-invite-token') ?? '';
            const network = await resolveNetwork(
              db,
              context?.headers?.get('x-network-id') || undefined,
            );
            const [invite] = await db
              .select()
              .from(invitations)
              .where(
                and(
                  eq(
                    invitations.tokenHash,
                    createHash('sha256').update(token).digest('hex'),
                  ),
                  eq(invitations.networkId, network.id),
                  eq(invitations.email, person.email.toLowerCase()),
                  isNull(invitations.usedAt),
                  isNull(invitations.revokedAt),
                  gt(invitations.expiresAt, new Date()),
                ),
              );
            if (!invite)
              throw new APIError('FORBIDDEN', {
                message: 'A valid invitation matching your email is required.',
              });
            // A valid invitation is bound to this email and proves access to its link.
            return { data: { ...person, emailVerified: true } };
          },
          after: async (person, context) => {
            const token = context?.headers?.get('x-invite-token') ?? '';
            const network = await resolveNetwork(
              db,
              context?.headers?.get('x-network-id') || undefined,
            );
            await db.transaction(async (tx) => {
              const [invite] = await tx
                .update(invitations)
                .set({ usedAt: new Date(), usedBy: person.id })
                .where(
                  and(
                    eq(
                      invitations.tokenHash,
                      createHash('sha256').update(token).digest('hex'),
                    ),
                    eq(invitations.networkId, network.id),
                    eq(invitations.email, person.email.toLowerCase()),
                    isNull(invitations.usedAt),
                    isNull(invitations.revokedAt),
                    gt(invitations.expiresAt, new Date()),
                  ),
                )
                .returning();
              if (!invite)
                throw new APIError('FORBIDDEN', {
                  message: 'Invitation is no longer available.',
                });
              await tx.insert(networkMemberships).values({
                networkId: invite.networkId,
                userId: person.id,
                role:
                  invite.role === 'network_admin' ? 'network_admin' : 'member',
              });
              await tx
                .insert(customerProfiles)
                .values({ networkId: invite.networkId, userId: person.id });
              if (invite.role === 'driver')
                await tx.insert(driverProfiles).values({
                  networkId: invite.networkId,
                  userId: person.id,
                  phone: '',
                  vehicle: '',
                  status: 'approved',
                });
            });
          },
        },
      },
    },
    emailAndPassword: {
      enabled: true,
      disableSignUp: config.surface === 'admin' || config.surface === 'oauth',
      minPasswordLength: 12,
      maxPasswordLength: 128,
      requireEmailVerification: !!config.production,
      revokeSessionsOnPasswordReset: true,
      sendResetPassword: async ({ user, url, token }, request) => {
        if (await eligible(user, request))
          await sendEmail(user.email, `Reset your ${appName} password`, url);
        else
          await db
            .delete(verification)
            .where(
              eq(verification.identifier, resetKey(`reset-password:${token}`)),
            );
      },
    },
    emailVerification: {
      sendOnSignUp: false,
      sendOnSignIn: !!config.production,
      autoSignInAfterVerification: true,
      sendVerificationEmail: async ({ user, url }, request) => {
        if (await eligible(user, request))
          await sendEmail(user.email, `Verify your ${appName} email`, url);
      },
    },
    session: { expiresIn: 60 * 60 * 24 * 7, updateAge: 60 * 60 * 24 },
    rateLimit: {
      enabled: process.env.NODE_ENV !== 'test',
      storage: 'database',
      window: 60,
      max: 100,
      customRules: {
        '/sign-in/email': { window: 60, max: 10 },
        '/sign-up/email': { window: 60, max: 10 },
        '/request-password-reset': { window: 60, max: 5 },
        '/send-verification-email': { window: 60, max: 5 },
      },
    },
  });
}
export type Auth = ReturnType<typeof createAuth>;
