'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/game/flash-points.js'), 'utf8');
// The project package is ESM; compile this browser script with a CommonJS module
// argument to exercise its explicit module.exports branch as well.
const commonJS = { exports: {} };
vm.compileFunction(source, ['module'], { filename: 'flash-points.js' })(commonJS);
const points = commonJS.exports;
const KEY = 'NA_Knowledge_2026_points_v1';
const STUDENT = Object.freeze({ id: '10110', grade: 1, classId: 101, seat: 10 });
const OTHER = Object.freeze({ id: '10111', grade: 1, classId: 101, seat: 11 });
const WHEN = '2026-12-16T01:00:00.000Z';

function storageWith(raw = null, extras = {}) {
  const data = new Map(Object.entries(extras));
  if (raw !== null) data.set(KEY, raw);
  const writes = [];
  return {
    data, writes,
    getItem(key) { return data.has(key) ? data.get(key) : null; },
    setItem(key, value) { writes.push({ key, value }); data.set(key, value); }
  };
}

function oldRow(questionId = 'L001', student = STUDENT) {
  return {
    student_id: student.id, grade: student.grade, class_id: student.classId,
    seat: student.seat, question_id: questionId, points: 1, recorded_at: WHEN
  };
}

function browserModule(storage) {
  const context = vm.createContext({ localStorage: storage });
  vm.runInContext(source, context);
  return context.NAFlashPoints;
}

test('keeps the existing key and exposes the same browser and CommonJS API', () => {
  assert.equal(points.STORAGE_KEY, KEY);
  assert.equal(globalThis.NAFlashPoints, points);
  const storage = storageWith();
  const browser = browserModule(storage);
  assert.equal(browser.award(STUDENT, 'L001', undefined, WHEN).status, 'saved');
  assert.equal(browser.summary(STUDENT.id).total, 1);
  assert.equal(storage.writes[0].key, KEY);
});

test('a genuinely empty ledger has zero points without writing anything', () => {
  const storage = storageWith();
  assert.deepEqual(points.read(storage), { ok: true, rows: [] });
  assert.deepEqual(points.summary(STUDENT.id, storage), { ok: true, total: 0, questionIds: [] });
  assert.equal(storage.writes.length, 0);
});

test('two new correct questions in each visit accumulate 2 then 4 across reloads', () => {
  const storage = storageWith();
  let game = browserModule(storage);
  assert.equal(game.award(STUDENT, 'L001', undefined, WHEN).total, 1);
  assert.equal(game.award(STUDENT, 'L002', undefined, WHEN).total, 2);
  game = browserModule(storage);
  assert.equal(game.summary(STUDENT.id).total, 2);
  assert.equal(game.award(STUDENT, 'L003', undefined, WHEN).total, 3);
  assert.equal(game.award(STUDENT, 'L004', undefined, WHEN).total, 4);
  game = browserModule(storage);
  assert.equal(game.summary(STUDENT.id).total, 4);
  assert.deepEqual(Array.from(game.summary(STUDENT.id).questionIds), ['L001', 'L002', 'L003', 'L004']);
  assert.equal(JSON.parse(storage.getItem(KEY)).length, 4);
});

test('the same question can reward a different student without sharing totals', () => {
  const storage = storageWith();
  points.award(STUDENT, 'L001', storage, WHEN);
  points.award(STUDENT, 'L002', storage, WHEN);
  assert.deepEqual(points.award(OTHER, 'L001', storage, WHEN), { status: 'saved', total: 1 });
  assert.equal(points.summary(STUDENT.id, storage).total, 2);
  assert.equal(points.summary(OTHER.id, storage).total, 1);
});

test('repeating an already rewarded question changes neither points nor stored bytes', () => {
  const storage = storageWith();
  points.award(STUDENT, 'L001', storage, WHEN);
  const before = storage.getItem(KEY);
  const restored = browserModule(storage);
  assert.equal(restored.award(STUDENT, 'L001').status, 'duplicate');
  assert.equal(restored.award(STUDENT, 'L001').total, 1);
  assert.equal(storage.getItem(KEY), before);
  assert.equal(storage.writes.length, 1);
});

test('existing rows and extra metadata survive a new award without a migration', () => {
  const rows = [
    { ...oldRow(), historical_note: 'retain this field' },
    oldRow('L008', OTHER),
    // The older counting fields are sufficient even when optional metadata is absent.
    { student_id: STUDENT.id, question_id: 'L002', points: 1 }
  ];
  const storage = storageWith(JSON.stringify(rows));
  assert.equal(points.summary(STUDENT.id, storage).total, 2);
  assert.deepEqual(points.award(STUDENT, 'L003', storage, new Date(WHEN)), { status: 'saved', total: 3 });
  const saved = JSON.parse(storage.getItem(KEY));
  assert.deepEqual(saved.slice(0, 3), rows);
  assert.deepEqual(saved[3], oldRow('L003'));
});

test('historical duplicate rows are preserved but cannot increase the per-question total', () => {
  const rows = [oldRow(), oldRow(), oldRow('L002')];
  const storage = storageWith(JSON.stringify(rows));
  assert.deepEqual(points.summary(STUDENT.id, storage), { ok: true, total: 2, questionIds: ['L001', 'L002'] });
  assert.deepEqual(points.award(STUDENT, 'L001', storage, WHEN), { status: 'duplicate', total: 2 });
  points.award(STUDENT, 'L003', storage, WHEN);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)).slice(0, 3), rows);
});

test('summary reads issue no rewards and flash awards leave classroom storage untouched', () => {
  const coinsKey = 'NA_Knowledge_2026_classroom_progress_v1';
  const coinData = '{"10110":{"coins":30}}';
  const storage = storageWith(JSON.stringify([oldRow()]), { [coinsKey]: coinData });
  points.summary(STUDENT.id, storage);
  points.summary(OTHER.id, storage);
  points.read(storage);
  assert.equal(storage.writes.length, 0);
  points.award(STUDENT, 'L002', storage, WHEN);
  assert.equal(storage.getItem(coinsKey), coinData);
  assert.deepEqual(storage.writes.map(write => write.key), [KEY]);
});

test('missing or blocked storage reports unknown totals instead of a successful zero', () => {
  for (const storage of [null, {}, { getItem() { throw new Error('blocked'); } }]) {
    assert.equal(points.read(storage).ok, false);
    assert.equal(points.read(storage).rows, null);
    const summary = points.summary(STUDENT.id, storage);
    assert.equal(summary.ok, false);
    assert.equal(summary.total, null);
    const award = points.award(STUDENT, 'L001', storage, WHEN);
    assert.equal(award.status, 'failed');
    assert.equal(award.total, null);
  }
});

test('a throwing localStorage property is handled without crashing the game', () => {
  const context = vm.createContext({});
  Object.defineProperty(context, 'localStorage', { get() { throw new Error('denied'); } });
  vm.runInContext(source, context);
  assert.equal(context.NAFlashPoints.read().ok, false);
  assert.equal(context.NAFlashPoints.summary(STUDENT.id).total, null);
  assert.equal(context.NAFlashPoints.award(STUDENT, 'L001').status, 'failed');
});

test('a full or read-only store retains its prior ledger and does not claim an award', () => {
  for (const readOnly of [true, false]) {
    const original = JSON.stringify([oldRow()]);
    const storage = storageWith(original);
    if (readOnly) delete storage.setItem;
    else storage.setItem = () => { throw new Error('quota exceeded'); };
    assert.equal(points.summary(STUDENT.id, storage).total, 1);
    assert.deepEqual(points.award(STUDENT, 'L002', storage, WHEN), {
      status: 'failed', total: null, error: 'storage_write_failed'
    });
    assert.equal(storage.getItem(KEY), original);
    assert.equal(points.summary(STUDENT.id, storage).total, 1);
  }
});

test('corrupt JSON, wrong shapes, and damaged rows are never overwritten', () => {
  const badLedgers = [
    '', '{broken', '{}', 'null', '[null]',
    JSON.stringify([{ ...oldRow(), question_id: '' }]),
    JSON.stringify([{ ...oldRow(), student_id: null }]),
    JSON.stringify([{ ...oldRow(), points: 10 }]),
    JSON.stringify([oldRow(), { damaged: true }])
  ];
  for (const original of badLedgers) {
    const storage = storageWith(original);
    assert.equal(points.read(storage).ok, false, original);
    assert.equal(points.summary(STUDENT.id, storage).total, null, original);
    assert.equal(points.award(STUDENT, 'L002', storage, WHEN).status, 'failed', original);
    assert.equal(storage.getItem(KEY), original);
    assert.equal(storage.writes.length, 0);
  }
});

test('a failed read never falls through to an empty-ledger write', () => {
  let writes = 0;
  const storage = {
    getItem() { throw new Error('read error'); },
    setItem() { writes += 1; }
  };
  assert.equal(points.award(STUDENT, 'L001', storage, WHEN).status, 'failed');
  assert.equal(writes, 0);
});

test('invalid inputs and invalid timestamps cannot create an unusable ledger row', () => {
  const storage = storageWith();
  for (const student of [null, {}, { ...STUDENT, id: '' }, { ...STUDENT, seat: null }]) {
    assert.equal(points.award(student, 'L001', storage, WHEN).status, 'failed');
  }
  for (const questionId of [null, '', ' L001 ']) {
    assert.equal(points.award(STUDENT, questionId, storage, WHEN).status, 'failed');
  }
  assert.equal(points.award(STUDENT, 'L001', storage, 'invalid date').status, 'failed');
  assert.equal(points.summary('', storage).ok, false);
  assert.equal(storage.writes.length, 0);
});

test('each read returns data detached from the stored ledger', () => {
  const storage = storageWith(JSON.stringify([oldRow()]));
  const loaded = points.read(storage);
  loaded.rows[0].points = 20;
  loaded.rows.push(oldRow('L002'));
  assert.equal(points.summary(STUDENT.id, storage).total, 1);
  assert.deepEqual(JSON.parse(storage.getItem(KEY)), [oldRow()]);
  assert.equal(storage.writes.length, 0);
});
