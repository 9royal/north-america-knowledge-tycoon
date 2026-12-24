import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { handleApi } from '../server/classroom-service.mjs';
import { evidenceFor } from '../server/character-abilities.mjs';
import { createMigratedD1 } from './helpers/sqlite-d1.mjs';

const BANK = JSON.parse(await readFile(new URL('../server/question-bank.json', import.meta.url), 'utf8'));
const ORIGIN = 'https://abilities.example.test';
const TEACHER = 'ability-test-only-teacher';

function success(result) {
  assert.ok(result.status >= 200 && result.status < 300, `API ${result.status}: ${result.data?.error?.code}`);
  assert.equal(result.data.ok, true);
  return result.data;
}
function reject(result, status, code) { assert.equal(result.status, status); assert.equal(result.data.error.code, code); }
function noAnswerKey(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!/^(correct_index|correctIndex|correct_answer|correctAnswer|explanation|firstAttempt)$/.test(key), `Unrevealed answer leaked: ${key}`);
    noAnswerKey(child);
  }
}

async function fixture(t, { bank = BANK } = {}) {
  const DB = await createMigratedD1(fileURLToPath(new URL('../drizzle/', import.meta.url)));
  t.after(() => DB.close());
  let values = [], clock = Date.parse('2026-12-16T12:00:00Z');
  const env = { DB, CLASSROOM_SECRET: 'ability-tests-only-not-a-production-secret-2026' };
  const options = { now: () => clock, uuid: randomUUID, random: () => values.length ? values.shift() : 0 };
  async function api(path, { token, teacher, method = 'GET', body, version = 13 } = {}) {
    const headers = new Headers({ 'X-NA-Classroom-Version': String(version) });
    if (teacher) headers.set('oai-authenticated-user-id', teacher);
    if (token) headers.set('authorization', `Bearer ${token}`);
    if (body) headers.set('content-type', 'application/json');
    const response = await handleApi(new Request(ORIGIN + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }), env, bank, options);
    const text = await response.text();
    return { status: response.status, text, data: response.headers.get('content-type')?.includes('json') ? JSON.parse(text) : null };
  }
  const post = (path, body, auth = {}) => api(path, { method: 'POST', body: { requestId: randomUUID(), ...body }, ...auth });
  const state = async token => success(await api('/api/student/state', { token })).state;
  const teacherAction = (room, action, extra = {}) => post(`/api/teacher/rooms/${room.id}/action`, { action, ...extra }, { teacher: TEACHER });
  async function start(characters = [0], { classId = 701, groupCount = 1, reward = 10 } = {}) {
    const room = success(await post('/api/teacher/rooms', { title: '角色能力隔離測試', classId, groupCount, rules: { reward, snowmobilePrice: reward, jeepPrice: reward } }, { teacher: TEACHER })).room;
    const students = [];
    for (let index = 0; index < characters.length; index++) students.push(success(await post(`/api/rooms/${room.code}/join`, { seat: index + 1, character: characters[index] })));
    success(await teacherAction(room, 'start'));
    return { room, students, student: students[0] };
  }
  async function resolveQuestion(student, current) {
    if (current.pending.status === 'ability') {
      const choice = current.pending.ability.options.find(item => ['original', 'normal', 'forward'].includes(item.id));
      current = success(await post('/api/student/ability', { turnId: current.pending.id, action: 'choose', choice: choice.id }, { token: student.token })).state;
    }
    if (current.pending.status === 'choice') current = success(await post('/api/student/destination', { turnId: current.pending.id, destination: current.pending.choiceTargets[0] }, { token: student.token })).state;
    assert.equal(current.pending.status, 'question');
    return current;
  }
  async function roll(student, diceCount = 1) { return success(await post('/api/student/roll', { diceCount }, { token: student.token })).state; }
  function answerBody(current, correct = true, extra = {}) {
    const question = bank.find(item => item.id === current.pending.question.id);
    return { turnId: current.pending.id, questionRevision: current.pending.questionRevision, optionIndex: correct ? question.correct_index : (question.correct_index + 1) % question.options.length, ...extra };
  }
  async function turn(student, correct = true) {
    const current = await resolveQuestion(student, await roll(student));
    return success(await post('/api/student/answer', answerBody(current, correct), { token: student.token }));
  }
  async function charge(student) { await turn(student); const result = await turn(student); assert.equal(result.state.player.abilityReady, true); assert.equal(result.state.player.correctStreak, 0); return result; }
  const choose = (student, current, choice) => post('/api/student/ability', { turnId: current.pending.id, action: 'choose', choice }, { token: student.token });
  const history = async (room, student) => success(await api(`/api/teacher/rooms/${room.id}/players/${student.state.player.id}/history`, { teacher: TEACHER })).records;
  async function stored(room) { return JSON.parse((await DB.prepare('SELECT state_json FROM classroom_rooms WHERE id = ?').bind(room.id).first()).state_json); }
  async function edit(room, update) { const data = await stored(room); update(data); await DB.prepare('UPDATE classroom_rooms SET state_json = ?, revision = revision + 1 WHERE id = ?').bind(JSON.stringify(data), room.id).run(); }
  return { DB, api, post, state, start, teacherAction, resolveQuestion, roll, answerBody, turn, charge, choose, history, stored, edit, random: array => { values = [...array]; }, setBank: value => { bank = value; }, advance: ms => { clock += ms; } };
}

test('personal streaks trigger in non-overlapping pairs, survive waiting and reset on the first wrong answer', async t => {
  const f = await fixture(t), team = await f.start([0, 0]);
  const byId = new Map(team.students.map(student => [student.state.player.id, student]));
  for (let i = 0; i < 4; i++) {
    const state = await f.state(team.student.token), actor = byId.get(state.group.activePlayerId);
    const result = await f.turn(actor);
    assert.equal(result.state.player.correctStreak, i < 2 ? 1 : 0);
    assert.equal(result.lastAnswer.abilityTriggered, i >= 2);
    assert.notEqual(result.state.group.activePlayerId, actor.state.player.id);
  }
  for (const student of team.students) {
    const state = await f.state(student.token);
    assert.equal(state.player.abilityReady, true);
    assert.equal(state.player.abilityTriggers, 1);
    assert.equal(state.player.coins, 20);
    assert.equal(state.player.totalAnswered, 2);
  }
  const state = await f.state(team.student.token), actor = byId.get(state.group.activePlayerId);
  const result = await f.turn(actor, false);
  assert.equal(result.state.player.correctStreak, 0);
  assert.equal(result.state.player.abilityReady, false);
  const other = team.students.find(student => student !== actor);
  assert.equal((await f.state(other.token)).player.abilityReady, true);
});

test('Tom rerolls one chosen die once, retains both choices and reveals no event until selection', async t => {
  const f = await fixture(t), { student } = await f.start([0]);
  await f.charge(student);
  success(await f.post('/api/student/vehicle', { action: 'purchase', vehicle: 'snowmobile' }, { token: student.token }));
  success(await f.post('/api/student/vehicle', { action: 'purchase', vehicle: 'jeep' }, { token: student.token }));
  f.random([0, 0.5, 0.999]);
  const rolled = await f.roll(student, 3);
  assert.equal(rolled.pending.status, 'ability');
  assert.equal(rolled.player.abilityActive, true);
  assert.deepEqual(rolled.pending.faces, [1, 4, 6]);
  assert.equal(rolled.pending.rolledPos, 13);
  assert.equal(rolled.player.pos, 2);
  assert.equal(rolled.pending.event, null);
  assert.equal(rolled.pending.question, null);
  noAnswerKey(rolled.pending);
  const request = { turnId: rolled.pending.id, action: 'reroll', dieIndex: 1, requestId: randomUUID() };
  f.random([0.1]);
  const rerolled = success(await f.post('/api/student/ability', request, { token: student.token })).state;
  assert.deepEqual(rerolled.pending.ability.reroll, { dieIndex: 1, original: 4, newValue: 1 });
  assert.deepEqual(rerolled.pending.ability.options.map(option => option.faces), [[1, 4, 6], [1, 1, 6]]);
  assert.equal(rerolled.player.abilityUses, 1);
  assert.deepEqual(success(await f.post('/api/student/ability', request, { token: student.token })).state.pending, rerolled.pending);
  reject(await f.post('/api/student/ability', { ...request, requestId: randomUUID(), dieIndex: 0 }, { token: student.token }), 409, 'ability_already_rolled');
  const moved = success(await f.choose(student, rerolled, 'original')).state;
  assert.deepEqual(moved.pending.faces, [1, 4, 6]);
  assert.equal(moved.pending.movementSteps, 11);
  assert.equal(moved.player.pos, 13);
  assert.equal(moved.pending.event.type, 'fate');
  assert.equal(moved.player.turnsUsed, 3);
});

test('Tom may use the new die, and a concurrent retry cannot produce another random face', async t => {
  const f = await fixture(t), { student } = await f.start([0]);
  await f.charge(student);
  f.random([0.5]);
  const rolled = await f.roll(student);
  const request = { turnId: rolled.pending.id, action: 'reroll', dieIndex: 0, requestId: randomUUID() };
  f.random([0.999, 0.999]);
  const results = await Promise.all([f.post('/api/student/ability', request, { token: student.token }), f.post('/api/student/ability', request, { token: student.token })]);
  for (const result of results) assert.equal(success(result).state.pending.ability.reroll.newValue, 6);
  const moved = success(await f.choose(student, success(results[0]).state, 'rerolled')).state;
  assert.deepEqual(moved.pending.faces, [6]);
  assert.equal(moved.pending.total, 6);
  assert.equal(moved.pending.movementSteps, 6);
  assert.equal(moved.player.pos, 8);
  assert.equal(moved.player.abilityUses, 1);
});

test('Huck selects exactly the original distance or two extra steps, with one final event and question', async t => {
  const f = await fixture(t), { student } = await f.start([1]);
  await f.charge(student);
  f.random([0.2]);
  const rolled = await f.roll(student);
  assert.deepEqual(rolled.pending.ability.options.map(option => option.steps), [2, 4]);
  reject(await f.choose(student, rolled, 'longer'), 400, 'invalid_ability_choice');
  const body = { turnId: rolled.pending.id, action: 'choose', choice: 'advance', steps: 1000, requestId: randomUUID() };
  const moved = success(await f.post('/api/student/ability', body, { token: student.token })).state;
  assert.equal(moved.pending.movementSteps, 4);
  assert.equal(moved.pending.total, 2);
  assert.equal(moved.player.pos, 6);
  assert.equal(moved.player.abilityUses, 1);
  assert.equal(moved.player.totalAnswered, 2);
  const replayed = success(await f.post('/api/student/ability', body, { token: student.token })).state;
  assert.deepEqual(replayed.pending, moved.pending);
  assert.equal(replayed.player.turnsUsed, 3);
});

test('Zorro moves backwards by the rolled total, wraps safely and cannot see an event before choosing', async t => {
  const f = await fixture(t), { student } = await f.start([2]);
  await f.charge(student);
  f.random([0.5]);
  const rolled = await f.roll(student);
  assert.deepEqual(rolled.pending.ability.options.map(option => [option.steps, option.position]), [[4, 6], [-4, 30]]);
  assert.equal(rolled.player.pos, 2);
  const moved = success(await f.choose(student, rolled, 'backward')).state;
  assert.equal(moved.pending.movementSteps, -4);
  assert.equal(moved.pending.rolledPos, 30);
  assert.equal(moved.pending.finalPos, 30);
  assert.equal(moved.player.pos, 30);
  assert.equal(moved.player.coins, 20);
  assert.equal(Number(moved.pending.question.tile_id), 30);
});

test('Dorothy cannot move zero steps and may choose one extra step without an extra die', async t => {
  const f = await fixture(t), { student } = await f.start([3]);
  await f.charge(student);
  const rolled = await f.roll(student);
  assert.deepEqual(rolled.pending.ability.options.map(option => option.id), ['normal', 'longer']);
  reject(await f.choose(student, rolled, 'shorter'), 400, 'invalid_ability_choice');
  const moved = success(await f.choose(student, rolled, 'longer')).state;
  assert.deepEqual(moved.pending.faces, [1]);
  assert.equal(moved.pending.movementSteps, 2);
  assert.equal(moved.player.pos, 4);
});

test('an unused movement ability expires after the next personal turn and a new correct pair recharges it', async t => {
  const f = await fixture(t), { student } = await f.start([1]);
  await f.charge(student);
  const third = await f.turn(student);
  assert.equal(third.state.player.abilityReady, false);
  assert.equal(third.state.player.abilityActive, false);
  assert.equal(third.state.player.abilityUses, 0);
  assert.equal(third.state.player.correctStreak, 1);
  const fourth = await f.turn(student);
  assert.equal(fourth.state.player.abilityReady, true);
  assert.equal(fourth.state.player.abilityTriggers, 2);
  assert.equal(fourth.lastAnswer.abilityTriggered, true);
  assert.equal(fourth.lastAnswer.correctStreakAfter, 0);
  assert.equal(fourth.lastAnswer.abilityReadyAfter, true);
});

test('Anne highlights original evidence for low-grade two-choice questions without removing options or leaking keys', async t => {
  const f = await fixture(t), { student } = await f.start([4], { classId: 101 });
  await f.charge(student);
  const rolled = await f.roll(student);
  const question = BANK.find(item => item.id === rolled.pending.question.id);
  assert.equal(rolled.pending.question.options.length, 2);
  assert.deepEqual(rolled.pending.question.options, question.options);
  assert.equal(rolled.pending.ability.phase, 'applied');
  assert.ok(rolled.pending.ability.evidence.length >= 1 && rolled.pending.ability.evidence.length <= 2);
  for (const text of rolled.pending.ability.evidence) assert.ok(question.passage.includes(text));
  assert.equal(rolled.player.abilityUses, 1);
  noAnswerKey(rolled.pending);
  const result = success(await f.post('/api/student/answer', f.answerBody(rolled), { token: student.token }));
  assert.equal(result.state.player.correctStreak, 1);
  assert.equal(result.lastAnswer.abilityUsed, true);
  assert.equal(result.lastAnswer.abilityId, 'anne');
});

test('Anne evidence is version-bound to the passage, question, options and answer, and an issued hint stays pinned', async t => {
  for (const original of BANK) assert.ok(evidenceFor(original).length > 0, original.id);
  const original = BANK[0];
  assert.deepEqual(evidenceFor({ ...original, passage: original.passage + '改' }), []);
  assert.deepEqual(evidenceFor({ ...original, question: original.question + '改' }), []);
  assert.deepEqual(evidenceFor({ ...original, options: original.options.map(value => value + '改') }), []);
  assert.deepEqual(evidenceFor({ ...original, correct_index: (original.correct_index + 1) % original.options.length }), []);
  const f = await fixture(t), { student } = await f.start([4]);
  await f.charge(student);
  const rolled = await f.roll(student), saved = structuredClone(rolled.pending);
  f.setBank(BANK.map(item => ({ ...item, question: item.question + '新版本' })));
  assert.deepEqual((await f.state(student.token)).pending, saved);
  success(await f.post('/api/student/answer', f.answerBody(rolled), { token: student.token }));
  await f.turn(student);
  const next = await f.roll(student);
  assert.equal(next.pending.ability.phase, 'unavailable');
  assert.deepEqual(next.pending.ability.evidence, []);
  assert.equal(next.player.abilityUses, 1);
});

test('Jo persists the first wrong answer, withholds the solution and completes one question after a half-reward revision', async t => {
  const f = await fixture(t), { room, student } = await f.start([5]);
  await f.charge(student);
  const rolled = await f.roll(student), firstBody = f.answerBody(rolled, false, { requestId: randomUUID() });
  const first = success(await f.post('/api/student/answer', firstBody, { token: student.token }));
  assert.equal(first.lastAnswer, null);
  assert.equal(first.state.pending.status, 'revision');
  noAnswerKey(first.state.pending);
  assert.equal(first.state.player.totalAnswered, 3);
  assert.equal(first.state.player.correctTotal, 2);
  assert.equal(first.state.player.correctStreak, 0);
  assert.equal(first.state.player.coins, 20);
  assert.equal(first.state.group.turnIndex, 2);
  assert.equal(first.state.player.revisionAttempts, 0);
  assert.equal(first.state.player.abilityUses, 1);
  assert.equal((await f.history(room, student))[0].status, 'revision');
  const firstReplay = success(await f.post('/api/student/answer', firstBody, { token: student.token }));
  assert.equal(firstReplay.lastAnswer, null);
  assert.equal(firstReplay.state.player.totalAnswered, 3);
  reject(await f.post('/api/student/answer', f.answerBody(rolled), { token: student.token }), 409, 'revision_required');
  reject(await f.post('/api/student/answer', f.answerBody(rolled, true, { attempt: 2, questionRevision: 'stale' }), { token: student.token }), 409, 'question_version_mismatch');
  const revisionBody = f.answerBody(rolled, true, { attempt: 2, requestId: randomUUID() });
  const corrected = success(await f.post('/api/student/answer', revisionBody, { token: student.token }));
  assert.equal(corrected.state.pending, null);
  assert.equal(corrected.state.group.turnIndex, 3);
  assert.equal(corrected.state.player.coins, 25);
  assert.equal(corrected.state.player.totalAnswered, 3);
  assert.equal(corrected.state.player.correctTotal, 2);
  assert.equal(corrected.state.player.revisionAttempts, 1);
  assert.equal(corrected.state.player.revisionCorrect, 1);
  assert.equal(corrected.state.player.correctStreak, 0);
  assert.equal(corrected.state.player.abilityReady, false);
  assert.equal(corrected.lastAnswer.correct, false);
  assert.equal(corrected.lastAnswer.firstSelectedIndex, firstBody.optionIndex);
  assert.equal(corrected.lastAnswer.revised, true);
  assert.equal(corrected.lastAnswer.revisionCorrect, true);
  assert.equal(corrected.lastAnswer.revisionReward, 5);
  for (const body of [revisionBody, { ...revisionBody, requestId: randomUUID() }, { ...firstBody, requestId: randomUUID() }]) {
    const replayed = success(await f.post('/api/student/answer', body, { token: student.token }));
    assert.equal(replayed.state.player.coins, 25);
    assert.equal(replayed.state.player.totalAnswered, 3);
    assert.deepEqual(replayed.lastAnswer, corrected.lastAnswer);
  }
  const records = await f.history(room, student);
  assert.equal(records.length, 3);
  assert.equal(records[0].status, 'complete');
  assert.equal(records[0].correct, false);
  assert.equal(records[0].revisionCorrect, true);
  assert.equal(records[0].selectedAnswer, first.state.pending.revision.firstSelectedAnswer);
  const next = await f.turn(student);
  assert.equal(next.state.player.correctStreak, 1);
  assert.equal(next.state.player.abilityReady, false);
});

test('Jo revision requests under CAS retries award and count exactly once', async t => {
  const f = await fixture(t), { room, student } = await f.start([5]);
  await f.charge(student);
  const rolled = await f.roll(student);
  const body = f.answerBody(rolled, false, { requestId: randomUUID() });
  const firsts = await Promise.all([f.post('/api/student/answer', body, { token: student.token }), f.post('/api/student/answer', body, { token: student.token })]);
  for (const item of firsts) { const data = success(item); assert.equal(data.state.player.totalAnswered, 3); assert.equal(data.lastAnswer, null); }
  const revision = f.answerBody(rolled, true, { requestId: randomUUID(), attempt: 2 });
  const finals = await Promise.all([f.post('/api/student/answer', revision, { token: student.token }), f.post('/api/student/answer', revision, { token: student.token })]);
  for (const item of finals) { const data = success(item); assert.equal(data.state.player.coins, 25); assert.equal(data.state.player.revisionAttempts, 1); assert.equal(data.state.group.turnIndex, 3); }
  assert.equal((await f.history(room, student)).length, 3);
});

test('Jo first-attempt success expires the safety net without changing the normal reward or streak', async t => {
  const f = await fixture(t), { student } = await f.start([5]);
  await f.charge(student);
  const result = await f.turn(student);
  assert.equal(result.lastAnswer.correct, true);
  assert.equal(result.lastAnswer.reward, 10);
  assert.equal(result.lastAnswer.revised, false);
  assert.equal(result.lastAnswer.abilityUsed, false);
  assert.equal(result.state.player.correctStreak, 1);
  assert.equal(result.state.player.abilityReady, false);
  assert.equal(result.state.player.abilityUses, 0);
});

test('Jo unsuccessful correction gives no coins and does not turn the first wrong answer into an academic success', async t => {
  const f = await fixture(t), { student } = await f.start([5]);
  await f.charge(student);
  const rolled = await f.roll(student), body = f.answerBody(rolled, false);
  success(await f.post('/api/student/answer', body, { token: student.token }));
  const result = success(await f.post('/api/student/answer', { ...body, attempt: 2 }, { token: student.token }));
  assert.equal(result.state.player.coins, 20);
  assert.equal(result.lastAnswer.correct, false);
  assert.equal(result.lastAnswer.revisionCorrect, false);
  assert.equal(result.lastAnswer.reward, 0);
  assert.equal(result.state.player.totalAnswered, 3);
  assert.equal(result.state.player.revisionAttempts, 1);
  assert.equal(result.state.player.revisionCorrect, 0);
});

test('Jo half rewards round down, including a base reward of one, and same-question rewards remain deduplicated', async t => {
  for (const reward of [1, 11]) {
    const f = await fixture(t), { student } = await f.start([5], { reward });
    await f.charge(student);
    const rolled = await f.roll(student);
    success(await f.post('/api/student/answer', f.answerBody(rolled, false), { token: student.token }));
    const result = success(await f.post('/api/student/answer', f.answerBody(rolled, true, { attempt: 2 }), { token: student.token }));
    assert.equal(result.lastAnswer.reward, Math.floor(reward / 2));
    assert.equal(result.state.player.coins, 2 * reward + Math.floor(reward / 2));
  }
  const f = await fixture(t, { bank: [BANK.find(question => question.level === 'H')] }), { student } = await f.start([5]);
  await f.charge(student);
  const rolled = await f.roll(student);
  success(await f.post('/api/student/answer', f.answerBody(rolled, false), { token: student.token }));
  const result = success(await f.post('/api/student/answer', f.answerBody(rolled, true, { attempt: 2 }), { token: student.token }));
  assert.equal(result.lastAnswer.reward, 0);
  assert.equal(result.lastAnswer.duplicateReward, true);
  assert.equal(result.state.player.coins, 10);
});

test('pause and reload preserve Jo revision, while ending finalizes the first answer without awarding a correction', async t => {
  const f = await fixture(t), { room, student } = await f.start([5]);
  await f.charge(student);
  const rolled = await f.roll(student);
  success(await f.post('/api/student/answer', f.answerBody(rolled, false), { token: student.token }));
  success(await f.teacherAction(room, 'pause'));
  assert.equal((await f.state(student.token)).pending.status, 'revision');
  reject(await f.post('/api/student/answer', f.answerBody(rolled, true, { attempt: 2 }), { token: student.token }), 409, 'room_not_active');
  success(await f.teacherAction(room, 'resume'));
  assert.equal((await f.state(student.token)).pending.status, 'revision');
  success(await f.teacherAction(room, 'end'));
  const state = await f.state(student.token), records = await f.history(room, student);
  assert.equal(state.pending, null);
  assert.equal(state.player.totalAnswered, 3);
  assert.equal(state.player.correctTotal, 2);
  assert.equal(state.player.coins, 20);
  assert.equal(records[0].status, 'complete');
  assert.equal(records[0].revisionCancelled, true);
  assert.equal(records[0].revisionCancelledReason, 'room_ended');
  assert.equal(records[0].correct, false);
  reject(await f.post('/api/student/roll', { diceCount: 1 }, { token: student.token }), 409, 'room_not_active');
});

test('forced new stages keep Jo first-answer history and preserve other personal streaks or ready abilities', async t => {
  const f = await fixture(t), { room, student } = await f.start([5]);
  await f.charge(student);
  success(await f.teacherAction(room, 'next_stage'));
  assert.equal((await f.state(student.token)).player.abilityReady, true);
  const rolled = await f.roll(student);
  success(await f.post('/api/student/answer', f.answerBody(rolled, false), { token: student.token }));
  reject(await f.teacherAction(room, 'next_stage'), 409, 'participants_incomplete');
  success(await f.teacherAction(room, 'next_stage', { force: true }));
  const state = await f.state(student.token), records = await f.history(room, student);
  assert.equal(state.room.stage, 3);
  assert.equal(state.player.totalAnswered, 3);
  assert.equal(state.player.answeredThisStage, 0);
  assert.equal(state.player.correctStreak, 0);
  assert.equal(records[0].revisionCancelledReason, 'next_stage');
  assert.equal(records[0].stage, 2);
  await f.turn(student);
  success(await f.teacherAction(room, 'next_stage'));
  assert.equal((await f.state(student.token)).player.correctStreak, 1);
  const next = await f.turn(student);
  assert.equal(next.lastAnswer.abilityTriggered, true);
});

test('observers cannot choose another student ability or revise their answer, even with a copied turn id', async t => {
  const f = await fixture(t), team = await f.start([0, 0]);
  const byId = new Map(team.students.map(student => [student.state.player.id, student]));
  for (let i = 0; i < 4; i++) { const state = await f.state(team.student.token); await f.turn(byId.get(state.group.activePlayerId)); }
  const current = await f.state(team.student.token), actor = byId.get(current.group.activePlayerId), observer = team.students.find(student => student !== actor);
  const rolled = await f.roll(actor), before = await f.stored(team.room);
  reject(await f.post('/api/student/ability', { turnId: rolled.pending.id, action: 'reroll', dieIndex: 0 }, { token: observer.token }), 403, 'not_your_turn');
  reject(await f.post('/api/student/ability', { turnId: rolled.pending.id, action: 'choose', choice: 'original' }, { token: observer.token }), 403, 'not_your_turn');
  assert.deepEqual(await f.stored(team.room), before);
  assert.equal((await f.state(observer.token)).pending.status, 'ability');
});

test('recovery restores an outstanding reroll without refreshing it, and expires the old device credential', async t => {
  const f = await fixture(t), { room, student } = await f.start([0]);
  await f.charge(student);
  const rolled = await f.roll(student);
  success(await f.post('/api/student/ability', { turnId: rolled.pending.id, action: 'reroll', dieIndex: 0 }, { token: student.token }));
  const code = success(await f.post(`/api/teacher/rooms/${room.id}/players/${student.state.player.id}/recovery`, {}, { teacher: TEACHER }));
  const restored = success(await f.post(`/api/rooms/${room.code}/join`, { seat: 1, character: 0, recoveryCode: code.recoveryCode }));
  assert.equal(restored.state.pending.id, rolled.pending.id);
  assert.equal(restored.state.pending.ability.phase, 'rerolled');
  assert.equal(restored.state.player.abilityUses, 1);
  reject(await f.api('/api/student/state', { token: student.token }), 401, 'invalid_student_token');
  reject(await f.post('/api/student/ability', { turnId: rolled.pending.id, action: 'reroll', dieIndex: 0 }, { token: restored.token }), 409, 'ability_already_rolled');
  assert.equal(success(await f.choose(restored, restored.state, 'original')).state.pending.status, 'question');
});

test('teacher history and CSV retain first and revised outcomes, and history is restricted to the owning teacher', async t => {
  const f = await fixture(t), { room, student } = await f.start([5]);
  await f.charge(student);
  const rolled = await f.roll(student);
  success(await f.post('/api/student/answer', f.answerBody(rolled, false), { token: student.token }));
  success(await f.post('/api/student/answer', f.answerBody(rolled, true, { attempt: 2 }), { token: student.token }));
  const path = `/api/teacher/rooms/${room.id}/players/${student.state.player.id}/history`;
  reject(await f.api(path, { token: student.token }), 401, 'teacher_auth_required');
  reject(await f.api(path, { teacher: 'another-test-teacher' }), 403, 'room_forbidden');
  const data = success(await f.api(path, { teacher: TEACHER }));
  assert.equal(data.records.length, 3);
  assert.equal(data.records[0].correct, false);
  assert.equal(data.records[0].revisionCorrect, true);
  assert.equal(data.records[0].abilityName, '改寫結局');
  assert.equal(data.records[0].abilityUsed, true);
  const csv = await f.api(`/api/teacher/rooms/${room.id}/export`, { teacher: TEACHER });
  assert.equal(csv.status, 200);
  assert.match(csv.text, /修訂作答/);
  assert.match(csv.text, /修訂正誤/);
  assert.match(csv.text, /改寫結局/);
  assert.match(csv.text, /已修訂/);
  assert.equal(csv.text.trim().split('\r\n').length, 4);
  assert.doesNotMatch(JSON.stringify(data), /tokenHash|recoveryCode|teacher_id/);
});

test('new fields default safely for older individual rooms without reconstructing an unearned streak', async t => {
  const f = await fixture(t), { room, student } = await f.start([0]);
  await f.turn(student);
  await f.edit(room, data => { for (const player of data.players) for (const key of ['correctStreak', 'abilityReady', 'abilityTriggers', 'abilityUses', 'revisionAttempts', 'revisionCorrect']) delete player[key]; });
  const before = await f.stored(room), state = await f.state(student.token);
  assert.equal(state.player.correctStreak, 0);
  assert.equal(state.player.abilityReady, false);
  assert.equal(state.player.abilityTriggers, 0);
  assert.equal(state.player.totalAnswered, 1);
  assert.deepEqual(await f.stored(room), before);
  const result = await f.turn(student);
  assert.equal(result.state.player.correctStreak, 1);
  assert.equal(result.state.player.abilityReady, false);
});
