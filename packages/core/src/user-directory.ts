import {
  and,
  asc,
  desc,
  eq,
  ilike,
  isNotNull,
  isNull,
  or,
  sql,
} from 'drizzle-orm';
import * as s from '@market/db';
import { z } from 'zod';
import { driverSetup } from './operations.js';

const page = z.object({
  search: z.string().trim().max(254).default(''),
  limit: z.number().int().min(1).max(100).default(100),
  offset: z.number().int().min(0).max(1_000_000).default(0),
});

export const userListInput = page.extend({
  view: z.enum(['all', 'customers', 'drivers', 'admins']).default('all'),
  status: z.enum(s.driverStatus.enumValues).optional(),
});

export const invitationListInput = page.extend({
  status: z.enum(['pending', 'accepted', 'revoked', 'expired']).optional(),
});

// Treat %, _ and backslashes in names and email addresses as literal text.
function contains(search: string) {
  return '%' + search.replace(/[\\%_]/g, '\\$&') + '%';
}

const total = sql<number>`count(*) over ()`.mapWith(Number);

export async function listUsers(
  db: s.Database,
  actorId: string,
  input: z.infer<typeof userListInput>,
) {
  const {
    user,
    networkMemberships: members,
    customerProfiles: customers,
    driverProfiles: drivers,
  } = s;
  const search = contains(input.search);
  const digits = input.search.replace(/\D/g, '');
  const byPhone =
    digits && /^[+\d(). -]+$/.test(input.search)
      ? or(
          sql`regexp_replace(${customers.phone}, '[^0-9]', '', 'g') like ${'%' + digits + '%'}`,
          sql`regexp_replace(${drivers.phone}, '[^0-9]', '', 'g') like ${'%' + digits + '%'}`,
        )
      : undefined;
  const views = {
    all: undefined,
    customers: and(eq(members.role, 'member'), isNull(drivers.userId)),
    admins: eq(members.role, 'network_admin'),
    drivers: isNotNull(drivers.userId),
  };

  const rows = await db
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
      role: members.role,
      phone: customers.phone,
      driver: drivers,
      total,
    })
    .from(members)
    .innerJoin(user, eq(user.id, members.userId))
    .leftJoin(
      customers,
      s.networkWhere(db, customers, eq(customers.userId, user.id)),
    )
    .leftJoin(drivers, s.networkWhere(db, drivers, eq(drivers.userId, user.id)))
    .where(
      s.networkWhere(
        db,
        members,
        and(
          views[input.view],
          input.status && eq(drivers.status, input.status),
          input.search
            ? or(
                ilike(user.name, search),
                ilike(user.email, search),
                ilike(drivers.vehicle, search),
                byPhone,
              )
            : undefined,
        ),
      ),
    )
    .orderBy(asc(user.name), asc(user.id))
    .limit(input.limit)
    .offset(input.offset);

  return rows.map(({ driver, ...member }) => ({
    ...member,
    isSelf: member.id === actorId,
    driver: driver && {
      status: driver.status,
      phone: driver.phone,
      vehicle: driver.vehicle,
      ready: driverSetup(driver).ready,
    },
  }));
}

export function listInvitations(
  db: s.Database,
  input: z.infer<typeof invitationListInput>,
) {
  const i = s.invitations;
  const status = sql<NonNullable<typeof input.status>>`case
    when ${i.usedAt} is not null then 'accepted'
    when ${i.revokedAt} is not null then 'revoked'
    when ${i.expiresAt} <= now() then 'expired'
    else 'pending' end`;
  return db
    .select({
      id: i.id,
      email: i.email,
      role: i.role,
      expiresAt: i.expiresAt,
      usedAt: i.usedAt,
      revokedAt: i.revokedAt,
      createdAt: i.createdAt,
      status,
      total,
    })
    .from(i)
    .where(
      s.networkWhere(
        db,
        i,
        and(
          input.search ? ilike(i.email, contains(input.search)) : undefined,
          input.status && eq(status, input.status),
        ),
      ),
    )
    .orderBy(desc(i.createdAt), desc(i.id))
    .limit(input.limit)
    .offset(input.offset);
}
