// Shared geometry for the web SVG and the native SVG.
export const PRICE_GAUGE_VIEWBOX = '0 0 68 32';
export const PRICE_GAUGE_CENTER = { x: 34, y: 28 };
export const PRICE_GAUGE_ZONES = [
  { path: 'M 8 28 A 26 26 0 0 1 21 5.48', color: '#289569' },
  { path: 'M 21 5.48 A 26 26 0 0 1 47 5.48', color: '#eab740' },
  { path: 'M 47 5.48 A 26 26 0 0 1 60 28', color: '#d4514d' },
] as const;

export function priceGaugeNeedle(price: number, min: number, max: number) {
  const fraction = [price, min, max].every(Number.isFinite) && max > min
    ? Math.max(0, Math.min(1, (price - min) / (max - min)))
    : 0.5;
  const angle = Math.PI * (1 - fraction);
  return {
    x: PRICE_GAUGE_CENTER.x + 22 * Math.cos(angle),
    y: PRICE_GAUGE_CENTER.y - 22 * Math.sin(angle),
  };
}

export const formatGaugeBound = (price: number) => price.toLocaleString('nb-NO', { maximumFractionDigits: 2 });

export function hourlyGaugeChange(change: number) {
  const rounded = Math.round(Math.abs(change) * 100) / 100;
  const direction = rounded > 0 ? Math.sign(change) : 0;
  return {
    direction,
    label: direction === 0 ? 'Uendret' : `${direction > 0 ? '+' : '−'}${formatGaugeBound(rounded)}`,
  };
}
