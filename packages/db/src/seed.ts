import { networkValues } from './network-scope.js';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { eq } from 'drizzle-orm';
import {
  createDatabase,
  networks,
  networkDatabase,
  farms,
  produce,
  markets,
  marketSchedules,
  scheduleInventory,
  runMarketRunsJob,
} from './index.js';

if (process.env.NODE_ENV === 'production')
  throw new Error('Demo seeding is disabled in production.');
if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
const silverLake = process.argv[2] === '--silver-lake';
const slug = process.argv[2];
const target = new URL(process.env.DATABASE_URL);
if (
  silverLake &&
  !['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
)
  throw new Error('The Silver Lake seed requires a local database.');
const silverstreakNetworkId = silverLake
  ? parseEnv(
      readFileSync(
        new URL('../../../apps/silverstreak/.env', import.meta.url),
        'utf8',
      ),
    ).SILVERSTREAK_NETWORK_ID
  : undefined;
if (silverLake && !silverstreakNetworkId)
  throw new Error(
    'Set SILVERSTREAK_NETWORK_ID in apps/silverstreak/.env first.',
  );
const { db: rootDb, pool } = createDatabase(process.env.DATABASE_URL);
const [network] = silverstreakNetworkId
  ? await rootDb
      .select()
      .from(networks)
      .where(eq(networks.id, silverstreakNetworkId))
  : slug
    ? await rootDb.select().from(networks).where(eq(networks.slug, slug))
    : [];
if (!network || network.deletedAt) {
  await pool.end();
  throw new Error(
    silverLake
      ? 'The configured SilverStreak network was not found in the local database.'
      : 'Create a network first, then use npm run db:seed -- network-slug',
  );
}
const db = networkDatabase(rootDb, network.id, '');
function demoId(key: string) {
  const hex = createHash('sha256')
    .update(`${network!.id}:${silverLake ? 'silver-lake:' : ''}${key}`)
    .digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
const ojaiItems = [
  [
    'Heirloom tomatoes',
    'Sun-ripened, colorful, and full of summer flavor.',
    'Vegetables',
    'lb',
    450,
    24,
    0,
  ],
  [
    'Rainbow carrots',
    'A sweet, crunchy mix in purple, orange, and gold.',
    'Vegetables',
    'bunch',
    350,
    18,
    0,
  ],
  [
    'Lacinato kale',
    'Tender dark leaves for salads, soups, and sautés.',
    'Vegetables',
    'bunch',
    300,
    15,
    0,
  ],
  [
    'Summer squash',
    'Fresh-picked zucchini and golden squash.',
    'Vegetables',
    'lb',
    275,
    30,
    0,
  ],
  [
    'Honeycrisp apples',
    'Crisp, juicy apples with a bright, sweet finish.',
    'Fruit',
    'lb',
    325,
    40,
    1,
  ],
  [
    'Albion strawberries',
    'Fragrant berries, picked at their sweetest.',
    'Fruit',
    'basket',
    600,
    12,
    1,
  ],
  [
    'Yellow peaches',
    'Golden-fleshed peaches, perfect for eating fresh.',
    'Fruit',
    'lb',
    400,
    20,
    1,
  ],
  [
    'Fresh basil',
    'Aromatic green leaves for pesto and summer plates.',
    'Herbs',
    'bunch',
    250,
    16,
    2,
  ],
  [
    'Rosemary',
    'Woodsy, fragrant sprigs, freshly cut.',
    'Herbs',
    'bunch',
    200,
    10,
    2,
  ],
  [
    'Butter lettuce',
    'Soft, delicate leaves with a gentle crunch.',
    'Vegetables',
    'each',
    300,
    0,
    2,
  ],
  [
    'Sugar snap peas',
    'Sweet, crisp pods for snacking or a quick stir-fry.',
    'Vegetables',
    'lb',
    500,
    14,
    0,
  ],
  [
    'Fresh mint',
    'Bright, cooling leaves for tea, salads, and lemonade.',
    'Herbs',
    'bunch',
    200,
    8,
    2,
  ],
] as const;
const items = silverLake
  ? ([
      [
        'Rainbow carrots',
        'Sweet, crunchy carrots.',
        'Vegetables',
        'bunch',
        350,
        24,
        0,
      ],
      ['Lacinato kale', 'Dark leafy kale.', 'Vegetables', 'bunch', 325, 18, 0],
      [
        'Watermelon radishes',
        'Crisp radishes with pink centers.',
        'Vegetables',
        'bunch',
        400,
        14,
        0,
      ],
      [
        'Satsuma mandarins',
        'Sweet, easy-peeling citrus.',
        'Fruit',
        'lb',
        425,
        25,
        1,
      ],
      ['Navel oranges', 'Juicy, seedless oranges.', 'Fruit', 'lb', 350, 30, 1],
      [
        'Fuyu persimmons',
        'Sweet persimmons with firm flesh.',
        'Fruit',
        'lb',
        500,
        16,
        1,
      ],
      [
        'Butter lettuce',
        'Tender, mild lettuce.',
        'Vegetables',
        'each',
        325,
        14,
        2,
      ],
      [
        'Flat-leaf parsley',
        'Fresh, fragrant parsley.',
        'Herbs',
        'bunch',
        250,
        12,
        2,
      ],
      ['Rosemary', 'Woodsy sprigs for roasting.', 'Herbs', 'bunch', 250, 10, 2],
    ] as const)
  : ojaiItems;
const location = silverLake ? 'Southern California (sample)' : 'Ojai, CA';
const farmNames = silverLake
  ? ['Demo Greens Farm', 'Demo Citrus Orchard', 'Demo Herb Garden']
  : ['Willow Creek Farm', 'Sunstone Orchard', 'Little Sprout Gardens'];
const seedFarms = farmNames.map((name, index) => ({
  id: demoId(`farm-${index + 1}`),
  name,
  location,
}));
try {
  await db.transaction(async (tx) => {
    await tx
      .insert(farms)
      .values(networkValues(tx, seedFarms))
      .onConflictDoUpdate({ target: farms.id, set: { location } });
    await tx
      .insert(produce)
      .values(
        networkValues(
          tx,
          items.map(
            (
              [
                name,
                description,
                category,
                unit,
                priceCents,
                availableQuantity,
                farm,
              ],
              i,
            ) => ({
              id: demoId(`produce-${i}`),
              farmId: seedFarms[farm]!.id,
              name,
              description,
              category,
              unit,
              priceCents,
              availableQuantity,
            }),
          ),
        ),
      )
      .onConflictDoNothing();
  });
  await db.transaction(async (tx) => {
    // These are different operators and locations, not one market with two days.
    // Sources checked 2026-10-21:
    // https://www.ojaicommunityfarmersmarket.com/location
    // https://www.ojaicommunityfarmersmarket.com/faqs-1-1 (Thanksgiving closure)
    // https://www.ojairotie.com/journal/farmers-market
    const ojaiSchedules = [
      {
        key: '000000000010',
        name: 'Ojai Community Farmers Market',
        address: '414 E. Ojai Avenue, Ojai, CA 93023',
        weekday: 4,
        opens: 15,
        closes: 19,
      },
      {
        key: '000000000011',
        name: 'Ojai Certified Farmers Market',
        address: '300 E. Matilija Street, Ojai, CA 93023',
        weekday: 0,
        opens: 9,
        closes: 13,
      },
    ];
    // Silver Lake hours from LA County. Echo Park and Atwater hours from Food Access LA.
    const schedules = silverLake
      ? [
          {
            key: 'silver-lake',
            name: 'Silver Lake Farmers Market',
            address: '3700 Sunset Blvd., Los Angeles, CA 90026',
            weekday: 6,
            opens: 8,
            closes: 13.5,
          },
          {
            key: 'echo-park',
            name: 'Echo Park Farmers Market',
            address: '1146 Logan St., Los Angeles, CA 90026',
            weekday: 5,
            opens: 15,
            closes: 19.5,
          },
          {
            key: 'atwater-village',
            name: 'Atwater Village Farmers Market',
            address: '3528 Larga Ave., Los Angeles, CA 90039',
            weekday: 0,
            opens: 9,
            closes: 14,
          },
        ]
      : ojaiSchedules;
    for (const schedule of schedules) {
      const marketId = demoId(`market-${schedule.key}`);
      const scheduleId = demoId(`schedule-${schedule.key}`);
      await tx
        .insert(markets)
        .values(
          networkValues(tx, {
            id: marketId,
            name: schedule.name,
            address: schedule.address,
            timezone: 'America/Los_Angeles',
          }),
        )
        .onConflictDoUpdate({
          target: markets.id,
          set: {
            name: schedule.name,
            address: schedule.address,
            timezone: 'America/Los_Angeles',
          },
        });
      await tx
        .insert(marketSchedules)
        .values(
          networkValues(tx, {
            id: scheduleId,
            marketId,
            weekday: schedule.weekday,
            opensMinute: schedule.opens * 60,
            closesMinute: schedule.closes * 60,
            cutoffMinutes: 720,
            deliveryDurationMinutes: (schedule.closes - schedule.opens) * 60,
            deliveryFeeCents: 500,
            skipThanksgiving: schedule.weekday === 4,
          }),
        )
        .onConflictDoNothing();
      await tx
        .insert(scheduleInventory)
        .values(
          networkValues(
            tx,
            items.map((item, i) => ({
              scheduleId,
              produceId: demoId(`produce-${i}`),
              priceCents: item[4],
              quantity: item[5],
            })),
          ),
        )
        .onConflictDoNothing();
    }
  });
  await runMarketRunsJob(db, 'cli');
  console.log(
    silverLake
      ? 'Silver Lake seed ready: 3 recurring markets and 9 sample produce items. Existing orders and inventory preserved.'
      : 'Ojai seed ready: 3 fictional source vendors, 12 produce items, and recurring Thursday/Sunday market schedules. Booked runs and existing inventory preserved.',
  );
} finally {
  await pool.end();
}
