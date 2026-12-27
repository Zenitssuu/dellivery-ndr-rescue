import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mergeMessages } from '../../web/src/messages.js';

const m = (id) => ({ id, text: `m${id}` });
const local = { id: 'local-1', local: true, text: 'hi' };
const ids = (list) => list.map((x) => x.id);

test('overlapping polls never show a message twice', () => {
  const once = mergeMessages([m(1), local], [m(2), m(3)]);
  assert.deepEqual(ids(once), [1, 2, 3]);
  assert.deepEqual(ids(mergeMessages(once, [m(2), m(3)])), [1, 2, 3]);
  assert.deepEqual(ids(mergeMessages(once, [m(2), m(3), m(4)])), [1, 2, 3, 4]);
});

test('polls answered out of order still show messages in order', () => {
  assert.deepEqual(ids(mergeMessages(mergeMessages([m(1)], [m(4)]), [m(2), m(3), m(4)])), [1, 2, 3, 4]);
});

test('a late duplicate poll does not remove the message being sent', () => {
  assert.deepEqual(ids(mergeMessages([m(1), m(2), local], [m(2)])), [1, 2, 'local-1']);
});
