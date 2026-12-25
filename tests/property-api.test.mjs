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

async function fixture(t, { modern = false, count = 2, groupCount = 1, economy = true, characters = [], reward = 10, firstLap = false, preexistingLobby = false } = {}) {
  const DB = await createMigratedD1(fileURLToPath(new URL('../drizzle/', import.meta.url)));
  t.after(() => DB.close());
  let values = [];
  const env = { DB, CLASSROOM_SECRET: 'property-tests-only-not-a-production-secret-2026' };
  const options = { now: () => Date.parse('2026-12-17T06:00:00Z'), uuid: randomUUID, random: () => values.length ? values.shift() : 0 };
  async function api(path, { method = 'GET', body, token, teacher, version = modern ? 15 : 14 } = {}) {
    const headers = new Headers({ 'X-NA-Classroom-Version': String(version) });
    if (body) headers.set('content-type', 'application/json');
    if (token) headers.set('authorization', `Bearer ${token}`);
    if (teacher) headers.set('oai-authenticated-user-id', teacher);
    const result = await handleApi(new Request(ORIGIN + path, { method, headers, ...(body ? { body: JSON.stringify(body) } : {}) }), env, BANK, options);
    return { status: result.status, data: await result.json() };
  }
  const post = (path, body, auth = {}) => api(path, { method: 'POST', body: { requestId: randomUUID(), ...body }, ...auth });
  const room = success(await post('/api/teacher/rooms', {
    title: 'Property API isolated test', classId: 701, groupCount,
    economyEnabled: economy, ...(modern ? { cardEdition:157 } : {}), rules: { reward, snowmobilePrice: 30, jeepPrice: 60 }
  }, { teacher: TEACHER })).room;
  const students = [];
  const join = async i => success(await post(`/api/rooms/${room.code}/join`, { seat: i + 1, character: characters[i] ?? 4 }));
  if (modern) students.push(...await Promise.all(Array.from({ length:count }, (_,i) => join(i))));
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
  return { DB, api, post, room, students, action, state, stored, edit, actor, roll, property, answer, random: v => { values = v.slice(); } };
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
