'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/game/classroom-engine.js'), 'utf8');
const context = vm.createContext({});
vm.runInContext(source, context, { filename: 'classroom-engine.js' });
const E = context.NAClassroom;
const R = E.DEFAULT_RULES;
const plain = value => JSON.parse(JSON.stringify(value));
const fresh = (id = '70101', character = 0) => E.createProgress(id, character);
function memoryStorage(entries = {}) {
  const values = new Map(Object.entries(entries));
  return {
    values, writes: [],
    getItem(key) { return values.has(key) ? values.get(key) : null; },
    setItem(key, value) { this.writes.push(key); values.set(key, String(value)); }
  };
}
function earn(state, count, prefix = 'Q') {
  for (let i = 0; i < count; i++) {
    const result = E.award(state, prefix + i, true, R);
    assert.equal(result.ok, true);
    state = result.state;
  }
  return state;
}
function freezeState(state) {
  for (const key of ['ownedVehicles', 'rewarded', 'seen']) Object.freeze(state[key]);
  return Object.freeze(state);
}

test('new students start with a scooter, one die and zero game money', () => {
  const state = fresh('10330', 5);
  assert.equal(state.vehicle, 'scooter');
  assert.equal(state.diceCount, 1);
  assert.equal(state.coins, 0);
  assert.deepEqual(Array.from(state.ownedVehicles), ['scooter']);
  assert.equal(fresh('60333').studentId, '60333');
  assert.equal(fresh('71040').studentId, '71040');
  for (const id of ['10401', '10131', '60334', '71101', '70141', '__proto__']) assert.throws(() => fresh(id), /invalid_student_id/);
  assert.throws(() => fresh('70101', NaN), /invalid_character/);
});

test('insufficient money and a locked Jeep never deduct coins or mutate input', () => {
  const state = freezeState(earn(fresh(), 2));
  const snapshot = JSON.stringify(state);
  const insufficient = E.purchase(state, 'snowmobile', R);
  assert.equal(insufficient.ok, false);
  assert.equal(insufficient.reason, 'insufficient_coins');
  assert.equal(insufficient.cost, 0);
  assert.equal(insufficient.required, 30);
  assert.equal(insufficient.state.coins, 20);
  const locked = E.purchase(state, 'jeep', R);
  assert.equal(locked.reason, 'locked');
  assert.equal(locked.state.coins, 20);
  assert.equal(JSON.stringify(state), snapshot);
});

test('purchases unlock sequentially, equip the upgrade, and never charge twice', () => {
  const initial = earn(fresh(), 9);
  assert.equal(E.purchase(initial, 'jeep', R).reason, 'locked');
  const snow = E.purchase(initial, 'snowmobile', R);
  assert.equal(snow.ok, true);
  assert.equal(snow.cost, 30);
  assert.equal(snow.state.coins, 60);
  assert.equal(snow.state.vehicle, 'snowmobile');
  assert.equal(initial.coins, 90);
  const duplicate = E.purchase(snow.state, 'snowmobile', R);
  assert.equal(duplicate.reason, 'already_owned');
  assert.equal(duplicate.cost, 0);
  assert.equal(duplicate.state.coins, 60);
  const jeep = E.purchase(snow.state, 'jeep', R);
  assert.equal(jeep.ok, true);
  assert.equal(jeep.state.coins, 0);
  assert.deepEqual(Array.from(jeep.state.ownedVehicles), ['scooter', 'snowmobile', 'jeep']);
  assert.equal(E.purchase(jeep.state, 'jeep', R).reason, 'already_owned');
});

test('equipping an owned lower vehicle clamps dice count without charging', () => {
  let state = E.purchase(earn(fresh(), 9), 'snowmobile', R).state;
  state = E.purchase(state, 'jeep', R).state;
  state = E.setDiceCount(state, 3).state;
  const snow = E.equip(state, 'snowmobile');
  assert.equal(snow.state.diceCount, 2);
  assert.equal(snow.state.coins, state.coins);
  assert.equal(state.diceCount, 3);
  const scooter = E.equip(snow.state, 'scooter');
  assert.equal(scooter.state.diceCount, 1);
  const jeep = E.equip(scooter.state, 'jeep');
  assert.equal(jeep.state.diceCount, 1);
  assert.equal(E.equip(fresh(), 'jeep').reason, 'not_owned');
  assert.equal(E.equip(fresh(), 'motorcycle').reason, 'unknown_vehicle');
  for (const count of [0, 2, -1, NaN, 1.5]) assert.equal(E.setDiceCount(fresh(), count).ok, false);
});

test('a correct question awards once; wrong answers and duplicates award nothing', () => {
  const original = freezeState(fresh());
  const incorrect = E.award(original, 'NA-01-M1', false, R);
  assert.equal(incorrect.ok, true);
  assert.equal(incorrect.amount, 0);
  assert.equal(incorrect.state.correct, 0);
  const first = E.award(original, 'NA-01-M1', true, R);
  assert.equal(first.amount, 10);
  assert.equal(first.state.coins, 10);
  assert.equal(first.state.totalEarned, 10);
  assert.equal(first.state.correct, 1);
  assert.equal(original.coins, 0);
  const duplicate = E.award(first.state, 'NA-01-M1', true, { reward: 20, snowmobilePrice: 30, jeepPrice: 60 });
  assert.equal(duplicate.reason, 'duplicate_question');
  assert.equal(duplicate.amount, 0);
  assert.equal(duplicate.state.coins, 10);
  assert.equal(duplicate.state.correct, 1);
  assert.equal(E.award(original, '', true, R).reason, 'invalid_question_id');
  assert.equal(E.award(original, 'Q', 1, R).reason, 'invalid_answer');
});

test('three dice consume three independent random values and use their sum', () => {
  const values = [0, 0.49, 0.999999];
  let calls = 0;
  const result = E.rollDice('jeep', 3, () => values[calls++]);
  assert.equal(calls, 3);
  assert.deepEqual(Array.from(result.faces), [1, 3, 6]);
  assert.equal(result.total, 10);
  assert.deepEqual(plain(E.rollDice('snowmobile', 1, () => 0.5)), { faces: [4], total: 4 });
  for (const [vehicle, count] of [['scooter', 2], ['snowmobile', 3], ['jeep', 4], ['jeep', 0], ['jeep', NaN], ['unknown', 1]]) {
    assert.throws(() => E.rollDice(vehicle, count), /invalid_dice_count|unknown_vehicle/);
  }
  for (const value of [NaN, -0.1, 1, Infinity]) assert.throws(() => E.rollDice('scooter', 1, () => value), /invalid_rng_value/);
});

test('rule validation rejects malformed values and never coerces numeric strings', () => {
  assert.equal(E.validateRules(R).ok, true);
  assert.equal(E.validateRules({ reward: 1000, snowmobilePrice: 1000, jeepPrice: 100000 }).ok, true);
  for (const bad of [null, {}, { ...R, reward: NaN }, { ...R, reward: -1 }, { ...R, reward: 1001 }, { ...R, reward: '10' }, { ...R, snowmobilePrice: 9 }, { ...R, jeepPrice: 29 }, { ...R, jeepPrice: 100001 }]) {
    assert.equal(E.validateRules(bad).ok, false);
  }
});

test('classroom storage is isolated from flash points and preserves other students', () => {
  const flashKey = 'NA_Knowledge_2026_points_v1';
  const ledger = '[{"student_id":"70101","points":7}]';
  const storage = memoryStorage({ [flashKey]: ledger });
  assert.equal(E.readRules(storage).reason, 'defaults');
  assert.equal(E.readProgress('70101', storage).reason, 'not_found');
  assert.equal(E.saveRules(R, storage).ok, true);
  assert.equal(E.writeProgress(earn(fresh('70101'), 3), storage).ok, true);
  assert.equal(E.writeProgress(fresh('70102', 5), storage).ok, true);
  assert.equal(E.readProgress('70101', storage).state.coins, 30);
  assert.equal(E.readProgress('70102', storage).state.character, 5);
  assert.equal(storage.getItem(flashKey), ledger);
  assert.deepEqual([...new Set(storage.writes)].sort(), [E.STORAGE_KEYS.progress, E.STORAGE_KEYS.rules].sort());
  const resumed = E.readProgress('70101', storage).state;
  assert.equal(E.award(resumed, 'Q0', true, R).reason, 'duplicate_question');
});

test('corrupt progress blocks writes instead of silently replacing student data', () => {
  for (const raw of ['broken-json', '[]', '{"70101":{"version":1}}']) {
    const storage = memoryStorage({ [E.STORAGE_KEYS.progress]: raw });
    assert.equal(E.readProgress('70101', storage).reason, 'invalid_progress_data');
    assert.equal(E.writeProgress(fresh(), storage).reason, 'invalid_progress_data');
    assert.equal(storage.getItem(E.STORAGE_KEYS.progress), raw);
    assert.equal(storage.writes.length, 0);
  }
  const mismatch = memoryStorage({ [E.STORAGE_KEYS.progress]: JSON.stringify({ '70101': fresh('70102') }) });
  assert.equal(E.readProgress('70101', mismatch).ok, false);
});

test('unavailable, throwing and quota-exceeded storage return distinguishable errors', () => {
  assert.equal(E.readProgress('70101', null).reason, 'storage_unavailable');
  assert.equal(E.readRules(null).fallback, true);
  const readFails = { getItem() { throw Error('blocked'); }, setItem() {} };
  assert.equal(E.readProgress('70101', readFails).reason, 'storage_read_failed');
  const writeFails = { getItem() { return null; }, setItem() { throw Error('quota'); } };
  assert.equal(E.writeProgress(fresh(), writeFails).reason, 'storage_write_failed');
  assert.equal(E.saveRules(R, writeFails).reason, 'storage_write_failed');
  const corruptRules = memoryStorage({ [E.STORAGE_KEYS.rules]: '{' });
  const fallback = E.readRules(corruptRules);
  assert.equal(fallback.ok, false);
  assert.equal(fallback.fallback, true);
  assert.deepEqual(plain(fallback.rules), plain(R));
  assert.equal(corruptRules.writes.length, 0);
});

test('malformed or overflowing progress cannot mint money or be saved', () => {
  for (const bad of [{ ...fresh(), coins: NaN }, { ...fresh(), coins: -1 }, { ...fresh(), pos: 32 }, { ...fresh(), vehicle: 'car' }, { ...fresh(), diceCount: 3 }, { ...fresh(), rewarded: ['Q', 'Q'] }, { ...fresh(), coins: 10, totalEarned: 0 }]) {
    assert.equal(E.award(bad, 'Q', true, R).reason, 'invalid_state');
    assert.equal(E.writeProgress(bad, memoryStorage()).ok, false);
  }
  const large = { ...fresh(), coins: Number.MAX_SAFE_INTEGER, totalEarned: Number.MAX_SAFE_INTEGER };
  const result = E.award(large, 'Q', true, R);
  assert.equal(result.reason, 'balance_overflow');
  assert.equal(result.amount, 0);
});
