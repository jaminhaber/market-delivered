export const POUND_STEP = 0.25;

export function quantityStep(unit: string) {
  return unit === 'lb' ? POUND_STEP : 1;
}

export function validQuantity(quantity: number, unit: string) {
  return quantity >= 0 && Number.isInteger(quantity / quantityStep(unit));
}

// Round each line once so the amounts on the receipt add up to the total.
export function lineTotalCents(priceCents: number, quantity: number) {
  return Math.round(priceCents * quantity);
}
