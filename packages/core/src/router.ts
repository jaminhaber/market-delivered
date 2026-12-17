import type { resolveNetwork } from './networks.js';
import { initTRPC, TRPCError, type inferRouterOutputs } from '@trpc/server';
import { and, asc, eq, sql } from 'drizzle-orm';
import * as s from '@market/db';
import { z } from 'zod';
import { createHash } from 'node:crypto';
import {
  ensure,
  claimBatchInput,
  combinedPurchaseInput,
  customerProfileInput,
  driverProfileInput,
  userContactInput,
  driverSetup,
  operations,
  marketInput,
  runInput,
  inventoryInput,
  produceInput,
  farmInput,
  scheduleInput,
  scheduleInventoryInput,
  type Actor,
} from './operations.js';
import {
  addressInput,
  geocodeAddress,
  suggestAddresses,
  resolveAddress,
} from './addresses.js';
import {
  driverOrderDetail,
  driverOrderGroups,
  driverShoppingList,
  driverWorkspace,
  driverOrders,
  myOrders,
  customerOrder,
  customerOrders,
  listOrders,
  recentJobRuns,
  runDetail,
} from './queries.js';
import {
  userListInput,
  invitationListInput,
  listUsers,
  listInvitations,
} from './user-directory.js';
import { checkRateLimit } from './rate-limit.js';
import { farmListInput, listFarms } from './farm-directory.js';
import {
  marketVersion,
  scheduleVersion,
  stockVersion,
} from './admin-records.js';
import { generateMarketRuns } from './jobs.js';
import {
  availableMarketRuns,
  marketInventory,
  produceFilters,
  listProduce,
  adminProduceFilters,
  listAdminProduce,
} from './catalog.js';
import type { EmailConfig } from './email.js';
import {
  invitationEmailInput,
  sendInvitationEmail,
} from './invitation-email.js';
import {
  assetOperations,
  registerAssetInput,
  listAssetsInput,
  updateAssetInput,
  type ImagesConfig,
} from './assets.js';
export type Context = {
  db: s.Database;
  actor: Actor | null;
  googleMapsKey?: string;
  images?: ImagesConfig;
  invitationEmail?: () => Promise<EmailConfig>;
  network: Awaited<ReturnType<typeof resolveNetwork>>;
};
const t = initTRPC.context<Context>().create({
  errorFormatter({ shape, error }) {
    return {
      ...shape,
      message:
        error.code === 'INTERNAL_SERVER_ERROR'
          ? 'Unable to complete the request.'
          : shape.message,
      data: { ...shape.data, stack: undefined },
    };
  },
});
const publicProcedure = t.procedure.use(({ ctx, next }) => {
  ensure(ctx.network, 'Network not found', 'NOT_FOUND');
  return next({
    ctx: {
      ...ctx,
      network: ctx.network,
      db: s.networkDatabase(ctx.db, ctx.network.id, ctx.actor?.id || ''),
    },
  });
});
const authenticated = publicProcedure.use(({ ctx, next }) => {
  if (!ctx.actor)
    throw new TRPCError({ code: 'UNAUTHORIZED', message: 'Please sign in' });
  ensure(
    ctx.actor.globalAdmin || ctx.actor.member,
    'You are not a member of this network',
    'FORBIDDEN',
  );
  return next({
    ctx: { ...ctx, actor: ctx.actor, ops: operations(ctx.db, ctx.actor) },
  });
});
const admin = authenticated.use(({ ctx, next }) => {
  ensure(ctx.actor.admin, 'Administrator access required', 'FORBIDDEN');
  return next();
});
const addressProcedure = authenticated.use(async ({ ctx, next, path }) => {
  await checkRateLimit(
    ctx.db,
    `address:${ctx.network.id}:${path}:${ctx.actor.id}`,
    path === 'addresses.suggest' ? 60 : 10,
    60_000,
  );
  return next();
});
const id = z.object({ id: z.uuid() });
const expectedVersion = z.string().length(64);
const orderListInput = z.object({
  runId: z.uuid().optional(),
  statuses: z.array(z.enum(s.orderStatus.enumValues)).max(9).optional(),
  limit: z.number().int().min(1).max(100).default(50),
  offset: z.number().int().min(0).max(1000000).default(0),
});
export const appRouter = t.router({
  assistantConnection: t.procedure.query(({ ctx }) => ({
    url: new URL('/api/mcp', ctx.network.frontendOrigin!).href,
    connectUrl: new URL(
      `/oauth/networks/${ctx.network.id}/connect`,
      ctx.network.frontendOrigin!,
    ).href,
  })),
  me: t.procedure.query(async ({ ctx }) => {
    if (!ctx.actor) return null;
    const db = s.networkDatabase(ctx.db, ctx.network.id, ctx.actor.id);
    const [customer] = await db
      .select()
      .from(s.customerProfiles)
      .where(
        s.networkWhere(
          db,
          s.customerProfiles,
          eq(s.customerProfiles.userId, ctx.actor.id),
        ),
      );
    const [driver] = await db
      .select()
      .from(s.driverProfiles)
      .where(
        s.networkWhere(
          db,
          s.driverProfiles,
          eq(s.driverProfiles.userId, ctx.actor.id),
        ),
      );
    return {
      id: ctx.actor.id,
      name: ctx.actor.name,
      email: ctx.actor.email,
      admin: ctx.actor.admin,
      customer: customer ?? null,
      driver: driver ? { ...driver, ...driverSetup(driver) } : null,
    };
  }),
  invitation: publicProcedure
    .input(z.object({ token: z.string().min(32).max(256) }))
    .query(async ({ ctx, input }) => {
      const [invite] = await ctx.db
        .select({ email: s.invitations.email, role: s.invitations.role })
        .from(s.invitations)
        .where(
          s.networkWhere(
            ctx.db,
            s.invitations,
            and(
              eq(
                s.invitations.tokenHash,
                createHash('sha256').update(input.token).digest('hex'),
              ),
              sql`${s.invitations.expiresAt} > now()`,
              sql`${s.invitations.usedAt} IS NULL`,
              sql`${s.invitations.revokedAt} IS NULL`,
            ),
          ),
        );
      ensure(invite, 'This invitation is invalid or expired.', 'NOT_FOUND');
      return invite;
    }),
  acceptInvitation: publicProcedure
    .input(z.object({ token: z.string().min(32).max(256) }))
    .mutation(async ({ ctx, input }) => {
      ensure(ctx.actor, 'Please sign in', 'FORBIDDEN');
      return ctx.db.transaction(async (tx) => {
        const [invite] = await tx
          .update(s.invitations)
          .set({ usedAt: new Date(), usedBy: ctx.actor!.id })
          .where(
            s.networkWhere(
              tx,
              s.invitations,
              and(
                eq(s.invitations.networkId, ctx.network.id),
                eq(s.invitations.email, ctx.actor!.email.toLowerCase()),
                eq(
                  s.invitations.tokenHash,
                  createHash('sha256').update(input.token).digest('hex'),
                ),
                sql`${s.invitations.expiresAt} > now() AND ${s.invitations.usedAt} IS NULL AND ${s.invitations.revokedAt} IS NULL`,
              ),
            ),
          )
          .returning();
        ensure(invite, 'This invitation is invalid or expired.', 'NOT_FOUND');
        await tx
          .insert(s.networkMemberships)
          .values(
            s.networkValues(tx, {
              networkId: invite.networkId,
              userId: ctx.actor!.id,
              role:
                invite.role === 'network_admin' ? 'network_admin' : 'member',
            }),
          )
          .onConflictDoUpdate({
            setWhere: s.networkWhere(tx, s.networkMemberships),
            target: [
              s.networkMemberships.networkId,
              s.networkMemberships.userId,
            ],
            set:
              invite.role === 'network_admin'
                ? { role: 'network_admin' }
                : { userId: ctx.actor!.id },
          });
        await tx
          .insert(s.customerProfiles)
          .values(
            s.networkValues(tx, {
              networkId: invite.networkId,
              userId: ctx.actor!.id,
            }),
          )
          .onConflictDoNothing();
        if (invite.role === 'driver') {
          await tx
            .insert(s.driverProfiles)
            .values(
              s.networkValues(tx, {
                networkId: invite.networkId,
                userId: ctx.actor!.id,
                phone: '',
                vehicle: '',
                status: 'approved',
              }),
            )
            .onConflictDoNothing();
          const [driver] = await tx
            .select()
            .from(s.driverProfiles)
            .where(
              s.networkWhere(
                tx,
                s.driverProfiles,
                eq(s.driverProfiles.userId, ctx.actor!.id),
              ),
            )
            .for('share');
          ensure(
            driver?.status === 'approved',
            'Your driver access needs administrator review. Contact the business before accepting this invitation.',
            'CONFLICT',
          );
          return { success: true, setupRequired: !driverSetup(driver).ready };
        }
        return { success: true, setupRequired: false };
      });
    }),
  addresses: t.router({
    suggest: addressProcedure
      .input(
        z.object({
          input: z.string().trim().min(3).max(200),
          sessionToken: z.uuid(),
        }),
      )
      .mutation(({ ctx, input }) =>
        suggestAddresses(
          input.input,
          input.sessionToken,
          ctx.googleMapsKey,
          undefined,
          ctx.network.location,
        ),
      ),
    resolve: addressProcedure
      .input(
        z.object({
          placeId: z
            .string()
            .min(1)
            .max(300)
            .regex(/^[A-Za-z0-9_-]+$/),
          sessionToken: z.uuid(),
        }),
      )
      .mutation(({ ctx, input }) =>
        resolveAddress(input.placeId, input.sessionToken, ctx.googleMapsKey),
      ),
  }),
  profile: t.router({
    save: authenticated
      .input(customerProfileInput)
      .mutation(({ ctx, input }) => ctx.ops.saveCustomerProfile(input)),
    locateAddress: addressProcedure.mutation(async ({ ctx }) => {
      const [profile] = await ctx.db
        .select()
        .from(s.customerProfiles)
        .where(
          s.networkWhere(
            ctx.db,
            s.customerProfiles,
            eq(s.customerProfiles.userId, ctx.actor.id),
          ),
        );
      ensure(profile, 'Save your delivery address first');
      const address = addressInput.parse(profile);
      const match = await geocodeAddress(address, ctx.googleMapsKey);
      if (match.needsReview) return { success: false, ...match };
      await ctx.ops.saveAddressLocation(address, match.googlePlaceId);
      return { success: true, ...match };
    }),
    saveDriver: authenticated
      .input(driverProfileInput)
      .mutation(({ ctx, input }) => ctx.ops.saveDriverProfile(input)),
  }),
  produce: t.router({
    categories: authenticated.query(() => s.produceCategory.enumValues),
    list: authenticated
      .input(produceFilters.prefault({}))
      .query(({ ctx, input }) => listProduce(ctx.db, input, ctx.images)),
  }),
  markets: t.router({
    list: authenticated.query(({ ctx }) =>
      ctx.db
        .select()
        .from(s.markets)
        .where(s.networkWhere(ctx.db, s.markets))
        .orderBy(asc(s.markets.name)),
    ),
    runs: authenticated.query(({ ctx }) => availableMarketRuns(ctx.db)),
    inventory: authenticated
      .input(id)
      .query(({ ctx, input }) =>
        marketInventory(ctx.db, [input.id], ctx.images),
      ),
  }),
  orders: t.router({
    list: authenticated
      .input(
        orderListInput
          .extend({ scope: z.enum(['mine', 'network']).default('mine') })
          .prefault({}),
      )
      .query(async ({ ctx, input }) => {
        if (input.scope === 'network') {
          ensure(ctx.actor.admin, 'Administrator access required', 'FORBIDDEN');
          return listOrders(ctx.db, input);
        }
        return customerOrders(ctx.db, ctx.actor.id, input);
      }),
    recordCash: authenticated
      .input(
        z.object({
          orderId: z.uuid(),
          expectedCashRecordedAt: z.iso.datetime().nullable().optional(),
          amountCents: z.number().int().min(0).max(100_000_000),
          note: z.string().trim().max(500).default(''),
        }),
      )
      .mutation(({ ctx, input }) => ctx.ops.recordCash(input)),
    mine: authenticated
      .input(
        z
          .object({
            statuses: z
              .array(z.enum(s.orderStatus.enumValues))
              .max(9)
              .optional(),
          })
          .optional(),
      )
      .query(({ ctx, input }) =>
        myOrders(ctx.db, ctx.actor.id, input?.statuses),
      ),
    place: authenticated
      .input(
        z.object({
          runId: z.uuid(),
          requestId: z.uuid(),
          review: z
            .string()
            .regex(/^[a-f0-9]{64}$/, 'Review your order before confirming.'),
          items: z
            .array(
              z.object({
                inventoryId: z.uuid(),
                quantity: z.number().int().min(1).max(1000),
              }),
            )
            .min(1)
            .max(100),
        }),
      )
      .mutation(async ({ ctx, input }) =>
        customerOrder(await ctx.ops.placeOrder(input)),
      ),
    cancel: authenticated
      .input(id)
      .mutation(async ({ ctx, input }) =>
        customerOrder(await ctx.ops.cancelOrder(input.id)),
      ),
  }),
  driver: t.router({
    workspace: authenticated
      .input(z.object({ runId: z.uuid().optional() }).default({}))
      .query(({ ctx, input }) =>
        driverWorkspace(ctx.db, ctx.actor, input.runId),
      ),
    packOrder: authenticated
      .input(z.object({ orderId: z.uuid() }))
      .mutation(({ ctx, input }) => ctx.ops.packOrder(input.orderId)),
    handoff: admin
      .input(z.object({ orderId: z.uuid(), driverId: z.string().min(1) }))
      .mutation(async ({ ctx, input }) => {
        await ctx.ops.assignDriver({ ...input, handoff: true });
        return { success: true };
      }),
    completeDelivery: authenticated
      .input(
        z.object({
          orderId: z.uuid(),
          expectedTotalCents: z.number().int().min(0).max(100_000_000),
          expectedCashRecordedAt: z.iso.datetime().nullable().optional(),
          amountCents: z.number().int().min(0).max(100_000_000),
          note: z.string().trim().max(500).default(''),
        }),
      )
      .mutation(({ ctx, input }) => ctx.ops.completeDelivery(input)),
    reportDeliveryIssue: authenticated
      .input(
        z.object({
          orderId: z.uuid(),
          note: z.string().trim().min(1).max(500),
        }),
      )
      .mutation(({ ctx, input }) => ctx.ops.reportDeliveryIssue(input)),
    shoppingList: authenticated
      .input(z.object({ runId: z.uuid() }))
      .query(({ ctx, input }) =>
        driverShoppingList(ctx.db, ctx.actor, input.runId),
      ),
    startShoppingBatch: authenticated
      .input(z.object({ runId: z.uuid() }))
      .mutation(({ ctx, input }) => ctx.ops.startShoppingBatch(input.runId)),
    combinedPurchase: authenticated
      .input(combinedPurchaseInput)
      .mutation(({ ctx, input }) => ctx.ops.recordCombinedPurchase(input)),
    finishShoppingBatch: authenticated
      .input(z.object({ runId: z.uuid() }))
      .mutation(({ ctx, input }) => ctx.ops.finishShoppingBatch(input.runId)),
    setPacked: authenticated
      .input(
        z.object({
          orderId: z.uuid(),
          orderItemId: z.uuid(),
          packed: z.boolean(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.ops.setPacked(input)),
    orderGroups: authenticated
      .input(
        z
          .object({
            view: z.enum(['available', 'mine']).default('available'),
            marketId: z.uuid().optional(),
            limit: z.number().int().min(1).max(20).default(5),
            offset: z.number().int().min(0).max(1000000).default(0),
            orderLimit: z.number().int().min(1).max(100).default(25),
          })
          .default({ view: 'available', limit: 5, offset: 0, orderLimit: 25 }),
      )
      .query(({ ctx, input }) => driverOrderGroups(ctx.db, ctx.actor, input)),
    orders: authenticated
      .input(
        z.object({
          runId: z.uuid(),
          view: z.enum(['available', 'mine']).default('available'),
          limit: z.number().int().min(1).max(100).default(25),
          offset: z.number().int().min(0).max(1000000).default(0),
        }),
      )
      .query(({ ctx, input }) => driverOrders(ctx.db, ctx.actor, input)),
    claimBatch: authenticated
      .input(claimBatchInput)
      .mutation(({ ctx, input }) => ctx.ops.claimBatch(input)),
    detail: authenticated
      .input(id)
      .query(({ ctx, input }) =>
        driverOrderDetail(ctx.db, input.id, ctx.actor),
      ),
    claim: authenticated
      .input(id)
      .mutation(({ ctx, input }) => ctx.ops.claimOrder(input.id)),
    release: authenticated
      .input(id)
      .mutation(({ ctx, input }) => ctx.ops.releaseOrder(input.id)),
    start: authenticated
      .input(id)
      .mutation(({ ctx, input }) => ctx.ops.startShopping(input.id)),
    purchase: authenticated
      .input(
        z.object({
          orderId: z.uuid(),
          orderItemId: z.uuid(),
          quantity: z.number().int().min(0).max(100000),
          totalCostCents: z.number().int().min(0).max(100000000),
        }),
      )
      .mutation(({ ctx, input }) => ctx.ops.recordPurchase(input)),
    finish: authenticated
      .input(id)
      .mutation(({ ctx, input }) => ctx.ops.finishShopping(input.id)),
    deliver: authenticated
      .input(
        z.object({
          orderId: z.uuid(),
          status: z.enum(['out_for_delivery', 'delivered', 'delivery_failed']),
          note: z.string().trim().max(500).default(''),
        }),
      )
      .mutation(({ ctx, input }) => ctx.ops.deliver(input)),
  }),
  assets: t.router({
    createUpload: admin.mutation(({ ctx }) =>
      assetOperations(ctx.db, ctx.actor, ctx.images).createUpload(),
    ),
    register: admin
      .input(registerAssetInput)
      .mutation(({ ctx, input }) =>
        assetOperations(ctx.db, ctx.actor, ctx.images).register(input),
      ),
    list: admin
      .input(listAssetsInput.prefault({}))
      .query(({ ctx, input }) =>
        assetOperations(ctx.db, ctx.actor, ctx.images).list(input),
      ),
    update: admin
      .input(updateAssetInput)
      .mutation(({ ctx, input }) =>
        assetOperations(ctx.db, ctx.actor, ctx.images).update(input),
      ),
    delete: admin
      .input(id)
      .mutation(({ ctx, input }) =>
        assetOperations(ctx.db, ctx.actor, ctx.images).delete(input.id),
      ),
  }),
  farms: t.router({
    list: admin.query(({ ctx }) =>
      ctx.db
        .select()
        .from(s.farms)
        .where(s.networkWhere(ctx.db, s.farms))
        .orderBy(asc(s.farms.name), asc(s.farms.id)),
    ),
  }),
  admin: t.router({
    users: admin
      .input(userListInput.prefault({}))
      .query(({ ctx, input }) => listUsers(ctx.db, ctx.actor.id, input)),
    updateUserContact: admin
      .input(userContactInput)
      .mutation(({ ctx, input }) => ctx.ops.updateUserContact(input)),
    setAdminAccess: admin
      .input(z.object({ userId: z.string().min(1), enabled: z.boolean() }))
      .mutation(({ ctx, input }) =>
        ctx.ops.setAdminAccess(input.userId, input.enabled),
      ),
    addDriver: admin
      .input(z.object({ userId: z.string().min(1) }))
      .mutation(({ ctx, input }) => ctx.ops.addDriver(input.userId)),
    farms: admin
      .input(farmListInput.prefault({}))
      .query(({ ctx, input }) => listFarms(ctx.db, input)),
    createFarm: admin
      .input(farmInput)
      .mutation(({ ctx, input }) => ctx.ops.createFarm(input)),
    updateFarm: admin
      .input(
        farmInput.extend({
          id: z.uuid(),
          expectedVersion: z.string().length(64).optional(),
        }),
      )
      .mutation(({ ctx, input: { id, expectedVersion, ...input } }) =>
        ctx.ops.updateFarm(id, input, expectedVersion),
      ),
    produce: admin
      .input(adminProduceFilters.prefault({}))
      .query(({ ctx, input }) => listAdminProduce(ctx.db, input, ctx.images)),
    updateProduce: admin
      .input(
        produceInput.extend({
          id: z.uuid(),
          expectedUpdatedAt: z.iso.datetime({ offset: true }).optional(),
        }),
      )
      .mutation(({ ctx, input: { id, expectedUpdatedAt, ...input } }) =>
        ctx.ops.updateProduce(id, input, expectedUpdatedAt),
      ),
    orders: admin
      .input(
        orderListInput
          .extend({ search: z.string().trim().max(150).optional() })
          .prefault({}),
      )
      .query(({ ctx, input }) => listOrders(ctx.db, input)),
    // Compact options for date and produce pickers, independent of catalog pagination.
    marketDates: admin.query(({ ctx }) =>
      ctx.db
        .select({
          id: s.marketRuns.id,
          marketId: s.markets.id,
          name: s.markets.name,
          timezone: s.markets.timezone,
          status: s.marketRuns.status,
          startsAt: s.marketRuns.startsAt,
          cutoffAt: s.marketRuns.cutoffAt,
          scheduleId: s.marketRuns.scheduleId,
        })
        .from(s.marketRuns)
        .innerJoin(
          s.markets,
          s.networkWhere(
            ctx.db,
            s.markets,
            eq(s.marketRuns.marketId, s.markets.id),
          ),
        )
        .where(s.networkWhere(ctx.db, s.marketRuns))
        .orderBy(
          asc(s.marketRuns.startsAt),
          asc(s.markets.name),
          asc(s.marketRuns.id),
        ),
    ),
    inventoryCatalog: admin.query(({ ctx }) =>
      ctx.db
        .select({
          id: s.produce.id,
          name: s.produce.name,
          unit: s.produce.unit,
          farm: s.farms.name,
          farmId: s.farms.id,
          farmActive: s.farms.active,
        })
        .from(s.produce)
        .innerJoin(
          s.farms,
          s.networkWhere(ctx.db, s.farms, eq(s.farms.id, s.produce.farmId)),
        )
        .where(s.networkWhere(ctx.db, s.produce))
        .orderBy(asc(s.produce.name), asc(s.farms.name), asc(s.produce.id)),
    ),
    inventory: admin.input(id).query(async ({ ctx, input }) => {
      const rows = await ctx.db
        .select({
          id: s.inventory.id,
          produceId: s.inventory.produceId,
          name: s.produce.name,
          unit: s.produce.unit,
          quantity: s.inventory.quantity,
          reservedQuantity: s.inventory.reservedQuantity,
          priceCents: s.inventory.priceCents,
          active: s.inventory.active,
          availableQuantity: sql<number>`${s.inventory.quantity} - ${s.inventory.reservedQuantity}`,
        })
        .from(s.inventory)
        .innerJoin(
          s.produce,
          s.networkWhere(
            ctx.db,
            s.produce,
            eq(s.produce.id, s.inventory.produceId),
          ),
        )
        .where(
          s.networkWhere(ctx.db, s.inventory, eq(s.inventory.runId, input.id)),
        )
        .orderBy(asc(s.produce.name), asc(s.inventory.id));
      return rows.map((row) => ({ ...row, version: stockVersion(row) }));
    }),
    jobs: admin
      .input(
        z
          .object({
            includeEmpty: z.boolean().default(false),
            name: z.enum([s.MARKET_RUNS_JOB, s.CLOSE_MARKETS_JOB]).optional(),
            failed: z.boolean().optional(),
            offset: z.number().int().min(0).max(1000000).optional(),
          })
          .optional(),
      )
      .query(({ ctx, input }) =>
        recentJobRuns(ctx.db, input?.includeEmpty, input),
      ),
    runSchedulingJob: admin.mutation(({ ctx }) =>
      generateMarketRuns(ctx.db, 'admin'),
    ),
    schedules: admin.query(async ({ ctx }) => {
      const schedules = await ctx.db
        .select({ schedule: s.marketSchedules, market: s.markets })
        .from(s.marketSchedules)
        .where(s.networkWhere(ctx.db, s.marketSchedules))
        .innerJoin(
          s.markets,
          s.networkWhere(
            ctx.db,
            s.markets,
            eq(s.marketSchedules.marketId, s.markets.id),
          ),
        )
        .orderBy(asc(s.markets.name), asc(s.marketSchedules.weekday));
      // A preview only. Recheck under the run lock when saving.
      const dates = await ctx.db
        .select({
          id: s.marketRuns.id,
          scheduleId: s.marketRuns.scheduleId,
          startsAt: s.marketRuns.startsAt,
          hasOrders: sql<boolean>`count(${s.orders.id}) > 0`,
        })
        .from(s.marketRuns)
        .leftJoin(
          s.orders,
          s.networkWhere(ctx.db, s.orders, eq(s.orders.runId, s.marketRuns.id)),
        )
        .where(
          s.networkWhere(
            ctx.db,
            s.marketRuns,
            and(
              eq(s.marketRuns.status, 'scheduled'),
              sql`${s.marketRuns.cutoffAt} > now() and ${s.marketRuns.scheduleId} is not null`,
            ),
          ),
        )
        .groupBy(s.marketRuns.id)
        .orderBy(asc(s.marketRuns.startsAt));
      return schedules.map((row) => ({
        ...row,
        version: scheduleVersion(row.schedule),
        dates: dates.filter((date) => date.scheduleId === row.schedule.id),
      }));
    }),
    saveSchedule: admin
      .input(
        scheduleInput.safeExtend({
          expectedVersion: expectedVersion.nullable().optional(),
        }),
      )
      .mutation(({ ctx, input: { expectedVersion, ...input } }) =>
        ctx.ops.saveSchedule(input, expectedVersion),
      ),
    saveScheduleInventory: admin
      .input(scheduleInventoryInput)
      .mutation(({ ctx, input }) => ctx.ops.saveScheduleInventory(input)),
    emailStatus: admin.query(({ ctx }) => ({
      senderConfigured: !!ctx.network.emailFrom,
    })),
    invitations: admin
      .input(invitationListInput.prefault({}))
      .query(({ ctx, input }) => listInvitations(ctx.db, input)),
    invite: admin
      .input(
        z.object({
          email: z.email().toLowerCase(),
          role: z.enum(['customer', 'driver', 'network_admin']),
        }),
      )
      .mutation(({ ctx, input }) => ctx.ops.createInvitation(input)),
    emailInvite: admin
      .input(invitationEmailInput)
      .mutation(async ({ ctx, input }) =>
        sendInvitationEmail(
          ctx.ops,
          ctx.network,
          (await ctx.invitationEmail?.()) ?? {},
          input,
        ),
      ),
    revokeInvite: admin
      .input(id)
      .mutation(({ ctx, input }) => ctx.ops.revokeInvitation(input.id)),
    markets: admin.query(async ({ ctx }) => {
      const rows = await ctx.db
        .select()
        .from(s.markets)
        .where(s.networkWhere(ctx.db, s.markets))
        .orderBy(asc(s.markets.name), asc(s.markets.id));
      return rows.map((market) => ({
        ...market,
        version: marketVersion(market),
      }));
    }),
    updateMarket: admin
      .input(marketInput.extend({ id: z.uuid(), expectedVersion }))
      .mutation(({ ctx, input: { id, expectedVersion, ...input } }) =>
        ctx.ops.updateMarket(id, input, expectedVersion),
      ),
    createMarket: admin
      .input(marketInput)
      .mutation(({ ctx, input }) => ctx.ops.createMarket(input)),
    scheduleRun: admin
      .input(runInput)
      .mutation(({ ctx, input }) => ctx.ops.scheduleRun(input)),
    saveInventory: admin
      .input(
        inventoryInput.extend({
          expectedVersion: expectedVersion.nullable().optional(),
        }),
      )
      .mutation(({ ctx, input: { expectedVersion, ...input } }) =>
        ctx.ops.saveInventory(input, expectedVersion),
      ),
    createProduce: admin
      .input(produceInput)
      .mutation(({ ctx, input }) => ctx.ops.createProduce(input)),
    cancelRun: admin
      .input(id)
      .mutation(({ ctx, input }) => ctx.ops.cancelRun(input.id)),
    runs: admin.query(async ({ ctx }) => {
      return ctx.db
        .select({ run: s.marketRuns, market: s.markets })
        .from(s.marketRuns)
        .where(s.networkWhere(ctx.db, s.marketRuns))
        .innerJoin(
          s.markets,
          s.networkWhere(
            ctx.db,
            s.markets,
            eq(s.marketRuns.marketId, s.markets.id),
          ),
        )
        .orderBy(
          sql`CASE WHEN ${s.marketRuns.status} IN ('shopping', 'delivering') THEN 0
            WHEN ${s.marketRuns.status} = 'scheduled' AND ${s.marketRuns.endsAt} > now() THEN 1
            ELSE 2 END`,
          asc(s.marketRuns.startsAt),
        )
        .limit(100);
    }),
    detail: admin
      .input(id)
      .query(({ ctx, input }) => runDetail(ctx.db, input.id, ctx.actor)),
    drivers: admin.query(async ({ ctx }) =>
      (
        await ctx.db
          .select({
            profile: s.driverProfiles,
            name: s.user.name,
            email: s.user.email,
          })
          .from(s.driverProfiles)
          .where(s.networkWhere(ctx.db, s.driverProfiles))
          .innerJoin(s.user, eq(s.user.id, s.driverProfiles.userId))
      ).map((row) => ({ ...row, ...driverSetup(row.profile) })),
    ),
    reviewDriver: admin
      .input(
        z.object({
          userId: z.string().min(1),
          status: z.enum(['approved', 'suspended']),
        }),
      )
      .mutation(({ ctx, input }) =>
        ctx.ops.reviewDriver(input.userId, input.status),
      ),
    assignDriver: admin
      .input(
        z.object({
          orderId: z.uuid(),
          driverId: z.string().min(1).nullable(),
          expectedDriverId: z.string().min(1).nullable().optional(),
          expectedStatus: z.enum(s.orderStatus.enumValues).optional(),
        }),
      )
      .mutation(({ ctx, input }) => ctx.ops.assignDriver(input)),
  }),
});
export type AppRouter = typeof appRouter;
export type OrderStatus = (typeof s.orderStatus.enumValues)[number];
export type ProduceCategory =
  inferRouterOutputs<AppRouter>['produce']['list'][number]['category'];
