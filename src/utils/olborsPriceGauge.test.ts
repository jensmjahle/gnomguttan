import { describe, expect, it } from 'vitest';
import { hourlyGaugeChange, priceGaugeNeedle } from './olborsPriceGauge';

describe('Ølbørs price gauge', () => {
  it('points left at min, up at the halfway point and right at max', () => {
    expect(priceGaugeNeedle(30, 30, 150).x).toBeCloseTo(12);
    expect(priceGaugeNeedle(90, 30, 150)).toEqual({ x: 34, y: 6 });
    expect(priceGaugeNeedle(150, 30, 150)).toEqual({ x: 56, y: 28 });
  });

  it('clamps extreme prices and has a safe fallback for flat or invalid ranges', () => {
    expect(priceGaugeNeedle(0, 30, 150)).toEqual(priceGaugeNeedle(30, 30, 150));
    expect(priceGaugeNeedle(999, 30, 150)).toEqual(priceGaugeNeedle(150, 30, 150));
    expect(priceGaugeNeedle(40, 40, 40)).toEqual({ x: 34, y: 6 });
    expect(priceGaugeNeedle(NaN, 30, 150)).toEqual({ x: 34, y: 6 });
  });

  it('keeps the hourly sign without showing a rounded negative zero', () => {
    expect(hourlyGaugeChange(-0.001)).toEqual({ direction: 0, label: 'Uendret' });
    expect(hourlyGaugeChange(-1.25)).toEqual({ direction: -1, label: '−1,25' });
    expect(hourlyGaugeChange(3)).toEqual({ direction: 1, label: '+3' });
  });
});
