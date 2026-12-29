import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { handleApi } from '../server/classroom-service.mjs';
import { createMigratedD1 } from './helpers/sqlite-d1.mjs';

const BANK = JSON.parse(await readFile(new URL('../server/question-bank.json', import.meta.url), 'utf8'));
const ORIGIN = 'https://property-api.example.test';
const TEACHER = 'property-test-only-teacher';

function success(result) {
  assert.ok(result.status >= 200 && result.status < 300, `API ${result.status}: ${result.data?.error?.code}`);
  assert.equal(result.data.ok, true);
  return result.data;
}
function denied(result, status, code) {
  assert.equal(result.status, status); assert.equal(result.data.ok, false); assert.equal(result.data.error.code, code);
}
function noPrivateData(value) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    assert.ok(!/^(correct_index|correctIndex|correct_answer|correctAnswer|explanation|tokenHash|token|teacher_id|recovery|firstAttempt)$/.test(key), `Private field: ${key}`);
    noPrivateData(child);
  }
}

async function fixture(t, { modern = false, edition = modern ? 157 : undefined, count = 2, groupCount = 1, readingSeconds, sidePlay = false, economy = true, characters = [], reward = 10, firstLap = false, preexistingLobby = false } = {}) {
  const DB = await createMigratedD1(fileURLToPath(new URL('../drizzle/', import.meta.url)));
  t.after(() => DB.close());
  let values = [];
  const env = { DB, CLASSROOM_SECRET: 'property-tests-only-not-a-production-secret-2026' };
  let now = Date.parse('2026-12-17T06:00:00Z');
  const options = { now: () => now, uuid: randomUUID, random: () => values.length ? values.shift() : 0 };
  async function api(path, { method = 'GET', body, token, teacher, watch, version = edition ? 15 : 14 } = {}) {
    const headers = new Headers({ 'X-NA-Classroom-Version': String(version) });
    if (watch) headers.set('X-NA-Watch',watch);
    if (body) headers.set('content-type', 'application/json');
    if (token) headers.set('authorization', `Bearer ${token}`);
    if (teacher) headers.set('oai-authenticated-user-id', teacher);
    const result = await handleApi(new Request(ORIGIN + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }), env, BANK, options);
    return { status: result.status, data: await result.json() };
  }
  const post = (path, body, auth = {}) => api(path, { method: 'POST', body: { requestId: randomUUID(), ...body }, ...auth });
  const room = success(await post('/api/teacher/rooms', {
    title: 'Property API isolated test', classId: 701, groupCount,
    readingSeconds, sidePlay, economyEnabled: economy, ...(edition ? { cardEdition: edition } : {}), rules: { reward, snowmobilePrice: 30, jeepPrice: 60 }
  }, { teacher: TEACHER })).room;
  const students = [];
  const join = async i => success(await post(`/api/rooms/${room.code}/join`, { seat: i + 1, character: characters[i] ?? 4 }));
  if (edition) students.push(...await Promise.all(Array.from({ length:count }, (_,i) => join(i))));
  else for (let i = 0; i < count; i++) students.push(await join(i));
  const action = (name, extra = {}) => post(`/api/teacher/rooms/${room.id}/action`, { action: name, ...extra }, { teacher: TEACHER });
  const state = async student => success(await api('/api/student/state', { token: student.token })).state;
  const stored = async () => JSON.parse((await DB.prepare('SELECT state_json FROM classroom_rooms WHERE id = ?').bind(room.id).first()).state_json);
  async function edit(update) {
    const data = await stored(); update(data);
    await DB.prepare('UPDATE classroom_rooms SET state_json = ?, revision = revision + 1 WHERE id = ?').bind(JSON.stringify(data), room.id).run();
  }
  if (preexistingLobby) await edit(data => { delete data.firstLapRequired; });
  success(await action('start'));
  if (economy && !firstLap) {
    // Exercise the original purchasing rules of an active room saved before the lap gate.
    await edit(data => { delete data.firstLapRequired; });
  }
  async function actor(groupIndex = 0) {
    const data = await stored(), group = data.groups[groupIndex];
    return students.find(student => student.state.player.id === group.memberIds[group.turnIndex % group.memberIds.length]);
  }
  const roll = (student, extra = {}) => post('/api/student/roll', { diceCount: 1, ...extra }, { token: student.token });
  const property = (student, turnId, action, extra = {}) => post('/api/student/property', { turnId, action, ...extra }, { token: student.token });
  async function answer(student, current, correct = false) {
    if (current.pending.status === 'property') current = success(await property(student, current.pending.id, 'skip')).state;
    assert.equal(current.pending.status, 'question');
    const question = BANK.find(question => question.id === current.pending.question.id);
    return success(await post('/api/student/answer', {
      turnId: current.pending.id, questionRevision: current.pending.questionRevision,
      optionIndex: correct ? question.correct_index : (question.correct_index + 1) % question.options.length
    }, { token: student.token }));
  }
  return { DB, env, api, post, room, students, action, state, stored, edit, actor, roll, property, answer, advance:ms=>{now+=ms;}, random: v => { values = v.slice(); } };
}

test('economy rooms require v14; older individual rooms retain their rules and accept both supported clients', async t => {
  const f = await fixture(t), student = f.students[0];
  assert.equal(f.room.economyEnabled, true); assert.equal(f.room.clientVersion, 14);
  assert.deepEqual(f.room.economyRules, { landPrice: 20, housePrice: 20, upgradePrice: 30, tolls: [4, 8, 12], maxLevel: 2 });
  const before = await f.stored();
  denied(await f.api('/api/student/state', { token: student.token, version: 13 }), 426, 'client_update_required');
  denied(await f.post('/api/student/roll', { diceCount: 1 }, { token: (await f.actor()).token, version: 13 }), 426, 'client_update_required');
  assert.deepEqual(await f.stored(), before);
  const old = await fixture(t, { economy: false, count: 1 });
  // Simulate an existing v13 room whose JSON predates the flag altogether.
  await old.edit(data => { delete data.economyEnabled; });
  assert.equal(success(await old.api('/api/student/state', { token: old.students[0].token, version: 13 })).state.room.economyEnabled, false);
  const rolled = success(await old.roll(old.students[0])).state;
  assert.equal(rolled.pending.status, 'question');
  assert.equal(rolled.group.properties, undefined);
  denied(await old.property(old.students[0], rolled.pending.id, 'buy'), 409, 'economy_unavailable');
});

test('property offers authorize only the active player and decline safely without altering assets or question', async t => {
  const f = await fixture(t), actor = await f.actor(), other = f.students.find(student => student !== actor);
  const rolled = success(await f.roll(actor));
  assert.equal(rolled.state.room.firstLapRequired, undefined);
  const offer = rolled.state.pending;
  assert.equal(offer.status, 'property'); assert.equal(offer.property.action, 'buy');
  assert.equal(offer.property.canAfford, false); assert.equal(offer.property.cost, 20);
  assert.equal(offer.property.tileIndex, 1); noPrivateData(rolled.state);
  const before = await f.stored();
  denied(await f.property(other, offer.id, 'buy'), 403, 'not_your_turn');
  denied(await f.property(actor, offer.id, 'build'), 409, 'property_action_mismatch');
  denied(await f.property(actor, offer.id, 'buy', { cost: 0, coins: 5000, ownerId: other.state.player.id }), 409, 'insufficient_coins');
  const question = BANK.find(question => question.id === offer.question.id);
  denied(await f.post('/api/student/answer', { turnId: offer.id, questionRevision: offer.questionRevision, optionIndex: question.correct_index }, { token: actor.token }), 409, 'property_required');
  assert.deepEqual(await f.stored(), before);
  const skipped = success(await f.property(actor, offer.id, 'skip'));
  assert.equal(skipped.transaction, null); assert.equal(skipped.state.player.coins, 0);
  assert.deepEqual(skipped.state.pending.question, offer.question);
  assert.equal(skipped.state.pending.questionRevision, offer.questionRevision);
  assert.equal(skipped.state.pending.status, 'question'); assert.equal(skipped.state.group.activePlayerId, actor.state.player.id);
  const answered = await f.answer(actor, skipped.state, true);
  assert.equal(answered.state.player.coins, 10); assert.equal(answered.state.player.totalAnswered, 1);
  assert.equal(answered.state.group.activePlayerId, other.state.player.id);
});

test('new classrooms continue to the question until a player finishes a full forward lap', async t => {
  const f = await fixture(t, { count: 1, characters: [2], firstLap: true }), student = f.students[0];
  const initial = await f.state(student);
  assert.equal(initial.room.firstLapRequired, true);
  assert.equal(initial.player.firstLapComplete, false);
  await f.edit(data => { data.players[0].coins = 100; data.players[0].totalEarned = 100; });

  async function move(steps) {
    f.random([(steps - 0.5) / 6]);
    return success(await f.roll(student)).state;
  }
  async function reverse(steps) {
    await f.edit(data => { data.players[0].abilityReady = true; });
    const { pending } = await move(steps);
    assert.equal(pending.status, 'ability');
    return success(await f.post('/api/student/ability', {
      turnId: pending.id, action: 'choose', choice: 'backward'
    }, { token: student.token })).state;
  }
  async function answerWhileLocked(state, position) {
    assert.equal(state.player.pos, position);
    assert.equal((await f.stored()).players[0].firstLapProgress, position);
    assert.equal(state.player.firstLapComplete, false);
    assert.equal(state.pending.status, 'question');
    assert.equal(state.pending.property, undefined);
    assert.equal(state.pending.landLocked, true);
    await f.answer(student, state);
  }

  const first = await move(1);
  denied(await f.property(student, first.pending.id, 'buy'), 409, 'property_unavailable');
  await answerWhileLocked(first, 1);
  await answerWhileLocked(await move(6), 7);
  await answerWhileLocked(await reverse(1), 6);
  for (const [steps, position] of [[5, 11], [6, 17], [6, 23], [5, 28], [3, 31]]) {
    await answerWhileLocked(await move(steps), position);
  }

  const lap = await move(1);
  assert.equal(lap.player.pos, 0);
  assert.equal(lap.player.firstLapComplete, true);
  assert.equal((await f.stored()).players[0].firstLapProgress, 32);
  await f.answer(student, lap);
  success(await f.action('next_stage'));

  const ready = await move(1);
  assert.equal(ready.pending.status, 'property');
  assert.equal(ready.pending.property.action, 'buy');
  const bought = success(await f.property(student, ready.pending.id, 'buy'));
  assert.equal(bought.transaction.type, 'landPurchase');
  await f.answer(student, bought.state);
  const back = await reverse(2);
  assert.equal(back.player.pos, 31);
  assert.equal(back.player.firstLapComplete, true);
  assert.equal((await f.stored()).players[0].firstLapProgress, 32);
  assert.equal(back.pending.property.action, 'buy');
});

test('chance movement uses its signed steps and a chosen destination can complete the first lap', async t => {
  const f = await fixture(t, { count: 1, firstLap: true }), student = f.students[0];
  for (const [random, position] of [[[0.75, 0], 8], [[0.95], 14], [[0.05], 15], [[0.95, 0.2], 19]]) {
    f.random(random);
    const rolled = success(await f.roll(student)).state;
    assert.equal(rolled.player.pos, position);
    assert.equal((await f.stored()).players[0].firstLapProgress, position);
    assert.equal(rolled.player.firstLapComplete, false);
    assert.equal(rolled.pending.status, 'question');
    await f.answer(student, rolled);
  }

  f.random([0.2, 0.99]);
  const { pending } = success(await f.roll(student)).state;
  assert.equal(pending.status, 'choice');
  const destination = pending.choiceTargets.find(tile => tile >= 1 && tile <= 5);
  assert.ok(destination, 'fixture offers a destination reached by crossing start');
  const selection = { turnId: pending.id, destination, requestId: randomUUID() };
  const arrival = success(await f.post('/api/student/destination', selection, { token: student.token }));
  assert.equal(arrival.state.player.pos, destination);
  assert.equal(arrival.state.player.firstLapComplete, true);
  assert.equal(arrival.state.pending.property.action, 'buy');
  const retried = success(await f.post('/api/student/destination', selection, { token: student.token }));
  assert.equal(retried.replayed, true);
  assert.equal((await f.stored()).players[0].firstLapProgress, 32);
});

test('a lobby saved before the first-lap rule applies it separately to each player when it starts', async t => {
  const f = await fixture(t, { firstLap: true, preexistingLobby: true }), first = await f.actor();
  const second = f.students.find(student => student !== first);
  assert.equal((await f.stored()).firstLapRequired, true);
  await f.edit(data => {
    const player = data.players.find(item => item.id === first.state.player.id);
    player.pos = 31;
    player.firstLapProgress = 31;
  });
  f.random([0.2]);
  const qualified = success(await f.roll(first)).state;
  assert.equal(qualified.player.firstLapComplete, true);
  assert.equal(qualified.pending.property.action, 'buy');
  await f.answer(first, qualified);

  const unqualified = success(await f.roll(second)).state;
  assert.equal(unqualified.player.pos, qualified.player.pos);
  assert.equal(unqualified.player.firstLapComplete, false);
  assert.equal(unqualified.pending.status, 'question');
  assert.equal(unqualified.pending.landLocked, true);
});

test('buying, building and one upgrade spend personal coins and preserve invested total assets', async t => {
  const f = await fixture(t, { count: 1 }), student = f.students[0];
  await f.edit(data => { data.players[0].coins = 100; data.players[0].totalEarned = 100; });
  const phases = [['buy', 'landPurchase', 20, 0, 20], ['build', 'houseBuild', 20, 1, 40], ['upgrade', 'houseUpgrade', 30, 2, 70]];
  let balance = 100;
  for (const [action, type, cost, level, invested] of phases) {
    await f.edit(data => { data.players[0].pos = 0; });
    const turn = success(await f.roll(student)).state.pending;
    assert.equal(turn.property.action, action);
    const body = { turnId: turn.id, action, requestId: randomUUID() };
    const responses = await Promise.all([f.post('/api/student/property', body, { token: student.token }), f.post('/api/student/property', body, { token: student.token })]);
    const results = responses.map(success);
    assert.deepEqual(results.map(result => result.replayed).sort(), [false, true]);
    balance -= cost;
    assert.equal(results[0].transaction.type, type); assert.equal(results[0].transaction.amount, cost);
    assert.equal(results[0].transaction.id, results[1].transaction.id);
    const current = await f.state(student);
    assert.equal(current.player.coins, balance); assert.equal(current.player.propertyValue, invested);
    assert.equal(current.player.totalAssets, 100); assert.equal(current.player.landCount, 1);
    assert.equal(current.player.houseCount, level ? 1 : 0);
    assert.equal(current.group.properties[0].ownerId, student.state.player.id);
    assert.equal(current.group.properties[0].level, level); assert.equal(current.group.properties[0].invested, invested);
    denied(await f.property(student, turn.id, action), 409, 'property_unavailable');
    const answered = await f.answer(student, current);
    assert.equal(answered.lastAnswer.propertyReceipt.id, results[0].transaction.id);
  }
  await f.edit(data => { data.players[0].pos = 0; });
  const maximum = success(await f.roll(student));
  assert.equal(maximum.state.pending.status, 'question'); assert.equal(maximum.state.pending.property, undefined);
  assert.equal(maximum.transaction, null); assert.equal(maximum.state.player.coins, 30);
});

test('concurrent distinct purchase requests cannot buy or charge for the same landing twice', async t => {
  const f = await fixture(t, { count: 1 }), student = f.students[0];
  await f.edit(data => { data.players[0].coins = 40; data.players[0].totalEarned = 40; });
  const turn = success(await f.roll(student)).state.pending;
  const results = await Promise.all([f.property(student, turn.id, 'buy'), f.property(student, turn.id, 'buy')]);
  assert.equal(results.filter(result => result.status === 200).length, 1);
  assert.equal(results.filter(result => result.status === 409).length, 1);
  const current = await f.state(student);
  assert.equal(current.player.coins, 20); assert.equal(current.group.properties.length, 1);
  assert.equal(current.player.totalAssets, 40); assert.equal(current.player.totalAnswered, 0);
});

test('tolls transfer only the actual affordable amount, atomically once despite concurrent roll retry', async t => {
  const f = await fixture(t), payer = await f.actor(), owner = f.students.find(student => student !== payer);
  await f.edit(data => {
    data.players.find(player => player.id === payer.state.player.id).coins = 3;
    data.groups[0].properties[1] = { ownerId: owner.state.player.id, level: 0, invested: 20 };
  });
  const requestId = randomUUID();
  const results = (await Promise.all([f.roll(payer, { requestId }), f.roll(payer, { requestId })])).map(success);
  assert.deepEqual(results.map(result => result.replayed).sort(), [false, true]);
  assert.equal(results[0].transaction.type, 'toll'); assert.equal(results[0].transaction.amount, 3);
  assert.equal(results[0].transaction.required, 4); assert.equal(results[0].transaction.payeeId, owner.state.player.id);
  assert.equal(results[0].transaction.id, results[1].transaction.id);
  const current = await f.state(payer), recipient = await f.state(owner);
  assert.equal(current.player.coins, 0); assert.equal(recipient.player.coins, 3);
  assert.equal(current.player.tollsPaid, 3); assert.equal(recipient.player.tollsReceived, 3);
  assert.equal(current.player.totalEarned, 0); assert.equal(recipient.player.totalEarned, 0);
  assert.equal(current.pending.status, 'question'); assert.deepEqual(current.pending.tollReceipt, results[0].transaction);
  const answer = await f.answer(payer, current, true);
  assert.equal(answer.lastAnswer.tollReceipt.amount, 3);
  assert.equal(answer.state.player.coins, 10); assert.equal(answer.state.group.activePlayerId, owner.state.player.id);
  assert.equal((await f.state(owner)).player.coins, 3);
});

test('v158 a delayed payee can see the transfer after the pending turn was cleared', async t => {
  const f = await fixture(t, { edition: 158, count: 3 });
  const payer = await f.actor();
  const [owner, bystander] = f.students.filter(student => student !== payer);
  await f.edit(data => {
    data.players.find(player => player.id === payer.state.player.id).coins = 5;
    data.groups[0].properties[1] = { ownerId: owner.state.player.id, level: 0, invested: 20 };
  });
  const rolled = success(await f.roll(payer));
  await f.answer(payer, rolled.state, true);
  const state = await f.state(owner);
  assert.equal(state.pending, null);
  assert.deepEqual(state.recentTolls, [{ ...rolled.transaction, payerSeat: payer.state.player.seat }]);
  assert.equal(state.player.tollsReceived, 4);
  assert.equal((await f.state(bystander)).recentTolls, undefined);
});

test('zero balance causes no debt; another group owns a separate board at the same tile', async t => {
  const f = await fixture(t, { count: 4, groupCount: 2 });
  const payer = await f.actor(0), independent = await f.actor(1);
  await f.edit(data => {
    const group = data.groups[0], ownerId = group.memberIds.find(id => id !== payer.state.player.id);
    group.properties[1] = { ownerId, level: 2, invested: 70 };
  });
  const empty = success(await f.roll(payer));
  assert.equal(empty.transaction.required, 12); assert.equal(empty.transaction.amount, 0);
  assert.equal(empty.state.player.coins, 0); assert.equal(empty.state.player.tollsPaid, 0);
  const separate = success(await f.roll(independent));
  assert.equal(separate.transaction, null); assert.equal(separate.state.pending.property.action, 'buy');
  assert.equal(separate.state.group.properties.length, 0);
  denied(await f.property(independent, empty.state.pending.id, 'upgrade'), 409, 'invalid_turn');
});

test('movement abilities settle tolls only after the selected final route', async t => {
  const f = await fixture(t, { characters: [2, 2] }), payer = await f.actor(), owner = f.students.find(student => student !== payer);
  await f.edit(data => {
    const player = data.players.find(player => player.id === payer.state.player.id);
    player.abilityReady = true; player.pos = 2; player.coins = 20;
    data.groups[0].properties[1] = { ownerId: owner.state.player.id, level: 1, invested: 40 };
    data.groups[0].properties[3] = { ownerId: owner.state.player.id, level: 2, invested: 70 };
  });
  const rolled = success(await f.roll(payer));
  assert.equal(rolled.state.pending.status, 'ability'); assert.equal(rolled.state.player.coins, 20);
  assert.equal(rolled.transaction, null); assert.equal(rolled.state.pending.tollReceipt, undefined);
  const chosen = success(await f.post('/api/student/ability', { turnId: rolled.state.pending.id, action: 'choose', choice: 'backward' }, { token: payer.token }));
  assert.equal(chosen.state.pending.finalPos, 1); assert.equal(chosen.transaction.tileIndex, 1);
  assert.equal(chosen.transaction.amount, 8); assert.equal(chosen.state.player.coins, 12);
  assert.equal((await f.state(owner)).player.coins, 8);
});

test('chance destination choice settles one toll at the final destination, not at the chance tile', async t => {
  const f = await fixture(t), payer = await f.actor(), owner = f.students.find(student => student !== payer);
  await f.edit(data => { data.players.find(player => player.id === payer.state.player.id).coins = 20; });
  f.random([0.7, 0.99]); // five on the die; choose-destination chance event
  const rolled = success(await f.roll(payer));
  assert.equal(rolled.state.pending.status, 'choice'); assert.equal(rolled.transaction, null);
  const tileIndex = rolled.state.pending.choiceTargets[0];
  await f.edit(data => { data.groups[0].properties[tileIndex] = { ownerId: owner.state.player.id, level: 2, invested: 70 }; });
  const body = { turnId: rolled.state.pending.id, destination: tileIndex, requestId: randomUUID() };
  const chosen = success(await f.post('/api/student/destination', body, { token: payer.token }));
  assert.equal(chosen.transaction.amount, 12); assert.equal(chosen.transaction.tileIndex, tileIndex);
  assert.equal(chosen.state.pending.finalPos, tileIndex); assert.equal(chosen.state.player.coins, 8);
  const retry = success(await f.post('/api/student/destination', body, { token: payer.token }));
  assert.equal(retry.replayed, true); assert.equal(retry.transaction.id, chosen.transaction.id);
  assert.equal((await f.state(owner)).player.coins, 12);
});

test('pause and forced stage changes preserve properties while rejecting stale new operations', async t => {
  const f = await fixture(t, { count: 1 }), student = f.students[0];
  await f.edit(data => {
    data.players[0].coins = 50; data.players[0].totalEarned = 70;
    data.groups[0].properties[1] = { ownerId: student.state.player.id, level: 0, invested: 20 };
  });
  const turn = success(await f.roll(student)).state.pending;
  assert.equal(turn.property.action, 'build');
  success(await f.action('pause'));
  denied(await f.property(student, turn.id, 'build'), 409, 'room_not_active');
  success(await f.action('resume'));
  assert.equal((await f.state(student)).pending.id, turn.id);
  success(await f.action('next_stage', { force: true }));
  const next = await f.state(student);
  assert.equal(next.pending, null); assert.equal(next.player.coins, 50);
  assert.equal(next.player.propertyValue, 20); assert.equal(next.player.totalAssets, 70);
  assert.equal(next.group.properties[0].level, 0);
  denied(await f.property(student, turn.id, 'build'), 409, 'invalid_turn');
});

test('vehicle receipts distinguish purchase, equip and unchanged equip without inflating total assets', async t => {
  const f = await fixture(t, { count: 1 }), student = f.students[0];
  await f.edit(data => { data.players[0].coins = 100; data.players[0].totalEarned = 100; });
  const body = { action: 'purchase', vehicle: 'snowmobile', requestId: randomUUID() };
  const bought = success(await f.post('/api/student/vehicle', body, { token: student.token }));
  assert.equal(bought.transaction.type, 'vehiclePurchase'); assert.equal(bought.transaction.amount, 30);
  assert.equal(bought.state.player.coins, 70); assert.equal(bought.state.player.vehicleValue, 30);
  assert.equal(bought.state.player.totalAssets, 100);
  const retry = success(await f.post('/api/student/vehicle', body, { token: student.token }));
  assert.equal(retry.replayed, true); assert.deepEqual(retry.transaction, bought.transaction);
  const switched = success(await f.post('/api/student/vehicle', { action: 'equip', vehicle: 'scooter' }, { token: student.token }));
  assert.equal(switched.transaction.type, 'vehicleEquip'); assert.equal(switched.transaction.amount, 0);
  assert.equal(switched.transaction.vehicle, 'scooter'); assert.equal(switched.state.player.totalAssets, 100);
  const same = success(await f.post('/api/student/vehicle', { action: 'equip', vehicle: 'scooter' }, { token: student.token }));
  assert.equal(same.transaction, null);
  denied(await f.post('/api/student/vehicle', { action: 'purchase', vehicle: 'snowmobile' }, { token: student.token }), 409, 'already_owned');
});

test('low rewards use positive integer tolls; non-property squares never offer property or deduct tolls', async t => {
  const f = await fixture(t, { count: 1, reward: 1 }), student = f.students[0];
  assert.deepEqual(f.room.economyRules.tolls, [1, 1, 1]);
  for (const fromPos of [31, 12, 28]) {
    await f.edit(data => { data.players[0].pos = fromPos; data.players[0].abilityReady = false; });
    const rolled = success(await f.roll(student));
    assert.equal(rolled.state.pending.status, 'question'); assert.equal(rolled.state.pending.property, undefined);
    assert.equal(rolled.transaction, null);
    await f.answer(student, rolled.state);
  }
});

test('Jo first-answer revision keeps one toll receipt and charges no second payment', async t => {
  const f = await fixture(t, { characters: [5, 5] }), payer = await f.actor(), owner = f.students.find(student => student !== payer);
  await f.edit(data => {
    const player = data.players.find(player => player.id === payer.state.player.id);
    player.abilityReady = true; player.coins = 10;
    data.groups[0].properties[1] = { ownerId: owner.state.player.id, level: 0, invested: 20 };
  });
  const rolled = success(await f.roll(payer));
  assert.equal(rolled.transaction.amount, 4);
  const first = await f.answer(payer, rolled.state, false);
  assert.equal(first.transaction, null); assert.equal(first.state.pending.status, 'revision');
  assert.equal(first.state.player.coins, 6); assert.equal(first.state.player.totalAnswered, 1);
  const question = BANK.find(question => question.id === first.state.pending.question.id);
  const revised = success(await f.post('/api/student/answer', {
    turnId: first.state.pending.id, questionRevision: first.state.pending.questionRevision,
    optionIndex: question.correct_index, attempt: 2
  }, { token: payer.token }));
  assert.equal(revised.transaction, null); assert.equal(revised.state.player.coins, 11);
  assert.equal(revised.state.player.tollsPaid, 4); assert.equal(revised.state.player.totalAnswered, 1);
  assert.equal(revised.lastAnswer.tollReceipt.id, rolled.transaction.id);
  assert.equal((await f.state(owner)).player.coins, 4);
});

import { drawEvent, coverToll } from '../server/classroom-cards.mjs';

test('v157 group decks are independent with six distinct cards per cycle and six equal chest intervals', () => {
  const room = {rules:{reward:10}}, player = {id:'a',coins:0,totalEarned:0};
  for (const rolledPos of [5,13]) {
    const group = {};
    const draw = () => {
      const turn = {rolledPos};
      drawEvent(room,group,player,turn,()=>0.41);
      return turn.event.title;
    };
    const a = Array.from({length:6},draw), b = Array.from({length:6},draw);
    assert.equal(new Set(a).size,6); assert.equal(new Set(b).size,6);
    assert.notEqual(a.at(-1),b[0]);
  }
  const prizes = Array.from({length:6},(_,i) => {
    const turn = {rolledPos:29};
    drawEvent(room,{decks:{fate:{cards:['神祕寶箱']}}},player,turn,()=>(i+.5)/6);
    return turn.event.prize;
  });
  assert.deepEqual(prizes,['黃金寶藏','旅遊津貼','建築補助券','載具優惠券','免繳通行券','知識獎勵券']);
  assert.equal(player.perks.vehicle,50);
  drawEvent(room,{decks:{chance:{cards:['交通優惠']}}},player,{rolledPos:5},()=>0);
  assert.equal(player.perks.vehicle,50);
});

test('v158 keeps all 12 original cards and draws one uniformly targeted attack per deck cycle', () => {
  const players = [1, 2, 3, 4].map(seat => ({ id: `player-${seat}`, seat, pos: 1, character: seat, coins: 30, totalEarned: 30 }));
  const memberIds = players.slice(0, 3).map(player => player.id);
  const room = { data: { cardEdition: 158, economyEnabled: true, players }, rules: { reward: 20 } };
  for (const [type, rolledPos, title] of [['chance', 5, '金幣突襲'], ['fate', 13, '北極暴風雪']]) {
    const group = { memberIds };
    function drawFrom(target, random = () => 0.41) {
      const turn = { rolledPos };
      drawEvent(room, target, players[0], turn, random);
      return turn.event;
    }
    const titles = Array.from({ length: 7 }, () => drawFrom(group).title);
    assert.equal(new Set(titles).size, 7);
    assert.ok(titles.includes(title));
    const legacyRoom = { ...room, data: { ...room.data, cardEdition: 157 } };
    const legacyGroup = { memberIds };
    const legacyTitles = Array.from({ length: 6 }, () => {
      const turn = { rolledPos };
      drawEvent(legacyRoom, legacyGroup, players[0], turn, () => 0.41);
      return turn.event.title;
    });
    assert.deepEqual(new Set(titles.filter(item => item !== title)), new Set(legacyTitles));
    for (const [index, member] of players.slice(0, 3).entries()) {
      const attackGroup = { memberIds, decks: { [type]: { cards: [title] } } };
      const event = drawFrom(attackGroup, () => (index + 0.5) / 3);
      assert.equal(event.targetSeat, member.seat);
      assert.equal(event.detail.includes('（自己）'), index === 0);
      if (type === 'chance') assert.equal(event.delta, -5);
      else {
        assert.equal(event.step ?? event.targetStep, -2);
        assert.equal(event.toPos, index === 0 ? 11 : 31);
        assert.equal(member.blizzardPending, undefined);
      }
      assert.equal(event.negative, true);
      assert.equal(event.targetCharacter, member.character);
    }
    assert.equal(players[3].coins, 30);
    assert.equal(players[3].blizzardPending, undefined);
    const samples = [1 - 1 / 2 ** 32, 0.5];
    const afterRejectedSample = drawFrom({ memberIds, decks: { [type]: { cards: [title] } } }, () => samples.shift());
    assert.equal(afterRejectedSample.targetSeat, 2);
    assert.equal(samples.length, 0);
  }
});

test('v158 coin raid debits only the selected group member, caps at cash and settles once', async t => {
  const f = await fixture(t, { edition: 158, count: 4, groupCount: 2, reward: 20 });
  assert.equal(f.room.cardEdition, 158);
  const actor = await f.actor(), actorId = actor.state.player.id;
  const targetId = (await f.state(actor)).group.memberIds[1];
  const target = f.students.find(student => student.state.player.id === targetId);
  await f.edit(data => {
    data.players.find(player => player.id === actorId).pos = 4;
    Object.assign(data.players.find(player => player.id === targetId), { coins: 3, ownedVehicles: ['scooter', 'jeep'] });
    const group = data.groups[0];
    group.properties[1] = { ownerId: targetId, level: 1, invested: 40 };
    group.decks = { chance: { cards: ['金幣突襲'] } };
  });
  f.random([0, 0.75, 0]);
  const requestId = randomUUID();
  const turn = success(await f.roll(actor, { requestId })).state;
  assert.equal(turn.pending.event.targetSeat, target.state.player.seat);
  assert.equal(turn.pending.event.delta, -3);
  assert.match(turn.pending.event.detail, /銀行收回 3 幣/);
  assert.equal(turn.pending.tollReceipt, undefined);
  assert.equal(turn.pending.status, 'question');
  assert.equal((await f.state(target)).player.coins, 0);
  assert.deepEqual((await f.state(target)).player.ownedVehicles, ['scooter', 'jeep']);
  assert.equal((await f.stored()).groups[0].properties[1].level, 1);
  assert.ok(success(await f.roll(actor, { requestId })).replayed);
  assert.equal((await f.state(target)).player.coins, 0);
  assert.equal((await f.answer(actor, turn)).state.group.activePlayerId, targetId);
});

test('v158 a self-inflicted blizzard retreats immediately, keeps the question and never reduces the next roll', async t => {
  const f = await fixture(t, { edition: 158, count: 1, characters: [2] });
  const student = f.students[0];
  await f.edit(data => {
    data.players[0].pos = 12;
    data.groups[0].decks = { fate: { cards: ['北極暴風雪'] } };
  });
  const event = success(await f.roll(student)).state;
  assert.equal(event.pending.event.title, '北極暴風雪');
  assert.match(event.pending.event.detail, /01 號（自己）/);
  assert.equal(event.pending.movementSteps, 1);
  assert.equal(event.player.pos, 11);
  assert.equal(event.pending.finalPos, 11);
  assert.equal((await f.state(student)).player.pos, 11);
  assert.equal((await f.stored()).players[0].blizzardPending, undefined);
  await f.answer(student, event);
  await f.edit(data => { Object.assign(data.players[0], { pos: 2, abilityReady: true }); });
  f.random([0.55]);
  const choosing = success(await f.roll(student)).state;
  assert.equal(choosing.pending.status, 'ability');
  assert.equal(choosing.pending.blizzard, undefined);
  const restored = (await f.state(student)).pending;
  assert.equal(restored.ability.options.find(option => option.id === 'backward').steps, -4);
  const moved = success(await f.post('/api/student/ability', {
    turnId: restored.id, action: 'choose', choice: 'backward'
  }, { token: student.token })).state;
  assert.equal(moved.pending.total, 4);
  assert.equal(moved.pending.movementSteps, -4);
  assert.equal(moved.pending.rolledPos, 30);
  assert.ok(moved.pending.question);
  await f.answer(student, moved);
  assert.equal((await f.stored()).players[0].blizzardPending, undefined);
  f.random([0.55]);
  const ordinary = success(await f.roll(student)).state;
  assert.equal(ordinary.pending.blizzard, undefined);
  assert.equal(ordinary.pending.movementSteps, 4);
  await f.answer(student, ordinary);
  // A penalty saved by a previous preview can still be consumed once.
  await f.edit(data => { data.players[0].blizzardPending = true; });
  f.random([0.2]);
  const clamped = success(await f.roll(student)).state;
  assert.equal(clamped.pending.total, 2);
  assert.equal(clamped.pending.movementSteps, 1);
  assert.ok(clamped.pending.question);
  await f.answer(student, clamped);
});

test('v158 authoritative scene round advances only after every member and survives a mid-round stage change', async t => {
  const f = await fixture(t, { edition: 158 });
  const first = await f.actor();
  const order = (await f.state(first)).group.memberIds;
  assert.equal((await f.state(first)).group.sceneRound, 1);
  const firstTurn = success(await f.roll(first)).state;
  assert.equal(firstTurn.group.sceneRound, 1);
  const afterFirst = (await f.answer(first, firstTurn)).state;
  assert.equal(afterFirst.group.sceneRound, 1);
  assert.equal(afterFirst.group.activePlayerId, order[1]);
  success(await f.action('next_stage', { force: true }));
  const second = await f.actor();
  assert.equal(second.state.player.id, order[1]);
  const secondTurn = success(await f.roll(second)).state;
  assert.equal(secondTurn.room.stage, 2);
  assert.equal(secondTurn.group.sceneRound, 1);
  const afterSecond = (await f.answer(second, secondTurn)).state;
  assert.equal(afterSecond.group.sceneRound, 2);
  assert.equal(afterSecond.group.activePlayerId, order[0]);
  assert.equal((await f.state(first)).group.sceneRound, 2);

  const prior = await fixture(t, { edition: 157 });
  const priorFirst = await prior.actor();
  assert.equal((await prior.state(priorFirst)).group.sceneRound, undefined);
  await prior.answer(priorFirst, success(await prior.roll(priorFirst)).state);
  success(await prior.action('next_stage', { force: true }));
  assert.equal((await prior.actor()).state.player.id, priorFirst.state.player.id);
});

test('v157 express stops at owned flag, zero cash recovers only once and keeps the country question', async t => {
  const f = await fixture(t,{modern:true});
  const a = await f.actor();
  await f.edit(d => {
    const g = d.groups[0], p = d.players.find(x=>x.id===a.state.player.id);
    const other = d.players.find(x=>x.id!==p.id);
    p.pos=4; g.decks={chance:{cards:['北美特快車']}};
    g.properties[8]={ownerId:other.id,level:2,invested:70};
    g.properties[1]={ownerId:p.id,level:0,invested:20};
    g.seen=BANK.filter(q=>Number(q.tile_id)===8).map(q=>q.id);
  });
  const requestId=randomUUID();
  const r=success(await f.roll(a,{requestId}));
  assert.equal(r.state.pending.finalPos,8);
  assert.equal(r.state.pending.question.tile_name,'美國');
  assert.equal(r.transaction.amount,12);assert.equal(r.transaction.sales[0].amount,14);
  assert.equal(r.state.player.coins,2);
  assert.equal(r.state.group.members.find(x=>x.id!==r.state.player.id).coins,12);
  assert.equal(r.state.group.decks,undefined);
  assert.deepEqual(success(await f.roll(a,{requestId})).transaction,r.transaction);
  await f.answer(a,r.state,true);assert.notEqual((await f.actor()).token,a.token);
});

test('v157 pass precedes liquidation and multiple assets cannot create debt',()=>{
  const room={rules:{reward:10,snowmobilePrice:30,jeepPrice:60}};
  const p={id:'p',coins:0,vehicle:'jeep',ownedVehicles:['scooter','snowmobile','jeep'],diceCount:3,perks:{pass:1}};
  assert.equal(coverToll(room,p,{},12).waived,true);assert.equal(p.vehicle,'jeep');
  assert.equal(coverToll(room,p,{},70).sales.length,2);
  assert.equal(p.coins,63);assert.equal(p.vehicle,'scooter');assert.equal(p.diceCount,1);
});

test('v157 discounted vehicle and house use actual costs, sale replay and stale quotes are safe',async t=>{
  const f=await fixture(t,{modern:true}),a=await f.actor(), auth={token:a.token};
  await f.edit(d=>{
    const p=d.players.find(x=>x.id===a.state.player.id);
    p.coins=100;p.perks={build:50,vehicle:50};
    d.groups[0].properties[1]={ownerId:p.id,level:0,invested:20};
  });
  const purchase=success(await f.post('/api/student/vehicle',{action:'purchase',vehicle:'snowmobile'},auth));
  assert.equal(purchase.state.player.vehicleValue,15);assert.equal(purchase.state.player.totalAssets,120);
  const sale={item:'snowmobile',revision:purchase.state.group.revision,amount:10,requestId:randomUUID()};
  const result=success(await f.post('/api/student/sell',sale,auth));
  assert.equal(result.state.player.coins,95);assert.equal(result.state.player.totalAssets,115);
  assert.equal(success(await f.post('/api/student/sell',sale,auth)).replayed,true);
  denied(await f.post('/api/student/sell',{...sale,requestId:randomUUID()},auth),409,'quote_expired');
  const state=success(await f.roll(a)).state;
  assert.equal(state.pending.property.cost,10);
  const after=success(await f.property(a,state.pending.id,'build')).state;
  assert.equal(after.player.propertyValue,30);assert.equal(after.player.perks.build,undefined);
  assert.deepEqual(after.player.saleItems.map(x=>x.amount),[5,19]);
  denied(await f.post('/api/student/sell',{...sale,requestId:randomUUID()},auth),409,'bank_unavailable');
});

test('v157 31 simultaneous joins across 6 groups, card choices and answer multipliers', async t=>{
  const f=await fixture(t,{modern:true,count:31,groupCount:6,firstLap:true});
  assert.equal((await f.stored()).players.length,31);
  await f.edit(d=>{
    d.groups.forEach((g,i)=>{
      const p=d.players.find(x=>x.id===g.memberIds[0]);
      p.pos=i===2?12:4;
      g.decks={chance:{cards:[i===1?'自由旅行':'知識加倍']},fate:{cards:['神祕寶箱']}};
    });
  });
  const actors=await Promise.all(Array.from({length:6},(_,i)=>f.actor(i)));
  const all=await Promise.all(actors.map(s=>f.roll(s)));
  for (const [i,r] of all.entries()) {
    const a=actors[i];let state=success(r).state;
    if(i===1) {
      const turn=state.pending;assert.equal(new Set(turn.choiceTargets).size,3);
      state=success(await f.post('/api/student/destination',{turnId:turn.id,destination:turn.choiceTargets[0]},{token:a.token})).state;
    }
    if(i===2)assert.equal(state.player.coins,20);
    const ans=await f.answer(a,state,true);
    assert.equal(ans.lastAnswer.reward,i===1||i===2?10:20);
    assert.notEqual((await f.actor(i)).token,a.token);
  }
  assert.equal(success(await f.action('end')).summary.answered,6);
});

test('v157 chest triple is spent on this question, maintenance cannot force a sale and old clients are blocked',async t=>{
  const f=await fixture(t,{modern:true}),a=await f.actor();
  denied(await f.api('/api/student/state',{version:14,token:a.token}),426,'client_update_required');
  await f.edit(d=>{
    const p=d.players.find(x=>x.id===a.state.player.id);
    p.pos=12;d.groups[0].decks={fate:{cards:['神祕寶箱']}};
  });
  f.random([0,.95,0]);
  const turn=success(await f.roll(a)).state;
  assert.equal(turn.pending.event.prize,'知識獎勵券');
  assert.equal((await f.answer(a,turn,true)).lastAnswer.reward,30);
  const player={id:'p',coins:1,totalEarned:1},group={properties:{3:{ownerId:'p',level:2}},decks:{fate:{cards:['房屋維護']}}};
  drawEvent({rules:{reward:10}},group,player,{rolledPos:13},()=>0);
  assert.equal(player.coins,0);assert.equal(group.properties[3].level,2);
});

test('v158 exact start pays a fixed 20 once, with no answer requirement or reverse recross payout',async t=>{
  const f=await fixture(t,{edition:158,firstLap:true,count:1,reward:15,characters:[2]});
  const p=f.students[0], requestId=randomUUID();
  await f.edit(d=>Object.assign(d.players[0],{pos:31,firstLapProgress:31}));
  const [a,b]=await Promise.all([f.roll(p,{requestId}),f.roll(p,{requestId})]);
  const results=[success(a),success(b)];
  assert.equal(results.filter(x=>x.replayed).length,1);
  const s=await f.state(p);
  assert.equal(s.player.pos,0);assert.equal(s.pending.lapBonus,20);
  assert.equal(s.player.coins,20);assert.equal(s.player.totalEarned,20);
  assert.equal(s.player.totalAssets,20);assert.ok(s.player.firstLapComplete);
  assert.equal(s.pending.status,'question');
  const answered=await f.answer(p,s,false);
  assert.equal(answered.state.lastAnswer.lapBonus,20);assert.equal(answered.state.lastAnswer.reward,0);
  await f.edit(d=>{d.players[0].abilityReady=true});
  const ask=success(await f.roll(p)).state;
  assert.equal(ask.pending.status,'ability');assert.equal(ask.player.coins,20);
  const back=success(await f.post('/api/student/ability',{turnId:ask.pending.id,action:'choose',choice:'backward'},{token:p.token})).state;
  assert.equal(back.player.pos,31);assert.equal(back.player.coins,20);
  await f.answer(p,back);
  const again=success(await f.roll(p)).state;
  assert.equal(again.player.pos,0);assert.equal(again.player.coins,20);assert.equal(again.pending.lapBonus,undefined);
});

test('v158 lap payment precedes toll collection and avoids an unnecessary forced sale',async t=>{
  const f=await fixture(t,{edition:158,firstLap:true});
  const p=await f.actor(),owner=f.students.find(x=>x!==p);
  await f.edit(d=>{
    Object.assign(d.players.find(x=>x.id===p.state.player.id),{pos:31,firstLapProgress:32});
    d.groups[0].properties[1]={ownerId:owner.state.player.id,level:1,invested:40};
    d.groups[0].properties[4]={ownerId:p.state.player.id,level:0,invested:20};
  });
  f.random([.2]);
  const s=success(await f.roll(p)).state;
  assert.equal(s.player.pos,1);assert.equal(s.pending.lapBonus,20);
  assert.equal(s.pending.tollReceipt.amount,8);assert.deepEqual(s.pending.tollReceipt.sales,[]);
  assert.equal(s.player.coins,12);assert.equal(s.player.totalEarned,20);
  assert.equal((await f.state(owner)).player.coins,8);
  assert.equal(s.player.propertyValue,20);assert.equal(s.pending.status,'question');
});

test('v158 a confirmed chance destination over start funds a purchase and is idempotent',async t=>{
  const f=await fixture(t,{edition:158,firstLap:true,count:1}),p=f.students[0];
  await f.edit(d=>{
    Object.assign(d.players[0],{pos:20,firstLapProgress:20});
    d.groups[0].decks={chance:{cards:['自由旅行']}};
  });
  const {pending,player}=success(await f.roll(p)).state;
  assert.equal(pending.status,'choice');assert.equal(player.coins,0);
  const destination=pending.choiceTargets.find(i=>i>0&&i<=5);
  assert.ok(destination);
  const body={requestId:randomUUID(),turnId:pending.id,destination};
  const choose=()=>f.post('/api/student/destination',body,{token:p.token});
  const selected=success(await choose()).state;
  assert.equal(selected.player.coins,20);assert.equal(selected.pending.lapBonus,20);
  assert.ok(selected.pending.property.canAfford);
  assert.ok(success(await choose()).replayed);
  assert.equal((await f.state(p)).player.coins,20);
  const bought=success(await f.property(p,pending.id,'buy')).state;
  assert.equal(bought.player.coins,0);assert.equal(bought.player.totalAssets,20);
});

test('v158 uses the actual blizzard distance and preserves the previous edition',async t=>{
  for(const edition of [157,158]){
    const f=await fixture(t,{edition,firstLap:true,count:1}),p=f.students[0];
    await f.edit(d=>Object.assign(d.players[0],{pos:30,firstLapProgress:30,blizzardPending:true}));
    f.random([.2]);
    const s=success(await f.roll(p)).state;
    assert.equal(s.player.pos,edition===158?31:0);assert.equal(s.player.coins,0);
    if(edition===158){
      await f.answer(p,s);
      assert.equal(success(await f.roll(p)).state.player.coins,20);
    }
  }
});

test('off-turn blizzard retreats over start once and cannot farm lap rewards on the next turn', async t => {
  const f = await fixture(t, { edition: 158, characters: [0, 4], firstLap: true });
  const actor = await f.actor(), other = f.students.find(s => s !== actor);
  await f.edit(data => {
    data.players.find(p => p.id === actor.state.player.id).pos = 12;
    Object.assign(data.players.find(p => p.id === other.state.player.id), { pos: 1, firstLapProgress: 1 });
    data.groups[0].decks = { fate: { cards: ['北極暴風雪'] } };
  });
  const requestId = randomUUID();
  f.random([0, 0.75]);
  const landed = success(await f.roll(actor, { requestId })).state;
  assert.equal(landed.player.pos, 13);
  assert.equal(landed.pending.event.targetSeat, other.state.player.seat);
  assert.equal(landed.pending.event.targetStep, -2);
  assert.equal(landed.lastCardHit, undefined);
  assert.ok(success(await f.roll(actor, { requestId })).replayed);
  const victim = await f.state(other);
  assert.equal(victim.lastCardHit.id, landed.pending.id);
  assert.equal(victim.lastCardHit.character, other.state.player.character);
  assert.equal(victim.player.pos, 31);
  const stored = (await f.stored()).players.find(p => p.id === victim.player.id);
  assert.equal(stored.lapRemainder, -1);
  assert.equal(stored.firstLapProgress, -1);
  assert.equal(stored.blizzardPending, undefined);
  await f.answer(actor, landed);
  f.random([0.2]);
  const rolled = success(await f.roll(other)).state;
  assert.equal(rolled.player.pos, 1);
  assert.equal(rolled.pending.movementSteps, 2);
  assert.equal(rolled.pending.lapBonus, undefined);
  assert.equal(rolled.player.coins, victim.player.coins);
  assert.ok(rolled.pending.question);
});

test('negative cards identify their victim even with zero money or houses, positive cards stay quiet', () => {
  const player = { id: 'self', seat: 6, character: 3, coins: 0, totalEarned: 0, pos: 0 };
  const room = { data: { players: [player], cardEdition: 158, economyEnabled: true }, rules: { reward: 10 } };
  for (const [title, rolledPos, negative] of [['走錯路了',5,true],['金幣突襲',21,true],['房屋維護',13,true],['載具維修',29,true],['北極暴風雪',13,true],['順風旅行',5,false],['意外之財',13,false]]) {
    const type = [5,21].includes(rolledPos) ? 'chance' : 'fate';
    const turn = { rolledPos };
    drawEvent(room, { memberIds: ['self'], decks: { [type]: { cards: [title] } } }, player, turn, () => 0);
    assert.equal(Boolean(turn.event.negative), negative, title);
    if (negative) assert.equal(turn.event.targetCharacter, 3);
    if (turn.event.step < 0) assert.equal(turn.finalPos, rolledPos - 2);
  }
});

// Force the next draw, but run the actual signed roll, destination, property,
// answer and purchase APIs. Every row starts with a separate migrated database.
const cardCases = [
  { title:'順風旅行', tile:5, final:8 },
  { title:'走錯路了', tile:21, final:19, negative:true },
  { title:'北美特快車', tile:5, final:16, sample:.5 },
  { title:'自由旅行', tile:5, choose:true },
  { title:'知識加倍', tile:21, reward:20 },
  { title:'交通優惠', tile:5, perk:'vehicle', value:80 },
  { title:'金幣突襲', tile:21, delta:-5, negative:true },
  { title:'意外之財', tile:13, delta:10 },
  { title:'載具維修', tile:29, delta:-5, negative:true },
  { title:'房屋維護', tile:13, delta:-4, negative:true },
  { title:'旅行補助', tile:29, delta:5 },
  { title:'幸運通行', tile:13, perk:'pass', value:1 },
  { title:'北極暴風雪', tile:29, final:27, negative:true },
  ...[
    { prize:'黃金寶藏', delta:20 }, { prize:'旅遊津貼', delta:10 },
    { prize:'建築補助券', perk:'build', value:50 },
    { prize:'載具優惠券', perk:'vehicle', value:50 },
    { prize:'免繳通行券', perk:'pass', value:1 },
    { prize:'知識獎勵券', reward:30 }
  ].map((prize, i) => ({ title:'神祕寶箱', tile:13, sample:(i + .5) / 6, ...prize }))
];
for (const c of cardCases) {
  test('v158 full turn and replay · ' + c.title + (c.prize ? ' · ' + c.prize : ''), async t => {
    const f = await fixture(t, { edition:158, count:1, firstLap:true });
    const student = f.students[0], auth = { token:student.token };
    const type = [5,21].includes(c.tile) ? 'chance' : 'fate';
    await f.edit(data => {
      const player = data.players[0], group = data.groups[0];
      Object.assign(player, { pos:c.tile-1, coins:100, firstLapProgress:32 });
      group.decks = { [type]: { cards:[c.title] } };
      if (c.title === '房屋維護') {
        group.properties[1] = {ownerId:player.id,level:2,invested:70};
        group.properties[3] = {ownerId:player.id,level:1,invested:40};
        group.properties[4] = {ownerId:player.id,level:0,invested:20};
      }
    });
    const requestId = randomUUID();
    f.random([0,c.sample ?? 0]);
    let state = success(await f.roll(student,{requestId})).state;
    const {event,id} = state.pending;
    assert.equal(event.type,type);
    assert.equal(event.title,c.title);
    assert.equal(event.prize,c.prize);
    assert.equal(Boolean(event.negative),Boolean(c.negative));
    if (c.negative) assert.equal(event.targetCharacter,state.player.character);
    assert.equal(state.player.coins,100+(c.delta ?? 0));
    const afterDraw = await f.stored();
    assert.equal(success(await f.roll(student,{requestId})).replayed,true);
    assert.deepEqual(await f.stored(),afterDraw);
    let final = c.final ?? c.tile;
    if (c.choose) {
      const choices = state.pending.choiceTargets;
      assert.equal(new Set(choices).size,3);
      denied(await f.post('/api/student/destination',{turnId:id,destination:5},auth),400,'invalid_destination');
      final = choices[1];
      state = success(await f.post('/api/student/destination',{turnId:id,destination:final},auth)).state;
    }
    assert.equal(state.player.pos,final);
    assert.equal(state.pending.finalPos,final);
    if (c.title === '北美特快車') assert.equal(Number(state.pending.question.tile_id),final);
    if (c.perk) assert.equal(state.player.perks[c.perk],c.value);
    const restored = await f.state(student);
    assert.deepEqual(restored.pending,state.pending);
    const answer = await f.answer(student,restored,true);
    assert.equal(answer.lastAnswer.reward,c.reward ?? 10);
    assert.equal(answer.state.player.coins,state.player.coins+(c.reward ?? 10));
    assert.equal(answer.state.group.turnIndex,1);
    assert.equal(answer.state.pending,null);
    if (c.perk === 'vehicle') {
      const buy = success(await f.post('/api/student/vehicle',{action:'purchase',vehicle:'snowmobile'},auth));
      assert.equal(buy.state.player.coins,answer.state.player.coins-30*c.value/100);
      assert.equal(buy.state.player.perks.vehicle,undefined);
      assert.equal(buy.state.player.vehiclePrices.jeep,60);
    } else if (c.perk === 'build') {
      await f.edit(d => { d.groups[0].properties[14]={ownerId:d.players[0].id,level:0,invested:20}; });
      const next = success(await f.roll(student)).state;
      assert.equal(next.pending.property.cost,10);
      const built = success(await f.property(student,next.pending.id,'build')).state;
      assert.equal(built.player.coins,answer.state.player.coins-10);
      assert.equal(built.player.perks.build,undefined);
    }
  });
}
for (const title of ['幸運通行','神祕寶箱']) {
  test('v158 ' + title + ' waives exactly one actual toll, then normal payment resumes', async t => {
    const f = await fixture(t,{edition:158});
    const a=await f.actor(), b=f.students.find(x=>x!==a);
    await f.edit(d=>{
      const p=d.players.find(x=>x.id===a.state.player.id);
      Object.assign(p,{pos:12,coins:50});
      d.groups[0].decks={fate:{cards:[title]}};
      for (const tile of [14,15]) d.groups[0].properties[tile]={ownerId:b.state.player.id,level:1,invested:40};
    });
    f.random([0,.75]);
    const card=success(await f.roll(a)).state;
    assert.equal(card.player.perks.pass,1);
    await f.answer(a,card);
    for (const amount of [0,8]) {
      await f.answer(b,success(await f.roll(b)).state);
      const landed=success(await f.roll(a)).state;
      assert.equal(landed.pending.tollReceipt.waived,amount===0);
      assert.equal(landed.pending.tollReceipt.amount,amount);
      assert.equal(landed.player.perks.pass,0);
      assert.equal(landed.player.coins,50-amount);
      await f.answer(a,landed);
    }
  });
}

test('authoritative 4–6 seat calendar switches day/night every two rounds, seasons every four, and loops on round 17', async t => {
  const {runInNewContext} = await import('node:vm');
  const source = await readFile(new URL('../public/game/classroom-scene.js', import.meta.url), 'utf8');
  const code = source.slice(source.indexOf('  function setRound('), source.indexOf('  function prepareFoliage('));
  const label = {dataset:{}}, layer = {dataset:{}};
  const setRound = runInNewContext(code+'\nsetRound', {label,layer,seasons:['春','夏','秋','冬']});
  const names = ['春季白天','春季夜晚','夏季白天','夏季夜晚','秋季白天','秋季夜晚','冬季白天','冬季夜晚'];
  for (const count of [4,5,6]) {
    const f = await fixture(t, { edition:158, count });
    for (let round=1; round<=17; round++) {
      for (const member of [0,count-1]) {
        await f.edit(data=>{ data.groups[0].turnIndex=(round-1)*count+member; });
        const a = await f.state(f.students[member]);
        assert.equal(a.group.sceneRound,round);
        setRound(a.group.sceneRound);
        assert.equal(label.textContent,'第 '+round+' 輪 · '+names[Math.floor((round-1)/2)%8]);
        assert.equal(layer.dataset.season,String(Math.floor((round-1)/4)%4));
        assert.equal(layer.dataset.light,(round-1)%4<2?'day':'night');
      }
    }
  }
  setRound(null);
  assert.equal(label.hidden,true);
  assert.equal(layer.dataset.season,undefined);
});

async function readingTurn(t) {
  const f = await fixture(t, {edition:158, count:6, firstLap:true});
  const actor = await f.actor(), {token} = actor;
  const state = success(await f.roll(actor)).state;
  const {answerTicket, pending} = state;
  assert.ok(answerTicket);
  assert.doesNotMatch(answerTicket, /correctIndex|correct_index|correctAnswer|explanation|tokenHash|recovery|history|mutations/);
  const q = BANK.find(row => row.id === pending.question.id);
  const body = {turnId:pending.id,questionRevision:pending.questionRevision,optionIndex:q.correct_index,answerTicket,requestId:randomUUID()};
  const send = (changes={}, auth=token) => f.post('/api/student/answer', {...body,...changes}, {token:auth});
  const sql = [];
  const prepare = f.DB.prepare.bind(f.DB);
  f.DB.prepare = query => {sql.push(query.trim().split(/\s/)[0]);return prepare(query);};
  return { f, actor, body, send, sql, q };
}

for (const correct of [true,false]) {
  test('reading ticket commits a first answer in one statement, preserves archives and replays exactly once · '+correct, async t => {
    const {f,actor,body,send,sql,q} = await readingTurn(t);
    const index = correct ? body.optionIndex : (body.optionIndex+1)%q.options.length;
    const before = await f.stored();
    sql.length = 0;
    const response = success(await send({optionIndex:index}));
    assert.deepEqual(sql,['UPDATE']);
    assert.equal(response.lastAnswer.correct,correct);
    assert.equal(response.lastAnswer.reward,correct?10:0);
    assert.equal(response.state.group.turnIndex,1);
    assert.equal(response.state.answerTicket,undefined);
    assert.deepEqual(response.state,await f.state(actor));
    const after = await f.stored();
    assert.deepEqual(after.questionSnapshots,before.questionSnapshots);
    for (const p of before.players) {
      const saved = after.players.find(item=>item.id===p.id);
      if(p.id!==actor.state.player.id) assert.deepEqual(saved,p);
      else {
        assert.deepEqual(saved.history.slice(0,-1),p.history);
        assert.equal(saved.history.at(-1).answer.correct,correct);
        assert.equal(saved.totalAnswered,p.totalAnswered+1);
        assert.equal(saved.coins,p.coins+(correct?10:0));
        assert.equal(saved.rewarded.includes(q.id),correct);
      }
    }
    assert.equal(success(await send({optionIndex:index,answerTicket:undefined})).replayed,true);
    assert.deepEqual(await f.stored(),after);
  });
}

test('reading ticket stays bound to one actor and question, even after a teacher changes the stage',async t=>{
  const {f,actor,send}=await readingTurn(t);
  const other=f.students.find(item=>item!==actor);
  denied(await send({},other.token),403,'not_your_turn');
  denied(await send({questionRevision:'different'}),409,'question_version_mismatch');
  success(await f.action('pause'));
  denied(await send(),409,'room_not_active');
  success(await f.action('next_stage',{force:true}));
  success(await f.action('resume'));
  denied(await send(),409,'invalid_turn');
  assert.equal((await f.stored()).players.flatMap(p=>p.history).length,0);
});

test('teacher recovery issued during reading survives, prior device cannot commit after transfer',async t=>{
  const {f,actor,send}=await readingTurn(t);
  const player=actor.state.player;
  const recovery=success(await f.post('/api/teacher/rooms/'+f.room.id+'/players/'+player.id+'/recovery',{}, {teacher:TEACHER}));
  const transferred=success(await f.post('/api/rooms/'+f.room.code+'/join',{seat:player.seat,character:player.character,recoveryCode:recovery.recoveryCode}));
  denied(await send(),401,'invalid_student_token');
  const current=await f.state(transferred);
  assert.ok(current.answerTicket);
  assert.equal(success(await send({answerTicket:current.answerTicket},transferred.token)).state.group.turnIndex,1);
});

test('reading fallback ignores altered input, uses the pinned question and enforces the original reward',async t=>{
  const {body,send,sql}=await readingTurn(t);
  const changed=body.answerTicket.replace('"reward":10','"reward":990');
  assert.notEqual(changed,body.answerTicket);
  assert.equal(success(await send({answerTicket:changed})).lastAnswer.reward,10);
  assert.deepEqual(sql,['SELECT','UPDATE']);
});

test('duplicate submissions after reading award one answer, retaining the bounded mutation list',async t=>{
  const {f,actor,send}=await readingTurn(t);
  await f.edit(data=>{
    const p=data.players.find(row=>row.id===actor.state.player.id);
    p.mutations=Array.from({length:64},(_,i)=>({id:'existing-'+i}));
  });
  const results=(await Promise.all([send(),send()])).map(success);
  assert.equal(results.filter(r=>r.replayed).length,1);
  const saved=(await f.stored()).players.find(p=>p.id===actor.state.player.id);
  assert.equal(saved.history.length,1);
  assert.equal(saved.coins,10);
  assert.equal(saved.mutations.length,64);
  assert.equal(saved.mutations[0].id,'existing-1');
});

for (const seconds of [75,310]) {
  test('long reading with presence updates preserves recovery and answer after '+seconds+'s',async t=>{
    const {f,actor,send,sql}=await readingTurn(t);
    const id=actor.state.player.id;
    const path='/api/teacher/rooms/'+f.room.id+'/players/'+id+'/recovery';
    success(await f.post(path,{}, {teacher:TEACHER}));
    f.advance(seconds*1000);
    await f.state(actor);
    const before=(await f.stored()).players.find(p=>p.id===id);
    sql.length=0;
    const response=success(await send());
    assert.deepEqual(sql,seconds<300?['UPDATE']:['SELECT','UPDATE']);
    const after=(await f.stored()).players.find(p=>p.id===id);
    assert.deepEqual(after.recovery,before.recovery);
    assert.equal(after.history.length,1);
    assert.equal(response.state.group.turnIndex,1);
  });
}

test('six long-reading groups in one 31-seat room commit independently and keep earlier rewards', async t => {
  const f = await fixture(t, { edition: 158, count: 31, groupCount: 6, firstLap: true });
  const actors = await Promise.all(Array.from({ length: 6 }, (_, i) => f.actor(i)));
  const turns = await Promise.all(actors.map(async actor => success(await f.roll(actor)).state));
  await f.edit(data => {
    // Simulate a previously rewarded question and a streak at the time of issue.
    for (const [i, actor] of actors.entries()) {
      const player = data.players.find(p => p.id === actor.state.player.id);
      if (i % 2) player.rewarded.push(turns[i].pending.question.id);
      player.correctStreak = 1;
      data.groups.find(group => group.id === player.groupId).revision++;
    }
  });
  const states = await Promise.all(actors.map(f.state));
  const before = await f.stored();
  f.advance(90000);
  const responses = await Promise.all(states.map(async ({ answerTicket, pending }, i) => {
    assert.ok(answerTicket);
    const q = BANK.find(row => row.id === pending.question.id);
    return success(await f.post('/api/student/answer', {
      turnId: pending.id, questionRevision: pending.questionRevision, optionIndex: q.correct_index,
      answerTicket, attempt: 1
    }, { token: actors[i].token }));
  }));
  const after = await f.stored();
  assert.deepEqual(after.questionSnapshots, before.questionSnapshots);
  for (const player of after.players) {
    const prior = before.players.find(p => p.id === player.id);
    const i = actors.findIndex(actor => actor.state.player.id === player.id);
    if (i === -1) { assert.deepEqual(player, prior); continue; }
    const reward = i % 2 ? 0 : 10;
    assert.equal(responses[i].lastAnswer.reward, reward);
    assert.equal(player.coins, prior.coins + reward);
    assert.equal(player.history.length, 1);
    assert.equal(player.abilityReady, true);
    assert.equal(player.rewarded.length, 1);
    assert.equal(after.groups.find(g => g.id === player.groupId).turnIndex, 1);
  }
  assert.equal(success(await f.action('end')).summary.answered, 6);
});

test('a late arrival during reading keeps the seat, question, round, history and next turns', async t => {
  const f = await fixture(t,{edition:158,count:3,firstLap:true});
  for(let i=0;i<7;i++){
    const actor = await f.actor();
    await f.answer(actor,success(await f.roll(actor)).state);
  }
  const actor = await f.actor();
  const before = success(await f.roll(actor)).state;
  const archived = await f.stored();
  const late = success(await f.post('/api/rooms/'+f.room.code+'/join',{seat:40,character:1}));
  const after = await f.state(actor);
  assert.equal(before.group.sceneRound,3);
  assert.equal(after.group.sceneRound,3);
  assert.deepEqual(after.pending,before.pending);
  assert.equal(after.group.activePlayerId,before.group.activePlayerId);
  assert.deepEqual(after.group.memberIds,[...before.group.memberIds,late.state.player.id]);
  assert.deepEqual((await f.stored()).players.slice(0,3),archived.players);
  assert.equal(late.state.player.coins,0);
  const p=before.pending;
  const send = {turnId:p.id,questionRevision:p.questionRevision,optionIndex:0,answerTicket:before.answerTicket};
  const result=success(await f.post('/api/student/answer',send,{token:actor.token}));
  assert.equal(result.state.group.activePlayerId,before.group.memberIds[2]);
  const third=await f.actor();
  const next=await f.answer(third,success(await f.roll(third)).state);
  assert.equal(next.state.group.activePlayerId,late.state.player.id);
  assert.equal(next.state.group.sceneRound,3);
  const end=await f.answer(late,success(await f.roll(late)).state);
  assert.equal(end.state.group.sceneRound,4);
  assert.deepEqual((await f.stored()).players.flatMap(v=>v.history.map(h=>h.sequence)).sort((a,b)=>a-b),[1,2,3,4,5,6,7,8,9,10]);
});

test('ending commits once even when a student scores between teacher read and write',async t=>{
  const {f,send}=await readingTurn(t);
  const prepare=f.DB.prepare.bind(f.DB);
  let writes=0;
  f.DB.prepare=sql=>{
    const stmt=prepare(sql);
    if(!sql.includes("SET status='ended'"))return stmt;
    return {bind(...args){const q=stmt.bind(...args);return {async first(){writes++;success(await send());return q.first();}};}};
  };
  const requestId=randomUUID();
  const ended=success(await f.action('end',{requestId}));
  assert.equal(ended.room.status,'ended');
  assert.equal(ended.summary.answered,1);
  assert.equal(success(await f.action('end',{requestId})).room.revision,ended.room.revision);
  assert.equal(writes,1);
  assert.equal((await f.stored()).players.flatMap(p=>p.history).length,1);
});

async function sideRound(t, options={}) {
  const f = await fixture(t,{edition:158, sidePlay:true,count:4,firstLap:true,...options});
  const actor = await f.actor(), state = success(await f.roll(actor)).state, {pending} = state;
  const peers = f.students.filter(s => s !== actor && state.group.memberIds.includes(s.state.player.id));
  const question = BANK.find(q => q.id === pending.question.id);
  const body = {turnId:pending.id,questionRevision:pending.questionRevision,optionIndex:question.correct_index};
  const side = async (s,extra={}) => f.post('/api/student/side',{...(await f.state(s)).side,...body,...extra},{token:s.token});
  return {f,actor,state,body,peers,side};
}
test('side play keeps choices private and atomically pays 10/2, once per turn',async t=>{
  const {f,actor,state,body,peers:[a,b,c],side}=await sideRound(t);
  assert.ok(state.answerTicket);assert.equal(state.side,undefined);
  const first=await f.state(a);assert.equal(first.side.remainingMs,20000);
  denied(await side(actor,first.side),409,'side_closed');
  denied(await side(a,{groupIndex:1}),409,'side_closed');
  denied(await side(a,{optionIndex:99}),409,'side_closed');
  success(await side(a));success(await side(b,{optionIndex:(body.optionIndex+1)%state.pending.question.options.length}));
  denied(await side(a),409,'side_closed');
  assert.equal((await f.state(a)).side.picked,body.optionIndex);
  const unseen=await f.state(c);noPrivateData(unseen);assert.equal(unseen.side.picked,null);
  assert.equal((await f.state(a)).player.coins,first.player.coins);
  const main={...body,answerTicket:state.answerTicket,requestId:randomUUID()};
  const result=success(await f.post('/api/student/answer',main,{token:actor.token}));
  assert.equal(result.lastAnswer.reward,10);
  denied(await side(c,unseen.side),409,'side_closed');
  success(await f.post('/api/student/answer',main,{token:actor.token}));
  const paid=await f.state(a);
  assert.equal(paid.player.coins,first.player.coins+2);assert.equal(paid.sideResult.reward,2);
  assert.equal((await f.state(b)).sideResult.reward,0);
  assert.equal((await f.state(c)).sideResult,undefined);
  assert.equal((await f.stored()).players.find(p=>p.id===paid.player.id).history.length,0);
});
test('20s applies only to side play, main answer fallback settles an independent correct pick',async t=>{
  const {f,actor,state,peers:[a,b],side}=await sideRound(t);
  f.advance(19999);success(await side(a));f.advance(1);denied(await side(b),409,'side_closed');
  f.advance(40000);await f.answer(actor,state,false);
  assert.equal((await f.state(a)).player.coins,2);
  assert.equal((await f.state(actor)).player.coins,0);
});
test('side play is opt-in for new rooms, no cross-group picks at 40 seats',async t=>{
  const old=await sideRound(t,{sidePlay:false});assert.equal((await old.f.state(old.peers[0])).side,undefined);
  denied(await old.side(old.peers[0],{index:1,groupIndex:0}),409,'side_closed');
  const {f,actor,state,peers,side}=await sideRound(t,{count:40,groupCount:10});
  const outsider=await f.actor(1);
  denied(await side(outsider,{groupIndex:0,index:(await f.stored()).players.findIndex(p=>p.id===outsider.state.player.id)}),409,'side_closed');
  await Promise.all(peers.map(async p=>success(await side(p))));
  await f.answer(actor,state,true);
  assert.equal((await f.stored()).players.filter(p=>p.coins===2).length,3);
});

test('first submit closes side play during Jo revision, including teacher cancellation',async t=>{
  for (const end of [false,true]) {
    const f=await fixture(t,{edition:158,sidePlay:true,characters:[5,5,5],count:3,firstLap:true});
    const main=await f.actor(), [a,b]=f.students.filter(s=>s!==main);
    await f.edit(data=>{data.players.find(p=>p.id===main.state.player.id).abilityReady=true});
    const state=success(await f.roll(main)).state, {pending:p}=state;
    const body={turnId:p.id,questionRevision:p.questionRevision,optionIndex:BANK.find(q=>q.id===p.question.id).correct_index};
    const late={...body,...(await f.state(b)).side};
    success(await f.post('/api/student/side',{...body,...(await f.state(a)).side},{token:a.token}));
    assert.equal((await f.answer(main,state,false)).state.pending.status,'revision');
    assert.equal((await f.state(a)).side,undefined);
    assert.equal((await f.state(a)).player.coins,0);
    denied(await f.post('/api/student/side',late,{token:b.token}),409,'side_closed');
    if(end)success(await f.action('end'));
    else success(await f.post('/api/student/answer',{...body,attempt:2},{token:main.token}));
    assert.equal((await f.state(a)).player.coins,2);
    assert.equal((await f.state(b)).player.coins,0);
  }
});

test('a side pick committed between main read and update survives fallback scoring',async t=>{
  const {f,actor,state,peers:[a],body}=await sideRound(t);
  const pick={...(await f.state(a)).side,...body};
  const prepare=f.DB.prepare.bind(f.DB);
  let inserted=false;
  f.DB.prepare=sql=>{
    const stmt=prepare(sql);
    if(!inserted && sql.includes('AS settled')){
      inserted=true;
      const bind=stmt.bind.bind(stmt);
      stmt.bind=(...args)=>{
        const bound=bind(...args),first=bound.first.bind(bound);
        bound.first=async()=>{success(await f.post('/api/student/side',pick,{token:a.token}));return first()};
        return bound;
      };
    }
    return stmt;
  };
  await f.answer(actor,state,true);
  assert.equal(inserted,true);
  assert.equal((await f.state(a)).player.coins,2);
});

test('private live replies serve waiting peers from one commit, late or corrupted packets fall back to D1',async t=>{
  const f=await fixture(t,{edition:158,sidePlay:true,count:4,firstLap:true});
  const main=await f.actor(), peers=f.students.filter(s=>s!==main);
  const cache=new Map(), tasks=[];
  f.env.turnCache={
    async put(k,v){cache.set(k,{bytes:new Uint8Array(await v.arrayBuffer()),headers:v.headers})},
    async match(k){const v=cache.get(k);return v&&new Response(v.bytes.slice(),{headers:v.headers})}
  };
  f.env.waitUntil=p=>tasks.push(p);
  const prepare=f.DB.prepare.bind(f.DB);
  let reads=0;
  f.DB.prepare=sql=>{if(sql.startsWith('SELECT'))reads++;return prepare(sql)};
  const get=async (u,s)=>success(await f.api('/api/student/state?view='+[s.room.stage,'active',s.group.id,s.group.revision].join(':'),{token:u.token,watch:s.watch})).state;
  const initial=await Promise.all(peers.map(f.state));
  const live=Promise.all(peers.map((p,i)=>get(p,initial[i])));
  f.advance(30);
  const question=success(await f.roll(main)).state;
  await Promise.all(tasks);
  const before=reads, shown=await live;
  assert.equal(reads,before);assert.equal(cache.size,3);
  for(const [i,s] of shown.entries()){
    assert.equal(s.player.id,peers[i].state.player.id);assert.equal(s.pending.id,question.pending.id);noPrivateData(s);
    assert.equal(s.side.picked,null);assert.ok(s.watch);
  }
  for(const [key,v] of cache){
    assert.ok(!key.includes(main.state.player.id));assert.ok(v.headers.has('X-NA-Delivery'));
    assert.ok(!Buffer.from(v.bytes).includes(question.pending.id));
  }
  f.advance(10);
  await get(peers[0],initial[0]);assert.equal(reads,before+1);
  const q=question.pending, pick={turnId:q.id,questionRevision:q.questionRevision,optionIndex:BANK.find(item=>item.id===q.question.id).correct_index};
  success(await f.post('/api/student/side',{...pick,...shown[0].side},{token:peers[0].token}));
  const waiting=Promise.all(peers.map((p,i)=>get(p,shown[i])));
  f.advance(50);
  success(await f.post('/api/student/answer',{...pick,answerTicket:question.answerTicket},{token:main.token}));
  await Promise.all(tasks);
  const current=reads;
  const settled=await waiting;
  assert.equal(reads,current);assert.equal(settled[0].sideResult.reward,2);
  assert.equal(settled[0].player.coins,2);assert.equal(settled[1].sideResult,undefined);
  assert.equal(settled.filter(s=>s.group.activePlayerId===s.player.id&&!s.watch).length,1);
  for(const item of cache.values())item.bytes[15]^=1;
  assert.equal((await get(peers[1],shown[1])).player.id,peers[1].state.player.id);
  assert.equal(reads,current+1);
});

test('a replacement device invalidates the previous waiting credential before any new private delivery',async t=>{
  const f=await fixture(t,{edition:158,sidePlay:true,count:2,firstLap:true});
  const actor=await f.actor(), old=f.students.find(s=>s!==actor);
  const hints=new Map(), work=[];
  f.env.turnCache={
    async put(k,v){hints.set(k,v)},
    async match(k){return hints.get(k)?.clone()}
  };
  f.env.waitUntil=p=>work.push(p);
  const before=await f.state(old), {player}=before;
  const recovery=success(await f.post('/api/teacher/rooms/'+f.room.id+'/players/'+player.id+'/recovery',{}, {teacher:TEACHER}));
  const device=success(await f.post('/api/rooms/'+f.room.code+'/join',{seat:player.seat,character:player.character,recoveryCode:recovery.recoveryCode}));
  const current=await f.state(device);
  assert.ok(current.group.revision>before.group.revision);
  const path=s=>'/api/student/state?view='+[s.room.stage,'active',s.group.id,s.group.revision].join(':');
  const open=f.api(path(current),{token:device.token,watch:current.watch});
  f.advance(50);
  const rolled=success(await f.roll(actor)).state;
  await Promise.all(work);
  assert.equal(success(await open).state.pending.id,rolled.pending.id);
  assert.equal(hints.size,1);
  // A replay at the old seat cannot open a packet even if the cache
  // accidentally returns the new device's ciphertext under the old key.
  f.env.turnCache.match=async()=>[...hints.values()][0].clone();
  denied(await f.api(path(before),{token:old.token,watch:before.watch}),401,'invalid_student_token');
});

test('shared reading starts once after presentation, protects all answer paths and closes on first main answer',async t=>{
  const {f,state,body,actor,peers:[a,b],side}=await sideRound(t,{readingSeconds:15});
  const main = extra=>f.post('/api/student/answer',{...body,...extra},{token:actor.token});
  const ready = who=>f.post('/api/student/reading',{...state.reading,...body},{token:who.token});
  assert.equal(state.reading.remainingMs,null);
  assert.equal(state.answerTicket,undefined);
  f.advance(3300);
  denied(await main(),409,'reading_locked');
  denied(await ready(a),409,'reading_changed');
  const first=success(await ready(actor)).state;
  assert.equal(first.reading.remainingMs,15000);
  assert.ok(first.answerTicket);
  const peer=await f.state(a);
  assert.equal(peer.side.remainingMs,20000);
  assert.equal(peer.reading.remainingMs,15000);
  noPrivateData(peer);
  const before=await f.stored();
  f.advance(14999);
  assert.equal(success(await ready(actor)).state.reading.remainingMs,1);
  denied(await main(),409,'reading_locked');
  denied(await main({answerTicket:first.answerTicket}),409,'reading_locked');
  denied(await side(a),409,'side_closed');
  assert.deepEqual(await f.stored(),before);
  f.advance(1);
  success(await side(a));denied(await side(a),409,'side_closed');
  const result=success(await main({answerTicket:first.answerTicket}));
  assert.equal(result.lastAnswer.reward,10);
  denied(await side(b,{...peer.side,index:(await f.stored()).players.findIndex(p=>p.id===b.state.player.id)}),409,'side_closed');
  assert.equal((await f.state(a)).player.coins,2);
  assert.equal(success(await main()).replayed,true);
  assert.equal((await f.stored()).players.flatMap(x=>x.history).length,1);
});
test('reading clock survives pause, reconnect, a 20s side cutoff and a much later main answer',async t=>{
  const {f,state,body,actor,peers:[a,b],side}=await sideRound(t,{readingSeconds:15});
  const ready=success(await f.post('/api/student/reading',{...state.reading,...body},{token:actor.token})).state;
  f.advance(4000);success(await f.action('pause'));f.advance(50000);
  assert.equal((await f.state(a)).reading.remainingMs,11000);
  success(await f.action('resume'));
  denied(await f.post('/api/student/answer',{...body,answerTicket:ready.answerTicket},{token:actor.token}),409,'reading_locked');
  f.advance(15999); success(await side(a)); f.advance(1); denied(await side(b),409,'side_closed');
  f.advance(80000);await f.answer(actor,state,false);assert.equal((await f.state(a)).player.coins,2);
});
test('main-only rooms use new reading rules only when created with the new teacher settings',async t=>{
  const {f,state,body,actor,peers:[a]}=await sideRound(t,{sidePlay:false,readingSeconds:15});
  success(await f.post('/api/student/reading',{...state.reading,...body},{token:actor.token}));
  assert.equal((await f.state(a)).side,undefined);
  f.advance(15000);await f.answer(actor,state,false);
  assert.equal((await sideRound(t)).state.reading,undefined);
});
