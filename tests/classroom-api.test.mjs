import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { handleApi } from '../server/classroom-service.mjs';
import { createMigratedD1 } from './helpers/sqlite-d1.mjs';

const ORIGIN = 'https://classroom.example.test';
const TEACHER_A = 'api-test-teacher-a';
const TEACHER_B = 'api-test-teacher-b';
const BANK = JSON.parse(await readFile(new URL('../server/question-bank.json', import.meta.url), 'utf8'));
const LEGACY_BANK = JSON.parse(await readFile(new URL('../server/question-bank-v0.10.json', import.meta.url), 'utf8'));
const RULES = Object.freeze({ reward: 10, snowmobilePrice: 10, jeepPrice: 10 });

function ok(result) {
  assert.ok(result.status >= 200 && result.status < 300, `Expected success; got ${result.status} (${result.data?.error?.code || 'no error code'})`);
  assert.equal(result.data?.ok, true);
  return result.data;
}

function denied(result, statuses = [400, 401, 403, 404, 409, 422, 429], code) {
  assert.ok(statuses.includes(result.status), `Expected rejection; got ${result.status} (${result.data?.error?.code || 'no error code'})`);
  assert.equal(result.data?.ok, false);
  assert.equal(typeof result.data.error?.code, 'string');
  if (code) assert.equal(result.data.error.code, code);
  return result.data.error;
}

function noPrivateKeys(value, forbidden = /^(token|tokenHash|token_hash|recoveryCode|recoveryHash|recovery_hash|teacherId|teacher_id)$/i) {
  if (Array.isArray(value)) return value.forEach(item => noPrivateKeys(item, forbidden));
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!forbidden.test(key), `Unexpected private response key: ${key}`);
    noPrivateKeys(child, forbidden);
  }
}

async function fixture(t, { bank = BANK } = {}) {
  const DB = await createMigratedD1(fileURLToPath(new URL('../drizzle/', import.meta.url)));
  t.after(() => DB.close());
  let clock = Date.parse('2026-12-14T02:00:00.000Z');
  let randomValues = [];
  const env = { DB, CLASSROOM_SECRET: 'api-test-only-secret-not-a-production-credential-2026' };
  const options = { now: () => clock, random: () => randomValues.length ? randomValues.shift() : 0, uuid: randomUUID };

  async function api(path, { method = 'GET', teacher, token, body, rawBody, clientVersion = 13, headers: extraHeaders = {} } = {}) {
    const headers = new Headers(extraHeaders);
    if (clientVersion !== null) headers.set('X-NA-Classroom-Version', String(clientVersion));
    if (teacher) headers.set('oai-authenticated-user-id', teacher);
    if (token) headers.set('Authorization', `Bearer ${token}`);
    let payload = rawBody;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
    }
    const request = new Request(ORIGIN + path, { method, headers, ...(payload === undefined ? {} : { body: payload }) });
    const response = await handleApi(request, env, bank, options);
    assert.ok(response instanceof Response, 'The API handler must return a Response');
    assert.match(response.headers.get('Cache-Control') || '', /no-store/i);
    assert.notEqual(response.headers.get('Access-Control-Allow-Origin'), '*');
    const text = await response.text();
    let data = null;
    if (response.headers.get('Content-Type')?.includes('application/json')) data = JSON.parse(text);
    return { status: response.status, response, data, text };
  }

  function post(path, body, credentials = {}) {
    return api(path, { method: 'POST', body: { requestId: randomUUID(), ...body }, ...credentials });
  }

  async function room(overrides = {}, teacher = TEACHER_A) {
    return ok(await post('/api/teacher/rooms', {
      title: 'API 行為測試', classId: 701, capacity: 31, groupCount: 6, rules: RULES, ...overrides,
    }, { teacher })).room;
  }

  async function join(target, seat, extra = {}) {
    const { token, ...body } = extra;
    const result = ok(await post(`/api/rooms/${target.code}/join`, { seat, character: seat % 6, ...body }, { token }));
    assert.equal(typeof result.token, 'string');
    assert.ok(result.token.length >= 24, 'Student token must not be an easily guessed seat identifier');
    return result;
  }

  async function state(token) {
    return ok(await api('/api/student/state', { token })).state;
  }

  async function snapshot(target, teacher = TEACHER_A) {
    return ok(await api(`/api/teacher/rooms/${target.id}`, { teacher }));
  }

  function action(target, actionName, extra = {}, teacher = TEACHER_A) {
    return post(`/api/teacher/rooms/${target.id}/action`, { action: actionName, ...extra }, { teacher });
  }

  async function recovery(target, playerId, teacher = TEACHER_A) {
    return ok(await post(`/api/teacher/rooms/${target.id}/players/${playerId}/recovery`, {}, { teacher }));
  }

  return {
    env, DB, api, post, room, join, state, snapshot, action, recovery,
    get bank() { return bank; },
    setBank(value) { bank = value; },
    advance(ms) { clock += ms; },
    setRandom(values) { randomValues = [...values]; },
  };
}

async function cohort(f, count, { groupCount = 1, start = true, characters = [], ...overrides } = {}) {
  const room = await f.room({ groupCount, ...overrides });
  const students = [];
  for (let seat = 1; seat <= count; seat++) students.push(await f.join(room, seat, { character: characters[seat - 1] ?? seat % 6 }));
  if (start) ok(await f.action(room, 'start'));
  const byId = new Map(students.map(student => [student.state.player.id, student]));
  return { room, students, byId };
}

function assertCompletePartition(snapshot) {
  const expected = snapshot.players.map(player => player.id).sort();
  const actual = snapshot.groups.flatMap(group => group.memberIds).sort();
  assert.deepEqual(actual, expected, 'Every admitted student must occur in exactly one group');
  assert.equal(new Set(actual).size, actual.length, 'Group membership must not duplicate a student');
  const sizes = snapshot.groups.map(group => group.memberIds.length);
  assert.ok(sizes.every(size => size > 0), 'There must not be empty playable groups');
  assert.ok(Math.max(...sizes) - Math.min(...sizes) <= 1, 'Groups must differ in size by at most one');
}

function member(cohort, id) {
  const student = cohort.byId.get(id);
  assert.ok(student, 'The active player must be a real admitted member');
  return student;
}

async function questionState(f, student, state) {
  assert.ok(state.pending, 'A successful roll must create a pending turn');
  if (state.pending.status === 'ability') {
    const ability = state.pending.ability;
    const choice = ability.options.find(option => ['original', 'normal', 'forward'].includes(option.id));
    assert.ok(choice, 'Every movement ability must allow the original roll');
    state = ok(await f.post('/api/student/ability', { turnId: state.pending.id, action: 'choose', choice: choice.id }, { token: student.token })).state;
  }
  if (state.pending.status === 'choice') {
    const { id, choiceTargets } = state.pending;
    assert.equal(choiceTargets.length, 3);
    state = ok(await f.post('/api/student/destination', { turnId: id, destination: choiceTargets[0] }, { token: student.token })).state;
  }
  assert.equal(state.pending.status, 'question');
  assert.ok(state.pending.question?.id);
  assert.equal(typeof state.pending.questionRevision, 'string');
  assert.ok(state.pending.questionRevision.length > 0);
  return state;
}

async function completeTurn(f, student, { correct = true, diceCount = 1 } = {}) {
  const rolled = ok(await f.post('/api/student/roll', { diceCount }, { token: student.token }));
  const ready = await questionState(f, student, rolled.state);
  const question = f.bank.find(q => q.id === ready.pending.question.id);
  assert.ok(question, 'The server must select an existing unmodified bank question');
  const optionIndex = correct ? question.correct_index : (question.correct_index + 1) % question.options.length;
  let answer = ok(await f.post('/api/student/answer', { turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex }, { token: student.token }));
  if (answer.state.pending?.status === 'revision') {
    // Existing flow tests intentionally exercise a completed wrong answer.
    // Revision-specific success and interruption behavior has dedicated tests.
    answer = ok(await f.post('/api/student/answer', { turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex, attempt: 2 }, { token: student.token }));
  }
  return { rolled, ready, answer, question, optionIndex };
}

function groupMembership(snapshot) {
  return snapshot.groups.map(group => ({ id: group.id, members: [...group.memberIds] }));
}

async function storedState(f, room) {
  const row = await f.DB.prepare('SELECT state_json FROM classroom_rooms WHERE id = ?').bind(room.id).first();
  return JSON.parse(row.state_json);
}

async function storedRecord(f, room) {
  return f.DB.prepare('SELECT revision, state_json FROM classroom_rooms WHERE id = ?').bind(room.id).first();
}

function playerAssets(player) {
  return Object.fromEntries(['character', 'coins', 'totalEarned', 'vehicle', 'ownedVehicles', 'diceCount', 'pos'].map(key => [key, player[key]]));
}

function asLegacySharedState(state) {
  // Only pristine multi-player fixtures or single-player fixtures are downgraded.
  // Production must never infer how to split an existing shared wallet.
  delete state.assetMode;
  delete state.turnPolicy;
  for (const group of state.groups) {
    const first = state.players.find(player => player.id === group.memberIds[0]);
    group.character = first.character;
    group.vehicle = first.vehicle ?? 'scooter';
    group.ownedVehicles = first.ownedVehicles?.slice() || ['scooter'];
    group.diceCount = first.diceCount ?? 1;
    group.coins = first.coins ?? 0;
    group.totalEarned = first.totalEarned ?? 0;
    group.pos = first.pos ?? 0;
    delete group.turnPolicy;
  }
  for (const player of state.players) {
    for (const key of ['coins', 'totalEarned', 'vehicle', 'ownedVehicles', 'diceCount', 'pos']) delete player[key];
    for (const history of player.history) delete history.assetMode;
  }
  return state;
}

async function seedLegacySharedState(f, room) {
  const state = asLegacySharedState(await storedState(f, room));
  await f.DB.prepare('UPDATE classroom_rooms SET state_json = ?, revision = revision + 1 WHERE id = ?').bind(JSON.stringify(state), room.id).run();
}

function revisedQuestion(question) {
  const result = structuredClone(question);
  result.passage = '新版測試閱讀資料。';
  result.question = '新版測試問題？';
  result.options = result.options.map((_, i) => `新版測試選項 ${i + 1}`);
  result.correct_index = (result.correct_index + 1) % result.options.length;
  result.correct_answer = result.options[result.correct_index];
  result.explanation = '新版測試解析。';
  delete result.zhuyin;
  return result;
}

async function seedLegacyV010State(f, room) {
  // Recreate the persisted v0.10 shape in the test database; no server bypass is used.
  const state = asLegacySharedState(await storedState(f, room));
  delete state.questionSnapshots;
  const oldAnswer = answer => {
    if (!answer) return;
    for (const key of ['questionRevision', 'question', 'questionText', 'selectedAnswer']) delete answer[key];
  };
  for (const group of state.groups) {
    if (group.pending) delete group.pending.questionRevision;
    oldAnswer(group.lastAnswer);
  }
  for (const player of state.players) for (const item of player.history) oldAnswer(item.answer);
  await f.DB.prepare('UPDATE classroom_rooms SET state_json = ?, revision = revision + 1 WHERE id = ?').bind(JSON.stringify(state), room.id).run();
}

async function exportedAnswers(f, room) {
  const exported = await f.api(`/api/teacher/rooms/${room.id}/export`, { teacher: TEACHER_A });
  assert.equal(exported.status, 200);
  const [headers, ...rows] = parseCSV(exported.text.replace(/^\uFEFF/, ''));
  return rows.map(row => Object.fromEntries(headers.map((key, i) => [key, row[i]])));
}

test('teacher identity is required and room management is isolated by the owning teacher', async t => {
  const f = await fixture(t);
  assert.equal(ok(await f.api('/api/me')).authenticated, false);
  assert.equal(ok(await f.api('/api/me', { teacher: TEACHER_A })).authenticated, true);
  denied(await f.api('/api/teacher/rooms'), [401, 403]);
  denied(await f.api('/api/teacher/rooms', { headers: { 'oai-authenticated-user-email': 'not-an-identity@example.test' } }), [401, 403]);
  denied(await f.post('/api/teacher/rooms', { title: 'untrusted', classId: 701, capacity: 31, groupCount: 6, rules: RULES, teacherId: TEACHER_A }), [401, 403]);

  const a = await f.room({}, TEACHER_A);
  const b = await f.room({}, TEACHER_B);
  const member = await f.join(a, 1);
  const listA = ok(await f.api('/api/teacher/rooms', { teacher: TEACHER_A })).rooms;
  const listB = ok(await f.api('/api/teacher/rooms', { teacher: TEACHER_B })).rooms;
  assert.deepEqual(listA.map(room => room.id), [a.id]);
  assert.deepEqual(listB.map(room => room.id), [b.id]);
  denied(await f.api(`/api/teacher/rooms/${a.id}`, { teacher: TEACHER_B }), [403, 404]);
  denied(await f.action(a, 'start', {}, TEACHER_B), [403, 404]);
  denied(await f.api(`/api/teacher/rooms/${a.id}/export`, { teacher: TEACHER_B }), [403, 404]);
  denied(await f.post(`/api/teacher/rooms/${a.id}/players/${member.state.player.id}/recovery`, {}, { teacher: TEACHER_B }), [403, 404]);
  assert.equal((await f.snapshot(a)).room.status, 'lobby');
});

test('room creation is idempotent and public room info never exposes the roster or credentials', async t => {
  const f = await fixture(t);
  const requestId = randomUUID();
  const first = await f.room({ requestId });
  const repeated = await f.room({ requestId });
  assert.equal(repeated.id, first.id);
  assert.equal(first.assetMode, 'individual');
  assert.equal(first.turnPolicy, 'cyclic-one');
  assert.equal(first.turnsPerStage, null);
  assert.equal(first.turnsPerRound, 1);
  assert.equal(ok(await f.api('/api/teacher/rooms', { teacher: TEACHER_A })).rooms.length, 1);
  const member = await f.join(first, 1);
  const info = ok(await f.api(`/api/rooms/${first.code}/info`));
  assert.equal(info.joined, 1);
  assert.equal(info.players, undefined);
  noPrivateKeys(info);
  const teacher = await f.snapshot(first);
  assert.equal(teacher.players.length, 1);
  assert.ok(!JSON.stringify(teacher).includes(member.token), 'A student bearer token leaked through a teacher response');
  noPrivateKeys(teacher.players, /token|recovery/i);
  assert.ok(!JSON.stringify(f.DB.persistedRows()).includes(member.token), 'Bearer tokens must not be stored as plaintext');
});

test('individual rooms require the v13 student header and reject old clients without changing persisted data', async t => {
  const f = await fixture(t);
  const room = await f.room({ groupCount: 1 });
  const empty = await storedRecord(f, room);
  for (const clientVersion of [null, 11, 12]) {
    denied(await f.post(`/api/rooms/${room.code}/join`, { seat: 1, character: 2 }, { clientVersion }), [426], 'client_update_required');
    assert.deepEqual(await storedRecord(f, room), empty, 'An outdated join must not admit a student or regroup the room');
  }

  const actor = await f.join(room, 1, { character: 2 });
  ok(await f.action(room, 'start'));
  const rolled = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }));
  const ready = await questionState(f, actor, rolled.state);
  const question = f.bank.find(q => q.id === ready.pending.question.id);
  const pending = await storedRecord(f, room);
  for (const clientVersion of [null, 11, 12]) {
    denied(await f.api('/api/student/state', { token: actor.token, clientVersion }), [426], 'client_update_required');
    assert.deepEqual(await storedRecord(f, room), pending);
    for (const [path, body] of [
      [`/api/rooms/${room.code}/join`, { seat: 1, character: 2 }],
      ['/api/student/roll', { diceCount: 1 }],
      ['/api/student/destination', { turnId: ready.pending.id, destination: 1 }],
      ['/api/student/answer', { turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex: question.correct_index }],
      ['/api/student/vehicle', { action: 'equip', vehicle: 'scooter' }],
    ]) {
      denied(await f.post(path, body, { token: actor.token, clientVersion }), [426], 'client_update_required');
      assert.deepEqual(await storedRecord(f, room), pending, `${path} from an outdated client must not mutate the room`);
    }
  }
  const answered = ok(await f.post('/api/student/answer', {
    turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex: question.correct_index,
  }, { token: actor.token }));
  assert.equal(answered.state.player.totalAnswered, 1);
  assert.equal(answered.state.player.coins, 10);
  assert.equal(answered.state.group.turnIndex, 1);
});

test('concurrent joins cannot exceed a 31-person room and each admitted seat receives its own identity', async t => {
  const f = await fixture(t);
  const room = await f.room();
  const attempts = await Promise.all(Array.from({ length: 40 }, (_, i) => f.post(`/api/rooms/${room.code}/join`, { seat: i + 1, character: i % 6 })));
  const admitted = attempts.filter(result => result.data?.ok);
  assert.equal(admitted.length, 31, 'Concurrent capacity checks must admit exactly 31 eligible seats');
  for (const result of attempts.filter(result => !result.data?.ok)) denied(result, [409]);
  const records = admitted.map(result => ok(result));
  assert.equal(new Set(records.map(record => record.state.player.id)).size, 31);
  assert.equal(new Set(records.map(record => record.state.player.seat)).size, 31);
  assert.equal(new Set(records.map(record => record.token)).size, 31);
  const live = await Promise.all(records.map(record => f.state(record.token)));
  for (let i = 0; i < records.length; i++) assert.equal(live[i].player.id, records[i].state.player.id);
  const teacher = await f.snapshot(room);
  assert.equal(teacher.players.length, 31);
  assert.equal(teacher.summary.joined, 31);
  assert.equal(ok(await f.api(`/api/rooms/${room.code}/info`)).joined, 31);
});

test('grade/class/seat constraints and duplicate-seat ownership are enforced by the server', async t => {
  const f = await fixture(t);
  denied(await f.post('/api/teacher/rooms', { title: 'invalid', classId: 104, capacity: 30, groupCount: 6, rules: RULES }, { teacher: TEACHER_A }), [400, 422]);
  denied(await f.post('/api/teacher/rooms', { title: 'invalid', classId: 711, capacity: 31, groupCount: 6, rules: RULES }, { teacher: TEACHER_A }), [400, 422]);
  const primary = await f.room({ classId: 101, capacity: 30 });
  for (const seat of [0, 31, 1.5, '1']) denied(await f.post(`/api/rooms/${primary.code}/join`, { seat, character: 0 }), [400, 422]);
  denied(await f.post(`/api/rooms/${primary.code}/join`, { seat: 1, character: 6 }), [400, 422]);
  const student = await f.join(primary, 30);
  denied(await f.post(`/api/rooms/${primary.code}/join`, { seat: 30, character: 0 }), [409], 'seat_taken');
  const resumed = await f.join(primary, 30, { token: student.token, character: 4 });
  assert.ok(resumed.token === student.token, 'A valid resume must retain the original token');
  assert.equal(resumed.state.player.id, student.state.player.id);
  assert.equal((await f.snapshot(primary)).players.length, 1);
  const sixthGrade = await f.room({ classId: 603, capacity: 30 });
  assert.equal((await f.join(sixthGrade, 33)).state.player.seat, 33);
  denied(await f.post(`/api/rooms/${sixthGrade.code}/join`, { seat: 34, character: 0 }), [400, 422]);
  denied(await f.api('/api/student/state'), [401, 403]);
  denied(await f.api('/api/student/state', { token: 'not-a-student-token' }), [401, 403]);
});

test('student credentials cannot claim another occupied seat or a seat in another room', async t => {
  const f = await fixture(t);
  const a = await f.room();
  const b = await f.room();
  const alice = await f.join(a, 1);
  const bob = await f.join(a, 2);
  const charlie = await f.join(b, 1);
  denied(await f.post(`/api/rooms/${a.code}/join`, { seat: 2, character: 0 }, { token: alice.token }), [401, 403, 409]);
  denied(await f.post(`/api/rooms/${b.code}/join`, { seat: 1, character: 0 }, { token: alice.token }), [401, 403, 409]);
  assert.equal((await f.state(bob.token)).player.id, bob.state.player.id);
  assert.equal((await f.state(charlie.token)).player.id, charlie.state.player.id);
});

test('one-time recovery rotates the student token without replacing the student or exposing stored secrets', async t => {
  const f = await fixture(t);
  const room = await f.room();
  const student = await f.join(room, 1);
  const code = await f.recovery(room, student.state.player.id);
  assert.match(code.recoveryCode, /^[A-Z0-9]{8}$/);
  denied(await f.post(`/api/rooms/${room.code}/join`, { seat: 2, character: 0, recoveryCode: code.recoveryCode }), [409], 'invalid_recovery_code');
  assert.equal(Date.parse(code.expiresAt) - Date.parse('2026-12-14T02:00:00.000Z'), 10 * 60 * 1000);
  assert.ok(!JSON.stringify(f.DB.persistedRows()).includes(code.recoveryCode), 'Recovery codes must not be stored as plaintext');
  const swapped = await f.join(room, 1, { recoveryCode: code.recoveryCode });
  assert.equal(swapped.state.player.id, student.state.player.id);
  assert.ok(swapped.token !== student.token, 'Recovery must revoke the prior bearer token');
  denied(await f.api('/api/student/state', { token: student.token }), [401, 403]);
  assert.equal((await f.state(swapped.token)).player.id, student.state.player.id);
  denied(await f.post(`/api/rooms/${room.code}/join`, { seat: 1, character: 0, recoveryCode: code.recoveryCode }), [400, 401, 403, 409, 410, 429]);
  assert.equal((await f.snapshot(room)).players.length, 1);
});

test('wrong and expired recovery codes cannot take over a seat or invalidate the legitimate token', async t => {
  const f = await fixture(t);
  const room = await f.room();
  const student = await f.join(room, 1);
  const first = await f.recovery(room, student.state.player.id);
  const wrong = first.recoveryCode[0] === 'A' ? 'B' + first.recoveryCode.slice(1) : 'A' + first.recoveryCode.slice(1);
  denied(await f.post(`/api/rooms/${room.code}/join`, { seat: 1, character: 0, recoveryCode: wrong }), [400, 401, 403, 409, 429]);
  assert.equal((await f.state(student.token)).player.id, student.state.player.id);
  f.advance(10 * 60 * 1000 + 1);
  denied(await f.post(`/api/rooms/${room.code}/join`, { seat: 1, character: 0, recoveryCode: first.recoveryCode }), [400, 401, 403, 409, 410, 429]);
  assert.equal((await f.state(student.token)).player.id, student.state.player.id);
  const fresh = await f.recovery(room, student.state.player.id);
  assert.ok(fresh.recoveryCode !== first.recoveryCode, 'A fresh recovery request must not reproduce an expired code');
  assert.equal((await f.join(room, 1, { recoveryCode: fresh.recoveryCode })).state.player.id, student.state.player.id);
});

test('repeated wrong recovery attempts are bounded and cannot be reset by changing requestId', async t => {
  const f = await fixture(t);
  const room = await f.room();
  const student = await f.join(room, 1);
  const code = await f.recovery(room, student.state.player.id);
  const wrong = code.recoveryCode[0] === 'A' ? 'B' + code.recoveryCode.slice(1) : 'A' + code.recoveryCode.slice(1);
  for (let i = 0; i < 12; i++) denied(await f.post(`/api/rooms/${room.code}/join`, { seat: 1, character: 0, recoveryCode: wrong }), [400, 401, 403, 409, 429]);
  denied(await f.post(`/api/rooms/${room.code}/join`, { seat: 1, character: 0, recoveryCode: code.recoveryCode }), [400, 401, 403, 409, 410, 429]);
  assert.equal((await f.state(student.token)).player.id, student.state.player.id);
});

test('POST origin, JSON, request id and byte-size checks reject invalid input without creating a room', async t => {
  const f = await fixture(t);
  const body = { title: 'transport check', classId: 701, capacity: 31, groupCount: 6, rules: RULES, requestId: randomUUID() };
  denied(await f.api('/api/teacher/rooms', { method: 'POST', teacher: TEACHER_A, body, headers: { Origin: 'https://unrelated.example.test' } }), [403]);
  denied(await f.api('/api/teacher/rooms', { method: 'POST', teacher: TEACHER_A, rawBody: JSON.stringify(body), headers: { 'Content-Type': 'text/plain' } }), [400, 415]);
  denied(await f.api('/api/teacher/rooms', { method: 'POST', teacher: TEACHER_A, rawBody: '{bad json', headers: { 'Content-Type': 'application/json' } }), [400]);
  denied(await f.api('/api/teacher/rooms', { method: 'POST', teacher: TEACHER_A, body: { ...body, requestId: 'not-a-uuid' } }), [400, 422]);
  const huge = { ...body, title: '題'.repeat(6000) };
  denied(await f.api('/api/teacher/rooms', { method: 'POST', teacher: TEACHER_A, body: huge, headers: { 'Content-Length': '1' } }), [413]);
  assert.equal(ok(await f.api('/api/teacher/rooms', { teacher: TEACHER_A })).rooms.length, 0);
  ok(await f.api('/api/teacher/rooms', { method: 'POST', teacher: TEACHER_A, body, headers: { Origin: ORIGIN } }));
});

test('31 admitted students form six balanced groups; lobby redraws include later arrivals and start locks the roster', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 30, { groupCount: 6, start: false });
  const shuffleId = randomUUID();
  const first = ok(await f.action(team.room, 'shuffle_groups', { groupCount: 6, requestId: shuffleId }));
  assertCompletePartition(first);
  assert.equal(first.groups.length, 6);
  const repeated = ok(await f.action(team.room, 'shuffle_groups', { groupCount: 6, requestId: shuffleId }));
  assert.deepEqual(groupMembership(repeated), groupMembership(first), 'Retrying redraw must not shuffle again');
  await f.join(team.room, 31);
  f.setRandom(Array(100).fill(0.999));
  const redraw = ok(await f.action(team.room, 'shuffle_groups', { groupCount: 6 }));
  assertCompletePartition(redraw);
  assert.equal(redraw.players.length, 31);
  assert.deepEqual(redraw.groups.map(group => group.memberIds.length).sort((a, b) => a - b), [5, 5, 5, 5, 5, 6]);
  const started = ok(await f.action(team.room, 'start'));
  assertCompletePartition(started);
  assert.deepEqual(groupMembership(started), groupMembership(redraw), 'Start must keep the group/order the teacher last reviewed');
  denied(await f.action(team.room, 'shuffle_groups', { groupCount: 4 }), [400, 409]);
  denied(await f.post(`/api/rooms/${team.room.code}/join`, { seat: 32, character: 0 }), [409]);
  assert.deepEqual(groupMembership(await f.snapshot(team.room)), groupMembership(started));
});

test('a join racing with start is either admitted and assigned or rejected; no admitted student is left outside a group', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 8, { groupCount: 3, start: false });
  const [started, joined] = await Promise.all([
    f.action(team.room, 'start'),
    f.post(`/api/rooms/${team.room.code}/join`, { seat: 9, character: 0 }),
  ]);
  ok(started);
  if (!joined.data?.ok) denied(joined, [409]);
  const snapshot = await f.snapshot(team.room);
  assertCompletePartition(snapshot);
  assert.equal(snapshot.players.length, joined.data?.ok ? 9 : 8);
  assert.equal(snapshot.room.status, 'active');
});

test('only the current member controls a group turn; request group ids and another group token cannot retarget it', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 4, { groupCount: 2 });
  const snapshot = await f.snapshot(team.room);
  const [groupA, groupB] = snapshot.groups;
  const actor = member(team, groupA.activePlayerId);
  const waiting = member(team, groupA.memberIds.find(id => id !== actor.state.player.id));
  const otherActor = member(team, groupB.activePlayerId);
  denied(await f.post('/api/student/roll', { diceCount: 1 }, { token: waiting.token }), [403], 'not_your_turn');
  denied(await f.post('/api/student/vehicle', { vehicle: 'snowmobile', action: 'purchase' }, { token: waiting.token }), [403], 'not_your_turn');
  const rolled = ok(await f.post('/api/student/roll', { diceCount: 1, groupId: groupB.id, faces: [6], total: 6 }, { token: actor.token })).state;
  assert.equal(rolled.group.id, groupA.id);
  assert.deepEqual(rolled.pending.faces, [1], 'The server must generate the die instead of trusting client faces');
  const pending = rolled.pending;
  const observer = await f.state(waiting.token);
  assert.equal(observer.pending.id, pending.id, 'Group members must see the same reading turn');
  denied(await f.post('/api/student/answer', { turnId: pending.id, questionRevision: pending.questionRevision, optionIndex: 0 }, { token: waiting.token }), [403], 'not_your_turn');
  denied(await f.post('/api/student/destination', { turnId: pending.id, destination: 1 }, { token: waiting.token }), [403], 'not_your_turn');
  denied(await f.post('/api/student/answer', { turnId: pending.id, questionRevision: pending.questionRevision, optionIndex: 0, groupId: groupA.id }, { token: otherActor.token }), [403, 404, 409]);
  const otherState = await f.state(otherActor.token);
  assert.equal(otherState.group.id, groupB.id);
  assert.equal(otherState.pending, null);
  assert.equal(otherState.player.pos, 0);
  assert.equal(otherState.player.coins, 0);
});

test('legacy shared rooms retain their wallet, vehicles, position and two-round limit without splitting assets', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 2);
  await seedLegacySharedState(f, team.room);
  const legacyRoom = (await f.snapshot(team.room)).room;
  assert.equal(legacyRoom.assetMode, 'shared');
  assert.equal(legacyRoom.turnPolicy, 'two-rounds');
  assert.equal(legacyRoom.turnsPerStage, 2);
  const initial = (await f.snapshot(team.room)).groups[0];
  const order = initial.memberIds;
  const expected = [...order, ...order];
  let savedGroup;
  for (let i = 0; i < expected.length; i++) {
    const group = (await f.snapshot(team.room)).groups[0];
    assert.equal(group.activePlayerId, expected[i]);
    assert.equal(group.round, i < order.length ? 1 : 2);
    const actor = member(team, expected[i]);
    if (i === 1) {
      const purchase = ok(await f.post('/api/student/vehicle', { vehicle: 'snowmobile', action: 'purchase' }, { token: actor.token }));
      assert.equal(purchase.state.group.vehicle, 'snowmobile');
      assert.equal(purchase.state.group.coins, 0);
      assert.equal(purchase.state.group.activePlayerId, actor.state.player.id, 'Shopping must not consume a member turn');
      for (const observer of team.students) assert.equal((await f.state(observer.token)).group.vehicle, 'snowmobile');
    }
    const completed = await completeTurn(f, actor, { correct: i % 2 === 0 });
    assert.equal(completed.answer.state.group.turnIndex, i + 1);
    savedGroup = completed.answer.state.group;
  }
  const ended = await f.snapshot(team.room);
  assert.equal(ended.groups[0].activePlayerId, null);
  assert.equal(ended.groups[0].answeredThisStage, 4);
  assert.equal(ended.summary.completed, 2);
  assert.equal(ended.summary.answered, 4);
  assert.equal(ended.summary.correct, 2);
  const one = await f.state(member(team, order[0]).token);
  const two = await f.state(member(team, order[1]).token);
  assert.ok(!Object.hasOwn(one.player, 'coins'), 'A legacy shared wallet must not be silently assigned to a member');
  assert.equal(one.player.totalAnswered, 2);
  assert.equal(two.player.totalAnswered, 2);
  assert.equal(one.player.correctTotal, 2);
  assert.equal(two.player.correctTotal, 0);
  assert.equal(one.player.turnsUsed, 2);
  assert.equal(two.player.turnsUsed, 2);
  assert.equal(one.group.coins, 10);
  assert.equal(two.group.coins, 10);
  assert.equal(one.group.pos, two.group.pos);
  denied(await f.post('/api/student/roll', { diceCount: 1, turnsUsed: 0 }, { token: member(team, order[0]).token }), [403, 409]);

  const next = ok(await f.action(team.room, 'next_stage'));
  assert.equal(next.room.stage, 2);
  for (const student of team.students) {
    const state = await f.state(student.token);
    assert.equal(state.player.turnsUsed, 0);
    assert.equal(state.player.answeredThisStage, 0);
    assert.equal(state.player.totalAnswered, 2);
    assert.equal(state.group.activePlayerId, order[0]);
    assert.equal(state.group.coins, savedGroup.coins);
    assert.equal(state.group.vehicle, 'snowmobile');
    assert.equal(state.group.pos, savedGroup.pos);
    assert.equal(state.group.turnIndex, 0);
  }
  await completeTurn(f, member(team, order[0]));
  const freshRoom = await cohort(f, 1);
  const fresh = await f.state(freshRoom.students[0].token);
  assert.equal(fresh.player.coins, 0, 'A different classroom session must not inherit another room wallet');
  assert.equal(fresh.player.vehicle, 'scooter');
});

test('three members may choose the same character and cycle one question each beyond two rounds with fully independent assets', async t => {
  const f = await fixture(t);
  const characters = [2, 2, 5];
  const team = await cohort(f, 3, { characters });
  const initial = await f.snapshot(team.room);
  const order = initial.groups[0].memberIds;
  assert.deepEqual(initial.players.map(player => player.character), characters);
  assert.equal(initial.room.assetMode, 'individual');
  assert.equal(initial.room.turnPolicy, 'cyclic-one');
  assert.equal(initial.room.turnsPerStage, null);
  for (const player of initial.players) {
    assert.deepEqual(playerAssets(player), { character: characters[player.seat - 1], coins: 0, totalEarned: 0, vehicle: 'scooter', ownedVehicles: ['scooter'], diceCount: 1, pos: 0 });
  }

  for (let index = 0; index < 9; index++) {
    const before = await f.snapshot(team.room);
    const group = before.groups[0];
    const expected = order[index % order.length];
    assert.equal(group.activePlayerId, expected, 'Each completed question must yield immediately to the next member');
    assert.equal(group.turnIndex, index);
    assert.equal(group.round, Math.floor(index / order.length) + 1);
    const actor = member(team, expected);
    const others = before.players.filter(player => player.id !== expected);
    let diceCount = 1;
    if (index === 3 || index === 6) {
      const vehicle = index === 3 ? 'snowmobile' : 'jeep';
      const purchased = ok(await f.post('/api/student/vehicle', { action: 'purchase', vehicle }, { token: actor.token }));
      assert.equal(purchased.state.player.vehicle, vehicle);
      assert.equal(purchased.state.player.coins, 0);
      assert.equal(purchased.state.group.activePlayerId, expected, 'Buying a vehicle must not consume a turn');
      diceCount = index === 3 ? 2 : 3;
    }
    f.advance(1000);
    const completed = await completeTurn(f, actor, { correct: index % order.length !== 1, diceCount });
    assert.equal(completed.rolled.state.pending.fromPos, before.players.find(player => player.id === expected).pos);
    assert.equal(completed.answer.state.player.pos, completed.ready.pending.finalPos);
    assert.equal(completed.answer.state.group.turnIndex, index + 1);
    assert.equal(completed.answer.state.group.activePlayerId, order[(index + 1) % order.length]);
    denied(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }), [403], 'not_your_turn');
    for (const other of others) {
      const observer = await f.state(member(team, other.id).token);
      assert.deepEqual(playerAssets(observer.player), playerAssets(other), 'Another member must keep their own money, vehicle and board position');
      assert.deepEqual(playerAssets(observer.group.members.find(player => player.id === expected)), playerAssets(completed.answer.state.player));
    }
  }

  const after = await f.snapshot(team.room);
  const [alice, bob, carol] = order.map(id => after.players.find(player => player.id === id));
  assert.deepEqual(playerAssets(alice), { character: characters[alice.seat - 1], coins: 10, totalEarned: 30, vehicle: 'jeep', ownedVehicles: ['scooter', 'snowmobile', 'jeep'], diceCount: 3, pos: 6 });
  assert.deepEqual(playerAssets(bob), { character: characters[bob.seat - 1], coins: 0, totalEarned: 0, vehicle: 'scooter', ownedVehicles: ['scooter'], diceCount: 1, pos: 3 });
  assert.deepEqual(playerAssets(carol), { character: characters[carol.seat - 1], coins: 30, totalEarned: 30, vehicle: 'scooter', ownedVehicles: ['scooter'], diceCount: 1, pos: 3 });
  assert.ok(after.players.every(player => player.turnsUsed === 3 && player.totalAnswered === 3 && player.answeredThisStage === 3 && player.status !== 'complete'));
  assert.equal(after.groups[0].activePlayerId, order[0]);
  assert.equal(after.groups[0].round, 4, 'Completing a group round must automatically open the next round');
  assert.notEqual(after.groups[0].status, 'complete');
  for (const key of ['character', 'coins', 'totalEarned', 'vehicle', 'ownedVehicles', 'diceCount', 'pos']) {
    assert.ok(!Object.hasOwn(after.groups[0], key), `An individual room must not expose a shared ${key}`);
  }
  const rows = await exportedAnswers(f, team.room);
  assert.equal(rows.length, 9);
  assert.deepEqual(rows.map(row => Number(row['座號'])), Array.from({ length: 9 }, (_, i) => after.players.find(player => player.id === order[i % 3]).seat));
  assert.deepEqual(rows.map(row => row['答題後個人餘額']), ['10', '0', '10', '10', '0', '20', '10', '0', '30']);
  assert.ok(rows.every(row => !Object.hasOwn(row, '答題後組內餘額')));
});

test('a chance destination moves only the current player while the next member starts from their own position', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 2);
  const group = (await f.snapshot(team.room)).groups[0];
  const actor = member(team, group.memberIds[0]);
  const waiting = member(team, group.memberIds[1]);
  f.setRandom([0.75, 0.999]);
  const rolled = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token })).state;
  assert.equal(rolled.pending.rolledPos, 5);
  assert.equal(rolled.pending.status, 'choice');
  assert.equal(rolled.pending.question, null);
  assert.equal(rolled.player.pos, 5);
  const observer = await f.state(waiting.token);
  assert.equal(observer.player.pos, 0);
  assert.equal(observer.pending.id, rolled.pending.id);
  const destination = rolled.pending.choiceTargets[0];
  denied(await f.post('/api/student/destination', { turnId: rolled.pending.id, destination }, { token: waiting.token }), [403], 'not_your_turn');
  const selected = ok(await f.post('/api/student/destination', { turnId: rolled.pending.id, destination }, { token: actor.token })).state;
  assert.equal(selected.player.pos, destination);
  assert.equal(selected.pending.finalPos, destination);
  assert.equal((await f.state(waiting.token)).player.pos, 0);
  const question = f.bank.find(q => q.id === selected.pending.question.id);
  const answered = ok(await f.post('/api/student/answer', {
    turnId: selected.pending.id, questionRevision: selected.pending.questionRevision, optionIndex: question.correct_index,
  }, { token: actor.token }));
  assert.equal(answered.state.group.activePlayerId, waiting.state.player.id);
  const next = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: waiting.token })).state;
  assert.equal(next.pending.fromPos, 0);
  assert.equal(next.player.pos, 1);
  assert.equal((await f.state(actor.token)).player.pos, destination);
});

test('legacy shared rooms still accept older clients for joining, play, reading and shared-balance export', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 1, { start: false });
  await seedLegacySharedState(f, team.room);
  const second = ok(await f.post(`/api/rooms/${team.room.code}/join`, { seat: 2, character: 2 }, { clientVersion: null }));
  ok(await f.action(team.room, 'start'));
  const group = (await f.snapshot(team.room)).groups[0];
  const actor = [...team.students, second].find(student => student.state.player.id === group.activePlayerId);
  const before = ok(await f.api('/api/student/state', { token: actor.token, clientVersion: null })).state;
  assert.equal(before.room.assetMode, 'shared');
  assert.equal(before.group.coins, 0);
  const rolled = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token, clientVersion: null })).state;
  assert.equal(rolled.group.pos, 1);
  const question = f.bank.find(q => q.id === rolled.pending.question.id);
  const answered = ok(await f.post('/api/student/answer', {
    turnId: rolled.pending.id, questionRevision: rolled.pending.questionRevision, optionIndex: question.correct_index,
  }, { token: actor.token, clientVersion: null }));
  assert.equal(answered.state.group.coins, 10);
  assert.equal(answered.state.player.totalAnswered, 1);
  const persisted = await storedState(f, team.room);
  assert.equal(persisted.assetMode, undefined);
  assert.equal(persisted.groups[0].coins, 10);
  assert.ok(persisted.players.every(player => !Object.hasOwn(player, 'coins')));
  const rows = await exportedAnswers(f, team.room);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['答題後組內餘額'], '10');
  assert.ok(!Object.hasOwn(rows[0], '答題後個人餘額'));
});

test('questions hide answer keys until submission; the server decides correctness and rewards independently of client fields', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 1, { classId: 101, capacity: 30 });
  const actor = team.students[0];
  const rolled = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }));
  const ready = await questionState(f, actor, rolled.state);
  const sentQuestion = ready.pending.question;
  noPrivateKeys(sentQuestion, /^(correct_index|correct_answer|correctAnswer|correctIndex|explanation)$/);
  const original = BANK.find(q => q.id === sentQuestion.id);
  assert.equal(original.level, 'L');
  assert.equal(sentQuestion.passage, original.passage);
  assert.equal(sentQuestion.question, original.question);
  assert.deepEqual(sentQuestion.options, original.options);
  assert.deepEqual(sentQuestion.zhuyin.passage, original.zhuyin.passage);
  const wrongIndex = (original.correct_index + 1) % original.options.length;
  const answer = ok(await f.post('/api/student/answer', {
    turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex: wrongIndex, correct: true, reward: 999999, coins: 999999,
  }, { token: actor.token }));
  assert.equal(answer.lastAnswer.correct, false);
  assert.equal(answer.lastAnswer.reward, 0);
  assert.equal(answer.lastAnswer.correctIndex, original.correct_index);
  assert.equal(answer.lastAnswer.correctAnswer, original.correct_answer);
  assert.equal(answer.lastAnswer.explanation, original.explanation);
  assert.deepEqual(answer.lastAnswer.zhuyin.explanation, original.zhuyin.explanation);
  assert.equal(answer.state.player.coins, 0);
  assert.equal(answer.state.player.totalAnswered, 1);
  assert.equal(answer.state.player.correctTotal, 0);
});

test('same-question rewards stay in each member wallet once per room, while repeated correct answers still count academically', async t => {
  const repeatedQuestion = BANK.find(question => question.level === 'H');
  const f = await fixture(t, { bank: [repeatedQuestion] });
  const team = await cohort(f, 2);
  const order = (await f.snapshot(team.room)).groups[0].memberIds;
  const first = await completeTurn(f, member(team, order[0]));
  const second = await completeTurn(f, member(team, order[1]));
  const third = await completeTurn(f, member(team, order[0]));
  assert.equal(first.answer.lastAnswer.reward, 10);
  assert.equal(second.answer.lastAnswer.reward, 10, 'A different teammate must retain their first reward eligibility');
  assert.equal(third.answer.lastAnswer.reward, 0);
  assert.equal(third.answer.lastAnswer.duplicateReward, true);
  assert.equal(third.answer.state.player.coins, 10);
  assert.equal((await f.state(member(team, order[1]).token)).player.coins, 10);
  assert.equal(third.answer.state.player.correctTotal, 2);
  await completeTurn(f, member(team, order[1]), { correct: false });
  ok(await f.action(team.room, 'next_stage'));
  const again = await completeTurn(f, member(team, order[0]));
  assert.equal(again.answer.lastAnswer.reward, 0, 'Opening another stage must not mint the same member/question reward again');
  assert.equal(again.answer.state.player.coins, 10);
  assert.equal(again.answer.state.player.correctTotal, 3);
  const stored = await storedState(f, team.room);
  const versions = Object.keys(stored.questionSnapshots);
  assert.equal(versions.length, 1, 'Repeated turns must reuse one full snapshot per question version');
  assert.deepEqual(stored.questionSnapshots[versions[0]], repeatedQuestion);
  for (const player of stored.players) for (const history of player.history) {
    assert.equal(history.answer.questionRevision, versions[0]);
    assert.ok(!Object.hasOwn(history.answer, 'question'), 'History must reference the shared snapshot rather than duplicate it');
  }
});

test('parallel roll, answer and purchase retries consume one turn and one charge; server multi-dice totals use independent values', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 1);
  const actor = team.students[0];
  denied(await f.post('/api/student/roll', { diceCount: 3 }, { token: actor.token }), [400, 409, 422]);
  denied(await f.post('/api/student/vehicle', { vehicle: 'jeep', action: 'purchase' }, { token: actor.token }), [400, 409, 422]);
  denied(await f.post('/api/student/vehicle', { vehicle: 'snowmobile', action: 'purchase' }, { token: actor.token }), [400, 409, 422]);
  assert.equal((await f.state(actor.token)).player.coins, 0);
  const rollId = randomUUID();
  const rolls = await Promise.all([0, 1].map(() => f.post('/api/student/roll', { diceCount: 1, requestId: rollId }, { token: actor.token })));
  const first = ok(rolls[0]), repeat = ok(rolls[1]);
  assert.equal(first.state.pending.id, repeat.state.pending.id);
  assert.equal((await f.state(actor.token)).player.turnsUsed, 1);
  denied(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }), [409]);
  const ready = await questionState(f, actor, first.state);
  const question = BANK.find(q => q.id === ready.pending.question.id);
  const answerId = randomUUID();
  const answers = await Promise.all([0, 1].map(() => f.post('/api/student/answer', { turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex: question.correct_index, requestId: answerId }, { token: actor.token })));
  assert.deepEqual(ok(answers[0]).lastAnswer, ok(answers[1]).lastAnswer);
  assert.equal((await f.state(actor.token)).player.coins, 10);
  assert.equal((await f.state(actor.token)).player.totalAnswered, 1);
  const purchaseId = randomUUID();
  const buys = await Promise.all([0, 1].map(() => f.post('/api/student/vehicle', { vehicle: 'snowmobile', action: 'purchase', requestId: purchaseId }, { token: actor.token })));
  buys.forEach(ok);
  const purchased = await f.state(actor.token);
  assert.equal(purchased.player.vehicle, 'snowmobile');
  assert.equal(purchased.player.coins, 0);
  assert.equal(purchased.group.turnIndex, 1);
  f.setRandom([0, 0.5]);
  const snow = ok(await f.post('/api/student/roll', { diceCount: 2 }, { token: actor.token }));
  assert.deepEqual(snow.state.pending.faces, [1, 4]);
  assert.equal(snow.state.pending.total, 5);
  const snowReady = await questionState(f, actor, snow.state);
  const snowQuestion = BANK.find(q => q.id === snowReady.pending.question.id);
  ok(await f.post('/api/student/answer', { turnId: snowReady.pending.id, questionRevision: snowReady.pending.questionRevision, optionIndex: snowQuestion.correct_index }, { token: actor.token }));
  ok(await f.action(team.room, 'next_stage'));
  ok(await f.post('/api/student/vehicle', { vehicle: 'jeep', action: 'purchase' }, { token: actor.token }));
  f.setRandom([0, 0.5, 0.999]);
  const jeep = ok(await f.post('/api/student/roll', { diceCount: 3, total: 1, faces: [1] }, { token: actor.token }));
  assert.deepEqual(jeep.state.pending.faces, [1, 4, 6]);
  assert.equal(jeep.state.pending.total, 11);
  assert.equal(jeep.state.pending.rolledPos, (jeep.state.pending.fromPos + 11) % 32);
});

test('different groups can roll and answer concurrently without losing individual wallets, positions or results', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 12, { groupCount: 6 });
  const before = await f.snapshot(team.room);
  const actors = before.groups.map(group => member(team, group.activePlayerId));
  const rolls = await Promise.all(actors.map(actor => f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token })));
  const ready = await Promise.all(rolls.map((result, i) => questionState(f, actors[i], ok(result).state)));
  const answers = await Promise.all(ready.map((state, i) => {
    const question = BANK.find(q => q.id === state.pending.question.id);
    return f.post('/api/student/answer', { turnId: state.pending.id, questionRevision: state.pending.questionRevision, optionIndex: question.correct_index }, { token: actors[i].token });
  }));
  answers.forEach(ok);
  const after = await f.snapshot(team.room);
  assert.equal(after.summary.answered, 6);
  assert.equal(after.summary.correct, 6);
  for (const group of after.groups) {
    assert.ok(!Object.hasOwn(group, 'coins'));
    assert.ok(!Object.hasOwn(group, 'pos'));
    assert.equal(group.turnIndex, 1);
    assert.equal(group.answeredThisStage, 1);
  }
  for (const actor of actors) {
    const state = await f.state(actor.token);
    assert.equal(state.player.coins, 10);
    assert.equal(state.player.pos, 1);
    assert.equal(state.player.totalAnswered, 1);
    assert.equal(state.player.correctTotal, 1);
  }
  for (const player of after.players.filter(player => !actors.some(actor => actor.state.player.id === player.id))) {
    assert.equal(player.coins, 0);
    assert.equal(player.pos, 0);
    assert.equal(player.totalAnswered, 0);
  }
});

test('conditional student state tracks the same group, teacher actions and credential rotation', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 6, { groupCount: 2 });
  const { groups } = await f.snapshot(team.room);
  const actor = member(team, groups[0].activePlayerId);
  const incoming = member(team, groups[0].memberIds[1]);
  const other = member(team, groups[1].activePlayerId);
  const viewPath = view => `/api/student/state?view=${encodeURIComponent(`${view.room.stage}:${view.room.status}:${view.group.id}:${view.group.revision}`)}`;
  const view = async (student, state) => ok(await f.api(viewPath(state), { token: student.token }));
  const initial = await f.state(incoming.token);
  assert.deepEqual(await view(incoming, initial), { ok: true, unchanged: true });
  await completeTurn(f, other);
  assert.deepEqual(await view(incoming, initial), { ok: true, unchanged: true });
  await completeTurn(f, actor);
  const received = (await view(incoming, initial)).state;
  assert.equal(received.group.activePlayerId, incoming.state.player.id);
  assert.equal(received.group.turnIndex, 1);
  f.advance(31000);
  assert.deepEqual(await view(incoming, received), { ok: true, unchanged: true });
  assert.equal((await f.state(incoming.token)).player.online, true);
  ok(await f.action(team.room, 'pause'));
  assert.equal((await view(incoming, received)).state.room.status, 'paused');
  const paused = await f.state(incoming.token);
  const recovery = await f.recovery(team.room, incoming.state.player.id);
  const replacement = await f.join(team.room, incoming.state.player.seat, { recoveryCode: recovery.recoveryCode });
  denied(await f.api(viewPath(paused), { token: incoming.token }), [401], 'invalid_student_token');
  assert.deepEqual(await view(replacement, paused), { ok: true, unchanged: true });
});

test('31 students complete 93 answers over three cyclic rounds across uneven concurrent groups and can keep playing', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 31, { groupCount: 6 });
  const initial = await f.snapshot(team.room);
  const orders = new Map(initial.groups.map(group => [group.id, group.memberIds]));
  const goals = new Map(initial.groups.map(group => [group.id, group.memberIds.length * 3]));
  let firstCompletion = null;
  for (let wave = 0; wave < 18; wave++) {
    const before = await f.snapshot(team.room);
    assert.ok(before.groups.every(group => group.activePlayerId !== null), 'Completing two rounds must not cap a classroom group');
    const active = before.groups.filter(group => group.turnIndex < goals.get(group.id));
    assert.ok(active.length > 0, 'The six-member group still needs turns until the final wave');
    for (const group of active) {
      const order = orders.get(group.id);
      assert.equal(group.activePlayerId, order[group.turnIndex % order.length], 'Every answer must hand control to the next member in the same cyclic order');
    }
    const completed = await Promise.all(active.map(group => completeTurn(f, member(team, group.activePlayerId))));
    if (wave === 0) {
      firstCompletion = { ...completed[0], student: member(team, active[0].activePlayerId), groupId: active[0].id };
      const replay = ok(await f.post('/api/student/answer', {
        turnId: firstCompletion.ready.pending.id, questionRevision: firstCompletion.ready.pending.questionRevision, optionIndex: firstCompletion.optionIndex,
      }, { token: firstCompletion.student.token }));
      assert.equal(replay.state.group.turnIndex, 1, 'A late retry by the previous member must not skip the current member');
      assert.equal(replay.state.group.activePlayerId, orders.get(firstCompletion.groupId)[1]);
    }
    if (wave === 9) {
      const thirdRound = await f.snapshot(team.room);
      assert.equal(thirdRound.groups.filter(group => group.round === 3).length, 5);
      assert.ok(thirdRound.groups.every(group => group.activePlayerId !== null));
    }
  }
  const completed = await f.snapshot(team.room);
  assert.equal(completed.summary.joined, 31);
  assert.equal(completed.summary.completed, null);
  assert.equal(completed.summary.participated, 31);
  assert.equal(completed.summary.answered, 93);
  assert.equal(completed.summary.correct, 93);
  assert.ok(completed.groups.every(group => group.activePlayerId === group.memberIds[0] && group.turnIndex === group.memberIds.length * 3 && group.round === 4));
  assert.ok(completed.players.every(player => player.answeredThisStage === 3 && player.turnsUsed === 3 && player.totalAnswered === 3 && player.status !== 'complete'));
  const lateReplay = ok(await f.post('/api/student/answer', {
    turnId: firstCompletion.ready.pending.id, questionRevision: firstCompletion.ready.pending.questionRevision, optionIndex: firstCompletion.optionIndex,
  }, { token: firstCompletion.student.token }));
  assert.deepEqual(lateReplay.lastAnswer, firstCompletion.answer.lastAnswer);
  assert.equal((await f.snapshot(team.room)).summary.answered, 93, 'Completed turn ids must remain idempotent beyond the recent mutation cache');
  const next = ok(await f.action(team.room, 'next_stage'));
  assert.equal(next.room.stage, 2);
  assert.equal(next.summary.answered, 0);
  assert.equal(next.summary.completed, null);
  assert.equal(next.summary.participated, 0);
  for (const player of next.players) {
    assert.deepEqual(playerAssets(player), playerAssets(completed.players.find(prior => prior.id === player.id)));
    assert.equal(player.totalAnswered, 3);
  }
});

test('wrong-answer resubmission cannot be changed to correct, even after the recent mutation window has advanced', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 1);
  const actor = team.students[0];
  const wrong = await completeTurn(f, actor, { correct: false });
  for (let i = 0; i < 70; i++) ok(await f.post('/api/student/vehicle', { vehicle: 'scooter', action: 'equip' }, { token: actor.token }));
  const repeated = ok(await f.post('/api/student/answer', { turnId: wrong.ready.pending.id, questionRevision: wrong.ready.pending.questionRevision, optionIndex: wrong.question.correct_index }, { token: actor.token }));
  assert.deepEqual(repeated.lastAnswer, wrong.answer.lastAnswer);
  const state = await f.state(actor.token);
  assert.equal(state.player.coins, 0);
  assert.equal(state.group.turnIndex, 1);
  assert.equal(state.player.totalAnswered, 1);
  assert.equal(state.player.correctTotal, 0);
});

test('pause freezes mutations, resume preserves the pending turn, and an ended classroom cannot restart gameplay', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 1, { start: false });
  const actor = team.students[0];
  denied(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }), [409]);
  ok(await f.action(team.room, 'start'));
  const rolled = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }));
  const ready = await questionState(f, actor, rolled.state);
  const question = BANK.find(q => q.id === ready.pending.question.id);
  ok(await f.action(team.room, 'pause'));
  assert.equal((await f.state(actor.token)).pending.id, ready.pending.id);
  for (const [path, body] of [
    ['/api/student/roll', { diceCount: 1 }],
    ['/api/student/answer', { turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex: question.correct_index }],
    ['/api/student/destination', { turnId: ready.pending.id, destination: 1 }],
    ['/api/student/vehicle', { vehicle: 'snowmobile', action: 'purchase' }],
  ]) denied(await f.post(path, body, { token: actor.token }), [409]);
  ok(await f.action(team.room, 'resume'));
  const answered = ok(await f.post('/api/student/answer', { turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex: question.correct_index }, { token: actor.token }));
  ok(await f.action(team.room, 'end'));
  denied(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }), [409]);
  denied(await f.post('/api/student/vehicle', { vehicle: 'snowmobile', action: 'purchase' }, { token: actor.token }), [409]);
  denied(await f.post(`/api/rooms/${team.room.code}/join`, { seat: 2, character: 0 }), [409]);
  denied(await f.action(team.room, 'resume'), [400, 409]);
  const retry = ok(await f.post('/api/student/answer', { turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex: question.correct_index }, { token: actor.token }));
  assert.deepEqual(retry.lastAnswer, answered.lastAnswer);
  assert.equal((await f.state(actor.token)).player.coins, 10);
});

test('opening a forced next stage invalidates pending turns and resets stage counters without losing personal assets', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 2);
  const firstGroup = (await f.snapshot(team.room)).groups[0];
  const actor = member(team, firstGroup.activePlayerId);
  const rolled = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }));
  const oldTurn = rolled.state.pending;
  const before = await f.snapshot(team.room);
  const failed = denied(await f.action(team.room, 'next_stage'), [409], 'participants_incomplete');
  assert.ok(failed.details && 'remaining' in failed.details);
  const next = ok(await f.action(team.room, 'next_stage', { force: true }));
  assert.equal(next.room.stage, 2);
  for (const student of team.students) {
    const state = await f.state(student.token);
    assert.equal(state.pending, null);
    assert.equal(state.player.turnsUsed, 0);
    assert.equal(state.player.answeredThisStage, 0);
    assert.equal(state.player.totalAnswered, 0);
    assert.deepEqual(playerAssets(state.player), playerAssets(before.players.find(player => player.id === state.player.id)));
  }
  denied(await f.post('/api/student/answer', { turnId: oldTurn.id, questionRevision: oldTurn.questionRevision, optionIndex: 0 }, { token: actor.token }), [400, 404, 409]);
  denied(await f.post('/api/student/destination', { turnId: oldTurn.id, destination: 1 }, { token: actor.token }), [400, 404, 409]);
  const fresh = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }));
  assert.notEqual(fresh.state.pending.id, oldTurn.id);
  assert.equal(fresh.state.pending.stage, 2);
  assert.equal(fresh.state.player.turnsUsed, 1);
});

test('teacher export contains each completed answer once and never unfinished or replayed turns', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 1);
  const actor = team.students[0];
  const one = await completeTurn(f, actor);
  ok(await f.post('/api/student/answer', { turnId: one.ready.pending.id, questionRevision: one.ready.pending.questionRevision, optionIndex: one.optionIndex }, { token: actor.token }));
  const two = await completeTurn(f, actor, { correct: false });
  ok(await f.action(team.room, 'next_stage'));
  ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }));
  const exported = await f.api(`/api/teacher/rooms/${team.room.id}/export`, { teacher: TEACHER_A });
  assert.equal(exported.status, 200);
  assert.match(exported.response.headers.get('Content-Type') || '', /text\/csv/i);
  const rows = parseCSV(exported.text.replace(/^\uFEFF/, ''));
  assert.equal(rows.length, 3, 'CSV must contain one header and exactly two completed answer rows');
  assert.ok(rows[1].includes(one.question.id));
  assert.ok(rows[2].includes(two.question.id));
  assert.ok(!exported.text.includes(actor.token));
});

test('missing or mismatched question revisions cannot consume a pending answer or change scores', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 1);
  const actor = team.students[0];
  const rolled = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }));
  const ready = await questionState(f, actor, rolled.state);
  const question = f.bank.find(q => q.id === ready.pending.question.id);
  const before = await storedState(f, team.room);

  for (const version of [undefined, null, '', 'not-the-displayed-version']) {
    const body = { turnId: ready.pending.id, optionIndex: question.correct_index };
    if (version !== undefined) body.questionRevision = version;
    denied(await f.post('/api/student/answer', body, { token: actor.token }), [409], 'question_version_mismatch');
    assert.deepEqual(await storedState(f, team.room), before, 'A rejected version must not mutate the room, wallet, pending turn or history');
  }
  const retry = await f.state(actor.token);
  assert.equal(retry.pending.id, ready.pending.id);
  assert.equal(retry.player.totalAnswered, 0);
  assert.equal(retry.player.coins, 0);
  const result = ok(await f.post('/api/student/answer', {
    turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex: question.correct_index,
  }, { token: actor.token }));
  assert.equal(result.lastAnswer.correct, true);
  assert.equal(result.state.player.totalAnswered, 1);
  assert.equal(result.state.player.coins, 10);
});

test('an issued question stays pinned across a bank update while new turns receive the new version', async t => {
  const original = structuredClone(BANK.find(q => q.level === 'H'));
  const revised = revisedQuestion(original);
  const f = await fixture(t, { bank: [original] });
  const team = await cohort(f, 1);
  const actor = team.students[0];
  const rolled = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }));
  const ready = await questionState(f, actor, rolled.state);
  const revision = ready.pending.questionRevision;

  f.setBank([revised]);
  const resumed = await f.state(actor.token);
  assert.deepEqual(resumed.pending.question, ready.pending.question);
  assert.equal(resumed.pending.questionRevision, revision);
  noPrivateKeys(resumed.pending.question, /^(correct_index|correct_answer|correctAnswer|correctIndex|explanation)$/);
  const result = ok(await f.post('/api/student/answer', {
    turnId: ready.pending.id, questionRevision: revision, optionIndex: original.correct_index,
  }, { token: actor.token }));
  assert.notEqual(original.correct_index, revised.correct_index, 'The fixture must distinguish old and new grading keys');
  assert.equal(result.lastAnswer.correct, true, 'The displayed original must be graded with its original key');
  assert.equal(result.lastAnswer.correctAnswer, original.correct_answer);
  assert.equal(result.lastAnswer.explanation, original.explanation);
  assert.deepEqual(result.lastAnswer.question, ready.pending.question);
  assert.equal(result.lastAnswer.questionRevision, revision);
  assert.equal(result.lastAnswer.questionText, original.question);
  assert.equal(result.lastAnswer.selectedAnswer, original.options[original.correct_index]);

  const next = await completeTurn(f, actor);
  assert.notEqual(next.ready.pending.questionRevision, revision);
  assert.equal(next.ready.pending.question.question, revised.question);
  assert.deepEqual(next.ready.pending.question.options, revised.options);
  assert.equal(next.answer.lastAnswer.correctAnswer, revised.correct_answer);
  assert.equal(next.answer.lastAnswer.explanation, revised.explanation);
  assert.equal(next.answer.lastAnswer.reward, 0, 'A revised bank must not reset the existing per-student, per-question reward rule');
  const stored = await storedState(f, team.room);
  assert.equal(Object.keys(stored.questionSnapshots).length, 2);
  assert.deepEqual(stored.questionSnapshots[revision], original);
  assert.deepEqual(stored.questionSnapshots[next.ready.pending.questionRevision], revised);
});

test('completed feedback, answer retries and CSV keep their original text even when the live bank replaces or removes that id', async t => {
  const original = structuredClone(BANK.find(q => q.level === 'H'));
  const f = await fixture(t, { bank: [original] });
  const team = await cohort(f, 1);
  const actor = team.students[0];
  const completed = await completeTurn(f, actor, { correct: false });
  const rows = await exportedAnswers(f, team.room);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['題目'], original.question);
  assert.equal(rows[0]['學生作答'], original.options[completed.optionIndex]);
  assert.equal(rows[0]['正確答案'], original.correct_answer);
  assert.equal(rows[0]['正誤'], '錯誤');

  for (const nextBank of [[revisedQuestion(original)], [BANK.find(q => q.level === 'H' && q.id !== original.id)]]) {
    f.setBank(nextBank);
    const state = await f.state(actor.token);
    assert.deepEqual(state.lastAnswer, completed.answer.lastAnswer);
    assert.deepEqual(await exportedAnswers(f, team.room), rows, 'Exported history must not be reinterpreted using the current bank');
    const retry = ok(await f.post('/api/student/answer', {
      turnId: completed.ready.pending.id,
      questionRevision: completed.ready.pending.questionRevision,
      optionIndex: original.correct_index,
    }, { token: actor.token }));
    assert.deepEqual(retry.lastAnswer, completed.answer.lastAnswer);
    assert.equal(retry.state.player.totalAnswered, 1);
    assert.equal(retry.state.player.correctTotal, 0);
    assert.equal(retry.state.player.coins, 0);
  }
});

test('a v0.10 pending turn without a saved revision resumes and grades against the fixed legacy bank', async t => {
  const original = LEGACY_BANK.find(q => q.level === 'H');
  const f = await fixture(t, { bank: [original] });
  const team = await cohort(f, 1);
  const actor = team.students[0];
  const rolled = ok(await f.post('/api/student/roll', { diceCount: 1 }, { token: actor.token }));
  const ready = await questionState(f, actor, rolled.state);
  await seedLegacyV010State(f, team.room);
  f.setBank([revisedQuestion(original)]);

  const state = await f.state(actor.token);
  const legacyRevision = `legacy-v0.10:${original.id}`;
  assert.equal(state.pending.questionRevision, legacyRevision);
  assert.deepEqual(state.pending.question, ready.pending.question);
  noPrivateKeys(state.pending.question, /^(correct_index|correct_answer|correctAnswer|correctIndex|explanation)$/);
  denied(await f.post('/api/student/answer', {
    turnId: ready.pending.id, optionIndex: original.correct_index,
  }, { token: actor.token }), [409], 'question_version_mismatch');
  const answer = ok(await f.post('/api/student/answer', {
    turnId: ready.pending.id, questionRevision: legacyRevision, optionIndex: original.correct_index,
  }, { token: actor.token }));
  assert.equal(answer.lastAnswer.correct, true);
  assert.equal(answer.lastAnswer.questionRevision, legacyRevision);
  assert.equal(answer.lastAnswer.correctAnswer, original.correct_answer);
  assert.equal(answer.lastAnswer.explanation, original.explanation);
  assert.deepEqual(answer.lastAnswer.question.options, original.options);
  assert.equal(answer.state.player.totalAnswered, 1);
  assert.equal(answer.state.group.coins, 10);
});

test('v0.10 answer history without snapshots keeps its legacy feedback and CSV after deployment', async t => {
  const original = LEGACY_BANK.find(q => q.level === 'H');
  const f = await fixture(t, { bank: [original] });
  const team = await cohort(f, 1);
  const actor = team.students[0];
  const completed = await completeTurn(f, actor, { correct: false });
  await seedLegacyV010State(f, team.room);
  f.setBank([revisedQuestion(original)]);

  const state = await f.state(actor.token);
  const legacyRevision = `legacy-v0.10:${original.id}`;
  assert.equal(state.lastAnswer.questionRevision, legacyRevision);
  assert.equal(state.lastAnswer.question.question, original.question);
  assert.deepEqual(state.lastAnswer.question.options, original.options);
  assert.equal(state.lastAnswer.selectedIndex, completed.optionIndex);
  assert.equal(state.lastAnswer.correctAnswer, original.correct_answer);
  assert.equal(state.lastAnswer.explanation, original.explanation);
  assert.equal(state.lastAnswer.correct, false);
  noPrivateKeys(state.lastAnswer.question, /^(correct_index|correct_answer|correctAnswer|correctIndex|explanation)$/);
  const rows = await exportedAnswers(f, team.room);
  assert.equal(rows.length, 1);
  assert.equal(rows[0]['題目'], original.question);
  assert.equal(rows[0]['學生作答'], original.options[completed.optionIndex]);
  assert.equal(rows[0]['正確答案'], original.correct_answer);
  assert.equal(rows[0]['正誤'], '錯誤');
  const retry = ok(await f.post('/api/student/answer', {
    turnId: completed.ready.pending.id, questionRevision: legacyRevision, optionIndex: original.correct_index,
  }, { token: actor.token }));
  assert.deepEqual(retry.lastAnswer, state.lastAnswer);
  assert.equal(retry.state.player.totalAnswered, 1);
  assert.equal(retry.state.player.correctTotal, 0);
  assert.equal(retry.state.group.coins, 0);
  assert.deepEqual(await exportedAnswers(f, team.room), rows);
});

function parseCSV(source) {
  const rows = [], row = [];
  let cell = '', quoted = false;
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (char === '"') {
      if (quoted && source[i + 1] === '"') { cell += '"'; i++; }
      else quoted = !quoted;
    } else if (char === ',' && !quoted) { row.push(cell); cell = ''; }
    else if ((char === '\n' || char === '\r') && !quoted) {
      if (char === '\r' && source[i + 1] === '\n') i++;
      row.push(cell); rows.push([...row]); row.length = 0; cell = '';
    } else cell += char;
  }
  if (cell || row.length) { row.push(cell); rows.push([...row]); }
  return rows;
}

test('edge hint only wakes the incoming seat after commit and cannot grant a turn or replay an answer', async t => {
  const f = await fixture(t), hints = new Map(), tasks = [];
  f.env.turnCache = {
    async put(k, v) { hints.set(k, await v.text()); },
    async match(k) { return hints.has(k) ? new Response(hints.get(k)) : undefined; },
  };
  f.env.waitUntil = p => tasks.push(p);
  const team = await cohort(f, 4);
  const [group] = (await f.snapshot(team.room)).groups;
  const actor = member(team, group.activePlayerId), incoming = member(team, group.memberIds[1]);
  const before = await f.state(incoming.token);
  assert.ok(before.watch);
  assert.equal((await f.state(actor.token)).watch, undefined);
  const watch = () => f.api('/api/student/state?view=' + [before.room.stage,'active',group.id,group.revision].join(':'),
    { token: incoming.token, headers: { 'X-NA-Watch': before.watch } });
  f.advance(46000);
  const waiting = watch();
  const {ready,optionIndex} = await completeTurn(f, actor);
  await Promise.all(tasks);
  const reply = await waiting;
  assert.equal(reply.response.headers.get('X-NA-Wake'), 'signal');
  assert.equal(ok(reply).state.group.activePlayerId, incoming.state.player.id);
  assert.equal(hints.size, 1);
  assert.equal(ok(reply).state.room.revision, (await f.snapshot(team.room)).room.revision);
  assert.equal(ok(reply).state.player.lastSeen, before.player.lastSeen);
  const [[key,value]] = hints;
  assert.match(value, /^\d+$/);
  assert.ok(!key.includes(incoming.token) && !key.includes(group.memberIds[1]));
  ok(await f.post('/api/student/answer', {turnId: ready.pending.id, questionRevision: ready.pending.questionRevision, optionIndex}, {token:actor.token}));
  assert.equal(tasks.length, 1);
  const recovery = await f.recovery(team.room, incoming.state.player.id);
  await f.join(team.room, incoming.state.player.seat, {recoveryCode: recovery.recoveryCode});
  denied(await watch(), [401], 'invalid_student_token');
});

test('projected state and answer patches preserve archives, inactive teams, retries and all other seats', async t => {
  const f = await fixture(t);
  const team = await cohort(f, 15, { groupCount: 3 });
  const groups = (await f.snapshot(team.room)).groups;
  const first = member(team, groups[0].activePlayerId);
  const completed = await completeTurn(f, first);
  for (let k = 0; k < 5; k++) {
    for (const group of (await f.snapshot(team.room)).groups) await completeTurn(f, member(team, group.activePlayerId));
  }
  const before = await storedState(f, team.room);
  const current = (await f.snapshot(team.room)).groups[0].activePlayerId;
  const actor = member(team, current);
  f.advance(51000);
  await f.state(actor.token);
  const heartbeat = await storedState(f, team.room);
  before.players.find(p => p.id === current).lastSeen += 51000;
  assert.deepEqual(heartbeat, before);
  const ready = await questionState(f, actor, ok(await f.post('/api/student/roll', {diceCount:1}, {token:actor.token})).state);
  const rolled = await storedState(f, team.room);
  const q = f.bank.find(q => q.id === ready.pending.question.id);
  ok(await f.post('/api/student/answer', {turnId:ready.pending.id,questionRevision:ready.pending.questionRevision,optionIndex:q.correct_index}, {token:actor.token}));
  const after = await storedState(f, team.room);
  assert.deepEqual(after.questionSnapshots, rolled.questionSnapshots);
  assert.deepEqual(after.groups.slice(1), rolled.groups.slice(1));
  for (const p of rolled.players) {
    const saved = after.players.find(row => row.id === p.id);
    if (p.id !== current) assert.deepEqual(saved, p);
    else assert.deepEqual(saved.history.slice(0, -1), p.history);
  }
  const replay = ok(await f.post('/api/student/answer', {turnId:completed.ready.pending.id,questionRevision:completed.ready.pending.questionRevision,optionIndex:completed.optionIndex}, {token:first.token}));
  assert.equal(replay.replayed, true);
  assert.deepEqual(replay.lastAnswer, completed.answer.lastAnswer);
  assert.deepEqual(await storedState(f, team.room), after);
});

async function beforeAnswerWrite(f, action) {
  const prepare = f.DB.prepare.bind(f.DB);
  let attempts = 0;
  f.DB.prepare = sql => {
    const stmt = prepare(sql);
    if (!sql.includes('RETURNING revision, updated_at')) return stmt;
    return { bind(...args) {
      const query = stmt.bind(...args);
      // Movement now uses this same conditional writer. Inject only at the answer.
      if (JSON.parse(args[3]).pending) return query;
      return { async first() {
        if (++attempts === 1) await action();
        return query.first();
      } };
    } };
  };
  return () => attempts;
}

test('six seats: concurrent heartbeats do not retry an answer or lose presence updates', async t => {
  const f = await fixture(t), team = await cohort(f, 6);
  const [group] = (await f.snapshot(team.room)).groups;
  const actor = member(team, group.activePlayerId);
  const peers = team.students.filter(s => s !== actor);
  const count = await beforeAnswerWrite(f, async () => {
    f.advance(51000);
    for (const peer of peers) await f.state(peer.token);
  });
  const {answer} = await completeTurn(f, actor);
  const snapshot = await f.snapshot(team.room);
  assert.equal(count(), 1);
  assert.equal(answer.state.room.revision, snapshot.room.revision);
  assert.equal(snapshot.groups[0].turnIndex, 1);
  assert.equal(snapshot.summary.answered, 1);
  for (const peer of peers) {
    const player = snapshot.players.find(p => p.id === peer.state.player.id);
    assert.equal(Date.parse(player.lastSeen) - Date.parse(peer.state.player.lastSeen), 51000);
  }
});

for (const event of ['pause', 'next_stage', 'end', 'recovery', 'duplicate']) {
  test('a concurrent ' + event + ' cannot be overwritten by a stale answer', async t => {
    const f = await fixture(t), team = await cohort(f, 6);
    const [group] = (await f.snapshot(team.room)).groups;
    const actor = member(team, group.activePlayerId);
    const ready = await questionState(f, actor, ok(await f.post('/api/student/roll',{diceCount:1},{token:actor.token})).state);
    const body = {turnId:ready.pending.id, questionRevision:ready.pending.questionRevision, optionIndex:f.bank.find(q=>q.id===ready.pending.question.id).correct_index};
    const send = () => f.post('/api/student/answer', body, {token:actor.token});
    await beforeAnswerWrite(f, async () => {
      if (event === 'duplicate') ok(await send());
      else if (event === 'recovery') {
        const code = await f.recovery(team.room, actor.state.player.id);
        await f.join(team.room, actor.state.player.seat, {recoveryCode:code.recoveryCode});
      } else ok(await f.action(team.room, event, {force:true}));
    });
    const result = await send();
    if (event === 'duplicate') assert.equal(ok(result).replayed, true);
    else denied(result, [event === 'recovery' ? 401 : 409]);
    const saved = await storedState(f, team.room);
    assert.equal(saved.players.flatMap(p => p.history).length, Number(event === 'duplicate'));
    assert.equal(saved.groups[0].turnIndex, Number(event === 'duplicate'));
  });
}

test('40-seat primary classroom on the original schema, including the last seat, list and projection', async t => {
  const f = await fixture(t);
  const room = await f.room({classId:101, capacity:40, groupCount:10});
  assert.equal(room.capacity,40);
  const seats = await Promise.all(Array.from({length:40}, (_,i) => f.join(room,i+1)));
  const start = ok(await f.action(room,'start'));
  assert.equal(start.summary.joined,40);
  assert.deepEqual(start.groups.map(g=>g.members.length),Array(10).fill(4));
  const list = ok(await f.api('/api/teacher/rooms',{teacher:TEACHER_A}));
  assert.deepEqual(list.rooms[0], start.room);
  for (const s of seats.slice(31)) assert.equal((await f.state(s.token)).player.id,s.state.player.id);
  denied(await f.post('/api/rooms/'+room.code+'/join',{seat:41,character:0}),[400]);
  denied(await f.post('/api/teacher/rooms',{classId:101,capacity:41},{teacher:TEACHER_A}),[400]);
});

test('late seats fill smallest groups and only open missing requested groups, without changing existing seats', async t => {
  const f = await fixture(t), room = await f.room({capacity:40,groupCount:3});
  const first = await f.join(room,1);
  ok(await f.action(room,'start'));
  for (const n of [2,3,4,5]) await f.join(room,n);
  ok(await f.action(room,'pause'));
  await f.join(room,40);
  const paused = await f.snapshot(room);
  assert.deepEqual(paused.groups.map(g=>g.members.length),[2,2,2]);
  assert.equal(paused.groups[0].activePlayerId,first.state.player.id);
  assertCompletePartition(paused);
  ok(await f.action(room,'end'));
  denied(await f.post('/api/rooms/'+room.code+'/join',{seat:6,character:0}),[409],'room_started');
});

test('side play reconnect burst patches only authenticated presence, without a second room read', async t => {
  const f = await fixture(t);
  const room = await f.room({capacity:40,groupCount:2,economyEnabled:true,cardEdition:158,sidePlay:true});
  const players = [];
  for (let seat=1; seat<=8; seat++) {
    const join = await f.post('/api/rooms/'+room.code+'/join',{seat,character:seat%6},{clientVersion:15});
    players.push(ok(join));
  }
  ok(await f.action(room,'start'));
  const before = await storedState(f,room);
  f.advance(62000);
  const counts = {reads:0,writes:0};
  f.env.DB = {prepare(sql) {
    if (sql.startsWith('SELECT')) counts.reads++;
    if (sql.startsWith('UPDATE')) counts.writes++;
    return f.DB.prepare(sql);
  }};
  const replies = await Promise.all(players.map(p=>f.api('/api/student/state',{clientVersion:15,token:p.token})));
  replies.forEach(r=>ok(r));
  assert.equal(counts.reads,8);
  assert.equal(counts.writes,8);
  for (const p of before.players) p.lastSeen+=62000;
  assert.deepEqual(await storedState(f,room),before);
});

test('a class waking together still gets current turns without 40 simultaneous presence writes', async t => {
  const f = await fixture(t);
  const room = await f.room({capacity:40, groupCount:10, economyEnabled:true, cardEdition:158, sidePlay:true});
  const players = [];
  for (let seat=1;seat<=40;seat++) {
    players.push(ok(await f.post('/api/rooms/'+room.code+'/join',{seat,character:seat%6},{clientVersion:15})));
  }
  ok(await f.action(room,'start'));
  const before = await storedState(f,room);
  let reads=0, writes=0;
  f.env.DB = {prepare(sql) {
    if (sql.startsWith('SELECT')) reads++;
    if (sql.startsWith('UPDATE')) writes++;
    return f.DB.prepare(sql);
  }};
  const refresh = async () => {
    const replies = await Promise.all(players.map(p=>f.api('/api/student/state',{clientVersion:15,token:p.token})));
    for (const [i,reply] of replies.entries()) {
      const state=ok(reply).state;
      assert.equal(state.player.seat,i+1);
      assert.ok(state.group.activePlayerId);
    }
  };
  f.advance(35000);
  await refresh();
  assert.equal(reads,40);
  assert.equal(writes,0);
  assert.deepEqual(await storedState(f,room),before);
  f.advance(10000);
  await refresh();
  assert.equal(writes,6);
  f.advance(16000);
  await refresh();
  assert.equal(writes,40);
  const after = await storedState(f,room);
  for (const p of before.players) p.lastSeen+=p.seat%6===0?45000:61000;
  assert.deepEqual(after,before);
});
