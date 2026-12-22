import { test } from 'node:test';
import assert from 'node:assert/strict';
import { istDate, nextValidDates, resolveDayOffset, validateSlot } from '../lib/dates.js';

test('IST day rolls over at 18:30 UTC', () => {
  assert.equal(istDate(new Date('2026-12-22T18:29:00Z')), '2026-12-22');
  assert.equal(istDate(new Date('2026-12-22T18:31:00Z')), '2026-12-23');
});

test('window is today..+3 in IST, Sunday removed', () => {
  // Sat 26 Dec 01:30 IST -> 26, (27 is Sunday), 28, 29
  assert.deepEqual(nextValidDates(new Date('2026-12-25T20:00:00Z')), ['2026-12-26', '2026-12-28', '2026-12-29']);
});

test('"parso" (+2) from Friday lands on Sunday and is refused', () => {
  const r = resolveDayOffset(2, new Date('2026-12-25T06:00:00Z')); // Fri 25 Dec IST
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'sunday');
});

test('offset beyond 3 days is refused', () => {
  assert.equal(resolveDayOffset(4).reason, 'too_far');
});

test('slot validation', () => {
  const now = new Date('2026-12-23T06:00:00Z');
  assert.equal(validateSlot({ date: '2026-12-24', slot: 'evening' }, now).ok, true);
  assert.equal(validateSlot({ date: '2026-12-24', slot: 'night' }, now).reason, 'bad_slot');
  assert.equal(validateSlot({ date: '2026-12-27', slot: 'morning' }, now).reason, 'sunday');
});
