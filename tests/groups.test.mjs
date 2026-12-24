import test from 'node:test';
import assert from 'node:assert/strict';
import { balancedRandomGroups } from '../server/groups.mjs';

function seeded(seed) {
  return () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 0x100000000; };
}

test('31 students in six groups: every student appears once and sizes differ by at most one', () => {
  const roster = Array.from({ length: 31 }, (_, index) => `p${index + 1}`);
  const original = [...roster];
  const result = balancedRandomGroups(roster, 6, seeded(73));
  assert.equal(result.groupCount, 6);
  assert.deepEqual(result.groups.map(g => g.playerIds.length).sort(), [5, 5, 5, 5, 5, 6]);
  assert.deepEqual(result.groups.flatMap(g => g.playerIds).sort(), [...roster].sort());
  assert.deepEqual(roster, original, 'do not mutate the live roster');
  assert.notDeepEqual(result.groups.flatMap(g => g.playerIds), roster, 'shuffle changes the original seat order');
});

test('small rosters never create empty groups and empty lobbies can be previewed', () => {
  assert.deepEqual(balancedRandomGroups([], 6), { requestedGroupCount: 6, groupCount: 0, groups: [] });
  const result = balancedRandomGroups(['a', 'b'], 6, seeded(2));
  assert.equal(result.requestedGroupCount, 6);
  assert.equal(result.groupCount, 2);
  assert.ok(result.groups.every(g => g.playerIds.length === 1));
});

test('all supported class sizes preserve balanced, complete membership', () => {
  for (let count = 1; count <= 40; count++) {
    for (const requested of [1, 3, 6, 8, 10, 40]) {
      const ids = Array.from({ length: count }, (_, i) => `s${i}`);
      const result = balancedRandomGroups(ids, requested, seeded(count * requested));
      const sizes = result.groups.map(g => g.playerIds.length);
      assert.equal(result.groupCount, Math.min(count, requested));
      assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1);
      assert.equal(new Set(result.groups.flatMap(g => g.playerIds)).size, count);
      assert.deepEqual(result.groups.flatMap(g => g.playerIds).sort(), ids.sort());
    }
  }
});

test('invalid input cannot silently duplicate or discard students', () => {
  assert.throws(() => balancedRandomGroups(['a', 'a'], 2), /Duplicate/);
  assert.throws(() => balancedRandomGroups([''], 2), /nonempty/);
  for (const count of [0, -1, 1.5, 41, NaN]) assert.throws(() => balancedRandomGroups(['a'], count), RangeError);
  for (const value of [-0.1, 1, NaN]) assert.throws(() => balancedRandomGroups(['a', 'b'], 2, () => value), RangeError);
});
