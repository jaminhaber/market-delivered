import type { FastifyInstance, FastifyRequest } from 'fastify';
import cors from '@fastify/cors';
import { fastifyTRPCPlugin } from '@trpc/server/adapters/fastify';
import { TRPCError } from '@trpc/server';
import { fromNodeHeaders } from 'better-auth/node';
import { isNull } from 'drizzle-orm';
import { networks, type Database } from '@market/db';
import { appRouter } from './router.js';
import type { ImagesConfig } from './assets.js';
import { createAuth } from './auth.js';
import {
  permissions,
  resolveNetwork,
  networkEmailConfig,
  networkMailIdentity,
} from './networks.js';
import { registerJobs } from './jobs.js';
import { webOrigins } from './origins.js';
import { createStorefrontCredentials } from './storefront-credentials.js';
import { createHttpServer, forwardAuth, RPC_BATCH_LIMIT } from './http.js';
import { cachedRead } from './read-cache.js';
import { registerAdminRoutes } from './admin-routes.js';
import { registerPublicInventory } from './public-inventory.js';
import {
  createOAuth,
  registerOAuthRoutes,
  networkOAuth,
  type OAuthSource,
} from './oauth-routes.js';

export type ServerConfig = {
  secret: string;
  adminSecret: string;
  storefrontEncryptionSecret: string;
  adminOrigin: string;
  production?: boolean;
  resendKey?: string;
  emailFrom?: string;
  cronSecret?: string;
  googleMapsKey?: string;
  images?: ImagesConfig;
};
export type AssistantRouteRegistrar = (
  app: FastifyInstance,
  db: Database,
  config: ServerConfig,
  oauth: OAuthSource,
  path?: string,
) => void | Promise<void>;

export async function createServer(
  db: Database,
  config: ServerConfig,
  registerAssistantRoutes: AssistantRouteRegistrar,
  prepareDatabase?: () => Promise<void>,
) {
  const credentials = createStorefrontCredentials(
    db,
    config.storefrontEncryptionSecret,
  );
  const server = createHttpServer(db, credentials.resolve, prepareDatabase);
  // Cron authenticates independently and must bypass DB-backed CORS lookups.
  registerJobs(server, db, config.cronSecret, prepareDatabase);
  const frontendOrigins = cachedRead(
    async () =>
      db
        .select({ origin: networks.frontendOrigin })
        .from(networks)
        .where(isNull(networks.deletedAt)),
    30_000,
  );
  // Public catalog reads bypass session resolution and the DB-backed CORS hook.
  registerPublicInventory(server, db, config.images);
  // OAuth initialization reads the resource table. Do it on first use so
  // cached cron checks never open a connection, even on a cold start.
  const oauth = cachedRead(async () => createOAuth(db, config), Infinity);
  await server.register(async (server) => {
    await server.register(cors, () => async (request: FastifyRequest) => {
      const identityRoute =
        request.url.split('?')[0] === '/mcp' ||
        request.url.startsWith('/oauth/auth/') ||
        /^\/networks\/[^/]+\/(?:mcp(?:\?|$)|oauth\/auth\/|\.well-known\/)/.test(
          request.url,
        ) ||
        request.url.startsWith('/.well-known/oauth-');
      if (identityRoute)
        return {
          origin: true,
          credentials: false,
          exposedHeaders: ['WWW-Authenticate'],
        };
      const origin = request.headers.origin;
      const rows = origin ? await frontendOrigins() : [];
      return {
        credentials: true,
        exposedHeaders: ['WWW-Authenticate'],
        origin:
          origin &&
          rows.some(
            (row) =>
              row.origin &&
              webOrigins({
                webOrigin: row.origin,
                production: config.production,
              }).includes(origin),
          )
            ? origin
            : false,
      };
    });
    await registerOAuthRoutes(server, db, oauth);
    await registerAssistantRoutes(server, db, config, oauth);
    const scopedOAuth: OAuthSource = (request) =>
      networkOAuth(db, config, request);
    await registerOAuthRoutes(server, db, scopedOAuth, {
      auth: '/networks/:networkId/oauth/auth',
      resource:
        '/networks/:networkId/.well-known/oauth-protected-resource/api/mcp',
      discovery:
        '/.well-known/oauth-authorization-server/networks/:networkId/oauth/auth',
    });
    await registerAssistantRoutes(
      server,
      db,
      config,
      scopedOAuth,
      '/networks/:networkId/mcp',
    );
    async function requestAuth(headers: {
      [key: string]: string | string[] | undefined;
    }) {
      const selector = headers['x-network-id'];
      if (typeof selector !== 'string' || !selector)
        throw new TRPCError({
          code: 'BAD_REQUEST',
          message: 'X-Network-Id is required',
        });
      const network = await resolveNetwork(db, selector);
      if (
        !network.frontendOrigin ||
        (config.production &&
          new URL(network.frontendOrigin).protocol !== 'https:')
      )
        throw new TRPCError({
          code: 'PRECONDITION_FAILED',
          message: 'This network has no configured frontend origin',
        });
      const origin = headers.origin;
      const origins = webOrigins({
        webOrigin: network.frontendOrigin,
        production: config.production,
      });
      if (origin && (typeof origin !== 'string' || !origins.includes(origin)))
        throw new TRPCError({
          code: 'FORBIDDEN',
          message: 'Origin not allowed',
        });
      const auth = createAuth(db, {
        ...config,
        ...networkMailIdentity(network),
        networkId: network.id,
        baseURL: network.frontendOrigin,
        webOrigin: network.frontendOrigin,
        surface: 'business',
        cookiePrefix: `md-business-${network.id}`,
      });
      return { network, auth };
    }
    server.route({
      method: ['GET', 'POST'],
      url: '/api/auth/*',
      async handler(request, reply) {
        const { network, auth } = await requestAuth(request.headers);
        return forwardAuth(auth, network.frontendOrigin!, request, reply);
      },
    });
    await server.register(fastifyTRPCPlugin, {
      prefix: '/trpc',
      trpcOptions: {
        router: appRouter,
        maxBatchSize: RPC_BATCH_LIMIT,
        createContext: async ({ req }: { req: FastifyRequest }) => {
          const { network, auth } = await requestAuth(req.headers);
          const current = await auth.api.getSession({
            headers: fromNodeHeaders(req.headers),
          });
          const access = current
            ? await permissions(db, current.user.id, network.id)
            : null;
          return {
            db,
            network,
            googleMapsKey: config.googleMapsKey,
            images: config.images,
            invitationEmail: () => networkEmailConfig(db, network.id, config),
            actor:
              current && access
                ? {
                    id: current.user.id,
                    name: current.user.name,
                    email: current.user.email,
                    ...access,
                    admin: access.globalAdmin || access.networkAdmin,
                  }
                : null,
          };
        },
      },
    });
  });
  await server.register(
    async (admin) => {
      await registerAdminRoutes(admin, db, {
        secret: config.adminSecret,
        networkSecret: config.secret,
        storefrontEncryptionSecret: config.storefrontEncryptionSecret,
        credentials,
        baseURL: config.adminOrigin,
        webOrigin: config.adminOrigin,
        production: config.production,
        resendKey: config.resendKey,
        emailFrom: config.emailFrom,
      });
    },
    { prefix: '/admin' },
  );
  return server;
}
