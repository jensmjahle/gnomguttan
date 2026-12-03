// Legacy exchanges can have nullable prices and lack serving data. Don't invent
// a price or a purchasable serving when the API doesn't provide one.
export function isOlborsPrice(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

export function canShowOlborsGauge(current: unknown, min: unknown, max: unknown): boolean {
  return isOlborsPrice(current) && isOlborsPrice(min) && isOlborsPrice(max) && max > min;
}

export function olborsServings(value: unknown): { volume_ml: number; stock?: number | null }[] {
  if (!Array.isArray(value)) return [];
  const servings = new Map<number, { volume_ml: number; stock?: number | null }>();
  for (const item of value) {
    if (item == null || typeof item !== 'object') continue;
    const { volume_ml, stock } = item;
    if (!Number.isInteger(volume_ml) || volume_ml <= 0 ||
        (stock != null && (!Number.isInteger(stock) || stock < 0))) continue;
    if (!servings.has(volume_ml)) servings.set(volume_ml, { volume_ml, stock });
  }
  return [...servings.values()];
}
