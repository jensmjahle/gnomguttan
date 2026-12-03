import { formatGaugeBound, hourlyGaugeChange, PRICE_GAUGE_CENTER, PRICE_GAUGE_VIEWBOX, PRICE_GAUGE_ZONES, priceGaugeNeedle } from "@/utils/olborsPriceGauge";

export function PriceGauge({ name, price, min, max }: { name: string; price: number; min: number; max: number }) {
  const needle = priceGaugeNeedle(price, min, max);
  return <div className="ol-price-gauge" role="img" aria-label={`Pris for ${name}: ${formatGaugeBound(price)} kroner per liter. Min ${formatGaugeBound(min)}, maks ${formatGaugeBound(max)}.`}>
    <svg viewBox={PRICE_GAUGE_VIEWBOX} aria-hidden="true">
      {PRICE_GAUGE_ZONES.map(({ path, color }) => <path key={color} d={path} stroke={color} strokeWidth={4} fill="none" />)}
      <line x1={PRICE_GAUGE_CENTER.x} y1={PRICE_GAUGE_CENTER.y} x2={needle.x} y2={needle.y} stroke="currentColor" strokeWidth={2.4} strokeLinecap="round" />
      <circle cx={PRICE_GAUGE_CENTER.x} cy={PRICE_GAUGE_CENTER.y} r={3} fill="currentColor" />
    </svg>
    <span className="ol-price-gauge-bounds" aria-hidden="true"><span>{formatGaugeBound(min)}</span><span>{formatGaugeBound(max)}</span></span>
  </div>;
}

export function MobileHourlyChange({ change }: { change: number }) {
  const { direction, label } = hourlyGaugeChange(change);
  return <span className={`ol-gauge-hour ${direction > 0 ? "ol-up" : direction < 0 ? "ol-down" : ""}`}
    title="Prisendring siste time, kroner per liter">
    <span aria-hidden="true">{direction === 0 ? label : `${label} /t`}</span>
    <span className="sr-only">{direction === 0 ? "Uendret siste time" : `${label} kroner per liter siste time`}</span>
  </span>;
}
