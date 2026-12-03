import { test } from 'node:test';
import assert from 'node:assert/strict';
import { kioskRecords } from './olbors-kiosk.js';

const beer = (id, current_price, fixed_price = false, active = true) => ({ id, current_price, fixed_price, active });
test('daily highs include the opening price and use the Oslo calendar day', () => {
  const now = Date.parse('2026-07-03T22:30:00Z'); // 4 July in Oslo.
  const update = (event_beer_id, updated_at, old_price, new_price) => ({ event_beer_id, updated_at, old_price, new_price });
  const rows = kioskRecords({
    beers: [beer('a', 70), beer('b', 60), beer('fixed', 5, true), beer('hidden', 90, false, false)],
    priceUpdates: [update('a', '2026-07-03T21:59:00Z', 200, 85), update('a', '2026-07-03T22:05:00Z', 85, 95),
      update('a', '2026-07-03T22:26:00Z', 95, 70), update('b', '2026-07-03T22:17:00Z', 110, 60)],
    transactions: [],
  }, now);
  assert.deepEqual(rows.highs, [{ beerId: 'a', price: 95 }, { beerId: 'b', price: 110 }]);
});

test('best buy uses the paid total divided by volume and excludes fixed-price orders', () => {
  const purchase = (id, event_beer_id, total_price, qty, volume_ml, fixed_price_purchase = false) =>
    ({ id, event_beer_id, total_price, qty, volume_ml, fixed_price_purchase });
  const result = kioskRecords({ beers: [beer('a', 70), beer('fixed', 0, true)],
    priceUpdates: [],
    transactions: [purchase('one', 'a', 40, 1, 500), purchase('two', 'a', 60, 2, 500),
      purchase('tie', 'a', 30, 1, 500), purchase('free', 'fixed', 0, 1, 40), purchase('locked', 'a', 0, 1, 40, true)],
  });
  assert.deepEqual(result.bestBuy, { txId: 'two', beerId: 'a', pricePerLiter: 60 });
});
