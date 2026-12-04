import { strict as assert } from 'node:assert';
import test from 'node:test';
import { boundedJson, CACHE_CHAR_LIMIT, createBoundedCacheStorage, fitMatrixCache, snapshotWithQueries } from '../src/data/cacheBudget.ts';
import { JsonBodyTooLargeError, readJsonBody } from '../src/services/readJsonBody.ts';

test('an oversized cached value never reaches the persistence write', () => {
  let readPastOversizedValue = false;
  const existing = {
    photo: 'x'.repeat(18 * 1024 * 1024),
    get later() { readPastOversizedValue = true; return true; },
  };
  assert.equal(boundedJson(existing), undefined);
  assert.equal(readPastOversizedValue, false);
  assert.equal(boundedJson({ text: '\\'.repeat(40) }, 64), undefined);
  assert.equal(boundedJson({ room: 'Ølbørsen' }), '{"room":"Ølbørsen"}');
});

test('the combined cache is bounded, but keeps recent small entries after a huge entry', () => {
  const q = (dataUpdatedAt, data) => ({ state: { dataUpdatedAt, data } });
  const header = '{"queries":[';
  const footer = ']}';
  const queries = [
    q(3, 'x'.repeat(CACHE_CHAR_LIMIT)),
    q(2, 'å'.repeat(24)),
    q(4, 'ø'.repeat(24)),
    q(1, 'æ'.repeat(24)),
  ];
  const encoded = header + snapshotWithQueries(header + footer, queries, 164) + footer;
  assert.ok(encoded.length <= 164);
  assert.deepEqual(JSON.parse(encoded).queries, [queries[2], queries[1]]);
});

test('upgrade bypasses an oversized legacy row and native writes stay bounded', async () => {
  const reads = [];
  const removed = [];
  const writes = [];
  const cache = createBoundedCacheStorage({
    getItem: async (key) => { reads.push(key); return null; },
    setItem: async (key, value) => { writes.push([key, value]); },
    removeItem: async (key) => { removed.push(key); },
  }, 'legacy-cache');
  assert.equal(await cache.getItem('new-cache'), null);
  await cache.setItem('new-cache', { state: { value: 'x'.repeat(18 * 1024 * 1024) } });
  await cache.setItem('new-cache', { state: { value: 'room' } });
  assert.deepEqual(reads, ['new-cache']);
  assert.deepEqual(removed, ['legacy-cache']);
  assert.deepEqual(writes, [['new-cache', '{"state":{"value":"room"}}']]);
});

test('one oversized Matrix timeline does not freeze the rest of the offline cache', () => {
  const rooms = [{ name: 'Stories' }, { name: 'Gnomguttan' }];
  const recent = [{ body: 'Hei!' }];
  const cache = fitMatrixCache(rooms, [
    ['!stories', [{ body: 'x'.repeat(CACHE_CHAR_LIMIT) }]],
    ['!gnom', recent],
  ]);
  assert.deepEqual(cache, { rooms, timelines: { '!gnom': recent } });
  assert.ok(boundedJson({ state: cache, version: 0 }));
});

test('streamed JSON preserves split UTF-8 characters and handles empty responses', async () => {
  const bytes = new TextEncoder().encode('{"name":"Ølbørs 🍺"}');
  const response = new Response(new ReadableStream({
    start(controller) {
      for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
      controller.close();
    },
  }));
  assert.deepEqual(JSON.parse(await readJsonBody(response)), { name: 'Ølbørs 🍺' });
  assert.equal(await readJsonBody(new Response(null, { status: 204 })), '');
});

test('the response limit is enforced on streamed bytes and cancels download', async () => {
  let cancelled = false;
  const response = new Response(new ReadableStream({
    pull(controller) { controller.enqueue(new Uint8Array(32)); },
    cancel() { cancelled = true; },
  }));
  await assert.rejects(readJsonBody(response, 63), JsonBodyTooLargeError);
  assert.equal(cancelled, true);
  assert.equal(response.body.locked, false);
});
