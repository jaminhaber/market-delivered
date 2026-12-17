import { connectAssistant, mcpUrl, oauthPath } from './oauth';
import { registerMcp } from '@market/mcp';
import {
  test,
  expect,
  request as requests,
  type APIRequestContext,
} from '@playwright/test';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { and, eq } from 'drizzle-orm';
import {
  createDatabase,
  invitations,
  backgroundJobRuns,
  storefrontCredentials,
  auditEvents,
  userRoles,
  networkMemberships,
  networks,
  farms,
  assets,
  produce,
  orders,
  driverProfiles,
  customerProfiles,
  user,
} from '@market/db';
import { bootstrapGlobalAdmin } from '@market/core/bootstrap';
import { operations } from '@market/core/operations';
import { networkOperations } from '@market/core/networks';
import { networkDatabase } from '@market/db';
import { parseEnvironment } from '@market/core/config';
import { appRouter } from '@market/core/router';
import { resolveNetwork } from '@market/core/networks';
import {
  listProviders,
  listInterfaces,
  getSetupInstructions,
} from '@market/mcp-instructions';

const adminOrigin = 'http://localhost:5190';
const businessOrigin = 'http://localhost:5180';
const silverOrigin = 'http://localhost:4322';
const silverId = '00000000-0000-4000-8000-000000000002';
const partnerId = '00000000-0000-4000-8000-000000000003';
const password = 'A-new-platform-password-123!';
const databaseURL =
  process.env.E2E_DATABASE_URL ||
  'postgresql://market:market@localhost:5433/market_delivered_e2e';
if (!new URL(databaseURL).pathname.endsWith('_e2e'))
  throw new Error('An isolated E2E database is required');
const { db, pool } = createDatabase(databaseURL);
const email = `platform-${randomUUID()}@example.test`;
let admin: APIRequestContext;
let owner: { id: string; email: string };
async function query(
  context: APIRequestContext,
  path: string,
  input?: unknown,
  adminSurface = true,
) {
  return context.get((adminSurface ? '/admin/trpc/' : '/trpc/') + path, {
    params: input === undefined ? {} : { input: JSON.stringify(input) },
  });
}
async function mutation(
  context: APIRequestContext,
  path: string,
  input: unknown,
) {
  return context.post('/admin/trpc/' + path, {
    data: input,
    headers: { Origin: adminOrigin },
  });
}
async function mcp(
  context: APIRequestContext,
  token: string,
  method: string,
  params?: unknown,
  path = '/mcp',
) {
  return context.post(path, {
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/json, text/event-stream',
    },
    data: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) },
  });
}
async function invitation(
  email: string,
  networkId = silverId,
  role = 'customer',
) {
  const token = randomBytes(32).toString('hex');
  await db.insert(invitations).values({
    networkId,
    email,
    role,
    tokenHash: createHash('sha256').update(token).digest('hex'),
    expiresAt: new Date(Date.now() + 86400000),
  });
  return token;
}
test.beforeAll(async () => {
  owner = await bootstrapGlobalAdmin(db, email, password);
  admin = await requests.newContext({ baseURL: adminOrigin });
  const response = await admin.post('/admin/auth/sign-in/email', {
    headers: { Origin: adminOrigin },
    data: { email, password },
  });
  expect(response.status(), await response.text()).toBe(200);
});
test.afterAll(async () => {
  await admin?.dispose();
  await pool.end();
});

test('public and administrator APIs expose different routers and require explicit business context', async () => {
  const publicApi = await requests.newContext({ baseURL: businessOrigin });
  try {
    expect((await query(publicApi, 'me', undefined, false)).status()).toBe(400);
    for (const path of [
      'support',
      'networks.list',
      'storefronts.list',
      'storefronts.change',
      'networks.create',
      'networks.update',
      'tokens.list',
    ])
      expect(
        (
          await publicApi.get('/trpc/' + path, {
            headers: { 'X-Network-Id': silverId },
          })
        ).status(),
      ).toBe(404);
    expect((await query(admin, 'markets.list')).status()).toBe(404);
    const me = (await (await query(admin, 'me')).json()).result.data;
    expect(me).toMatchObject({ email, globalAdmin: true });
    expect(me).not.toHaveProperty('network');
    const missing = await publicApi.get('/trpc/me', {
      headers: { 'X-Network-Id': randomUUID() },
    });
    expect(missing.status()).toBe(404);
    const shared = await requests.newContext({
      baseURL: businessOrigin,
      storageState: await admin.storageState(),
    });
    try {
      const platform = await shared.get('/admin/trpc/me', {
        headers: { Origin: adminOrigin },
      });
      expect(platform.status()).toBe(200);
      expect((await platform.json()).result.data).toMatchObject({
        email,
        globalAdmin: true,
      });
      const foreign = await shared.get('/admin/trpc/networks.list', {
        headers: { Origin: silverOrigin },
      });
      expect(foreign.status()).toBe(403);
    } finally {
      await shared.dispose();
    }
  } finally {
    await publicApi.dispose();
  }
});

test('administrator auth is independent of networks and rejects public signup and ordinary accounts', async () => {
  const anonymous = await requests.newContext({ baseURL: adminOrigin });
  try {
    expect((await query(anonymous, 'networks.list')).status()).toBe(401);
    const nonAdminEmail = `ordinary-${randomUUID()}@example.test`;
    const ordinary = await bootstrapGlobalAdmin(db, nonAdminEmail, password);
    await db.delete(userRoles).where(eq(userRoles.userId, ordinary.id));
    const denied = await anonymous.post('/admin/auth/sign-in/email', {
      headers: { Origin: adminOrigin },
      data: { email: nonAdminEmail, password },
    });
    expect(denied.status()).toBe(403);
    const signup = await anonymous.post('/admin/auth/sign-up/email', {
      headers: { Origin: adminOrigin },
      data: { email: nonAdminEmail, password, name: 'Ordinary' },
    });
    expect(signup.status()).not.toBe(200);
    expect((await query(anonymous, 'tokens.list')).status()).toBe(404);
    const publicApi = await requests.newContext({
      baseURL: businessOrigin,
      storageState: await admin.storageState(),
    });
    try {
      const response = await publicApi.get('/trpc/me', {
        headers: { 'X-Network-Id': silverId },
      });
      expect((await response.json()).result.data).toBeNull();
    } finally {
      await publicApi.dispose();
    }
  } finally {
    await anonymous.dispose();
  }
});

test('network statistics are global-only and count each network independently', async () => {
  const populatedId = randomUUID(),
    emptyId = randomUUID(),
    deletedId = randomUUID();
  await db.insert(networks).values([
    {
      id: populatedId,
      name: 'Statistics populated',
      slug: 'stats-' + populatedId,
    },
    { id: emptyId, name: 'Statistics empty', slug: 'stats-' + emptyId },
    {
      id: deletedId,
      name: 'Statistics deleted',
      slug: 'stats-' + deletedId,
      deletedAt: new Date(),
    },
  ]);
  const farmId = randomUUID();
  await db.insert(farms).values([
    {
      id: farmId,
      networkId: populatedId,
      name: 'Active vendor',
      location: 'Ojai',
    },
    {
      networkId: populatedId,
      name: 'Inactive vendor',
      location: 'Ojai',
      active: false,
    },
    { networkId: deletedId, name: 'Deleted network vendor', location: 'Ojai' },
  ]);
  await db.insert(produce).values(
    ['Carrots', 'Apples'].map((name) => ({
      networkId: populatedId,
      farmId,
      name,
      description: 'Statistics check',
      category: 'Vegetables' as const,
      unit: 'lb' as const,
      priceCents: 350,
    })),
  );
  await db
    .insert(networkMemberships)
    .values({ networkId: populatedId, userId: owner.id });
  const result = await query(admin, 'networks.statistics');
  expect(result.status(), await result.text()).toBe(200);
  const rows = (await result.json()).result.data;
  expect(
    rows.find((row: { id: string }) => row.id === populatedId),
  ).toMatchObject({
    members: 1,
    vendors: 1,
    products: 2,
    markets: 0,
    upcomingRuns: 0,
    orders: 0,
    delivered: 0,
    orderValueCents: 0,
  });
  expect(rows.find((row: { id: string }) => row.id === emptyId)).toMatchObject({
    members: 0,
    vendors: 0,
    products: 0,
    orders: 0,
    orderValueCents: 0,
  });
  expect(rows.some((row: { id: string }) => row.id === deletedId)).toBe(false);
  const anonymous = await requests.newContext({ baseURL: adminOrigin });
  const publicApi = await requests.newContext({
    baseURL: businessOrigin,
    extraHTTPHeaders: { 'X-Network-Id': silverId },
  });
  try {
    expect((await query(anonymous, 'networks.statistics')).status()).toBe(401);
    expect(
      (
        await query(publicApi, 'networks.statistics', undefined, false)
      ).status(),
    ).toBe(404);
  } finally {
    await anonymous.dispose();
    await publicApi.dispose();
  }
});

test('only global administrators can update the network slug, origins or mail routing', async () => {
  const [network] = await db
    .insert(networks)
    .values({ name: 'Slug permissions', slug: 'slug-' + randomUUID() })
    .returning();
  const local = networkOperations(
    db,
    { id: owner.id, globalAdmin: false, networkAdmin: true },
    network!.id,
    '',
  );
  const newSlug = 'renamed-' + randomUUID();
  await expect(
    local.update({ slug: newSlug, name: 'Unauthorized rename' }),
  ).rejects.toMatchObject({ code: 'FORBIDDEN' });
  for (const settings of [
    { frontendOrigin: 'https://changed.example.test' },
    { emailKey: 'another-provider' },
    { emailFrom: 'other@example.test' },
    { emailReplyTo: 'reply@example.test' },
    { supportEmail: 'support@example.test' },
  ])
    await expect(local.update(settings)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
  expect(await local.get()).toMatchObject({
    slug: network!.slug,
    name: 'Slug permissions',
  });
  expect(await local.update({ name: 'Allowed rename' })).toMatchObject({
    slug: network!.slug,
    name: 'Allowed rename',
  });
  const updated = await mutation(admin, 'networks.update', {
    networkId: network!.id,
    settings: { slug: newSlug },
  });
  expect(updated.status(), await updated.text()).toBe(200);
  expect((await updated.json()).result.data.slug).toBe(newSlug);
  expect((await local.get()).slug).toBe(newSlug);
});

test('Silverstreak forwards a fixed context and keeps business cookies separate from partner and administrator sessions', async () => {
  const customer = await requests.newContext({ baseURL: silverOrigin });
  const customerEmail = `silver-${randomUUID()}@example.test`;
  const token = await invitation(customerEmail);
  try {
    const response = await customer.post('/api/auth/sign-up/email', {
      headers: {
        Origin: silverOrigin,
        'X-Network-Id': partnerId,
        'X-Invite-Token': token,
      },
      data: { email: customerEmail, password, name: 'Silver Customer' },
    });
    expect(response.status(), await response.text()).toBe(200);
    const me = (
      await (
        await customer.get('/trpc/me?network=partner', {
          headers: { 'X-Network-Id': partnerId },
        })
      ).json()
    ).result.data;
    expect(me.email).toBe(customerEmail);
    expect(me).not.toHaveProperty('network');
    expect(
      await db
        .select()
        .from(networkMemberships)
        .where(eq(networkMemberships.userId, me.id)),
    ).toMatchObject([{ networkId: silverId }]);
    const cookies = (await customer.storageState()).cookies;
    expect(
      cookies.some((cookie) =>
        cookie.name.startsWith('md-business-' + silverId),
      ),
    ).toBe(true);
    expect((await customer.get('/trpc/networks.list')).status()).toBe(404);
    expect(
      (
        await customer.post('/trpc/orders.place', {
          headers: { Origin: 'https://foreign.example' },
          data: {},
        })
      ).status(),
    ).toBe(403);
    const direct = await requests.newContext({
      baseURL: businessOrigin,
      storageState: await customer.storageState(),
    });
    try {
      const partner = await direct.get('/trpc/me', {
        headers: { 'X-Network-Id': partnerId, Origin: 'http://localhost:4333' },
      });
      expect((await partner.json()).result.data).toBeNull();
      const platform = await direct.get('/admin/trpc/me', {
        headers: { Origin: adminOrigin },
      });
      expect(platform.status()).toBe(200);
      expect((await platform.json()).result.data).toBeNull();
      const wrongOrigin = await direct.get('/trpc/me', {
        headers: { 'X-Network-Id': partnerId, Origin: silverOrigin },
      });
      expect(wrongOrigin.status()).toBe(403);
    } finally {
      await direct.dispose();
    }
  } finally {
    await customer.dispose();
  }
});

test('storefront credentials are issued once, isolated per network and revocable', async () => {
  const { createStorefrontCredentials } =
    await import('@market/core/storefront-credentials');
  const { createHttpServer } = await import('@market/core/http');
  const { signVisitor, visitorHeader } =
    await import('@market/core/proxy-identity');
  const { CLIENT_IP_HEADER } = await import('@market/core/client-ip');
  const master = 'only-for-tests-independent-platform-key-0123456789';
  const credentials = createStorefrontCredentials(db, master);
  const server = createHttpServer(db, credentials.resolve);
  server.log.level = 'silent';
  const path = '/api/auth/sign-in/email';
  server.post(path, async (request) => ({
    ip: request.headers[CLIENT_IP_HEADER],
  }));
  const visitor = '192.0.2.101',
    direct = '198.51.100.2';
  const probe = async (id: string, secret: string) =>
    (
      await server.inject({
        method: 'POST',
        url: path,
        remoteAddress: direct,
        headers: {
          'x-network-id': id,
          [visitorHeader]: signVisitor(secret, id, 'POST', path, visitor),
        },
      })
    ).json().ip;
  const created = await mutation(admin, 'networks.create', {
    name: 'Proxy test',
    slug: 'proxy-' + randomUUID(),
  });
  const networkId = (await created.json()).result.data.id as string;
  const read = async () =>
    (await (await query(admin, 'storefronts.list')).json()).result.data.find(
      (r: { id: string }) => r.id === networkId,
    );
  const change = async (action: string, revision: string | null) =>
    mutation(admin, 'storefronts.change', { action, networkId, revision });
  const pending = await read();
  expect(pending.status).toBe('pending');
  expect(pending).not.toHaveProperty('secretEncrypted');
  const anonymous = await requests.newContext({ baseURL: adminOrigin });
  try {
    expect((await query(anonymous, 'storefronts.list')).status()).toBe(401);
    expect(
      (
        await mutation(anonymous, 'storefronts.change', {
          networkId,
          action: 'reveal',
          revision: pending.revision,
        })
      ).status(),
    ).toBe(401);
    const formerAdmin = await bootstrapGlobalAdmin(
      db,
      `former-${randomUUID()}@example.test`,
      password,
    );
    const login = await anonymous.post('/admin/auth/sign-in/email', {
      headers: { Origin: adminOrigin },
      data: { email: formerAdmin.email, password },
    });
    expect(login.status()).toBe(200);
    await db
      .insert(networkMemberships)
      .values({ userId: formerAdmin.id, networkId, role: 'network_admin' });
    await db.delete(userRoles).where(eq(userRoles.userId, formerAdmin.id));
    expect((await query(anonymous, 'storefronts.list')).status()).toBe(403);
    expect(
      (
        await mutation(anonymous, 'storefronts.change', {
          networkId,
          action: 'reveal',
          revision: pending.revision,
        })
      ).status(),
    ).toBe(403);
    const attempts = await Promise.all([
      change('reveal', pending.revision),
      change('reveal', pending.revision),
    ]);
    expect(attempts.map((r) => r.status()).sort()).toEqual([200, 409]);
    const response = attempts.find((r) => r.status() === 200)!;
    expect(response.headers()['cache-control']).toContain('no-store');
    const first = (await response.json()).result.data.secret;
    expect(first).toMatch(/^[a-f0-9]{64}$/);
    const active = await read();
    expect(active.status).toBe('active');
    expect((await change('reveal', active.revision)).status()).toBe(409);
    const [stored] = await db
      .select()
      .from(storefrontCredentials)
      .where(eq(storefrontCredentials.networkId, networkId));
    expect(stored!.secretEncrypted).toBeTruthy();
    expect(JSON.stringify(stored)).not.toContain(first);
    for (const view of ['networks.list', 'networks.get', 'storefronts.list']) {
      const metadata = await query(
        admin,
        view,
        view === 'networks.get' ? { id: networkId } : undefined,
      );
      expect(metadata.status()).toBe(200);
      const body = await metadata.text();
      expect(body).not.toContain(first);
      expect(body).not.toContain(stored!.secretEncrypted!);
    }
    expect(await probe(networkId, first)).toBe(visitor);
    expect(await probe(silverId, first)).toBe(direct);
    expect(await probe(networkId, master)).toBe(direct);
    expect(
      await probe(silverId, 'only-for-integration-tests-unique-proxy-secret'),
    ).toBe(visitor);
    const rotated = await credentials.change(owner.id, {
      action: 'rotate',
      networkId,
      revision: active.revision,
    });
    expect(rotated.secret).not.toBe(first);
    expect(await probe(networkId, rotated.secret!)).toBe(visitor);
    expect(await probe(networkId, first)).toBe(visitor);
    const now = Date.now;
    try {
      Date.now = () => now() + 16 * 60_000;
      expect(await probe(networkId, first)).toBe(direct);
      expect(await probe(networkId, rotated.secret!)).toBe(visitor);
    } finally {
      Date.now = now;
    }
    expect((await change('revoke', active.revision)).status()).toBe(409);
    const revoke = await credentials.change(owner.id, {
      action: 'revoke',
      networkId,
      revision: (await read()).revision,
    });
    expect(revoke.secret).toBeNull();
    expect((await read()).status).toBe('revoked');
    expect(await probe(networkId, first)).toBe(direct);
    expect(await probe(networkId, rotated.secret!)).toBe(direct);
    const history = await db
      .select()
      .from(auditEvents)
      .where(eq(auditEvents.networkId, networkId));
    expect(history.map((h) => h.action)).toEqual(
      expect.arrayContaining([
        'storefront.credential.reveal',
        'storefront.credential.rotate',
        'storefront.credential.revoke',
      ]),
    );
    expect(JSON.stringify(history)).not.toContain(first);
    expect(JSON.stringify(history)).not.toContain(rotated.secret!);
  } finally {
    await anonymous.dispose();
    await server.close();
  }
});

test('a global administrator can generate a legacy storefront secret, copy it once, rotate and revoke', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 750 });
  const name = 'Legacy ' + randomUUID().slice(0, 8);
  const [legacy] = await db
    .insert(networks)
    .values({ name, slug: 'legacy-' + randomUUID() })
    .returning();
  await page.goto('/');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const row = page.getByRole('row').filter({ hasText: name });
  const actions = row.getByRole('button', { name: 'Actions for ' + name });
  await expect(row).toContainText('Not set');
  const dialog = page.getByRole('dialog');
  const issue = async (action: string) => {
    await actions.click();
    await row.getByRole('button', { name: action }).click();
    await dialog.getByRole('button', { name: action }).click();
  };
  await issue('Generate secret');
  await expect(dialog.getByLabel('Network ID')).toHaveValue(legacy!.id);
  const field = dialog.getByLabel('STOREFRONT_PROXY_SECRET');
  await expect(field).toHaveValue(/^[a-f0-9]{64}$/);
  expect(
    await dialog.evaluate(
      (element) => element.scrollWidth <= element.clientWidth,
    ),
  ).toBe(true);
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  const first = await field.inputValue();
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          if (value !== document.querySelector('textarea')?.value)
            throw new Error('Wrong credential');
        },
      },
    }),
  );
  await dialog.getByRole('button', { name: 'Copy secret' }).click();
  await expect(dialog.getByRole('status')).toContainText('Secret copied');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(field).toHaveCount(0);
  await page.reload();
  await expect(row).toContainText('Issued');
  await actions.click();
  await expect(
    row.getByRole('button', { name: 'Rotate secret' }),
  ).toBeVisible();
  await expect(row.getByRole('button', { name: 'Reveal once' })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await issue('Rotate secret');
  await expect(field).toHaveValue(/^[a-f0-9]{64}$/);
  expect(await field.inputValue()).not.toBe(first);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(row).toContainText('Previous secret expires');
  await issue('Revoke');
  await expect(dialog.getByRole('status')).toContainText('revoked');
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(row).toContainText('Revoked');
  await actions.click();
  await expect(
    row.getByRole('button', { name: 'Generate secret' }),
  ).toBeVisible();
});

test('network table supports search, statistics, creation and editing', async ({
  page,
}) => {
  const name = 'Valley ' + randomUUID().slice(0, 8);
  const slug = name.toLowerCase().replace(' ', '-');
  const origin = 'https://' + slug + '.example';
  await page.goto('/');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  const table = page.getByRole('table', { name: 'Networks', exact: true });
  const search = page.getByRole('searchbox', { name: 'Search networks' });
  await search.fill(slug);
  await expect(table).toContainText('No matching networks.');
  await page.getByRole('button', { name: 'Add network' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Network name').fill(name);
  await expect(dialog.getByLabel('Slug')).toHaveValue(slug);
  await dialog.getByLabel('Storefront URL').fill(origin + '/shop');
  await dialog.getByRole('button', { name: 'Add network' }).click();
  await expect(dialog.getByRole('alert')).toContainText('without a path');
  await dialog.getByLabel('Storefront URL').fill(origin);
  await dialog.getByRole('button', { name: 'Add network' }).click();
  const row = table
    .getByRole('row')
    .filter({ has: page.getByRole('rowheader', { name }) });
  await expect(row).toContainText('Ready to reveal');
  await expect(row.getByRole('link')).toHaveAttribute('href', origin);
  await search.fill(slug);
  await expect(table.getByRole('row')).toHaveCount(2);
  const actions = row.getByRole('button', { name: 'Actions for ' + name });
  await actions.focus();
  await page.keyboard.press('Enter');
  await expect(row.getByRole('button', { name: 'Edit network' })).toBeFocused();
  await expect(row.getByRole('button', { name: 'Reveal once' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(actions).toBeFocused();
  await actions.click();
  await row.getByRole('button', { name: 'View statistics' }).click();
  const details = page.getByRole('region', { name: 'Statistics for ' + name });
  await expect(details).toContainText('All networks');
  await expect(details.getByRole('row', { name: /Order value/ })).toContainText(
    '$0.00',
  );
  for (const width of [700, 375, 320]) {
    await page.setViewportSize({ width, height: 750 });
    await expect(row.getByRole('cell')).toHaveCount(width === 700 ? 4 : 2);
    await expect(details).toBeVisible();
    expect(
      await row.getByRole('rowheader').evaluate((cell) => cell.clientWidth),
    ).toBeGreaterThan(110);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
  await details.getByRole('button', { name: 'Close statistics' }).click();
  await page.setViewportSize({ width: 1280, height: 720 });
  await actions.click();
  await row.getByRole('button', { name: 'Edit network' }).click();
  const id = await dialog.getByLabel('Network ID').inputValue();
  await dialog.getByLabel('Network name').fill(name + ' Market');
  await dialog.getByRole('button', { name: 'Save changes' }).click();
  await expect(row).toContainText(name + ' Market');
  await page.reload();
  await search.fill(id);
  await expect(row).toContainText(name + ' Market');
  await expect(table.getByRole('row')).toHaveCount(2);
  await page.evaluate(() =>
    Object.defineProperty(navigator, 'clipboard', {
      value: {
        writeText: async (value: string) => {
          document.body.dataset.copied = value;
        },
      },
    }),
  );
  await actions.click();
  await row.getByRole('button', { name: 'Copy network ID' }).click();
  await expect(row.getByRole('status')).toContainText('ID copied');
  await expect(page.locator('body')).toHaveAttribute('data-copied', id);
  await actions.click();
  await row.getByRole('button', { name: 'Reveal once' }).click();
  await dialog.getByRole('button', { name: 'Reveal once' }).click();
  await expect(dialog.getByLabel('STOREFRONT_PROXY_SECRET')).toHaveValue(
    /^[a-f0-9]{64}$/,
  );
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(row).toContainText('Issued');
});

test('the network editor manages just the sender and preserves other addresses', async ({
  page,
}) => {
  const name = 'Orchard ' + randomUUID().slice(0, 8);
  await page.goto('/');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Add network' }).click();
  const dialog = page.getByRole('dialog');
  const sender = dialog.getByLabel('Sender email');
  const save = dialog.getByRole('button', { name: 'Save changes' });
  const edit = async () => {
    await page.getByRole('button', { name: 'Actions for ' + name }).click();
    await page.getByRole('button', { name: 'Edit network' }).click();
  };
  await dialog.getByLabel('Network name').fill(name);
  await expect(dialog.locator('input[type="email"]')).toHaveCount(1);
  await sender.fill('invalid');
  await dialog.getByRole('button', { name: 'Add network' }).click();
  await expect(sender).toBeFocused();
  await sender.fill('sender@example.test');
  await dialog.getByRole('button', { name: 'Add network' }).click();
  await edit();
  await expect(dialog.locator('input[type="email"]')).toHaveCount(1);
  await expect(sender).toHaveValue('sender@example.test');
  await expect(save).toBeDisabled();
  const id = await dialog.getByLabel('Network ID').inputValue();
  const otherAddresses = {
    emailReplyTo: 'replies@example.test',
    supportEmail: 'legacy@example.test',
  };
  await db.update(networks).set(otherAddresses).where(eq(networks.id, id));
  await sender.fill('orders@example.test');
  await save.click();
  await expect(dialog).toHaveCount(0);
  await page.reload();
  await page.setViewportSize({ width: 320, height: 640 });
  await edit();
  await expect(sender).toHaveValue('orders@example.test');
  const metadata = (
    await (await query(admin, 'storefronts.list')).json()
  ).result.data.find((row: { id: string }) => row.id === id);
  expect(metadata.emailFrom).toBe('orders@example.test');
  expect(metadata).not.toHaveProperty('emailReplyTo');
  expect(metadata).not.toHaveProperty('supportEmail');
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(
    true,
  );
  await sender.clear();
  await expect(dialog.getByRole('status')).toContainText('stops invitations');
  await save.click();
  await expect(dialog).toHaveCount(0);
  expect(await resolveNetwork(db, id)).toMatchObject({
    name,
    emailFrom: null,
    ...otherAddresses,
  });
});

test('Silverstreak publishes its own contact address', async ({ page }) => {
  await page.goto(silverOrigin + '/contact');
  const address = 'silverstreakproduce@gmail.com';
  await expect(
    page.getByRole('link', { name: address, exact: true }),
  ).toHaveAttribute('href', 'mailto:' + address);
});

test('all sign-in pages can show and hide the entered password without submitting', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 750 });
  for (const url of [
    adminOrigin + '/',
    adminOrigin + '/oauth/login',
    silverOrigin + '/account',
    silverOrigin + `/oauth/networks/${silverId}/login`,
  ]) {
    await test.step(url, async () => {
      await page.goto(url);
      await page.getByLabel('Email', { exact: true }).fill(email);
      const input = page.getByLabel('Password', { exact: true });
      await expect(input).toHaveAttribute('type', 'password');
      await input.fill(password);
      await page.getByRole('button', { name: 'Show password' }).click();
      await expect(input).toHaveAttribute('type', 'text');
      await expect(input).toHaveValue(password);
      await page.getByRole('button', { name: 'Hide password' }).press('Space');
      await expect(input).toHaveAttribute('type', 'password');
      await expect(input).toHaveValue(password);
      await expect(page).toHaveURL(url);
    });
  }
});

test('administrator dashboard opens on networks and keeps assistant setup separate', async ({
  page,
}) => {
  await page.goto('/?network=partner&page=operations');
  await expect(
    page.getByRole('heading', { name: 'Administrator sign in' }),
  ).toBeVisible();
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Networks', exact: true }),
  ).toBeVisible();
  await expect(page.getByRole('table', { name: 'Networks' })).toBeVisible();
  await expect(page.getByLabel('How do you use it?')).toHaveCount(0);
  await page.getByRole('link', { name: 'Assistant setup' }).click();
  await expect(page.getByLabel('How do you use it?')).toHaveValue('desktop');
  await expect(
    page.getByRole('button', { name: 'Create global token', exact: true }),
  ).toHaveCount(0);
  const setupProvider = page.getByRole('combobox', {
    name: 'Which assistant?',
    exact: true,
  });
  await expect(setupProvider.locator('option')).toHaveCount(2);
  await page.getByLabel('How do you use it?').selectOption('terminal');
  await expect(
    page.getByRole('button', { name: 'Copy Codex setup', exact: true }),
  ).toBeVisible();
  await setupProvider.selectOption('claude');
  await expect(
    page.getByRole('button', { name: 'Copy Claude Code setup', exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Manage assistant connections' }),
  ).toHaveAttribute('href', '/oauth/connect');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Administrator sign in' }),
  ).toBeVisible();
});

test('Silverstreak publicly shows inventory and requires sign-in to order', async ({
  page,
}) => {
  const ops = operations(networkDatabase(db, silverId, owner.id), {
    ...owner,
    name: 'Owner',
    admin: true,
    globalAdmin: true,
  });
  const market = await ops.createMarket({
    name: 'Public market',
    address: '100 Market Street',
    timezone: 'America/Los_Angeles',
  });
  const farm = await ops.createFarm({
    name: 'Public grower',
    location: 'Ojai',
    contactPhone: '',
    notes: '',
    active: true,
  });
  const produce = await ops.createProduce({
    name: 'Public market apples',
    description: 'Fresh apples',
    category: 'Fruit',
    farmId: farm.id,
    unit: 'lb',
  });
  const now = Date.now();
  const run = await ops.scheduleRun({
    marketId: market.id,
    startsAt: new Date(now + 86400000).toISOString(),
    endsAt: new Date(now + 90000000).toISOString(),
    cutoffAt: new Date(now + 3600000).toISOString(),
    deliveryStartAt: new Date(now + 86400000).toISOString(),
    deliveryEndAt: new Date(now + 90000000).toISOString(),
    deliveryFeeCents: 500,
  });
  const stock = await ops.saveInventory({
    runId: run.id,
    produceId: produce.id,
    priceCents: 350,
    quantity: 10,
    active: true,
    repeat: false,
  });
  await page.goto(silverOrigin);
  await expect(
    page.getByRole('heading', { name: 'Silverstreak Produce' }),
  ).toBeVisible();
  await expect(page.locator('.hero-image')).toHaveAttribute(
    'src',
    '/images/silverstreak-orchard.webp',
  );
  await page.getByRole('link', { name: 'Order now' }).click();
  await expect(page).toHaveURL(silverOrigin + '/order');
  await expect(
    page.getByRole('heading', { name: produce.name, exact: true }),
  ).toBeVisible();
  await expect(page.locator('.catalog')).toContainText('$3.50 / lb');
  await expect(page.getByLabel('Quantity for ' + produce.name)).toHaveCount(0);
  await expect(
    page.getByRole('button', { name: 'Review order', exact: true }),
  ).toHaveCount(0);
  const publicResponse = await page.request.get(
    silverOrigin + '/api/inventory?network=' + partnerId,
    { headers: { 'x-network-id': partnerId } },
  );
  expect(publicResponse.status()).toBe(200);
  expect(publicResponse.headers()['cache-control']).toContain('s-maxage=60');
  expect(publicResponse.headers()['set-cookie']).toBeUndefined();
  expect((await publicResponse.json()).inventory).toEqual(
    expect.arrayContaining([expect.objectContaining({ id: stock.id })]),
  );
  const denied = await page.request.post(silverOrigin + '/order', {
    form: {
      runId: run.id,
      requestId: randomUUID(),
      intent: 'place',
      ['quantity:' + stock.id]: '1',
    },
    maxRedirects: 0,
  });
  expect(denied.status()).toBe(303);
  expect(denied.headers().location).toBe('/account');
  const direct = await page.request.post(silverOrigin + '/trpc/orders.place', {
    headers: { Origin: silverOrigin },
    data: {
      runId: run.id,
      requestId: randomUUID(),
      items: [{ inventoryId: stock.id, quantity: 1 }],
    },
  });
  expect(direct.status()).toBe(401);
  expect(
    await db.select().from(orders).where(eq(orders.runId, run.id)),
  ).toHaveLength(0);
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(silverOrigin + '/account');
  await expect(
    page.getByRole('heading', { name: 'Welcome back.' }),
  ).toBeVisible();
  await expect(page.getByLabel(/network/i)).toHaveCount(0);
  await page.goto(silverOrigin + '/about');
  await expect(
    page.getByText(
      'Silverstreak Produce is a farmers market and local produce delivery service.',
      { exact: true },
    ),
  ).toBeVisible();
  expect((await page.goto(silverOrigin + '/missing-page'))?.status()).toBe(404);
});

test('production configuration requires independent secrets and secure administrator origins', () => {
  const values = {
    DATABASE_URL: databaseURL,
    NODE_ENV: 'production',
    BETTER_AUTH_SECRET: 'a'.repeat(40),
    ADMIN_AUTH_SECRET: 'b'.repeat(40),
    ADMIN_ORIGIN: 'https://admin.example.test',
    RESEND_API_KEY: 'configured',
    EMAIL_FROM: 'accounts@example.test',
    CRON_SECRET: 'c'.repeat(40),
    STOREFRONT_ENCRYPTION_SECRET: 'd'.repeat(40),
    VERCEL: '1',
  };
  expect(() => parseEnvironment(values)).not.toThrow();
  expect(() =>
    parseEnvironment({ ...values, STOREFRONT_ENCRYPTION_SECRET: undefined }),
  ).toThrow();
  expect(() =>
    parseEnvironment({
      ...values,
      STOREFRONT_ENCRYPTION_SECRET: values.ADMIN_AUTH_SECRET,
    }),
  ).toThrow();
  expect(() =>
    parseEnvironment({
      ...values,
      ADMIN_AUTH_SECRET: values.BETTER_AUTH_SECRET,
    }),
  ).toThrow();
  expect(() =>
    parseEnvironment({ ...values, ADMIN_ORIGIN: 'http://localhost:5173' }),
  ).toThrow();
  expect(() =>
    parseEnvironment({ ...values, CRON_SECRET: undefined }),
  ).toThrow();
});

test('Silverstreak invitation, delivery details, order placement, cancellation, and sign-out work through SSR', async ({
  page,
}) => {
  const actor = { ...owner, name: 'Owner', admin: true, globalAdmin: true };
  const ops = operations(networkDatabase(db, silverId, owner.id), actor);
  const market = await ops.createMarket({
    name: 'Silverstreak test market',
    address: '100 Market Street, Ojai, CA',
    timezone: 'America/Los_Angeles',
  });
  const farm = await ops.createFarm({
    name: 'Test grower',
    location: 'Ojai',
    contactPhone: '',
    notes: '',
    active: true,
  });
  const produce = await ops.createProduce({
    name: 'Fresh Silverstreak carrots',
    description: 'Market carrots',
    category: 'Vegetables',
    farmId: farm.id,
    unit: 'bunch',
  });
  const now = Date.now();
  const run = await ops.scheduleRun({
    marketId: market.id,
    startsAt: new Date(now + 86400000).toISOString(),
    endsAt: new Date(now + 90000000).toISOString(),
    cutoffAt: new Date(now + 3600000).toISOString(),
    deliveryStartAt: new Date(now + 86400000).toISOString(),
    deliveryEndAt: new Date(now + 90000000).toISOString(),
    deliveryFeeCents: 500,
  });
  await ops.saveInventory({
    runId: run.id,
    produceId: produce.id,
    priceCents: 350,
    quantity: 10,
    active: true,
    repeat: false,
  });
  const fruits = ['Silverstreak apples', 'Silverstreak pears'];
  for (const name of fruits) {
    const fruit = await ops.createProduce({
      name,
      description: '',
      category: 'Fruit',
      farmId: farm.id,
      unit: 'lb',
    });
    await ops.saveInventory({
      runId: run.id,
      produceId: fruit.id,
      priceCents: 350,
      quantity: 0.25,
      active: true,
      repeat: false,
    });
  }
  const customerEmail = `shopper-${randomUUID()}@example.test`;
  const token = await invitation(customerEmail);
  await page.goto(silverOrigin + '/account?invite=' + token);
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue(
    customerEmail,
  );
  await page.getByLabel('Name', { exact: true }).fill('Silverstreak Shopper');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page
    .getByRole('button', { name: 'Create account', exact: true })
    .click();
  await expect(page).toHaveURL(silverOrigin + '/order');
  await page.locator('.profile-menu summary').click();
  await page.getByRole('link', { name: 'Manage account', exact: true }).click();
  await page.getByLabel('Phone', { exact: true }).fill('8055550123');
  await page
    .getByLabel('Street address', { exact: true })
    .fill('25 Main Street');
  await page.getByLabel('City', { exact: true }).fill('Ojai');
  await page.getByLabel('ZIP code', { exact: true }).fill('93023');
  await page
    .getByRole('button', { name: 'Save delivery details', exact: true })
    .click();
  await expect(page.getByRole('status')).toHaveText(
    'Your delivery details have been saved.',
  );
  await page.goto(silverOrigin + '/order?market=' + run.id);
  const increase = page.getByRole('button', {
    name: 'Increase quantity for Fresh Silverstreak carrots',
  });
  await increase.click();
  await increase.click();
  await page.getByRole('button', { name: 'Review order', exact: true }).click();
  const receipt = page.getByRole('table', { name: 'Itemized order' });
  await expect(
    receipt.getByRole('row', { name: /Fresh Silverstreak carrots.*2.*\$7.00/ }),
  ).toBeVisible();
  await expect(
    receipt.getByRole('row', { name: /Delivery fee.*\$5.00/ }),
  ).toBeVisible();
  await expect(
    receipt.getByRole('row', { name: /Estimated total.*\$12.00/ }),
  ).toBeVisible();
  await expect(page.locator('.order-review')).toContainText('25 Main Street');
  expect(
    await db.select().from(orders).where(eq(orders.runId, run.id)),
  ).toHaveLength(0);
  await page.getByRole('button', { name: 'Edit order', exact: true }).click();
  await expect(
    page.getByRole('spinbutton', {
      name: 'Quantity for Fresh Silverstreak carrots',
    }),
  ).toHaveValue('2');
  for (const name of fruits) {
    const add = page.getByRole('button', {
      name: 'Increase quantity for ' + name,
    });
    await add.click();
    await expect(add).toBeDisabled();
  }
  // Each 87.5-cent line rounds separately on the live slip and at checkout.
  await expect(receipt).toContainText('$13.76');
  await page.getByRole('button', { name: 'Review order', exact: true }).click();
  await expect(receipt).toContainText('$13.76');
  const confirm = page.getByRole('button', {
    name: 'Confirm and place order',
    exact: true,
  });
  await ops.saveInventory({
    runId: run.id,
    produceId: produce.id,
    priceCents: 600,
    quantity: 2,
    active: true,
    repeat: false,
  });
  await confirm.click();
  await expect(page.getByRole('alert')).toContainText(
    'Prices or delivery details changed',
  );
  await expect(receipt).toContainText('$18.76');
  expect(
    await db.select().from(orders).where(eq(orders.runId, run.id)),
  ).toHaveLength(0);
  const retry = await page.locator('.order-review').evaluate((form) => {
    const payload: Record<string, string> = {};
    new FormData(form as HTMLFormElement).forEach((value, key) => {
      payload[key] = String(value);
    });
    return payload;
  });
  await confirm.click();
  await expect(page).toHaveURL(/\/orders\?placed=[0-9a-f-]+$/);
  await expect(page.getByRole('status')).toContainText('is placed.');
  const placedUrl = page.url();
  const replay = await page.request.post(silverOrigin + '/order', {
    headers: { Origin: silverOrigin },
    form: { ...retry, intent: 'place' },
  });
  expect(replay.url()).toBe(placedUrl);
  expect(
    await db.select().from(orders).where(eq(orders.runId, run.id)),
  ).toHaveLength(1);
  await page.locator('.order-card > summary').click();
  await expect(
    page.getByText('Estimated total: $18.76', { exact: true }),
  ).toBeVisible();
  await expect(page.locator('.order-card')).toContainText(
    '0.25 lb Silverstreak apples',
  );
  page.once('dialog', (dialog) => void dialog.accept());
  await page.getByRole('button', { name: 'Cancel order', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText(
    'Your order has been cancelled.',
  );
  await expect(page.locator('.order-card')).toHaveCount(0);
  await page.getByLabel('Show cancelled orders').check();
  await expect(page.locator('.order-card')).toHaveCount(1);
  await expect(page.locator('.order-card')).toContainText('cancelled');
  await page.getByLabel('Show cancelled orders').uncheck();
  await expect(page.locator('.order-card')).toHaveCount(0);
  const [cancelledOrder] = await db
    .select()
    .from(orders)
    .where(eq(orders.runId, run.id));
  const membership = and(
    eq(networkMemberships.networkId, silverId),
    eq(networkMemberships.userId, cancelledOrder!.customerId),
  );
  await db
    .update(networkMemberships)
    .set({ role: 'network_admin' })
    .where(membership);
  await page.goto(silverOrigin + '/admin/orders');
  const adminOrder = page
    .locator('.order-row')
    .filter({ hasText: cancelledOrder!.id.slice(0, 8) });
  await expect(adminOrder).toHaveCount(0);
  await page.getByLabel('Show cancelled orders').check();
  await expect(adminOrder).toHaveCount(1);
  await page.getByLabel('Show cancelled orders').uncheck();
  await expect(adminOrder).toHaveCount(0);
  await db.update(networkMemberships).set({ role: 'member' }).where(membership);
  await page.goto(silverOrigin + '/account');
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(page).toHaveURL(silverOrigin + '/');
  await page.goto(silverOrigin + '/account');
  await expect(
    page.getByRole('heading', { name: 'Welcome back.' }),
  ).toBeVisible();
  await page.getByLabel('Email', { exact: true }).fill(customerEmail);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(silverOrigin + '/order');
  const forged = await page.request.post(silverOrigin + '/account', {
    headers: { Origin: 'https://untrusted.example' },
    form: { intent: 'signout' },
  });
  expect(forged.status()).toBe(403);
});

test('existing customers add driver access, finish setup and retain suspensions', async ({
  page,
}) => {
  const email = `add-driver-${randomUUID()}@example.test`;
  const signup = await page.request.post(
    silverOrigin + '/api/auth/sign-up/email',
    {
      headers: {
        Origin: silverOrigin,
        'x-invite-token': await invitation(email),
      },
      data: { email, password, name: 'New Driver' },
    },
  );
  expect(signup.status()).toBe(200);
  const { user } = await signup.json();
  await page.request.post(silverOrigin + '/api/auth/sign-out', {
    headers: { Origin: silverOrigin },
    data: {},
  });
  const invite = await invitation(email, silverId, 'driver');
  await page.goto(silverOrigin + '/account?invite=' + invite);
  await expect(
    page.getByRole('link', { name: 'Sign in to add access' }),
  ).toBeVisible();
  await page.getByLabel('Name', { exact: true }).fill('New Driver');
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByRole('status')).toContainText(
    'Sign in with your existing account',
  );
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await expect(page.getByLabel('Email', { exact: true })).toHaveValue(email);
  await page.getByRole('link', { name: 'Sign in', exact: true }).click();
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page).toHaveURL(/account#driver-profile-heading/);
  await expect(page.getByRole('tab', { name: 'Driver' })).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await page.goto(silverOrigin + '/driver');
  await expect(
    page.getByText(/Add your driver phone number and vehicle/),
  ).toBeVisible();
  await page.getByLabel('Driver phone').fill('8055550191');
  await page.getByLabel('Vehicle').fill('Van');
  await page.getByRole('button', { name: 'Save driver profile' }).click();
  await expect(page.getByRole('status')).toContainText(
    'driver profile has been saved',
  );
  await page.getByRole('link', { name: 'Open driver dashboard' }).click();
  await expect(
    page.getByRole('heading', { name: 'No active trip' }),
  ).toBeVisible();
  await db
    .update(driverProfiles)
    .set({ status: 'suspended' })
    .where(
      and(
        eq(driverProfiles.userId, user.id),
        eq(driverProfiles.networkId, silverId),
      ),
    );
  const again = await invitation(email, silverId, 'driver');
  await page.goto(silverOrigin + '/account?invite=' + again);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page.getByRole('alert')).toContainText('administrator review');
  const [saved] = await db
    .select()
    .from(invitations)
    .where(
      eq(
        invitations.tokenHash,
        createHash('sha256').update(again).digest('hex'),
      ),
    );
  expect(saved!.usedAt).toBeNull();
  const current = (
    await (await page.request.get(silverOrigin + '/trpc/me')).json()
  ).result.data;
  expect(current.driver.status).toBe('suspended');
  expect(current.customer).toBeTruthy();
});

// The storefront test server has no mail provider. Capture a real reset
// callback through a local mail stub using the same auth scope and database.
async function resetLink(email: string, redirectTo: string, invite?: string) {
  const { createAuth } = await import('@market/core/auth');
  const auth = createAuth(db, {
    secret: randomBytes(32).toString('hex'),
    networkId: silverId,
    surface: 'business',
    baseURL: silverOrigin,
    webOrigin: silverOrigin,
    appName: 'Silverstreak',
    emailFrom: 'shop@example.test',
    resendKey: 'local-stub',
  });
  const originalFetch = globalThis.fetch;
  let link = '';
  try {
    globalThis.fetch = async (url, options) => {
      expect(String(url)).toBe('https://api.resend.com/emails');
      link = JSON.parse(String(options?.body)).text.split('\n\n')[1];
      return Response.json({ id: randomUUID() });
    };
    const sent = await auth.handler(
      new Request(silverOrigin + '/api/auth/request-password-reset', {
        method: 'POST',
        headers: {
          origin: silverOrigin,
          'content-type': 'application/json',
          ...(invite ? { 'x-invite-token': invite } : {}),
          'x-md-client-ip': '192.0.2.79',
        },
        body: JSON.stringify({ email, redirectTo }),
      }),
    );
    expect(sent.status).toBe(200);
  } finally {
    globalThis.fetch = originalFetch;
  }
  expect(link).toBeTruthy();
  return link;
}

test('Silverstreak account tabs preserve edits and let a customer reset their password', async ({
  page,
}) => {
  const email = `shopper-${randomUUID()}@example.test`;
  const signup = await page.request.post(
    silverOrigin + '/api/auth/sign-up/email',
    {
      headers: {
        Origin: silverOrigin,
        'x-invite-token': await invitation(email),
      },
      data: { email, password, name: 'Silver Shopper' },
    },
  );
  expect(signup.status()).toBe(200);
  await page.goto(silverOrigin + '/account');
  const delivery = page.getByRole('tab', { name: 'Delivery' });
  const security = page.getByRole('tab', { name: 'Password' });
  await expect(page.getByRole('tab', { name: 'Driver' })).toHaveCount(0);
  await expect(delivery).toHaveAttribute('aria-selected', 'true');
  const street = page.getByLabel('Street address');
  await street.fill('25 Main Street');
  await delivery.press('ArrowRight');
  await expect(security).toBeFocused();
  await expect(street).toBeHidden();
  await security.press('Home');
  await expect(street).toHaveValue('25 Main Street');
  await security.click();
  await page.reload();
  await expect(security).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText(email);
  await expect(
    page.getByRole('button', { name: 'Send another link' }),
  ).toBeVisible();

  const link = await resetLink(email, silverOrigin + '/account');
  await page.goto(link);
  await page.getByRole('button', { name: 'Show new password' }).click();
  await expect(
    page.getByLabel('New password', { exact: true }),
  ).toHaveAttribute('type', 'text');
  await expect(page.getByLabel('Confirm new password')).toHaveAttribute(
    'type',
    'password',
  );
  await page.getByRole('button', { name: 'Hide new password' }).click();
  const newPassword = password + '!';
  const submit = page.getByRole('button', { name: 'Reset password' });
  const fill = async (confirm: string) => {
    await page.getByLabel('New password', { exact: true }).fill(newPassword);
    await page.getByLabel('Confirm new password').fill(confirm);
    await submit.click();
  };
  await fill(password);
  await expect(page.getByRole('alert')).toContainText('don’t match');
  await fill(newPassword);
  await expect(page.getByRole('status')).toContainText(
    'Your password has been reset',
  );
  await expect(security).toHaveAttribute('aria-selected', 'true');
  await page.goto(link);
  await expect(page.getByRole('alert')).toContainText('invalid or expired');
  await expect(security).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.goto(silverOrigin + '/account');
  await page.getByLabel('Email', { exact: true }).fill(email);
  await page.getByLabel('Password', { exact: true }).fill(newPassword);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).toHaveURL(silverOrigin + '/order');
});

test('password recovery resumes a pending invitation before granting access', async ({
  page,
}) => {
  const email = `recover-${randomUUID()}@example.test`;
  const person = await bootstrapGlobalAdmin(db, email, password);
  await db.delete(userRoles).where(eq(userRoles.userId, person.id));
  const invite = await invitation(email, silverId, 'driver');
  await page.goto(silverOrigin + '/account?invite=' + invite);
  await page.getByRole('link', { name: 'Forgot password?' }).click();
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText(
    'a password reset link has been sent',
  );
  const pending = (
    await page.context().cookies(silverOrigin + '/account')
  ).find((cookie) => cookie.name.startsWith('pending-invitation-'))!;
  expect(pending.httpOnly).toBe(true);
  expect(pending.path).toBe('/account');
  const redirectTo =
    silverOrigin +
    '/account?resume=' +
    pending.name.slice('pending-invitation-'.length);
  const link = await resetLink(email, redirectTo, invite);
  expect(link).not.toContain(invite);
  await page.goto(link);
  await page.getByLabel('New password', { exact: true }).fill(password + '!');
  await page.getByLabel('Confirm new password').fill(password + '!');
  await page.getByRole('button', { name: 'Reset password' }).click();
  await expect(page).toHaveURL(silverOrigin + '/account?invite=' + invite);
  const membership = () =>
    db
      .select()
      .from(networkMemberships)
      .where(
        and(
          eq(networkMemberships.userId, person.id),
          eq(networkMemberships.networkId, silverId),
        ),
      );
  expect(await membership()).toHaveLength(0);
  await page.getByRole('button', { name: 'Accept invitation' }).click();
  await expect(page).toHaveURL(/account#driver-profile-heading/);
  expect(await membership()).toHaveLength(1);
});

test('an existing account joins Silverstreak without copying another business’s delivery profile', async ({
  page,
}) => {
  const customerEmail = `partner-shopper-${randomUUID()}@example.test`;
  const partner = await requests.newContext({
    baseURL: businessOrigin,
    extraHTTPHeaders: {
      'X-Network-Id': partnerId,
      Origin: 'http://localhost:4333',
    },
  });
  try {
    const token = await invitation(customerEmail, partnerId);
    const signup = await partner.post('/api/auth/sign-up/email', {
      headers: { 'X-Invite-Token': token },
      data: { email: customerEmail, name: 'Partner Shopper', password },
    });
    expect(signup.status(), await signup.text()).toBe(200);
    const saved = await partner.post('/trpc/profile.save', {
      data: {
        name: 'Partner Shopper',
        phone: '7075550123',
        street: '55 Other Street',
        city: 'Sonoma',
        region: 'CA',
        postalCode: '95476',
        deliveryNotes: 'Partner only',
      },
    });
    expect(saved.status(), await saved.text()).toBe(200);
    await page.goto(silverOrigin + '/account');
    await page.getByLabel('Email', { exact: true }).fill(customerEmail);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(page.getByRole('alert')).toHaveText(
      'This account does not have access to Silverstreak yet. Use your invitation to join.',
    );
    const silverInvite = await invitation(customerEmail);
    await page.goto(silverOrigin + '/account?invite=' + silverInvite);
    await page
      .getByRole('button', { name: 'Accept invitation', exact: true })
      .click();
    await expect(page).toHaveURL(silverOrigin + '/order');
    await page.goto(silverOrigin + '/account');
    await expect(
      page.getByLabel('Street address', { exact: true }),
    ).toHaveValue('');
    await expect(
      page.getByLabel('Delivery notes', { exact: true }),
    ).toHaveValue('');
    const original = (await (await partner.get('/trpc/me')).json()).result.data;
    expect(original.customer.street).toBe('55 Other Street');
    expect(original.customer.deliveryNotes).toBe('Partner only');
  } finally {
    await partner.dispose();
  }
});

test('administrator email settings remain encrypted and produce business-specific account links', async () => {
  const { networks } = await import('@market/db');
  const { networkEmailConfig } = await import('@market/core/networks');
  const businessSecret = 'e2e-only-secret-never-use-in-production-123456789';
  const records: { id: string; origin: string; key: string }[] = [];
  for (const label of ['a', 'b']) {
    const origin = `https://business-${label}.example.test`;
    const result = await mutation(admin, 'networks.create', {
      name: `Email business ${label}`,
      slug: `email-${label}-${randomUUID()}`,
      frontendOrigin: origin,
    });
    expect(result.status()).toBe(200);
    const record = (await result.json()).result.data;
    const key = `isolated-provider-key-${label}`;
    const response = await mutation(admin, 'networks.update', {
      networkId: record.id,
      settings: {
        emailKey: key,
        emailFrom: `accounts-${label}@example.test`,
        supportEmail: `legacy-${label}@example.test`,
        emailReplyTo: label === 'b' ? 'replies-b@example.test' : null,
      },
    });
    expect(response.status()).toBe(200);
    const settings = (await response.json()).result.data;
    expect(settings.hasEmailKey).toBe(true);
    expect(settings).not.toHaveProperty('emailKeyEncrypted');
    expect(settings).not.toHaveProperty('branding');
    expect(JSON.stringify(settings)).not.toContain(key);
    const [stored] = await db
      .select({ encrypted: networks.emailKeyEncrypted })
      .from(networks)
      .where(eq(networks.id, record.id));
    expect(stored!.encrypted).toBeTruthy();
    expect(stored!.encrypted).not.toContain(key);
    const decoded = await networkEmailConfig(db, record.id, {
      secret: businessSecret,
    });
    expect(decoded.resendKey).toBe(key);
    records.push({ id: record.id, origin, key });
  }
  const { createRequire } = await import('node:module');
  createRequire(new URL('../../packages/core/package.json', import.meta.url))(
    'fastify',
  );
  const { createServer } = await import('@market/core/server');
  const server = await createServer(
    db,
    {
      secret: businessSecret,
      storefrontEncryptionSecret:
        'only-for-tests-independent-platform-key-0123456789',
      adminSecret: 'e2e-admin-only-secret-not-for-production-123456789',
      adminOrigin,
      resendKey: 'platform-provider-key',
      emailFrom: 'platform@example.test',
    },
    registerMcp,
  );
  const originalFetch = globalThis.fetch;
  const messages: {
    from: string;
    subject: string;
    reply_to: string;
    text: string;
    to: string;
  }[] = [];
  const keys: string[] = [];
  let failEmail = false;
  globalThis.fetch = async (url, options) => {
    expect(String(url)).toBe('https://api.resend.com/emails');
    messages.push(JSON.parse(String(options?.body)));
    keys.push(new Headers(options?.headers).get('authorization') || '');
    return Response.json(
      { id: randomUUID() },
      { status: failEmail ? 503 : 200 },
    );
  };
  try {
    const member = await bootstrapGlobalAdmin(
      db,
      `recovery-${randomUUID()}@example.test`,
      password,
    );
    await db.delete(userRoles).where(eq(userRoles.userId, member.id));
    for (const record of records) {
      const unrelated = await server.inject({
        method: 'POST',
        url: '/api/auth/request-password-reset',
        headers: { origin: record.origin, 'x-network-id': record.id },
        payload: { email, redirectTo: record.origin + '/account' },
      });
      expect(unrelated.statusCode).toBe(200);
      expect(messages.some((message) => message.to === email)).toBe(false);
      await db.insert(networkMemberships).values({
        networkId: record.id,
        userId: member.id,
        role: 'network_admin',
      });
      const response = await server.inject({
        method: 'POST',
        url: '/api/auth/request-password-reset',
        headers: { origin: record.origin, 'x-network-id': record.id },
        payload: {
          email: member.email,
          redirectTo: record.origin + '/account',
        },
      });
      expect(response.statusCode, response.body).toBe(200);
      const link = new URL(messages.at(-1)!.text.split('\n\n')[1]!);
      expect(link.origin).toBe(record.origin);
      expect(link.searchParams.has('network')).toBe(false);
      expect(keys.at(-1)).toBe('Bearer platform-provider-key');
      expect(response.json()).toEqual(unrelated.json());
    }
    expect(messages[0]!.from).toContain('accounts-a@example.test');
    expect(messages[1]!.from).toContain('accounts-b@example.test');
    expect(messages[0]!.reply_to).toBe('accounts-a@example.test');
    expect(messages[1]!.reply_to).toBe('replies-b@example.test');
    const first = records[0]!,
      second = records[1]!;
    const scoped = '/networks/' + first.id + '/oauth/auth';
    const assisted = await server.inject({
      method: 'POST',
      url: scoped + '/request-password-reset',
      headers: { origin: first.origin },
      payload: {
        email: member.email,
        redirectTo: first.origin + '/oauth/networks/' + first.id + '/login',
      },
    });
    expect(assisted.statusCode, assisted.body).toBe(200);
    const tenantMail = messages.at(-1)!;
    expect(tenantMail.subject).toBe('Reset your Email business a password');
    expect(tenantMail.from).toContain('accounts-a@example.test');
    expect(tenantMail.reply_to).toBe('accounts-a@example.test');
    expect(tenantMail.text).toContain(
      first.origin + scoped + '/reset-password/',
    );
    expect(keys.at(-1)).toBe('Bearer platform-provider-key');
    const token = new URL(messages[0]!.text.split('\n\n')[1]!).pathname
      .split('/')
      .at(-1);
    for (const [surface, record] of [
      ['/api/auth', second],
      [scoped, first],
      ['/api/auth', first],
    ] as const) {
      const result = await server.inject({
        method: 'POST',
        url: surface + '/reset-password',
        headers: { origin: record.origin, 'x-network-id': record.id },
        payload: { token, newPassword: password + '!' },
      });
      expect(result.statusCode, result.body).toBe(
        surface === '/api/auth' && record === first ? 200 : 400,
      );
    }
    const reset = await server.inject({
      method: 'POST',
      url: '/admin/auth/request-password-reset',
      remoteAddress: '192.0.2.77',
      headers: { origin: adminOrigin },
      payload: { email, redirectTo: adminOrigin + '/' },
    });
    expect(reset.statusCode, reset.body).toBe(200);
    const adminLink = new URL(messages.at(-1)!.text.split('\n\n')[1]!);
    expect(adminLink.origin).toBe(adminOrigin);
    expect(adminLink.pathname).toMatch(/^\/admin\/auth\/reset-password\//);
    expect(keys.at(-1)).toBe('Bearer platform-provider-key');

    const [record] = records;
    const headers = { origin: record!.origin, 'x-network-id': record!.id };
    const inviteRequest = {
      method: 'POST' as const,
      url: '/trpc/admin.emailInvite',
      headers,
      payload: { email: `invite-${randomUUID()}@example.test`, role: 'driver' },
    };
    const messageCount = messages.length;
    expect((await server.inject(inviteRequest)).statusCode).toBe(401);
    expect(messages).toHaveLength(messageCount);
    const signIn = await server.inject({
      method: 'POST',
      url: '/api/auth/sign-in/email',
      headers,
      payload: { email, password },
    });
    expect(signIn.statusCode, signIn.body).toBe(200);
    const authenticatedInvite = {
      ...inviteRequest,
      cookies: Object.fromEntries(
        signIn.cookies.map(({ name, value }) => [name, value]),
      ),
    };
    const sent = await server.inject(authenticatedInvite);
    expect(sent.statusCode, sent.body).toBe(200);
    const invitation = sent.json().result.data;
    expect(invitation).toMatchObject({
      ...inviteRequest.payload,
      emailStatus: 'accepted',
    });
    expect(invitation).not.toHaveProperty('token');
    expect(keys.at(-1)).toBe('Bearer ' + record!.key);
    expect(messages.at(-1)!.to).toBe(inviteRequest.payload.email);
    expect(messages.at(-1)!.reply_to).toBe('accounts-a@example.test');
    const link = new URL(messages.at(-1)!.text.split('\n\n')[1]!);
    expect(link.origin).toBe(record!.origin);
    expect(link.pathname).toBe('/account');
    const [saved] = await db
      .select()
      .from(invitations)
      .where(eq(invitations.id, invitation.id));
    expect(saved).toMatchObject({
      networkId: record!.id,
      tokenHash: createHash('sha256')
        .update(link.searchParams.get('invite')!)
        .digest('hex'),
      revokedAt: null,
    });

    const pending = await bootstrapGlobalAdmin(
      db,
      inviteRequest.payload.email,
      password,
    );
    await db.delete(userRoles).where(eq(userRoles.userId, pending.id));
    const pendingReset = {
      method: 'POST' as const,
      url: '/api/auth/request-password-reset',
      remoteAddress: '192.0.2.78',
      headers,
      payload: {
        email: pending.email,
        redirectTo: record!.origin + '/account',
      },
    };
    const beforeReset = messages.length;
    expect((await server.inject(pendingReset)).statusCode).toBe(200);
    expect(messages).toHaveLength(beforeReset);
    const withInvite = await server.inject({
      ...pendingReset,
      headers: {
        ...headers,
        'x-invite-token': link.searchParams.get('invite')!,
      },
    });
    expect(withInvite.statusCode, withInvite.body).toBe(200);
    expect(messages).toHaveLength(beforeReset + 1);
    expect(keys.at(-1)).toBe('Bearer platform-provider-key');
    await db
      .update(networks)
      .set({ emailFrom: null })
      .where(eq(networks.id, second.id));
    const unconfigured = await server.inject({
      ...pendingReset,
      headers: { origin: second.origin, 'x-network-id': second.id },
      payload: { email: member.email, redirectTo: second.origin + '/account' },
    });
    expect(unconfigured.statusCode).toBe(503);
    expect(messages).toHaveLength(beforeReset + 1);

    failEmail = true;
    const failedEmail = `invite-failed-${randomUUID()}@example.test`;
    const failed = await server.inject({
      ...authenticatedInvite,
      payload: { ...inviteRequest.payload, email: failedEmail },
    });
    // tRPC maps provider failures to an actionable response for the form.
    expect(failed.statusCode, failed.body).toBe(502);
    const [revoked] = await db
      .select()
      .from(invitations)
      .where(eq(invitations.email, failedEmail));
    expect(revoked?.revokedAt).toBeInstanceOf(Date);
  } finally {
    globalThis.fetch = originalFetch;
    await server.close();
  }
});

test('administrator frontend forwards only admin routes to its configured backend', async () => {
  const { default: proxy } = await import('../../apps/admin/proxy');
  const previous = process.env.MARKET_API_ORIGIN;
  try {
    process.env.MARKET_API_ORIGIN = 'https://api.example.test';
    for (const path of [
      '/admin/trpc/me?batch=1',
      '/admin/auth/sign-in/email',
      '/mcp',
      '/oauth/auth/sign-in/email',
      '/.well-known/oauth-protected-resource/mcp',
      '/.well-known/oauth-authorization-server/oauth/auth',
      `/networks/${silverId}/oauth/auth/oauth2/token`,
      `/.well-known/oauth-authorization-server/networks/${silverId}/oauth/auth`,
    ]) {
      const response = proxy(new Request('https://admin.example.test' + path));
      expect(response.headers.get('x-middleware-rewrite')).toBe(
        'https://api.example.test' + path,
      );
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    const unrelated = proxy(
      new Request('https://admin.example.test/trpc/networks.list'),
    );
    expect(unrelated.headers.get('x-middleware-next')).toBe('1');
    for (const invalid of [
      '',
      'https://admin.example.test',
      'https://api.example.test/nested',
      'file:///tmp/backend',
      'https://user:password@api.example.test',
    ]) {
      process.env.MARKET_API_ORIGIN = invalid;
      expect(
        proxy(new Request('https://admin.example.test/admin/trpc/me')).status,
      ).toBe(503);
    }
  } finally {
    if (previous === undefined) delete process.env.MARKET_API_ORIGIN;
    else process.env.MARKET_API_ORIGIN = previous;
  }
});

test('Silverstreak administrators manage business pages and OAuth setup', async ({
  page,
}) => {
  await page.goto(silverOrigin + '/mcp');
  await expect(page).toHaveURL(silverOrigin + '/account');
  const customer = await requests.newContext({ baseURL: silverOrigin });
  const business = await requests.newContext({ baseURL: businessOrigin });
  try {
    const customerEmail = `mcp-admin-${randomUUID()}@example.test`;
    const invite = await invitation(customerEmail);
    const signup = await customer.post('/api/auth/sign-up/email', {
      headers: { Origin: silverOrigin, 'x-invite-token': invite },
      data: { name: 'MCP Operator', email: customerEmail, password },
    });
    expect(signup.status(), await signup.text()).toBe(200);
    const person = (await signup.json()).user;
    await page.context().addCookies((await customer.storageState()).cookies);
    for (const section of [
      'orders',
      'drivers',
      'users',
      'farms',
      'produce',
      'markets',
      'inventory',
      'jobs',
    ]) {
      expect((await customer.get('/admin/' + section)).status()).toBe(403);
    }
    const forbiddenUsers = await page.request.get(
      businessOrigin + '/trpc/admin.users',
      { headers: { 'X-Network-Id': silverId, Origin: silverOrigin } },
    );
    expect(forbiddenUsers.status()).toBe(403);
    const networkOrders = await page.request.get(
      businessOrigin + '/trpc/orders.list',
      {
        headers: { 'X-Network-Id': silverId, Origin: silverOrigin },
        params: { input: JSON.stringify({ scope: 'network' }) },
      },
    );
    expect(networkOrders.status()).toBe(403);
    const personalOrders = await page.request.get(
      businessOrigin + '/trpc/orders.list',
      { headers: { 'X-Network-Id': silverId, Origin: silverOrigin } },
    );
    expect(personalOrders.status()).toBe(200);
    expect((await personalOrders.json()).result.data).toEqual([]);

    expect((await customer.get('/mcp')).status()).toBe(403);
    expect(
      (
        await customer.post('/mcp', {
          headers: { Origin: silverOrigin },
          form: { intent: 'create', name: 'Denied token' },
        })
      ).status(),
    ).toBe(403);
    await db
      .update(networkMemberships)
      .set({ role: 'network_admin' })
      .where(
        and(
          eq(networkMemberships.networkId, silverId),
          eq(networkMemberships.userId, person.id),
        ),
      );
    await page.goto(silverOrigin + '/account');
    await page.locator('.profile-menu summary').click();
    await page.getByRole('link', { name: 'Admin', exact: true }).click();
    await expect(page).toHaveURL(silverOrigin + '/admin/orders');
    const tabs = page.getByRole('navigation', {
      name: 'Business administration',
    });
    await expect(tabs.getByRole('link')).toHaveCount(8);
    await expect(tabs.getByRole('link', { name: 'Drivers' })).toHaveCount(0);
    await tabs.getByRole('link', { name: 'Farms', exact: true }).click();
    const forgedFarm = await customer.post('/admin/farms', {
      headers: { Origin: 'https://untrusted.example' },
      form: {
        intent: 'farm',
        name: 'Forged farm',
        location: 'Ojai',
        active: 'on',
      },
    });
    expect(forgedFarm.status()).toBe(403);
    await page.getByRole('link', { name: 'Add farm', exact: true }).click();
    const addFarm = page.getByRole('form', { name: 'Add farm', exact: true });
    await addFarm.getByLabel('Farm name', { exact: true }).fill('UI grower');
    await addFarm.getByLabel('Location', { exact: true }).fill('Ojai');
    await addFarm
      .getByRole('button', { name: 'Add farm', exact: true })
      .click();
    await expect(page.getByRole('status')).toContainText('UI grower saved.');
    const grower = page
      .locator('.farm-row summary')
      .filter({ hasText: 'UI grower' });
    await expect(grower).toContainText('Ojai');
    const editFarm = page.getByRole('form', {
      name: 'Edit UI grower',
      exact: true,
    });
    await editFarm.getByLabel('Location', { exact: true }).fill('Ojai Valley');
    await editFarm
      .getByRole('button', { name: 'Save farm', exact: true })
      .click();
    await expect(grower).toContainText('Ojai Valley');
    const emptyFarm = await operations(
      networkDatabase(db, silverId, owner.id),
      {
        ...owner,
        name: 'Owner',
        admin: true,
        globalAdmin: true,
      },
    ).createFarm({
      name: 'UI empty grower',
      location: 'Ojai',
      contactPhone: '',
      notes: '',
      active: true,
    });
    await tabs.getByRole('link', { name: 'Produce', exact: true }).click();
    await page.getByText('Add produce', { exact: true }).first().click();
    const addProduce = page.getByRole('form', {
      name: 'Add produce',
      exact: true,
    });
    await addProduce
      .getByLabel('Produce name', { exact: true })
      .fill('UI carrots');
    await addProduce
      .getByLabel('Farm', { exact: true })
      .selectOption({ label: 'UI grower' });
    await addProduce
      .getByRole('button', { name: 'Add produce', exact: true })
      .click();
    const carrots = page
      .locator('.produce-row')
      .filter({ hasText: 'UI carrots' });
    await expect(carrots.locator('summary')).toContainText('UI grower');
    await expect(carrots.locator('summary')).toContainText('Vegetables');
    const farmFilter = page.getByRole('search', { name: 'Filter produce' });
    await farmFilter
      .getByLabel('Filter by farm')
      .selectOption({ label: 'UI grower' });
    await expect(page).toHaveURL(/farmId=[a-f0-9-]+/);
    const selectedFarmId = await farmFilter
      .getByLabel('Filter by farm')
      .inputValue();
    expect(new URL(page.url()).searchParams.get('farmId')).toBe(selectedFarmId);
    await page.reload();
    await expect(farmFilter.getByLabel('Filter by farm')).toHaveValue(
      selectedFarmId,
    );
    const filtered = await page.request.get(
      silverOrigin + '/trpc/produce.list',
      {
        params: {
          input: JSON.stringify({
            farmId: selectedFarmId,
            search: 'UI carrots',
            category: 'Vegetables',
          }),
        },
      },
    );
    expect(filtered.status()).toBe(200);
    expect((await filtered.json()).result.data).toMatchObject([
      { name: 'UI carrots', farm: { id: selectedFarmId } },
    ]);
    const missingFarm = await page.request.get(
      silverOrigin + '/trpc/produce.list',
      {
        params: { input: JSON.stringify({ farmId: randomUUID() }) },
      },
    );
    expect((await missingFarm.json()).result.data).toEqual([]);
    const invalidFarm = await page.request.get(
      silverOrigin + '/trpc/produce.list',
      {
        params: { input: JSON.stringify({ farmId: 'invalid' }) },
      },
    );
    expect(invalidFarm.status()).toBe(400);
    await farmFilter.getByLabel('Filter by farm').selectOption(emptyFarm.id);
    await expect(
      page.getByText('No produce for this farm.', { exact: true }),
    ).toBeVisible();
    await expect(carrots).toHaveCount(0);
    await page
      .getByRole('link', { name: 'Clear filters', exact: true })
      .click();
    await expect(page).toHaveURL(silverOrigin + '/admin/produce');
    await farmFilter.getByRole('searchbox').fill('UI carrots');
    await farmFilter.getByRole('button', { name: 'Search' }).click();
    await expect(carrots.locator('summary')).toBeVisible();
    await carrots.locator('summary').click();
    const imageEditor = page.getByRole('form', {
      name: 'Image for UI carrots',
      exact: true,
    });
    await imageEditor.getByLabel('Image file', { exact: true }).setInputFiles({
      name: 'carrots.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/lRkAAAAASUVORK5CYII=',
        'base64',
      ),
    });
    await expect(imageEditor.getByRole('img')).toHaveAttribute('src', /^blob:/);
    await imageEditor
      .getByRole('button', { name: 'Save image', exact: true })
      .click();
    await expect(imageEditor.getByRole('alert')).toHaveText(
      'Image uploads are not configured.',
    );
    const assetId = randomUUID();
    const uploadId = randomUUID();
    await page.route(
      `https://imagedelivery.net/test/${uploadId}/thumbnail`,
      (route) =>
        route.fulfill({
          contentType: 'image/png',
          path: 'apps/silverstreak/public/favicon.png',
        }),
    );
    await page.route('**/trpc/assets.createUpload?*', (route) =>
      route.fulfill({
        json: [
          {
            result: {
              data: {
                cloudflareImageId: uploadId,
                uploadUrl: `https://upload.imagedelivery.net/test/${uploadId}`,
                expiresAt: new Date(Date.now() + 60000).toISOString(),
              },
            },
          },
        ],
      }),
    );
    await page.route('https://upload.imagedelivery.net/**', async (route) => {
      expect(route.request().postDataBuffer()!.toString()).toContain(
        'filename="carrots.png"',
      );
      await route.fulfill({ json: { success: true } });
    });
    await page.route('**/trpc/assets.register?*', async (route) => {
      const input = route.request().postDataJSON()['0'];
      expect(input.metadata.produce_id).toBe(
        await imageEditor.getAttribute('data-produce-id'),
      );
      expect(input.cloudflareImageId).toBe(uploadId);
      expect(input.altText).toBe('Carrots from UI grower');
      await route.fulfill({
        json: [
          {
            result: {
              data: {
                id: assetId,
                altText: input.altText,
                image: {
                  thumbnail: `https://imagedelivery.net/test/${uploadId}/thumbnail`,
                },
              },
            },
          },
        ],
      });
    });
    await imageEditor
      .getByLabel('Image description (alt text)')
      .fill('Carrots from UI grower');
    await imageEditor
      .getByRole('button', { name: 'Save image', exact: true })
      .click();
    await expect(imageEditor.getByRole('status')).toHaveText('Image saved.');
    await expect(imageEditor.getByRole('img')).toHaveAttribute(
      'alt',
      'Carrots from UI grower',
    );
    await expect(
      imageEditor.getByRole('button', { name: 'Remove image' }),
    ).toBeVisible();
    await expect(carrots.locator('[data-thumbnail]')).toHaveAttribute(
      'src',
      `https://imagedelivery.net/test/${uploadId}/thumbnail`,
    );
    const listingId = await imageEditor.getAttribute('data-produce-id');
    await page.unroute('**/trpc/assets.createUpload?*');
    await page.unroute('**/trpc/assets.register?*');
    await page.unroute('https://upload.imagedelivery.net/**');
    await tabs.getByRole('link', { name: 'Markets', exact: true }).click();
    await page.getByRole('link', { name: 'Add market', exact: true }).click();
    const addMarket = page.getByRole('form', {
      name: 'Add market',
      exact: true,
    });
    await addMarket
      .getByLabel('Market name', { exact: true })
      .fill('Admin UI market');
    await addMarket
      .getByLabel('Market address', { exact: true })
      .fill('100 Main Street, Ojai, CA');
    await addMarket
      .getByRole('button', { name: 'Add market', exact: true })
      .click();
    const marketRow = page
      .locator('.market-row')
      .filter({ hasText: 'Admin UI market' });
    await expect(marketRow.locator('summary').first()).toContainText(
      'No hours set',
    );
    await marketRow.getByText('Add weekly hours', { exact: true }).click();
    const hours = marketRow.getByRole('form', {
      name: 'Add weekly hours for Admin UI market',
    });
    await hours.getByLabel('Weekday').selectOption('0');
    await hours.getByLabel('Delivery starts after opening').fill('15');
    await hours.getByLabel('Delivery fee').fill('4.25');
    await hours.getByRole('button', { name: 'Save weekly hours' }).click();
    await expect(page.getByRole('status')).toContainText('Weekly hours saved.');
    const savedHours = marketRow.getByRole('form', {
      name: 'Sunday hours for Admin UI market',
    });
    await expect(savedHours.getByLabel('Delivery fee')).toHaveValue('4.25');
    await expect(
      savedHours.getByLabel('Delivery starts after opening'),
    ).toHaveValue('15');
    await expect(marketRow.getByLabel('Time zone')).toHaveAttribute(
      'readonly',
      '',
    );
    await expect(
      marketRow.getByRole('link', { name: 'Inventory' }).first(),
    ).toBeVisible();
    await savedHours.getByLabel('Closes').fill('08:00');
    await savedHours.getByRole('button', { name: 'Save weekly hours' }).click();
    await expect(page.getByRole('alert')).toContainText(
      'closing time after opening',
    );
    await expect(savedHours.getByLabel('Closes')).toHaveValue('08:00');
    await savedHours.getByLabel('Closes').fill('13:30');
    await savedHours.getByRole('button', { name: 'Save weekly hours' }).click();
    await expect(page.getByRole('status')).toContainText('Weekly hours saved.');
    await expect(savedHours.getByLabel('Closes')).toHaveValue('13:30');
    await tabs.getByRole('link', { name: 'Inventory', exact: true }).click();
    const runOption = await page
      .locator('select[name="run"] option')
      .filter({ hasText: 'Admin UI market' })
      .first()
      .getAttribute('value');
    await page
      .getByLabel('Market date', { exact: true })
      .selectOption(runOption!);
    await expect(page).toHaveURL(new RegExp('run=' + runOption));
    await page.getByRole('link', { name: 'Add item', exact: true }).click();
    const inventory = page.getByRole('form', {
      name: 'Add inventory',
      exact: true,
    });
    await inventory
      .getByLabel('Produce', { exact: true })
      .selectOption({ label: 'UI carrots · UI grower · lb' });
    await inventory
      .getByLabel('Price per sale unit ($)', { exact: true })
      .fill('3.50');
    await inventory.getByLabel('Total quantity', { exact: true }).fill('10.25');
    await inventory
      .getByRole('button', { name: 'Add inventory', exact: true })
      .click();
    const stockRow = page
      .locator('.stock-row')
      .filter({ hasText: 'UI carrots' });
    await expect(stockRow.locator('summary')).toContainText('$3.50 / lb');
    await expect(stockRow.locator('.summary-number')).toHaveText('10.25');
    await page.goto(silverOrigin + '/admin/produce?item=' + listingId);
    const editor = carrots.getByRole('form', { name: 'Edit UI carrots' });
    await expect(editor.getByLabel('Farm', { exact: true })).toBeDisabled();
    await expect(editor.getByLabel('Sale unit')).toBeDisabled();
    await editor.getByLabel('Description').fill('Picked this morning');
    await editor.getByRole('button', { name: 'Save produce' }).click();
    await expect(carrots.locator('summary')).toContainText(
      'Picked this morning',
    );
    await editor.getByRole('link', { name: 'Inventory' }).click();
    await page
      .getByLabel('Market date', { exact: true })
      .selectOption(runOption!);
    await expect(page).toHaveURL(new RegExp('run=' + runOption));
    await expect(
      page.getByRole('form', { name: 'Inventory for UI carrots' }),
    ).toBeVisible();
    await db
      .insert(networkMemberships)
      .values({ networkId: partnerId, userId: owner.id })
      .onConflictDoNothing();
    await tabs.getByRole('link', { name: 'Users', exact: true }).click();
    await page
      .getByRole('searchbox', { name: 'Search users' })
      .fill(customerEmail);
    await page.getByRole('button', { name: 'Search', exact: true }).click();
    await expect(
      page.getByRole('region', { name: 'Users', exact: true }),
    ).toContainText(customerEmail);
    await expect(
      page.getByRole('region', { name: 'Users', exact: true }),
    ).not.toContainText(owner.email);
    await page.getByText('Invite someone', { exact: true }).click();
    const inviteForm = page.getByRole('form', {
      name: 'Email an invitation',
      exact: true,
    });
    await inviteForm
      .getByLabel('Email', { exact: true })
      .fill(`invited-${randomUUID()}@example.test`);
    await inviteForm
      .getByRole('button', { name: 'Send invitation', exact: true })
      .click();
    await expect(
      page
        .getByRole('alert')
        .filter({ hasText: 'Invitation email delivery requires' }),
    ).toBeVisible();
    await db.insert(driverProfiles).values({
      networkId: silverId,
      userId: person.id,
      phone: '8055550123',
      vehicle: 'Van',
    });
    await page.getByRole('link', { name: 'Drivers', exact: true }).click();
    const operator = page
      .locator('.user-row')
      .filter({ hasText: customerEmail });
    await expect(operator).toContainText('Pending review');
    await operator.locator('summary').click();
    await operator.getByRole('button', { name: 'Approve driver' }).click();
    await expect(
      operator.getByRole('button', { name: 'Suspend driver' }),
    ).toBeVisible();
    await expect(operator.getByText('Ready')).toBeVisible();
    await tabs.getByRole('link', { name: 'Jobs', exact: true }).click();
    await page
      .getByRole('button', { name: 'Run scheduling job', exact: true })
      .click();
    await expect(page.getByRole('status')).toContainText('Scheduling');
    const historyRows = page
      .getByRole('region', { name: 'Job history' })
      .locator('.job-row');
    const usefulCount = await historyRows.count();
    expect(usefulCount).toBeGreaterThan(0);
    await historyRows.first().locator('summary').click();
    await expect(historyRows.first().getByText('Dates created')).toBeVisible();
    await db.insert(backgroundJobRuns).values({
      networkId: silverId,
      name: 'Legacy empty job',
      source: 'cli',
      status: 'succeeded',
      startedAt: new Date(),
    });
    await page.getByLabel('Include empty runs').check();
    await expect.poll(() => historyRows.count()).toBeGreaterThan(usefulCount);
    await expect(historyRows.first().locator('summary')).toContainText(
      '0 changes',
    );
    await page.getByLabel('Include empty runs').uncheck();
    await expect(historyRows).toHaveCount(usefulCount);
    await tabs.getByRole('link', { name: 'MCP setup', exact: true }).click();
    const providerChoice = page.getByRole('combobox', {
      name: 'Which assistant?',
      exact: true,
    });
    const surfaceChoice = page.locator('#setup-surface');
    await expect(providerChoice).toHaveValue('chatgpt');
    await expect(page.getByLabel('Connection address')).toHaveValue(
      silverOrigin + '/api/mcp',
    );
    await providerChoice.selectOption('claude');
    await expect(providerChoice).toHaveValue('claude');
    await surfaceChoice.selectOption('terminal');
    await expect(
      page.getByRole('button', { name: 'Copy Claude Code setup', exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole('link', {
        name: 'Manage Silverstreak assistant connections',
      }),
    ).toHaveAttribute(
      'href',
      silverOrigin + `/oauth/networks/${silverId}/connect`,
    );
    await expect(providerChoice.locator('option')).toHaveCount(2);
    await db
      .update(networkMemberships)
      .set({ role: 'member' })
      .where(
        and(
          eq(networkMemberships.networkId, silverId),
          eq(networkMemberships.userId, person.id),
        ),
      );
    expect((await customer.get('/mcp')).status()).toBe(403);
    await page.goto(silverOrigin + '/account');
    await page.locator('.profile-menu summary').click();
    await expect(
      page.getByRole('link', { name: 'Admin', exact: true }),
    ).toHaveCount(0);
  } finally {
    await customer.dispose();
    await business.dispose();
  }
});

test('Silverstreak user directory manages overlapping roles, contacts and invitations within one business', async ({
  page,
}) => {
  const operatorEmail = `directory-${randomUUID()}@example.test`;
  const signup = await page.request.post(
    silverOrigin + '/api/auth/sign-up/email',
    {
      headers: {
        Origin: silverOrigin,
        'x-invite-token': await invitation(
          operatorEmail,
          silverId,
          'network_admin',
        ),
      },
      data: { email: operatorEmail, name: 'Directory Manager', password },
    },
  );
  expect(signup.status(), await signup.text()).toBe(200);
  const manager = (await signup.json()).user;
  const prefix = randomUUID().slice(0, 8);
  const people = Array.from({ length: 102 }, (_, index) => ({
    id: randomUUID(),
    name: `Directory ${prefix} ${String(index).padStart(3, '0')}`,
    email: `directory-${prefix}-${index}@example.test`,
  }));
  const target = people[100]!;
  const outsider = people[101]!;
  await db.insert(user).values(people);
  await db
    .insert(networkMemberships)
    .values([
      ...people
        .slice(0, 101)
        .map(({ id }) => ({ networkId: silverId, userId: id })),
      { networkId: partnerId, userId: target.id },
      { networkId: partnerId, userId: outsider.id },
    ]);
  await db.insert(driverProfiles).values({
    networkId: partnerId,
    userId: target.id,
    phone: '5550109999',
    vehicle: 'Partner truck',
    status: 'suspended',
  });
  const path = silverOrigin + '/admin/users';
  await page.goto(silverOrigin + '/admin/drivers');
  await expect(page).toHaveURL(path + '?view=drivers');
  await page.getByRole('link', { name: 'All users' }).click();
  const search = page.getByRole('searchbox');
  await search.fill(prefix);
  await search.press('Enter');
  const list = page.getByRole('region', { name: 'Users' });
  await expect(list).toContainText('1–25 of 101');
  await list.getByRole('link', { name: 'Next' }).click();
  await expect(list).toContainText('26–50 of 101');
  await search.fill(target.email.toUpperCase());
  await search.press('Enter');
  const row = list.locator('.user-row').filter({ hasText: target.email });
  await expect(row).toContainText('Customer');
  await expect(row).not.toContainText('Partner truck');
  await row.locator('summary').click();
  await row.getByLabel('Customer phone').fill('(805) 555-0198');
  await expect(
    row.getByRole('button', { name: 'Grant admin access' }),
  ).toBeDisabled();
  await row.getByRole('button', { name: 'Save details' }).click();
  await expect(row.locator('summary')).toContainText('(805) 555-0198');
  const confirm = async (name: string) => {
    page.once('dialog', (dialog) => dialog.accept());
    await row.getByRole('button', { name, exact: true }).click();
  };
  await confirm('Grant admin access');
  await expect(row.locator('summary')).toContainText('Administrator');
  await confirm('Add driver access');
  await expect(row.locator('summary')).toContainText('Needs setup');
  await row.getByLabel('Driver phone').fill('8055550199');
  await row.getByLabel('Vehicle').fill('Blue van');
  await row.getByRole('button', { name: 'Save details' }).click();
  await expect(row.locator('summary')).toContainText('Ready');
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await confirm('Suspend driver');
  await expect(row.locator('summary')).toContainText('Suspended');
  await expect(row.locator('summary')).toContainText('Administrator');
  expect(
    (
      await page.request.post(path, {
        headers: { Origin: 'https://untrusted.example' },
        form: { intent: 'approved', userId: target.id },
      })
    ).status(),
  ).toBe(403);
  await page.getByRole('link', { name: 'Drivers', exact: true }).click();
  await page.getByLabel('Driver status').selectOption('suspended');
  await expect(page).toHaveURL(/status=suspended/);
  await search.fill('8055550198');
  await search.press('Enter');
  await expect(row).toHaveCount(1);
  await row.locator('summary').click();
  await confirm('Remove admin access');
  await expect(row.locator('summary')).not.toContainText('Administrator');
  await row.getByRole('button', { name: 'Reinstate driver' }).click();
  await expect(list).toContainText('No matching users');
  const profiles = await db
    .select()
    .from(driverProfiles)
    .where(eq(driverProfiles.userId, target.id));
  expect(profiles).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        networkId: silverId,
        status: 'approved',
        phone: '8055550199',
        vehicle: 'Blue van',
      }),
      expect.objectContaining({
        networkId: partnerId,
        status: 'suspended',
        phone: '5550109999',
        vehicle: 'Partner truck',
      }),
    ]),
  );
  const pending = `pending-${prefix}@example.test`;
  await invitation(pending, silverId, 'driver');
  await page.getByRole('link', { name: 'Invitations', exact: true }).click();
  await search.fill(pending);
  await search.press('Enter');
  await expect(page).toHaveURL(/q=pending-/);
  page.once('dialog', (dialog) => dialog.accept());
  await page
    .getByRole('button', { name: `Revoke invitation for ${pending}` })
    .click();
  await expect(page.getByRole('region', { name: 'Invitations' })).toContainText(
    'Revoked',
  );

  const caller = appRouter.createCaller({
    db,
    network: await resolveNetwork(db, silverId),
    actor: { ...manager, member: true, admin: true, networkAdmin: true },
  });
  await expect(caller.admin.users({ search: outsider.email })).resolves.toEqual(
    [],
  );
  await expect(
    caller.admin.setAdminAccess({ userId: manager.id, enabled: false }),
  ).rejects.toThrow(/own administrator/);
  await expect(
    caller.admin.setAdminAccess({ userId: outsider.id, enabled: true }),
  ).rejects.toThrow(/Member not found/);
  await expect(caller.admin.addDriver({ userId: outsider.id })).rejects.toThrow(
    /Member not found/,
  );
  await expect(
    caller.admin.updateUserContact({
      userId: target.id,
      phone: '8055550111',
      previousPhone: '(805) 555-0198',
      driver: {
        phone: '8055550123',
        previousPhone: '8055550199',
        vehicle: 'Truck',
        previousVehicle: 'Outdated',
      },
    }),
  ).rejects.toThrow(/changed while you were editing/);
  expect(
    await db
      .select({ phone: customerProfiles.phone })
      .from(customerProfiles)
      .where(eq(customerProfiles.userId, target.id)),
  ).toEqual([{ phone: '(805) 555-0198' }]);
});

test('one account-wide OAuth connection follows current permissions across networks and platform administration', async () => {
  const operator = await bootstrapGlobalAdmin(
    db,
    `identity-${randomUUID()}@example.test`,
    password,
  );
  await db.delete(userRoles).where(eq(userRoles.userId, operator.id));
  await db.insert(networkMemberships).values({
    networkId: silverId,
    userId: operator.id,
    role: 'network_admin',
  });
  const grant = await connectAssistant(operator.email, password);
  const client = await requests.newContext({
    baseURL: adminOrigin,
    extraHTTPHeaders: { Origin: 'https://assistant.example.test' },
  });
  const tool = async (name: string, args: Record<string, unknown> = {}) => {
    const response = await mcp(client, grant.token, 'tools/call', {
      name,
      arguments: args,
    });
    expect(response.status(), await response.text()).toBe(200);
    return (await response.json()).result;
  };
  try {
    const catalog = await mcp(client, grant.token, 'tools/list');
    expect(catalog.status()).toBe(200);
    expect(catalog.headers()['access-control-allow-origin']).toBe(
      'https://assistant.example.test',
    );
    expect(catalog.headers()['access-control-expose-headers']).toBe(
      'WWW-Authenticate',
    );
    expect(catalog.headers()['cache-control']).toBe('no-store');
    const imageTools = (await catalog.json()).result.tools.map(
      (entry: { name: string }) => entry.name,
    );
    expect(imageTools).toEqual(
      expect.arrayContaining([
        'create_image_upload',
        'register_asset',
        'list_assets',
        'update_asset',
        'delete_asset',
      ]),
    );
    expect(
      (await tool('list_assets', { networkId: silverId })).isError,
    ).not.toBe(true);
    expect((await tool('list_assets', { networkId: partnerId })).isError).toBe(
      true,
    );
    expect((await tool('list_assets')).isError).toBe(true);
    const list = await tool('list_networks');
    expect(
      JSON.parse(list.content[0].text).map((row: { id: string }) => row.id),
    ).toEqual([silverId]);
    expect(
      (await tool('list_markets', { networkId: silverId })).isError,
    ).not.toBe(true);
    expect((await tool('list_markets', { networkId: partnerId })).isError).toBe(
      true,
    );
    expect((await tool('list_markets')).isError).toBe(true);
    const names = async () =>
      (
        (await (await mcp(client, grant.token, 'tools/list')).json()).result
          .tools as { name: string }[]
      ).map((row) => row.name);
    expect(await names()).not.toContain('create_network');
    await db.insert(networkMemberships).values({
      networkId: partnerId,
      userId: operator.id,
      role: 'network_admin',
    });
    expect(
      (await tool('list_markets', { networkId: partnerId })).isError,
    ).not.toBe(true);
    await db
      .insert(userRoles)
      .values({ userId: operator.id, role: 'global_admin' });
    expect(await names()).toContain('create_network');
    expect(await names()).toContain('create_market');
    const created = await tool('create_network', {
      name: 'OAuth-created business',
      slug: 'oauth-' + randomUUID(),
      frontendOrigin: 'http://localhost:4334',
    });
    expect(created.isError).not.toBe(true);
    const network = JSON.parse(created.content[0].text);
    expect(
      (await tool('list_markets', { networkId: network.id })).isError,
    ).not.toBe(true);
    await db.delete(userRoles).where(eq(userRoles.userId, operator.id));
    expect(await names()).not.toContain('create_network');
    await db
      .update(networkMemberships)
      .set({ role: 'member' })
      .where(
        and(
          eq(networkMemberships.userId, operator.id),
          eq(networkMemberships.networkId, silverId),
        ),
      );
    expect((await tool('list_markets', { networkId: silverId })).isError).toBe(
      true,
    );
    expect(
      (await tool('list_markets', { networkId: partnerId })).isError,
    ).not.toBe(true);
    const backend = await requests.newContext({ baseURL: businessOrigin });
    try {
      expect((await mcp(backend, grant.token, 'tools/list')).status()).toBe(
        200,
      );
      for (const path of [
        '/admin/mcp',
        '/networks/silverstreak/auth/oauth2/token',
        '/.well-known/oauth-protected-resource/networks/silverstreak/mcp',
      ])
        expect((await backend.post(path, { data: {} })).status()).toBe(404);
      expect(
        (await mutation(admin, 'tokens.create', { name: 'removed' })).status(),
      ).toBe(404);
    } finally {
      await backend.dispose();
    }
  } finally {
    await client.dispose();
  }
});

test('OAuth browser sign-in grants account access, supports refresh, and disconnects only the selected assistant', async ({
  page,
}) => {
  const operator = await bootstrapGlobalAdmin(
    db,
    `oauth-browser-${randomUUID()}@example.test`,
    password,
  );
  await db.delete(userRoles).where(eq(userRoles.userId, operator.id));
  await db.insert(networkMemberships).values({
    networkId: silverId,
    userId: operator.id,
    role: 'network_admin',
  });
  const client = await requests.newContext({ baseURL: adminOrigin });
  try {
    const challenge = await client.post('/mcp', { data: {} });
    expect(challenge.status()).toBe(401);
    const metadataUrl = challenge
      .headers()
      ['www-authenticate']!.match(/resource_metadata="([^"]+)"/)![1]!;
    expect(await (await client.get(metadataUrl)).json()).toMatchObject({
      resource: mcpUrl,
      authorization_servers: [adminOrigin + oauthPath],
      scopes_supported: ['mcp'],
    });
    const discovery = await (
      await client.get('/.well-known/oauth-authorization-server/oauth/auth')
    ).json();
    expect(discovery.issuer).toBe(adminOrigin + oauthPath);
    expect(discovery.scopes_supported).toEqual(['mcp', 'offline_access']);
    expect(discovery.dpop_signing_alg_values_supported).toEqual([]);
    const registration = await client.post(discovery.registration_endpoint, {
      data: {
        client_name: 'Browser assistant',
        redirect_uris: [adminOrigin + '/oauth/connect'],
        token_endpoint_auth_method: 'client_secret_post',
        application_type: 'native',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: 'mcp offline_access',
      },
    });
    expect(registration.status(), await registration.text()).toBe(201);
    const { client_id: clientId, client_secret: clientSecret } =
      await registration.json();
    const verifier = randomBytes(32).toString('base64url');
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: adminOrigin + '/oauth/connect',
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      scope: 'mcp offline_access',
      resource: mcpUrl,
      state: randomUUID(),
    });
    const wrongResource = new URLSearchParams(params);
    wrongResource.set('resource', silverOrigin + '/mcp');
    const invalid = await client.get(
      discovery.authorization_endpoint + '?' + wrongResource,
      { maxRedirects: 0 },
    );
    expect(invalid.status()).not.toBe(200);
    await page.goto(discovery.authorization_endpoint + '?' + params);
    await expect(
      page.getByRole('heading', { name: 'Sign in to Market Delivered' }),
    ).toBeVisible();
    await page.getByLabel('Email', { exact: true }).fill(operator.email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      page.getByText('Browser assistant', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/New permissions you receive also apply/),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Allow access as me', exact: true })
      .click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === '/oauth/connect' && url.searchParams.has('code'),
    );
    const callback = new URL(page.url());
    expect(callback.searchParams.get('state')).toBe(params.get('state'));
    const exchange = {
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: adminOrigin + '/oauth/connect',
      code: callback.searchParams.get('code')!,
      code_verifier: verifier,
      resource: mcpUrl,
    };
    const response = await client.post(discovery.token_endpoint, {
      form: exchange,
    });
    expect(response.status(), await response.text()).toBe(200);
    const first = await response.json();
    const introspection = await client.post(discovery.introspection_endpoint, {
      form: {
        client_id: clientId,
        client_secret: clientSecret,
        token: first.access_token,
      },
    });
    expect(introspection.status(), await introspection.text()).toBe(200);
    expect(await introspection.json()).toMatchObject({
      active: true,
      sub: operator.id,
    });
    expect((await mcp(client, first.access_token, 'tools/list')).status()).toBe(
      200,
    );
    const dpop = await client.post(discovery.token_endpoint, {
      headers: { DPoP: 'unsupported' },
      form: {
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: first.refresh_token,
        resource: mcpUrl,
      },
    });
    expect(dpop.status()).toBe(400);
    const refresh = await client.post(discovery.token_endpoint, {
      form: {
        grant_type: 'refresh_token',
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: first.refresh_token,
        resource: mcpUrl,
      },
    });
    expect(refresh.status(), await refresh.text()).toBe(200);
    const renewed = await refresh.json();
    expect(
      (await mcp(client, renewed.access_token, 'tools/list')).status(),
    ).toBe(200);
    const other = await connectAssistant(operator.email, password);
    await page.goto('/oauth/connect');
    await page.getByText('Connected assistants (2)', { exact: true }).click();
    expect((await client.get(oauthPath + '/connections')).status()).toBe(401);
    const connections = await (
      await page.request.get(oauthPath + '/connections')
    ).json();
    const grant = connections.connections.find(
      (item: { clientId: string }) => item.clientId === clientId,
    );
    expect(grant).toBeDefined();
    const alternative = await page.request.post(
      oauthPath + '/oauth2/delete-consent',
      {
        headers: { Origin: adminOrigin },
        data: { id: grant.id },
      },
    );
    expect(alternative.status()).toBe(404);
    expect(
      (await mcp(client, renewed.access_token, 'tools/list')).status(),
    ).toBe(200);
    await page
      .getByRole('button', {
        name: 'Disconnect Browser assistant',
        exact: true,
      })
      .click();
    expect(
      (await mcp(client, renewed.access_token, 'tools/list')).status(),
    ).toBe(401);
    expect((await mcp(client, other.token, 'tools/list')).status()).toBe(200);
    expect(
      (
        await client.post(discovery.token_endpoint, {
          form: {
            grant_type: 'refresh_token',
            client_id: clientId,
            client_secret: clientSecret,
            refresh_token: renewed.refresh_token,
            resource: mcpUrl,
          },
        })
      ).status(),
    ).toBe(400);
    expect(
      (
        await client.post(discovery.token_endpoint, { form: exchange })
      ).status(),
    ).toBe(400);
  } finally {
    await client.dispose();
  }
});

test('OAuth refresh replay and revocation enforce client ownership', async () => {
  const a = await connectAssistant(owner.email, password);
  const b = await connectAssistant(owner.email, password);
  const client = await requests.newContext({ baseURL: adminOrigin });
  try {
    const refresh = await client.post(oauthPath + '/oauth2/token', {
      form: {
        grant_type: 'refresh_token',
        client_id: a.clientId,
        refresh_token: a.refreshToken,
        resource: mcpUrl,
      },
    });
    expect(refresh.status(), await refresh.text()).toBe(200);
    const renewed = await refresh.json();
    for (const token of [a.refreshToken, 'Bearer ' + a.refreshToken]) {
      expect(
        (
          await client.post(oauthPath + '/oauth2/revoke', {
            form: {
              client_id: b.clientId,
              token,
              token_type_hint: 'refresh_token',
            },
          })
        ).status(),
      ).toBe(400);
      expect((await mcp(client, b.token, 'tools/list')).status()).toBe(200);
    }
    expect(
      (
        await client.post(oauthPath + '/oauth2/token', {
          form: {
            grant_type: 'refresh_token',
            client_id: a.clientId,
            refresh_token: a.refreshToken,
            resource: mcpUrl,
          },
        })
      ).status(),
    ).toBe(400);
    expect(
      (await mcp(client, renewed.access_token, 'tools/list')).status(),
    ).toBe(401);
    expect((await mcp(client, b.token, 'tools/list')).status()).toBe(200);
    expect(
      (
        await client.post(oauthPath + '/oauth2/revoke', {
          form: {
            client_id: b.clientId,
            token: b.refreshToken,
            token_type_hint: 'refresh_token',
          },
        })
      ).status(),
    ).toBe(200);
    expect((await mcp(client, b.token, 'tools/list')).status()).toBe(401);
  } finally {
    await client.dispose();
  }
});

test('Silverstreak MCP binds grants to its network across proxying, role changes, and token refresh', async () => {
  const operator = await bootstrapGlobalAdmin(
    db,
    `scoped-mcp-${randomUUID()}@example.test`,
    password,
  );
  await db.delete(userRoles).where(eq(userRoles.userId, operator.id));
  await db.insert(networkMemberships).values(
    [silverId, partnerId].map((networkId) => ({
      networkId,
      userId: operator.id,
      role: 'network_admin' as const,
    })),
  );
  const client = await requests.newContext({ baseURL: adminOrigin });
  const shop = await requests.newContext({
    baseURL: silverOrigin,
    extraHTTPHeaders: {
      Origin: 'https://assistant.example.test',
      'X-Network-Id': partnerId,
    },
  });
  const backend = await requests.newContext({ baseURL: businessOrigin });
  const resource = silverOrigin + '/api/mcp';
  const authPath = `/networks/${silverId}${oauthPath}`;
  try {
    const grant = await connectAssistant(operator.email, password, client, {
      networkId: silverId,
      resource,
    });
    const adminGrant = await connectAssistant(operator.email, password);
    const challenge = await shop.post('/api/mcp', { data: {} });
    expect(challenge.status()).toBe(401);
    const preflight = await shop.fetch('/api/mcp', {
      method: 'OPTIONS',
      headers: {
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'authorization,content-type',
      },
    });
    expect(preflight.status(), await preflight.text()).toBe(204);
    expect(preflight.headers()['access-control-allow-origin']).toBe(
      'https://assistant.example.test',
    );
    expect(preflight.headers()['access-control-allow-headers']).toContain(
      'authorization',
    );
    expect(challenge.headers()['www-authenticate']).toContain(
      silverOrigin + '/.well-known/oauth-protected-resource/api/mcp',
    );
    const metadata = await shop.get(
      '/.well-known/oauth-protected-resource/api/mcp',
    );
    expect(metadata.status(), await metadata.text()).toBe(200);
    expect(await metadata.json()).toMatchObject({
      resource,
      authorization_servers: [silverOrigin + authPath],
    });
    const discovery = await client.get(
      silverOrigin +
        `/.well-known/oauth-authorization-server/networks/${silverId}/oauth/auth`,
    );
    expect(discovery.status()).toBe(200);
    expect((await discovery.json()).issuer).toBe(silverOrigin + authPath);
    const catalog = await mcp(
      shop,
      grant.token,
      'tools/list',
      undefined,
      '/api/mcp',
    );
    expect(catalog.status(), await catalog.text()).toBe(200);
    expect(catalog.headers()['access-control-allow-origin']).toBe(
      'https://assistant.example.test',
    );
    expect(catalog.headers()['cache-control']).toBe('no-store');
    const tools = (await catalog.json()).result.tools as {
      name: string;
      inputSchema: { required?: string[] };
    }[];
    expect(tools.map((tool) => tool.name)).not.toContain('create_network');
    expect(
      tools.find((tool) => tool.name === 'list_markets')!.inputSchema
        .required ?? [],
    ).not.toContain('networkId');
    const tool = async (name: string, args: Record<string, unknown> = {}) => {
      const response = await mcp(
        shop,
        grant.token,
        'tools/call',
        { name, arguments: args },
        '/api/mcp?network=' + partnerId,
      );
      expect(response.status(), await response.text()).toBe(200);
      return (await response.json()).result;
    };
    expect(
      JSON.parse((await tool('list_networks')).content[0].text).map(
        (network: { id: string }) => network.id,
      ),
    ).toEqual([silverId]);
    expect((await tool('list_markets')).isError).not.toBe(true);
    expect((await tool('list_markets', { networkId: partnerId })).isError).toBe(
      true,
    );
    expect(
      (await tool('update_network', { settings: { slug: 'not-permitted' } }))
        .isError,
    ).toBe(true);
    expect(
      (
        await mcp(shop, adminGrant.token, 'tools/list', undefined, '/api/mcp')
      ).status(),
    ).toBe(401);
    expect((await mcp(client, grant.token, 'tools/list')).status()).toBe(401);
    expect(
      (
        await mcp(
          backend,
          grant.token,
          'tools/list',
          undefined,
          `/networks/${partnerId}/mcp`,
        )
      ).status(),
    ).toBe(401);
    expect(
      (
        await mcp(
          backend,
          grant.token,
          'tools/list',
          undefined,
          `/networks/${silverId}/mcp`,
        )
      ).status(),
    ).toBe(200);
    for (const resourceOverride of [mcpUrl, 'http://localhost:4333/api/mcp']) {
      const refresh = await client.post(authPath + '/oauth2/token', {
        form: {
          grant_type: 'refresh_token',
          client_id: grant.clientId,
          refresh_token: grant.refreshToken,
          resource: resourceOverride,
        },
      });
      expect(refresh.status(), await refresh.text()).toBe(400);
    }
    const crossedRefresh = await client.post(oauthPath + '/oauth2/token', {
      form: {
        grant_type: 'refresh_token',
        client_id: grant.clientId,
        refresh_token: grant.refreshToken,
      },
    });
    expect(crossedRefresh.status(), await crossedRefresh.text()).toBe(400);
    const refreshed = await client.post(authPath + '/oauth2/token', {
      form: {
        grant_type: 'refresh_token',
        client_id: grant.clientId,
        refresh_token: grant.refreshToken,
        resource,
      },
    });
    expect(refreshed.status(), await refreshed.text()).toBe(200);
    const tokens = await refreshed.json();
    expect(
      (
        await mcp(
          shop,
          tokens.access_token,
          'tools/list',
          undefined,
          '/api/mcp',
        )
      ).status(),
    ).toBe(200);
    expect(
      (await mcp(client, tokens.access_token, 'tools/list')).status(),
    ).toBe(401);
    await db
      .insert(userRoles)
      .values({ userId: operator.id, role: 'global_admin' });
    expect((await tool('list_markets', { networkId: partnerId })).isError).toBe(
      true,
    );
    expect(
      (
        await tool('update_network', {
          settings: { slug: 'still-not-permitted' },
        })
      ).isError,
    ).toBe(true);
    const identity = JSON.parse((await tool('who_am_i')).content[0].text);
    expect(identity).toMatchObject({
      networkId: silverId,
      globalAdmin: false,
      networkAdmin: true,
    });
    const stillScoped = await mcp(
      shop,
      tokens.access_token,
      'tools/list',
      undefined,
      '/api/mcp',
    );
    expect(
      (await stillScoped.json()).result.tools.map(
        (entry: { name: string }) => entry.name,
      ),
    ).not.toContain('create_network');
    const [partner] = await db
      .select({ origin: networks.frontendOrigin })
      .from(networks)
      .where(eq(networks.id, partnerId));
    await db
      .update(networks)
      .set({ frontendOrigin: silverOrigin })
      .where(eq(networks.id, partnerId));
    try {
      expect(
        (
          await mcp(
            backend,
            tokens.access_token,
            'tools/list',
            undefined,
            `/networks/${partnerId}/mcp`,
          )
        ).status(),
      ).toBe(401);
      const sameOriginRefresh = await client.post(
        `/networks/${partnerId}${oauthPath}/oauth2/token`,
        {
          form: {
            grant_type: 'refresh_token',
            client_id: grant.clientId,
            refresh_token: tokens.refresh_token,
          },
        },
      );
      expect(sameOriginRefresh.status()).toBe(400);
    } finally {
      await db
        .update(networks)
        .set({ frontendOrigin: partner!.origin })
        .where(eq(networks.id, partnerId));
    }
    await db.delete(userRoles).where(eq(userRoles.userId, operator.id));
    await db
      .update(networkMemberships)
      .set({ role: 'member' })
      .where(
        and(
          eq(networkMemberships.userId, operator.id),
          eq(networkMemberships.networkId, silverId),
        ),
      );
    expect(
      (
        await mcp(
          shop,
          tokens.access_token,
          'tools/list',
          undefined,
          '/api/mcp',
        )
      ).status(),
    ).toBe(403);
    const login = await client.post(authPath + '/sign-in/email', {
      headers: { Origin: silverOrigin },
      data: { email: operator.email, password },
    });
    expect(login.status()).toBe(403);
  } finally {
    await client.dispose();
    await shop.dispose();
    await backend.dispose();
  }
});

test('Silverstreak OAuth browser consent and disconnect remain separate from the admin connection', async ({
  page,
}) => {
  const operator = await bootstrapGlobalAdmin(
    db,
    `scoped-browser-${randomUUID()}@example.test`,
    password,
  );
  const adminGrant = await connectAssistant(operator.email, password);
  const client = await requests.newContext({ baseURL: adminOrigin });
  const authPath = `/networks/${silverId}${oauthPath}`;
  const pagePath = `/oauth/networks/${silverId}`;
  const resource = silverOrigin + '/api/mcp';
  try {
    const registration = await client.post(authPath + '/oauth2/register', {
      data: {
        client_name: 'Silverstreak browser assistant',
        redirect_uris: [silverOrigin + pagePath + '/connect'],
        token_endpoint_auth_method: 'none',
        application_type: 'native',
        grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'],
        scope: 'mcp offline_access',
      },
    });
    expect(registration.status(), await registration.text()).toBe(201);
    const { client_id: clientId } = await registration.json();
    const verifier = randomBytes(32).toString('base64url');
    const params = new URLSearchParams({
      client_id: clientId,
      redirect_uri: silverOrigin + pagePath + '/connect',
      response_type: 'code',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
      scope: 'mcp offline_access',
      resource,
      state: randomUUID(),
    });
    const wrong = new URLSearchParams(params);
    wrong.set('resource', mcpUrl);
    expect(
      (
        await client.get(authPath + '/oauth2/authorize?' + wrong, {
          maxRedirects: 0,
        })
      ).status(),
    ).toBe(400);
    await page.goto(silverOrigin + authPath + '/oauth2/authorize?' + params);
    await expect(page).toHaveTitle(/Silverstreak/);
    await expect(
      page.getByRole('heading', { name: 'Sign in to Silverstreak' }),
    ).toBeVisible();
    await expect(page.locator('body')).not.toContainText('Market Delivered');
    await page.getByLabel('Email', { exact: true }).fill(operator.email);
    await page.getByLabel('Password', { exact: true }).fill(password);
    await page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(
      page.getByText('Silverstreak browser assistant', { exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/This assistant can manage only Silverstreak/),
    ).toBeVisible();
    await page
      .getByRole('button', { name: 'Allow access as me', exact: true })
      .click();
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === pagePath + '/connect' && url.searchParams.has('code'),
    );
    const code = new URL(page.url()).searchParams.get('code')!;
    const crossed = await client.post(oauthPath + '/oauth2/token', {
      form: {
        grant_type: 'authorization_code',
        client_id: clientId,
        redirect_uri: silverOrigin + pagePath + '/connect',
        code,
        code_verifier: verifier,
      },
    });
    expect(crossed.status(), await crossed.text()).toBe(400);
    const exchange = await client.post(authPath + '/oauth2/token', {
      form: {
        grant_type: 'authorization_code',
        client_id: clientId,
        redirect_uri: silverOrigin + pagePath + '/connect',
        code,
        code_verifier: verifier,
        resource,
      },
    });
    expect(exchange.status(), await exchange.text()).toBe(200);
    const tokens = await exchange.json();
    expect(
      (
        await client.post(silverOrigin + '/api/mcp', {
          headers: {
            Authorization: 'Bearer ' + tokens.access_token,
            Accept: 'application/json, text/event-stream',
          },
          data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        })
      ).status(),
    ).toBe(200);
    await page.getByText('Connected assistants (1)', { exact: true }).click();
    await expect(
      page.getByRole('button', {
        name: 'Disconnect Test assistant',
        exact: true,
      }),
    ).toHaveCount(0);
    const disconnected = page.waitForResponse(
      (response) =>
        response.url() === silverOrigin + authPath + '/connections' &&
        response.request().method() === 'POST',
    );
    await page
      .getByRole('button', {
        name: 'Disconnect Silverstreak browser assistant',
        exact: true,
      })
      .click();
    expect((await disconnected).ok()).toBe(true);
    expect(
      (
        await client.post(silverOrigin + '/api/mcp', {
          headers: {
            Authorization: 'Bearer ' + tokens.access_token,
            Accept: 'application/json, text/event-stream',
          },
          data: { jsonrpc: '2.0', id: 1, method: 'tools/list' },
        })
      ).status(),
    ).toBe(401);
    expect((await mcp(client, adminGrant.token, 'tools/list')).status()).toBe(
      200,
    );
  } finally {
    await client.dispose();
  }
});

test('assistant setup supports OAuth app and terminal connections only', () => {
  expect(listProviders().map((item) => item.id)).toEqual(['chatgpt', 'claude']);
  for (const provider of ['chatgpt', 'claude'] as const) {
    expect(listInterfaces(provider).map((item) => item.id)).toEqual([
      'desktop',
      'terminal',
    ]);
    const setup = getSetupInstructions({
      provider,
      interface: 'terminal',
      serverName: 'market-delivered',
      displayName: 'Market Delivered',
      serverUrl: mcpUrl,
    });
    expect(setup.auth).toBe('oauth');
    expect(JSON.stringify(setup.blocks)).not.toContain('header-file');
    expect(JSON.stringify(setup.blocks)).not.toContain('claude mcp login');
  }
});

test('image assets register only completed uploads and isolate produce associations', async () => {
  const imagesConfig = {
    accountId: 'test-account',
    apiToken: 'test-only-image-token',
    deliveryHash: 'test-delivery',
  };
  const actor = {
    ...owner,
    name: 'Image admin',
    admin: true,
    globalAdmin: true,
    member: true,
  };
  const scoped = networkDatabase(db, silverId, owner.id);
  const ops = operations(scoped, actor);
  const farm = await ops.createFarm({
    name: 'Image farm',
    location: 'Ojai',
    contactPhone: '',
    notes: '',
    active: true,
  });
  const item = await ops.createProduce({
    name: 'Image carrots',
    description: 'Fresh carrots',
    farmId: farm.id,
    category: 'Vegetables',
    unit: 'bunch',
  });
  const context = {
    db,
    actor,
    images: imagesConfig,
    network: await resolveNetwork(db, silverId),
  };
  const caller = appRouter.createCaller(context);
  const foreign = appRouter.createCaller({
    ...context,
    network: await resolveNetwork(db, partnerId),
  });
  const nonAdmin = appRouter.createCaller({
    ...context,
    actor: { ...actor, admin: false, globalAdmin: false },
  });
  const originalFetch = globalThis.fetch;
  const imageRecords = new Map<
    string,
    {
      id: string;
      filename: string;
      draft: boolean;
      uploaded?: string;
      requireSignedURLs: boolean;
      meta: { network_id: string; uploaded_by: string };
    }
  >();
  let failDelete = false;
  let storageCalls = 0;
  globalThis.fetch = async (url, options) => {
    storageCalls++;
    const target = new URL(String(url));
    expect(target.origin).toBe('https://api.cloudflare.com');
    expect(new Headers(options?.headers).get('Authorization')).toBe(
      'Bearer test-only-image-token',
    );
    if (target.pathname.endsWith('/direct_upload')) {
      const body = options!.body as FormData;
      const id = String(body.get('id'));
      expect(id).toMatch(new RegExp(`^produce/${silverId}/[a-f0-9-]{36}$`));
      imageRecords.set(id, {
        id,
        filename: 'carrots.jpg',
        draft: true,
        requireSignedURLs: false,
        meta: JSON.parse(String(body.get('metadata'))),
      });
      return Response.json({
        success: true,
        result: {
          id,
          uploadURL: `https://upload.imagedelivery.net/test-delivery/${id}`,
        },
      });
    }
    const id = decodeURIComponent(target.pathname.split('/').at(-1)!);
    if (options?.method === 'DELETE') {
      if (failDelete) return Response.json({ success: false }, { status: 503 });
      imageRecords.delete(id);
      return Response.json({ success: true, result: {} });
    }
    return Response.json({ success: true, result: imageRecords.get(id) });
  };
  try {
    await expect(nonAdmin.assets.createUpload()).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(storageCalls).toBe(0);
    const upload = await caller.assets.createUpload();
    const input = {
      cloudflareImageId: upload.cloudflareImageId,
      altText: 'A bunch of carrots',
      metadata: { produce_id: item.id, credit: 'Farm team' },
    };
    expect(await caller.assets.list({ produceId: item.id })).toEqual([]);
    await expect(caller.assets.register(input)).rejects.toMatchObject({
      code: 'BAD_REQUEST',
    });
    expect(await caller.assets.list({ produceId: item.id })).toEqual([]);
    const record = imageRecords.get(upload.cloudflareImageId)!;
    record.draft = false;
    record.uploaded = new Date().toISOString();
    await expect(foreign.assets.register(input)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    record.meta.uploaded_by = 'different-admin';
    await expect(caller.assets.register(input)).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    record.meta.uploaded_by = owner.id;
    await expect(
      caller.assets.register({
        ...input,
        metadata: { produce_id: randomUUID() },
      }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(
      // Exercise validation of malformed JSON from an untyped client.
      // @ts-expect-error produce_id must be a UUID string when present
      caller.assets.register({ ...input, metadata: { produce_id: null } }),
    ).rejects.toMatchObject({ code: 'BAD_REQUEST' });
    const [first, retry] = await Promise.all([
      caller.assets.register(input),
      caller.assets.register(input),
    ]);
    expect(retry.id).toBe(first.id);
    expect(first.metadata).toEqual(input.metadata);
    expect(first.image?.card).toBe(
      `https://imagedelivery.net/test-delivery/${upload.cloudflareImageId}/produceCard`,
    );
    expect(
      (await caller.produce.list({ search: 'Image carrots' }))[0]!.image?.id,
    ).toBe(first.id);
    await expect(nonAdmin.admin.produce({})).rejects.toMatchObject({
      code: 'FORBIDDEN',
    });
    expect(await foreign.admin.produce({ id: item.id })).toEqual([]);
    expect(
      await caller.admin.produce({ id: item.id, missingImage: true }),
    ).toEqual([]);
    expect((await caller.admin.produce({ id: item.id }))[0]?.image?.id).toBe(
      first.id,
    );
    expect(await foreign.assets.list({ produceId: item.id })).toEqual([]);
    await expect(
      foreign.assets.update({ id: first.id, altText: 'Wrong network' }),
    ).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const nextUpload = await caller.assets.createUpload();
    Object.assign(imageRecords.get(nextUpload.cloudflareImageId)!, {
      draft: false,
      uploaded: new Date().toISOString(),
    });
    const replacement = {
      ...input,
      cloudflareImageId: nextUpload.cloudflareImageId,
    };
    await expect(caller.assets.register(replacement)).rejects.toMatchObject({
      code: 'CONFLICT',
    });
    const next = await caller.assets.register({
      ...replacement,
      replaceAssetId: first.id,
    });
    const oldRetry = await caller.assets.register(input);
    expect(oldRetry.metadata).not.toHaveProperty('produce_id');
    expect(
      (await caller.assets.list({ produceId: item.id })).map((row) => row.id),
    ).toEqual([next.id]);
    await caller.assets.update({
      id: next.id,
      altText: 'Fresh carrots from our farm',
    });
    failDelete = true;
    await expect(caller.assets.delete({ id: next.id })).rejects.toMatchObject({
      code: 'BAD_GATEWAY',
    });
    expect(await caller.assets.list({ produceId: item.id })).toHaveLength(1);
    failDelete = false;
    await caller.assets.delete({ id: next.id });
    expect(
      (await caller.produce.list({ search: 'Image carrots' }))[0]!.image,
    ).toBeNull();
    await caller.assets.delete({ id: first.id });
  } finally {
    globalThis.fetch = originalFetch;
    await db.delete(assets).where(eq(assets.createdBy, owner.id));
    await db.delete(produce).where(eq(produce.id, item.id));
    await db.delete(farms).where(eq(farms.id, farm.id));
  }
});

async function signUpCatalogManager(request: APIRequestContext) {
  const email = `catalog-${randomUUID()}@example.test`;
  const signup = await request.post(silverOrigin + '/api/auth/sign-up/email', {
    headers: {
      Origin: silverOrigin,
      'x-invite-token': await invitation(email, silverId, 'network_admin'),
    },
    data: { name: 'Catalog Manager', email, password },
  });
  expect(signup.status(), await signup.text()).toBe(200);
  return (await signup.json()).user;
}

test('Silverstreak produce catalog finds later pages, protects edits and duplicates listing details only', async ({
  page,
}) => {
  const person = await signUpCatalogManager(page.request);
  const ops = operations(networkDatabase(db, silverId, person.id), {
    ...person,
    admin: true,
    member: true,
    networkAdmin: true,
  });
  const name = 'Farm ' + randomUUID().slice(0, 8);
  const farm = await ops.createFarm({
    name,
    location: 'Ojai',
    active: true,
    contactPhone: '',
    notes: '',
  });
  const rows = await db
    .insert(produce)
    .values(
      Array.from({ length: 101 }, (_, index) => ({
        name: `Zucchini ${String(index).padStart(3, '0')}`,
        networkId: silverId,
        farmId: farm.id,
        category: 'Vegetables' as const,
        unit: 'basket' as const,
        description: 'Fresh from Ojai',
        priceCents: 0,
      })),
    )
    .returning();
  const target = rows[100]!;
  await db.insert(assets).values({
    networkId: silverId,
    cloudflareImageId: randomUUID(),
    filename: 'produce.png',
    createdBy: person.id,
    metadata: { produce_id: target.id },
  });
  const market = await ops.createMarket({
    name,
    address: '100 Market Lane',
    timezone: 'America/Los_Angeles',
  });
  const inHours = (hours: number) =>
    new Date(Date.now() + hours * 3600000).toISOString();
  const run = await ops.scheduleRun({
    marketId: market.id,
    cutoffAt: inHours(24),
    startsAt: inHours(26),
    endsAt: inHours(32),
    deliveryStartAt: inHours(30),
    deliveryEndAt: inHours(33),
    deliveryFeeCents: 100,
  });
  const path = silverOrigin + '/admin/produce';
  await page.goto(path + '?farmId=' + farm.id);
  const list = page.getByRole('region', { name: 'Produce listings' });
  await expect(list).toContainText('1–25 of 101');
  await list.getByRole('link', { name: 'Next' }).click();
  await expect(list).toContainText('26–50 of 101');
  await page.getByRole('link', { name: 'Missing images' }).click();
  await expect(list).toContainText('1–25 of 100');
  const search = page.getByRole('searchbox');
  await search.fill(target.name.toUpperCase());
  await search.press('Enter');
  await expect(list).toContainText('No matching produce');
  await page.getByRole('link', { name: 'Vegetables' }).click();
  await expect(list).toContainText(target.name);
  const row = list.locator('.produce-row');
  await row.locator('summary').click();
  const editor = row.getByRole('form', { name: 'Edit ' + target.name });
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
  await editor.getByRole('link', { name: 'Inventory' }).click();
  await page.getByLabel('Market date', { exact: true }).selectOption(run.id);
  await expect(page).toHaveURL(new RegExp('run=' + run.id));
  await expect(page.getByLabel('Produce', { exact: true })).toHaveValue(
    target.id,
  );
  await ops.saveInventory({
    runId: run.id,
    produceId: target.id,
    active: true,
    quantity: 12,
    priceCents: 300,
    repeat: false,
  });
  await page.goto(path + '?item=' + target.id);
  await expect(editor.getByLabel('Sale unit')).toBeDisabled();
  await editor.getByRole('button', { name: 'Duplicate' }).click();
  const create = page.getByRole('form', { name: 'Add produce' });
  await expect(create.getByLabel('Farm', { exact: true })).toHaveValue(farm.id);
  await expect(create.getByLabel('Description')).toHaveValue(
    target.description,
  );
  await expect(create.getByLabel('Sale unit')).toHaveValue('basket');
  await create.getByLabel('Sale unit').selectOption('each');
  await create.getByLabel('Produce name').fill('New zucchini');
  await create.getByRole('button', { name: 'Add produce' }).click();
  await page.getByRole('link', { name: 'View listing' }).click();
  const copy = list.getByRole('form', { name: 'Edit New zucchini' });
  await expect(copy.getByLabel('Sale unit')).toBeEnabled();
  await expect(copy.getByLabel('Sale unit')).toHaveValue('each');
  const newId = await copy.locator('input[name=id]').inputValue();
  const caller = appRouter.createCaller({
    db,
    network: await resolveNetwork(db, silverId),
    actor: { ...person, admin: true, member: true, networkAdmin: true },
  });
  expect(
    await caller.admin.produce({ id: newId, missingImage: true }),
  ).toMatchObject([{ hasInventory: false }]);
  const next = {
    id: newId,
    name: 'New zucchini',
    farmId: farm.id,
    unit: 'each' as const,
    category: 'Vegetables' as const,
    description: 'Newer edit',
  };
  await caller.admin.updateProduce(next);
  await copy.getByLabel('Description').fill('Stale edit');
  await copy.getByRole('button', { name: 'Save produce' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'changed while you were editing',
  );
  await expect(copy.getByLabel('Description')).toHaveValue('Newer edit');
  await copy.getByLabel('Produce name').fill('   ');
  await copy.getByLabel('Description').fill('Unsaved description');
  await copy.getByRole('button', { name: 'Save produce' }).click();
  await expect(page.getByRole('alert')).toContainText('Enter a produce name');
  await expect(copy.getByLabel('Description')).toHaveValue(
    'Unsaved description',
  );
});

test('Silverstreak farm directory scopes search, links listings and protects status and contact edits', async ({
  page,
}) => {
  const person = await signUpCatalogManager(page.request);
  const actor = { ...person, admin: true, member: true, networkAdmin: true };
  const network = await resolveNetwork(db, silverId);
  const caller = appRouter.createCaller({ db, network, actor });
  const foreign = appRouter.createCaller({
    db,
    network: await resolveNetwork(db, partnerId),
    actor,
  });
  const nonAdmin = appRouter.createCaller({
    db,
    network,
    actor: { ...actor, networkAdmin: false, admin: false },
  });
  await expect(nonAdmin.admin.farms({})).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });

  const location = 'Valley ' + randomUUID().slice(0, 8);
  await db.insert(farms).values(
    Array.from({ length: 25 }, (_, index) => ({
      networkId: silverId,
      name: 'Farm ' + index,
      location,
    })),
  );
  const farm = await caller.admin.createFarm({
    name: 'Zinnia %_ Orchard',
    location,
    active: true,
    contactPhone: '(805) 555-0127',
    notes: 'Meet at the gate.',
  });
  const item = await caller.admin.createProduce({
    name: 'Zinnia lemons',
    category: 'Fruit',
    unit: 'each',
    farmId: farm.id,
    description: '',
  });
  expect(await foreign.admin.farms({ id: farm.id })).toEqual([]);
  expect(await caller.admin.farms({ search: '%_' })).toMatchObject([
    { id: farm.id, produceCount: 1 },
  ]);
  const path = silverOrigin + '/admin/farms';
  await page.goto(path);
  const list = page.getByRole('region', { name: 'Farm directory' });
  const views = page.getByRole('navigation', { name: 'Farm views' });
  const search = page.getByRole('searchbox', { name: 'Search farms' });
  await search.fill(location.toUpperCase());
  await search.press('Enter');
  await expect(list).toContainText('1–25 of 26');
  await list.getByRole('link', { name: 'Next' }).click();
  await expect(list).toContainText('26–26 of 26');
  const row = list.locator('.farm-row').filter({ hasText: farm.name });
  await expect(row.locator('summary')).toContainText('1 listing');
  await views.getByRole('link', { name: 'No produce' }).click();
  await expect(row).toHaveCount(0);
  await expect(list.locator('.farm-row')).toHaveCount(25);
  await views.getByRole('link', { name: 'Missing phone' }).click();
  await expect(list.locator('.farm-row')).toHaveCount(25);
  await search.fill('8055550127');
  await search.press('Enter');
  await expect(list).toContainText('No matching farms.');
  await views.getByRole('link', { name: 'Active', exact: true }).click();
  await expect(row).toBeVisible();
  await row.locator('summary').press('Enter');
  const edit = row.getByRole('form', { name: 'Edit ' + farm.name });
  await expect(edit.getByLabel('Notes')).toHaveValue(farm.notes);
  await expect(row.getByRole('link', { name: /Call/ })).toHaveAttribute(
    'href',
    'tel:8055550127',
  );
  const activeUrl = page.url();
  await row.getByRole('link', { name: 'Add produce' }).click();
  await expect(
    page
      .getByRole('form', { name: 'Add produce' })
      .getByLabel('Farm', { exact: true }),
  ).toHaveValue(farm.id);
  await page.goto(activeUrl);
  await row.locator('summary').click();
  await page.setViewportSize({ width: 320, height: 740 });
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);

  const status = edit.getByLabel('Farm status');
  const save = edit.getByRole('button', { name: 'Save farm' });
  await status.selectOption('inactive');
  await expect(edit).toContainText('hidden from shoppers');
  page.once('dialog', (dialog) => dialog.dismiss());
  await save.click();
  await expect(edit).not.toHaveAttribute('aria-busy', 'true');
  expect((await caller.admin.farms({ id: farm.id }))[0]?.active).toBe(true);
  page.once('dialog', (dialog) => dialog.accept());
  await save.click();
  await expect(page.getByRole('status')).toContainText(
    'saved outside this view',
  );
  await page.getByRole('link', { name: 'View farm' }).click();
  await expect(status).toHaveValue('inactive');
  await expect(row.getByRole('link', { name: 'Add produce' })).toHaveCount(0);
  await row.getByRole('link', { name: 'View 1 listing' }).click();
  const listing = page.locator('#listing-' + item.id);
  await expect(listing.locator('summary')).toContainText('Inactive farm');
  await listing.locator('summary').click();
  await listing.getByRole('link', { name: 'reactivate this farm' }).click();
  await status.selectOption('active');
  page.once('dialog', (dialog) => dialog.accept());
  await save.click();
  await expect(page.getByRole('status')).toContainText(farm.name + ' saved.');

  await edit.getByLabel('Location').fill('   ');
  await edit.getByLabel('Notes').fill('Draft directions');
  await save.click();
  await expect(page.getByRole('alert')).toContainText('Enter a location');
  await expect(edit.getByLabel('Notes')).toHaveValue('Draft directions');
  await caller.admin.updateFarm({
    id: farm.id,
    name: farm.name,
    location,
    contactPhone: farm.contactPhone,
    active: true,
    notes: 'New directions',
  });
  await edit.getByLabel('Location').fill('Updated location');
  await save.click();
  await expect(page.getByRole('alert')).toContainText(
    'changed while you were editing',
  );
  await expect(edit.getByLabel('Notes')).toHaveValue('New directions');
  await expect(edit.getByLabel('Location')).toHaveValue(location);
  await edit.getByLabel('Location').fill('Discard this change');
  await edit.getByRole('button', { name: 'Cancel' }).click();
  await expect(row.locator('summary')).toBeFocused();
  await row.locator('summary').click();
  await expect(edit.getByLabel('Location')).toHaveValue(location);
});

test('Silverstreak operations links a market date to orders and protects driver, hours and stock edits', async ({
  page,
}) => {
  const person = await signUpCatalogManager(page.request);
  const actor = { ...person, member: true, networkAdmin: true, admin: true };
  const network = await resolveNetwork(db, silverId);
  const { admin: api } = appRouter.createCaller({ db, network, actor });
  const foreign = appRouter.createCaller({
    db,
    network: await resolveNetwork(db, partnerId),
    actor,
  }).admin;
  const nonAdmin = appRouter.createCaller({
    db,
    network,
    actor: { ...actor, networkAdmin: false, admin: false },
  }).admin;
  const name = 'Sunday ' + randomUUID().slice(0, 8);
  const market = await api.createMarket({
    name,
    address: '125 Main Street',
    timezone: 'America/Los_Angeles',
  });
  const schedule = {
    marketId: market.id,
    weekday: 0,
    opensMinute: 540,
    closesMinute: 780,
    active: false,
    expectedVersion: null,
  };
  await api.saveSchedule(schedule);
  await expect(api.saveSchedule(schedule)).rejects.toMatchObject({
    code: 'CONFLICT',
  });
  const when = (hours: number) =>
    new Date(Date.now() + hours * 3600000).toISOString();
  const run = await api.scheduleRun({
    marketId: market.id,
    cutoffAt: when(12),
    startsAt: when(24),
    endsAt: when(28),
    deliveryStartAt: when(25),
    deliveryEndAt: when(29),
    deliveryFeeCents: 300,
  });
  const farm = await api.createFarm({
    name: 'Sunday orchard',
    location: 'Ojai',
  });
  const products = await db
    .insert(produce)
    .values(
      Array.from({ length: 26 }, (_, i) => ({
        networkId: silverId,
        farmId: farm.id,
        name: 'Citrus ' + String(i).padStart(2, '0'),
        category: 'Fruit' as const,
        unit: 'lb' as const,
        priceCents: 0,
        description: '',
      })),
    )
    .returning();
  const stock = {
    runId: run.id,
    active: true,
    repeat: false,
    quantity: 12,
    priceCents: 250,
  };
  for (const item of products)
    await api.saveInventory({ ...stock, produceId: item.id });
  const target = products[25]!;
  await expect(nonAdmin.inventoryCatalog()).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  await expect(nonAdmin.marketDates()).rejects.toMatchObject({
    code: 'FORBIDDEN',
  });
  expect(
    (await foreign.inventoryCatalog()).some((row) => row.id === target.id),
  ).toBe(false);
  expect((await foreign.marketDates()).some((row) => row.id === run.id)).toBe(
    false,
  );

  await page.goto(
    silverOrigin + '/admin/markets?q=' + encodeURIComponent(name),
  );
  const marketRow = page.locator('.market-row');
  await marketRow.locator('summary').first().click();
  const details = marketRow.getByRole('form', { name: 'Edit ' + name });
  const version = await details.locator('[name=expectedVersion]').inputValue();
  await details.getByLabel('Market address').fill('315 Main Street');
  await details.getByRole('button', { name: 'Save market' }).click();
  await expect(marketRow.locator('summary').first()).toContainText(
    '315 Main Street',
  );
  await expect(
    api.updateMarket({ ...market, expectedVersion: version }),
  ).rejects.toMatchObject({ code: 'CONFLICT' });
  await marketRow.getByRole('link', { name: 'Inventory', exact: true }).click();
  await expect(page.getByLabel('Market date', { exact: true })).toHaveValue(
    run.id,
  );
  await expect(page.getByRole('region', { name: 'Inventory' })).toContainText(
    '1–25 of 26',
  );
  await page.goto(
    silverOrigin + '/admin/inventory?run=' + run.id + '&produceId=' + target.id,
  );
  const entry = page.getByRole('form', {
    name: 'Inventory for ' + target.name,
  });
  await expect(entry).toBeVisible();
  await expect(page.getByRole('region', { name: 'Inventory' })).toContainText(
    '26–26 of 26',
  );
  await api.saveInventory({ ...stock, produceId: target.id, quantity: 5 });
  await entry.getByLabel('Total quantity').fill('8');
  await entry.getByRole('button', { name: 'Save inventory' }).click();
  await expect(page.getByRole('alert')).toContainText('inventory changed');
  await expect(entry.getByLabel('Total quantity')).toHaveValue('5');
  await entry.getByLabel('Total quantity').fill('0');
  await entry.getByRole('button', { name: 'Save inventory' }).click();
  await expect(page.getByRole('status')).toContainText('inventory saved');
  await page.getByRole('link', { name: 'Sold out' }).click();
  await expect(page.locator('.stock-row')).toHaveCount(1);
  await page.locator('.stock-row summary').click();

  await db
    .insert(customerProfiles)
    .values({ networkId: silverId, userId: person.id })
    .onConflictDoNothing();
  await db.insert(driverProfiles).values({
    networkId: silverId,
    userId: person.id,
    phone: '8055550115',
    status: 'approved',
    vehicle: 'Van',
  });
  const [order] = await db
    .insert(orders)
    .values({
      networkId: silverId,
      customerId: person.id,
      runId: run.id,
      requestId: randomUUID(),
      customerName: 'Order tester',
      phone: '(805) 555-0197',
      address: '8 Main St',
      deliveryNotes: 'Side door',
      deliveryFeeCents: 300,
      estimatedTotalCents: 750,
    })
    .returning();
  await page.getByRole('link', { name: 'Orders for this date' }).click();
  await expect(page.getByLabel('Market date')).toHaveValue(run.id);
  const search = page.getByRole('searchbox');
  await search.fill('8055550197');
  await search.press('Enter');
  const row = page.locator('.order-row');
  await expect(row.locator('summary.directory-grid')).toContainText(
    'Order tester',
  );
  await row.locator('summary.directory-grid').press('Enter');
  await expect(row).toContainText('Side door');
  const driver = row.getByLabel('Driver', { exact: true });
  const save = row.getByRole('button', { name: 'Save assignment' });
  await driver.selectOption(person.id);
  await api.assignDriver({ orderId: order!.id, driverId: person.id });
  await save.click();
  await expect(page.getByRole('alert')).toContainText('order changed');
  await expect(driver).toHaveValue(person.id);
  await driver.selectOption('');
  await save.click();
  await expect(row.locator('summary.directory-grid')).toContainText(
    'Unassigned',
  );
  await search.fill('#' + order!.id.slice(0, 8));
  await search.press('Enter');
  await page.getByRole('link', { name: 'Unassigned' }).click();
  await row.locator('summary.directory-grid').click();
  await driver.selectOption(person.id);
  await save.click();
  await expect(page.getByRole('status')).toContainText('Assignment saved');
  await expect(row).toHaveCount(0);
  await page.getByRole('link', { name: 'View order' }).click();
  await expect(row.locator('summary.directory-grid')).toContainText('Claimed');
  await expect(row.locator('summary.directory-grid')).toContainText(
    person.name,
  );
  expect(await foreign.orders({ search: order!.id })).toEqual([]);
  await page.setViewportSize({ width: 320, height: 740 });
  await row.locator('summary.directory-grid').click();
  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(320);
});
