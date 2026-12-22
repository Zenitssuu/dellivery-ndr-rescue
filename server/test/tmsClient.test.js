import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TmsClient, idempotencyKey, TmsError } from '../tms/client.js';
import { SlidingWindowLimiter } from '../tms/rateLimiter.js';
import { shipmentReflects } from '../tms/writes.js';
import { createFakeTms, mulberry32 } from './fakeTms.js';

const noLimit = { take: async () => {}, pauseFor() {} };
const fastSleep = async () => {};

function client(fake, extra = {}) {
  return new TmsClient({ baseUrl: 'http://tms.test', apiKey: 'k', tenantId: 't1', fetchImpl: fake.fetchImpl, sleep: fastSleep, limiter: noLimit, random: mulberry32(1), ...extra });
}

test('retries 5xx on reads until success', async () => {
  const fake = createFakeTms({ fail500: 0.5 });
  const s = await client(fake).getShipment('AWB100000');
  assert.equal(s.awb, 'AWB100000');
});

test('lost response after a successful write does not double-book', async () => {
  // first reply is lost -> client retries with the same key -> TMS replays instead of booking again
  const fakeOnce = createFakeTms({});
  let first = true;
  const fetchImpl = async (url, init) => {
    const res = await fakeOnce.fetchImpl(url, init);
    if (init?.method === 'POST' && first) { first = false; return new Response('{"error":{"code":"INTERNAL"}}', { status: 500 }); }
    return res;
  };
  const c2 = client({ fetchImpl });
  const r = await c2.reattempt('AWB100001', { date: '2026-12-24', slot: 'morning', note: 'n' });
  assert.equal(r.replay, true);
  assert.equal(fakeOnce.bookings.get('AWB100001'), 1);
});

test('chaos: 60 writes under 30% 500s + 30% lost responses book each shipment exactly once', async () => {
  const fake = createFakeTms({ fail500: 0.3, loseResponse: 0.3, rng: mulberry32(42) });
  const c = client(fake, { maxAttempts: 12 });
  for (let i = 0; i < 60; i++) {
    const awb = `AWB${100000 + i}`;
    await c.reattempt(awb, { date: '2026-12-24', slot: 'evening', note: 'x' });
    // a duplicate call from our side (e.g. agent re-ran) must also be a no-op
    await c.reattempt(awb, { date: '2026-12-24', slot: 'evening', note: 'x' });
  }
  for (let i = 0; i < 60; i++) assert.equal(fake.bookings.get(`AWB${100000 + i}`), 1, `AWB${100000 + i}`);
});

test('POST without an idempotency key is never retried', async () => {
  let calls = 0;
  const fetchImpl = async () => { calls++; return new Response('{}', { status: 500 }); };
  const c = client({ fetchImpl });
  await assert.rejects(c.request('POST', '/v1/shipments/X/rto', { body: {} }), TmsError);
  assert.equal(calls, 1);
});

test('429 honours Retry-After and pauses the limiter', async () => {
  const sleeps = [];
  let paused = 0;
  const fake = createFakeTms({ rateLimitEvery: 2 });
  const c = new TmsClient({ baseUrl: 'http://tms.test', apiKey: 'k', tenantId: 't1', fetchImpl: fake.fetchImpl, sleep: async (ms) => sleeps.push(ms), limiter: { take: async () => {}, pauseFor: (ms) => { paused = ms; } } });
  await c.getShipment('AWB100000');
  await c.getShipment('AWB100000');
  assert.ok(sleeps.includes(2000));
  assert.equal(paused, 2000);
  assert.equal(c.stats.rateLimited, 1);
});

test('4xx is returned as a definite error, not retried', async () => {
  const fake = createFakeTms({});
  const c = client(fake);
  await assert.rejects(c.reattempt('AWB100002', { date: 'bad', slot: 'morning' }), (e) => e.status === 422 && e.code === 'BAD_DATE');
  assert.equal(fake.calls, 1);
});

test('pagination walks every page', async () => {
  const fake = createFakeTms({ ndrCount: 123, fail500: 0.2 });
  const c = client(fake);
  const seen = [];
  for await (const n of c.iterNdrs({ perPage: 50 })) seen.push(n.ndr_id);
  assert.equal(seen.length, 123);
  assert.equal(new Set(seen).size, 123);
});

test('idempotency key is stable across key order and differs by payload', () => {
  const a = idempotencyKey({ tenantId: 't', awb: 'A', action: 'reattempt', payload: { date: 'd', slot: 's' } });
  const b = idempotencyKey({ tenantId: 't', awb: 'A', action: 'reattempt', payload: { slot: 's', date: 'd' } });
  const c = idempotencyKey({ tenantId: 't', awb: 'A', action: 'reattempt', payload: { slot: 'evening', date: 'd' } });
  assert.equal(a, b);
  assert.notEqual(a, c);
});

test('sliding window limiter never allows more than the limit per window', async () => {
  let now = 0;
  const waits = [];
  const lim = new SlidingWindowLimiter({ limit: 28, windowMs: 60_000, now: () => now, sleep: async (ms) => { waits.push(ms); now += ms; } });
  for (let i = 0; i < 60; i++) await lim.take();
  // 60 calls at 28/min need at least two full windows
  assert.ok(now >= 120_000, `clock advanced ${now}`);
  assert.ok(waits.length >= 2);
});

test('read-back check recognises a write that landed', () => {
  assert.ok(shipmentReflects('reattempt', { date: 'd', slot: 'morning' }, { next_attempt: { date: 'd', slot: 'morning' } }));
  assert.ok(!shipmentReflects('reattempt', { date: 'd', slot: 'evening' }, { next_attempt: { date: 'd', slot: 'morning' } }));
  assert.ok(shipmentReflects('opt_out', {}, { opted_out: true }));
});
