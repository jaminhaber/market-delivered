export const previewEnabled =
  import.meta.env.DEV && process.env.SILVERSTREAK_UI_MOCK === '1';

export const previewProfile = {
  name: 'Alex Rivera',
  admin: false,
  driver: { status: 'approved' },
};

export const driverScenarios = {
  empty: 'No active trip',
  shop: 'Shopping',
  pack: 'Packing',
  deliver: 'Delivery',
};

export type DriverScenario = keyof typeof driverScenarios;

export function driverScenario(value: string | null): DriverScenario {
  return value && Object.hasOwn(driverScenarios, value)
    ? (value as DriverScenario)
    : 'shop';
}
