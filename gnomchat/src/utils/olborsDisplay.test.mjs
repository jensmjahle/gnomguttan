import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canShowOlborsGauge, isOlborsPrice, olborsServings } from './olborsDisplay.ts';

test('missing and non-finite prices do not reach the gauge', () => {
  for (const price of [null, undefined, NaN, Infinity, '100', -1]) {
    assert.equal(canShowOlborsGauge(price, 0, 200), false);
    assert.equal(canShowOlborsGauge(100, price, 200), false);
    assert.equal(canShowOlborsGauge(100, 0, price), false);
  }
  assert.equal(canShowOlborsGauge(100, 100, 100), false);
  assert.equal(canShowOlborsGauge(0, 0, 200), true);
  assert.equal(isOlborsPrice(0), true);
});

test('missing legacy servings do not create a purchasable option', () => {
  for (const raw of [undefined, null, '500', {}]) assert.deepEqual(olborsServings(raw), []);
});

test('valid purchase options retain their volume and stock, including zero', () => {
  const valid = [{ volume_ml: 330, stock: 0 }, { volume_ml: 500, stock: null }];
  assert.deepEqual(olborsServings([...valid, null, { volume_ml: -1, stock: 3 }, { volume_ml: 40, stock: -1 }, valid[0]]), valid);
});
