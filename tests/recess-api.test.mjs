import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID as uuid } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { handleApi } from '../server/classroom-service.mjs';
import bank from '../server/question-bank.json' with { type: 'json' };
import { createMigratedD1, SQLiteD1 } from './helpers/sqlite-d1.mjs';

const owner = { 'oai-authenticated-user-id': 'a', 'oai-authenticated-user-email': 'Teacher@example.test' };
const other = { 'oai-authenticated-user-id': 'b', 'oai-authenticated-user-email': 'other@example.test' };
const base = '/api/recess', admin = '/api/teacher/recess';
const L = bank.filter(q => q.level === 'L'), M = bank.find(q => q.level === 'M'), H = bank.find(q => q.level === 'H');
const old = (q, student_id = '10110') => ({ student_id, question_id: q.id });
async function fixture(t, suppliedDB = null) {
  const DB = suppliedDB ?? await createMigratedD1(fileURLToPath(new URL('../drizzle/', import.meta.url)));
  t.after(() => DB.close());
  const env = { DB, CLASSROOM_SECRET: 'recess-api-fixture-key-never-used-outside-tests-v015', RECESS_TEACHER_EMAIL: 'teacher@example.test' };
  let now = Date.parse('2026-12-16T01:00:00Z');
  async function call(path, body, headers = {}, status = 200) {
    const request = new Request('https://school.example.test' + path, {
      method: body ? 'POST' : 'GET', headers: { 'Content-Type': 'application/json', ...headers },
      body: body ? JSON.stringify({ requestId: uuid(), ...body }) : undefined
    });
    const response = await handleApi(request, env, bank, { now: () => now, onError(error) { throw error; } });
    const data = await response.json();
    if (Array.isArray(status)) assert.ok(status.includes(response.status), path + ' ' + (data.error?.code || 'success'));
    else assert.equal(response.status, status, path + ' ' + (data.error?.code || 'success'));
    assert.match(response.headers.get('cache-control'), /no-store/i);
    assert.equal(data.ok, response.status === 200);
    assert.ok(!JSON.stringify(data).includes(env.CLASSROOM_SECRET));
    if (!data.ok) {
      assert.equal(typeof data.error.code, 'string');
      assert.deepEqual(Object.keys(data).sort(), ['error', 'ok']);
    }
    return data;
  }
  async function session(studentId = '10110', sessionId = uuid()) {
    const { ticket, bonusPlan } = await call(base + '/session', { studentId, sessionId });
    assert.equal(typeof ticket, 'string');
    return { ticket, sessionId, studentId, bonusPlan };
  }
  const answer = ({ ticket, sessionId, studentId }, round, q, right = true) => ({ ticket, sessionId, studentId, round, questionId: q.id,
    selectedIndex: (q.correct_index + Number(!right)) % q.options.length, recordedAt: new Date(now).toISOString() });
  const send = (fields, status) => call(base + '/answer', fields, {}, status);
  const upload = (rows, status) => call(admin + '/import', { rows }, owner, status);
  const students = async () => (await call(admin, null, owner)).students;
  const details = (query = '', status) => call(admin + '/details?' + query, null, owner, status);
  return { env, call, session, answer, send, upload, students, details, advance: ms => { now += ms; } };
}

// Fixed synthetic keys/session IDs make bonus branches deterministic. Every
// expected plan is independently calculated with node:crypto, then read via API.
function expectedPlan(f, studentId, sessionId) {
  return Object.fromEntries(['chance', 'fate'].map(kind => [kind, [1, 2].map(round =>
    createHmac('sha256', f.env.CLASSROOM_SECRET)
      .update(`recess-bonus:${studentId}:${sessionId}:${kind}:${round}`).digest().readUInt32BE(0) % 7 === 0)]));
}
async function plannedSession(f, condition, studentId = '10110', start = 1) {
  for (let i = start; i < start + 512; i++) {
    const sessionId = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const plan = expectedPlan(f, studentId, sessionId);
    if (!condition(plan)) continue;
    const play = await f.session(studentId, sessionId);
    assert.deepEqual(play.bonusPlan, plan);
    return play;
  }
  assert.fail('Deterministic bonus fixture was not found');
}
async function completeBasics(f, play, first = L[0], second = L[1]) {
  await f.send(f.answer(play, 1, first));
  await f.send(f.answer(play, 2, second));
}

test('all teacher recess endpoints require configured email and authenticated ID', async t => {
  const f = await fixture(t), payload = { rows: [old(L[0])] };
  const selection = { studentIds: ['10110'] };
  const endpoints = [['',null], ['/details?studentId=10110',null], ['/import',payload], ['/clear',selection]];
  for (const [headers, status] of [[{},401],[other,403],[{'oai-authenticated-user-id':'a'},403],
    [{'oai-authenticated-user-email':'teacher@example.test'},401]]) {
    assert.equal((await f.call(base + '/status',null,headers)).canImport, false);
    for (const [suffix,body] of endpoints) await f.call(admin + suffix,body,headers,status);
  }
  assert.equal((await f.call('/api/me',null,owner)).teacher, true);
  assert.equal((await f.call('/api/me',null,other)).teacher, false);
  assert.equal((await f.call(base + '/status',null,owner)).canImport, true);
  await f.call(admin + '/import',payload,{ ...owner, Origin:'https://other.example.test' },403);
  await f.call(admin + '/clear',selection,{ ...owner, Origin:'https://other.example.test' },403);
  assert.deepEqual(await f.students(), []);
  delete f.env.RECESS_TEACHER_EMAIL;
  for (const [suffix,body] of endpoints) await f.call(admin + suffix,body,owner,503);
});

test('signed tickets cannot transfer between students or games or survive expiry or key changes', async t => {
  const f = await fixture(t), play = await f.session(), answer = f.answer(play,1,L[0]);
  const tampered = play.ticket.slice(0,-1) + (play.ticket.endsWith('a') ? '0' : 'a');
  for (const patch of [{ ticket:undefined }, { ticket:tampered }, { studentId:'10111' }, { sessionId:uuid() }])
    await f.send({ ...answer, ...patch },401);
  f.advance(7 * 86400000);
  await f.send(answer,401);
  const fresh = await f.session();
  f.env.CLASSROOM_SECRET = uuid() + uuid();
  await f.send(f.answer(fresh,1,L[0]),401);
  assert.deepEqual(await f.students(), []);
  delete f.env.CLASSROOM_SECRET;
  await f.call(base + '/session',{ studentId:'10110',sessionId:uuid() },{},503);
});

test('public responses show an individual total without a list of earned question IDs or past attempts', async t => {
  const f = await fixture(t), studentId = '10110', sessionId = uuid();
  await f.upload([old(L[0]),old(L[1]),old(L[2],'10111')]);
  const start = await f.call(base + '/session',{ studentId,sessionId });
  assert.deepEqual(start.summary,{ studentId,total:2 });
  const result = await f.send(f.answer({ studentId,sessionId,ticket:start.ticket },1,L[2]));
  assert.deepEqual(result.summary,{ studentId,total:3 });
  assert.doesNotMatch(JSON.stringify([start,result]), /"(?:questionIds?|students|rows|attempts|plays|selectedIndex|correctIndex)"/);
});

test('clearing selected students deletes their answers and points without affecting other seats', async t => {
  const f = await fixture(t);
  const first = await f.session('10110');
  const second = await f.session('10210');
  const unrelated = await f.session('10111');
  const recorded = f.answer(first, 1, L[0]);
  const unsent = f.answer(first, 2, L[2]);
  await f.send(recorded);
  await f.send(f.answer(second, 1, L[0], false));
  await f.send(f.answer(unrelated, 1, L[0]));
  await f.upload([old(L[1], first.studentId)]);

  for (const studentIds of [[], [first.studentId, first.studentId], [first.studentId, '10131']]) {
    await f.call(admin + '/clear', { studentIds }, owner, 400);
  }
  assert.equal((await f.details()).rows.length, 4);
  f.advance(5000);
  const selection = { requestId: uuid(), studentIds: [first.studentId, second.studentId] };
  const cleared = await f.call(admin + '/clear', selection, owner);
  assert.equal(cleared.studentsCleared, 2);
  assert.deepEqual((await f.details()).rows.map(row => row.studentId), [unrelated.studentId]);
  assert.deepEqual((await f.students()).map(row => [row.studentId, row.points]), [[unrelated.studentId, 1]]);
  for (const play of [first, second]) {
    const { summary } = await f.call(base + '/session', { studentId: play.studentId, sessionId: uuid() });
    assert.equal(summary.studentId, play.studentId);
    assert.equal(summary.total, 0);
  }
  assert.equal((await f.send(recorded)).summary.total, 0);
  assert.equal((await f.send(unsent)).summary.total, 0);
  assert.deepEqual((await f.details()).rows.map(row => row.studentId), [unrelated.studentId]);
  f.advance(5000);
  const next = await f.session(first.studentId);
  const { summary } = await f.send(f.answer(next, 1, L[0]));
  assert.equal(summary.studentId, first.studentId);
  assert.equal(summary.total, 1);
  await f.call(admin + '/clear', selection, owner);
  assert.equal((await f.students()).find(row => row.studentId === first.studentId).points, 1);
});

test('registration and answers check school classes, seats, question levels, options and two rounds', async t => {
  const f = await fixture(t);
  for (const studentId of ['10100','10131','10401','71041','71101','91101','1011','10110x'])
    await f.call(base + '/session',{ studentId,sessionId:uuid() },{},400);
  const start = { studentId:'10101',sessionId:uuid() };
  for (const patch of [{ requestId:'bad' },{ sessionId:'bad' }])
    await f.call(base + '/session',{ ...start,...patch },{},400);
  await f.call(base + '/session',start,{ 'Content-Type':'text/plain' },415);
  for (const [studentId,q,invalid] of [['20330',L[0],M],['60330',M,H],['91040',H,L[1]]]) {
    const play = await f.session(studentId), event = f.answer(play,1,q);
    await f.send(f.answer(play,1,invalid),400);
    for (const patch of [{ round:0 },{ round:3 },{ round:1.5 },{ questionId:'unknown' },{ selectedIndex:-1 },
      { selectedIndex:q.options.length },{ selectedIndex:'0' },{ recordedAt:null },{ recordedAt:'2100-01-01T00:00:00Z' }])
      await f.send({ ...event,...patch },400);
    await f.send(event);
  }
  assert.equal((await f.details()).rows.length,3);
});

test('all sixth grade classes accept seats through 33 in registration and teacher records', async t => {
  const f = await fixture(t);
  for (const studentId of ['60131', '60232', '60333']) {
    const play = await f.session(studentId);
    await f.send(f.answer(play, 1, M));
  }
  for (const studentId of ['50131', '60100', '60334']) {
    await f.call(base + '/session', { studentId, sessionId: uuid() }, {}, 400);
  }
  const { rows } = await f.details('classId=603&seat=33');
  assert.deepEqual(rows.map(row => row.studentId), ['60333']);
  await f.details('classId=603&seat=34', 400);
  await f.details('classId=503&seat=31', 400);
});

test('101 class seat 10 earns 2 then 4 points across visits even with repeated and conflicting submissions', async t => {
  const f = await fixture(t);
  for (let visit = 0; visit < 2; visit++) {
    const play = await f.session(), first = L[2*visit], event = f.answer(play,1,first), requestId = uuid();
    await f.send({ ...event,requestId });
    await f.send({ ...event,requestId });
    await f.send(event);
    await f.send(f.answer(play,1,first,false),409);
    await f.send(f.answer(play,1,L[6]),409);
    await f.send(f.answer(play,2,L[2*visit+1]));
    const { students,updatedAt } = await f.call(admin,null,owner);
    assert.ok(Number.isFinite(Date.parse(updatedAt)));
    const n = 2 * (visit+1);
    assert.deepEqual(students,[{ studentId:'10110',classId:101,seat:10,points:n,legacyPoints:0,
      attempts:n,correct:n,plays:visit+1,lastAt:event.recordedAt }]);
    f.advance(50 * 60 * 1000);
  }
  const { rows } = await f.details('studentId=10110');
  assert.equal(rows.length,4);
  assert.equal(new Set(rows.map(r => r.sessionId)).size,2);
  assert.deepEqual(rows.map(r => r.round).sort(),[1,1,2,2]);
  for (const r of rows) {
    assert.equal(r.tileName,L.find(q => q.id === r.questionId).tile_name);
    assert.ok(r.credited && r.correct && !r.legacy && Number.isFinite(Date.parse(r.recordedAt)));
  }
});

test('wrong and repeat answers stay visible and only first success is credited', async t => {
  const f = await fixture(t), one = await f.session(), two = await f.session();
  await f.send({ ...f.answer(one,1,L[0],false),correct:true,points:999 });
  await f.send(f.answer(one,2,L[1]));
  await f.send(f.answer(two,1,L[0]));
  await f.send(f.answer(two,2,L[1]));
  const [s] = await f.students();
  assert.deepEqual([s.points,s.attempts,s.correct,s.plays],[2,4,3,2]);
  const { rows } = await f.details();
  assert.deepEqual(rows.map(r => [r.correct,r.credited]),[[true,false],[true,true],[true,true],[false,false]]);
});

test('simultaneous retries remain isolated per student, session and round', async t => {
  const f = await fixture(t), one = await f.session(), two = await f.session('10111',one.sessionId);
  await Promise.all([one,one,two,two].map(s => f.send(f.answer(s,1,L[0]))));
  assert.deepEqual((await f.students()).map(s => [s.studentId,s.points,s.attempts]),[['10110',1,1],['10111',1,1]]);
});

test('historical credits deduplicate in either import order and never fabricate attempts', async t => {
  const f = await fixture(t), batch = [old(L[0]),old(L[1])];
  assert.equal((await f.upload([...batch,...batch])).imported,2);
  assert.equal((await f.upload(batch)).imported,0);
  const [s] = await f.students();
  assert.deepEqual([s.points,s.legacyPoints,s.attempts,s.correct,s.plays],[2,2,0,0,0]);
  assert.ok((await f.details()).rows.every(r => r.legacy && r.credited && r.correct === null));
  const play = await f.session();
  await f.send(f.answer(play,1,L[0]));
  await f.send(f.answer(play,2,L[2]));
  assert.equal((await f.upload([old(L[2])])).imported,0);
  const [after] = await f.students();
  assert.deepEqual([after.points,after.legacyPoints,after.attempts,after.correct,after.plays],[3,2,2,2,1]);
  assert.equal((await f.details()).rows.length,4);
});

test('legacy import validates the whole batch and accepts at most 40 positive one-point credits', async t => {
  const f = await fixture(t);
  for (const row of [old(L[1],'10131'),old(M),{ ...old(L[0]),question_id:'unknown' },
    ...[0,-1,2].map(points => ({ ...old(L[1]),points }))]) await f.upload([old(L[0]),row],400);
  await f.upload([],400);
  await f.upload(L.slice(0,41).map(q => old(q)),400);
  assert.deepEqual(await f.students(),[]);
  assert.equal((await f.upload(L.slice(0,40).map(q => ({ ...old(q),points:1 })))).imported,40);
});

test('undated legacy credits never replace the actual last student activity time', async t => {
  const f = await fixture(t), dated = '2026-12-10T09:00:00.000Z';
  await f.upload([old(L[0]),{ ...old(L[0],'10111'),recorded_at:dated }]);
  const last = async id => (await f.students()).find(s => s.studentId === id).lastAt;
  assert.equal(await last('10110'),null);
  assert.equal(await last('10111'),dated);
  const answer = f.answer(await f.session(),1,L[1]);
  await f.send(answer);
  f.advance(86400000);
  await f.upload([old(L[2]),old(L[2],'10111')]);
  assert.equal(await last('10110'),answer.recordedAt);
  assert.equal(await last('10111'),dated);
});

test('detail filters and cursor keep 567 records with equal timestamps distinct across classes and seats', async t => {
  const f = await fixture(t);
  const all = ['10110','10111','10210','10211','10310','10311','20110'].flatMap(id => L.map(q => old(q,id)));
  for (let i = 0; i < all.length; i+=40) await f.upload(all.slice(i,i+40));
  const filtered = await f.details('classId=101&seat=10');
  assert.equal(filtered.rows.length,L.length);
  assert.ok(filtered.rows.every(r => r.studentId === '10110'));
  for (const filter of ['studentId=10100','classId=104','seat=41','before=0','before=bad']) await f.details(filter,400);
  const page = await f.details();
  assert.equal(page.rows.length,500);
  const next = await f.details('before=' + page.nextBefore);
  assert.equal(next.nextBefore,null);
  assert.deepEqual([...page.rows,...next.rows].map(r=>r.studentId+':'+r.questionId).sort(),
    all.map(r=>r.student_id+':'+r.question_id).sort());
});

test('bonus plans are signed-key derived and stable when tickets are renewed or client hints change', async t => {
  const f = await fixture(t);
  const play = await plannedSession(f, p => p.chance[0]);
  assert.deepEqual(Object.keys(play.bonusPlan), ['chance', 'fate']);
  for (const flags of Object.values(play.bonusPlan)) {
    assert.equal(flags.length, 2);
    assert.ok(flags.every(flag => typeof flag === 'boolean'));
  }
  f.advance(8 * 86400000);
  const renewed = await f.session(play.studentId, play.sessionId);
  assert.notEqual(renewed.ticket, play.ticket);
  assert.deepEqual(renewed.bonusPlan, play.bonusPlan);
  const clientHint = await f.call(base + '/session', { studentId: play.studentId, sessionId: play.sessionId,
    bonusPlan: { chance: [false, false], fate: [false, false] }, bonus: true });
  assert.deepEqual(clientHint.bonusPlan, play.bonusPlan);
  const otherStudent = await f.session('10111', play.sessionId);
  assert.deepEqual(otherStudent.bonusPlan, expectedPlan(f, '10111', play.sessionId));
  const otherGame = await f.session(play.studentId);
  assert.deepEqual(otherGame.bonusPlan, expectedPlan(f, play.studentId, otherGame.sessionId));
  await f.send(f.answer(play, 1, L[0]), 401);
  await completeBasics(f, renewed);
  await f.send({ ...f.answer(renewed, 3, L[2]), bonus: { kind: 'chance', round: 1, tile: 5 } });
  assert.equal((await f.students())[0].points, 3);
});

for (const kind of ['chance', 'fate']) for (const round of [1, 2]) {
  for (const tile of kind === 'chance' ? [5, 21] : [13, 29]) {
    test(`${kind} roll ${round} tile ${tile} grants one different formal-bank bonus question`, async t => {
      const f = await fixture(t), play = await plannedSession(f, p => p[kind][round - 1]);
      await completeBasics(f, play);
      const bonus = { kind, round, tile }, right = tile === 5 || tile === 13;
      const event = { ...f.answer(play, 3, L[2], right), bonus, correct: !right, points: 99 };
      const result = await f.send(event);
      assert.equal(result.summary.total, right ? 3 : 2);
      const { rows } = await f.details('studentId=' + play.studentId);
      assert.equal(rows.length, 3);
      assert.deepEqual(rows.map(row => [row.round, row.isBonus, row.bonus]),
        [[3, true, bonus], [2, false, null], [1, false, null]]);
      assert.equal(rows[0].correct, right);
      assert.equal(rows[0].credited, right);
      assert.equal(rows[0].legacy, false);
      const raw = await f.env.DB.prepare('SELECT round, bonus_kind, bonus_round, bonus_tile FROM recess_records WHERE event_key=?')
        .bind(`answer:${play.studentId}:${play.sessionId}:3`).first();
      assert.deepEqual(raw, { round: null, bonus_kind: kind, bonus_round: round, bonus_tile: tile });
      const [student] = await f.students();
      assert.deepEqual([student.attempts, student.correct, student.plays, student.points], [3, right ? 3 : 2, 1, right ? 3 : 2]);
    });
  }
}

test('bonus metadata must match an allowed event kind, first or second roll and matching board tile', async t => {
  const f = await fixture(t), play = await plannedSession(f, p => p.chance[0]);
  await completeBasics(f, play);
  const event = f.answer(play, 3, L[2]);
  const valid = { kind: 'chance', round: 1, tile: 5 };
  for (const bonus of [undefined, null, false, [], {}, 'chance', { ...valid, kind: 'other' },
    { ...valid, kind: 'fate' }, { ...valid, round: 0 }, { ...valid, round: 3 }, { ...valid, round: '1' },
    { ...valid, tile: 0 }, { ...valid, tile: 13 }, { ...valid, tile: '5' }]) {
    assert.equal((await f.send({ ...event, bonus }, 400)).error.code, 'invalid_bonus');
  }
  for (const round of [1, 2])
    assert.equal((await f.send({ ...f.answer(play, round, L[round - 1]), bonus: valid }, 400)).error.code, 'invalid_bonus');
  await f.send({ ...event, round: 4, bonus: valid }, 400);
  assert.equal((await f.details()).rows.length, 2);
});

test('client claims cannot grant a bonus for an ineligible event or a different eligible roll', async t => {
  const f = await fixture(t), play = await plannedSession(f, p => p.chance[0] && !p.chance[1] && !p.fate[0]);
  await completeBasics(f, play);
  for (const bonus of [{ kind: 'chance', round: 2, tile: 21 }, { kind: 'fate', round: 1, tile: 13 }]) {
    const denied = await f.send({ ...f.answer(play, 3, L[2]), bonus,
      bonusPlan: { chance: [true, true], fate: [true, true] }, eligible: true, bonusAwarded: true }, 403);
    assert.equal(denied.error.code, 'bonus_not_eligible');
  }
  assert.equal((await f.details()).rows.length, 2);
  await f.send({ ...f.answer(play, 3, L[2]), bonus: { kind: 'chance', round: 1, tile: 21 } });
});

test('bonus waits for both original rounds in the same student and session, even when sync is out of order', async t => {
  const f = await fixture(t), play = await plannedSession(f, p => p.fate[1]);
  const event = { ...f.answer(play, 3, L[2]), bonus: { kind: 'fate', round: 2, tile: 29 } };
  assert.equal((await f.send(event, 409)).error.code, 'bonus_requires_base');
  await f.send(f.answer(play, 2, L[1]));
  assert.equal((await f.send(event, 409)).error.code, 'bonus_requires_base');
  await completeBasics(f, await f.session('10111', play.sessionId));
  await completeBasics(f, await f.session(play.studentId));
  assert.equal((await f.send(event, 409)).error.code, 'bonus_requires_base');
  await f.send(f.answer(play, 1, L[0]));
  await f.send(event);
  const rows = (await f.details('studentId=' + play.studentId)).rows.filter(row => row.sessionId === play.sessionId);
  assert.equal(rows.length, 3);
  assert.equal(rows.filter(row => row.isBonus).length, 1);
});

test('bonus ticket authorization rejects a missing signature or another student or session', async t => {
  const f = await fixture(t), play = await plannedSession(f, p => p.chance[0]);
  await completeBasics(f, play);
  const event = { ...f.answer(play, 3, L[2]), bonus: { kind: 'chance', round: 1, tile: 5 } };
  for (const change of [{ ticket: undefined }, { ticket: 'fake' }, { studentId: '10111' }, { sessionId: uuid() }])
    assert.equal((await f.send({ ...event, ...change }, 401)).error.code, 'invalid_ticket');
  await f.call(base + '/answer', event, { Origin: 'https://other.example.test' }, 403);
  assert.equal((await f.details()).rows.length, 2);
});

test('bonus cannot reuse either base question and an earlier credited question never awards a second point', async t => {
  const f = await fixture(t), prior = await f.session();
  await f.send(f.answer(prior, 1, L[2]));
  const play = await plannedSession(f, p => p.chance[0]);
  await completeBasics(f, play);
  const bonus = { kind: 'chance', round: 1, tile: 5 };
  for (const q of [L[0], L[1]])
    assert.equal((await f.send({ ...f.answer(play, 3, q), bonus }, 400)).error.code, 'bonus_question_repeated');
  const response = await f.send({ ...f.answer(play, 3, L[2]), bonus });
  assert.equal(response.summary.total, 3);
  const [student] = await f.students();
  assert.deepEqual([student.attempts, student.correct, student.points, student.plays], [4, 4, 3, 2]);
  const row = (await f.details()).rows.find(record => record.isBonus);
  assert.ok(row.correct && !row.credited);
});

test('bonus retries and concurrent sends add one attempt and preserve the first answer and event origin', async t => {
  const f = await fixture(t), play = await plannedSession(f, p => p.chance[0]);
  await completeBasics(f, play);
  const bonus = { kind: 'chance', round: 1, tile: 5 };
  const event = { ...f.answer(play, 3, L[2]), bonus, requestId: uuid() };
  await Promise.all(Array.from({ length: 8 }, () => f.send(event)));
  await f.send({ ...event, requestId: uuid() });
  for (const change of [{ questionId: L[3].id }, { selectedIndex: (L[2].correct_index + 1) % L[2].options.length },
    { bonus: { ...bonus, tile: 21 } }, { bonus: { ...bonus, round: 2 } },
    { bonus: { kind: 'fate', round: 1, tile: 13 } }, { bonus: null }]) {
    assert.equal((await f.send({ ...event, ...change }, 409)).error.code, 'answer_conflict');
  }
  await f.send({ ...event, round: 4 }, 400);
  const [student] = await f.students();
  assert.deepEqual([student.attempts, student.correct, student.points, student.plays], [3, 3, 3, 1]);
  const rows = (await f.details()).rows;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows[0].bonus, bonus);
  assert.equal(rows[0].questionId, L[2].id);
});

test('racing different third answers cannot both commit or earn credit', async t => {
  const f = await fixture(t), play = await plannedSession(f, p => p.fate[0]);
  await completeBasics(f, play);
  const bonus = { kind: 'fate', round: 1, tile: 13 };
  const results = await Promise.all([L[2], L[3]].map(q => f.send({ ...f.answer(play, 3, q), bonus }, [200, 409])));
  assert.deepEqual(results.map(result => result.ok).sort(), [false, true]);
  assert.equal(results.find(result => !result.ok).error.code, 'answer_conflict');
  const [student] = await f.students();
  assert.deepEqual([student.points, student.attempts, student.correct], [3, 3, 3]);
  assert.equal((await f.details()).rows.filter(row => row.isBonus).length, 1);
});

test('a bonus credit SQL failure rolls back its answer row before a successful retry', async t => {
  const f = await fixture(t), play = await plannedSession(f, p => p.fate[0]);
  await completeBasics(f, play);
  const event = { ...f.answer(play, 3, L[2]), bonus: { kind: 'fate', round: 1, tile: 13 } };
  await f.env.DB.exec(`CREATE TEMP TRIGGER fail_bonus_credit BEFORE INSERT ON recess_points
    WHEN NEW.question_id='${L[2].id.replaceAll("'", "''")}' BEGIN SELECT RAISE(ABORT,'test credit failure'); END;`);
  await assert.rejects(() => f.send(event), /test credit failure/);
  assert.equal((await f.details()).rows.length, 2);
  assert.equal((await f.students())[0].points, 2);
  await f.env.DB.exec('DROP TRIGGER fail_bonus_credit');
  await f.send(event);
  assert.equal((await f.students())[0].points, 3);
});

test('teacher totals and details distinguish bonus attempts from old credits and ordinary answers', async t => {
  const f = await fixture(t);
  await f.upload([old(L[6]), old(L[7])]);
  const play = await plannedSession(f, p => p.fate[1]);
  await completeBasics(f, play);
  await f.send({ ...f.answer(play, 3, L[2], false), bonus: { kind: 'fate', round: 2, tile: 29 } });
  const [student] = await f.students();
  assert.deepEqual([student.points, student.legacyPoints, student.attempts, student.correct, student.plays], [4, 2, 3, 2, 1]);
  const rows = (await f.details('classId=101&seat=10')).rows;
  assert.equal(rows.length, 5);
  assert.equal(rows.filter(row => row.isBonus).length, 1);
  assert.ok(rows.filter(row => row.legacy).every(row => row.round === null && row.isBonus === false && row.bonus === null && row.correct === null));
  assert.ok(rows.filter(row => !row.legacy && !row.isBonus).every(row => [1, 2].includes(row.round) && row.bonus === null));
  await f.call(admin + '/details?studentId=10110', null, {}, 401);
  await f.call(admin + '/details?studentId=10110', null, other, 403);
});

test('0002 only appends nullable bonus columns and preserves preexisting record IDs and point references', async t => {
  const db = new SQLiteD1();
  const f = await fixture(t, db);
  for (const file of ['0000_classroom.sql', '0001_recess.sql'])
    await db.exec(await readFile(new URL('../drizzle/' + file, import.meta.url), 'utf8'));
  const sessionId = uuid();
  const insert = `INSERT INTO recess_records
    (id,event_key,student_id,class_id,seat,session_id,round,question_id,tile_name,question_json,
     selected_index,correct,source,recorded_at,received_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
  const at = '2026-12-10T10:00:00.000Z';
  await db.batch([
    db.prepare(insert).bind(7, `answer:10110:${sessionId}:1`, '10110', 101, 10, sessionId, 1,
      L[0].id, L[0].tile_name, JSON.stringify(L[0]), L[0].correct_index, 1, 'answer', at, at),
    db.prepare(insert).bind(23, `legacy:10110:${L[1].id}`, '10110', 101, 10, null, null,
      L[1].id, L[1].tile_name, JSON.stringify(L[1]), null, null, 'legacy', null, at),
    db.prepare('INSERT INTO recess_points (student_id,question_id,record_id) VALUES (?,?,?)').bind('10110', L[0].id, 7),
    db.prepare('INSERT INTO recess_points (student_id,question_id,record_id) VALUES (?,?,?)').bind('10110', L[1].id, 23),
  ]);
  const beforeRecords = (await db.prepare('SELECT * FROM recess_records ORDER BY id').all()).results;
  const beforePoints = (await db.prepare('SELECT * FROM recess_points ORDER BY record_id').all()).results;
  const columnsBefore = (await db.prepare('PRAGMA table_info(recess_records)').all()).results.map(row => row.name);
  await db.exec(await readFile(new URL('../drizzle/0002_recess_bonus.sql', import.meta.url), 'utf8'));
  assert.deepEqual((await db.prepare('SELECT * FROM recess_records ORDER BY id').all()).results,
    beforeRecords.map(row => ({ ...row, bonus_kind: null, bonus_round: null, bonus_tile: null })));
  assert.deepEqual((await db.prepare('SELECT * FROM recess_points ORDER BY record_id').all()).results, beforePoints);
  assert.deepEqual((await db.prepare('PRAGMA table_info(recess_records)').all()).results.map(row => row.name),
    [...columnsBefore, 'bonus_kind', 'bonus_round', 'bonus_tile']);
  assert.deepEqual((await db.prepare('PRAGMA foreign_key_check').all()).results, []);
  for (const [column, value] of [['bonus_kind', 'unknown'], ['bonus_round', 3], ['bonus_tile', 0], ['round', 3]])
    await assert.rejects(() => db.prepare(`UPDATE recess_records SET ${column}=? WHERE id=7`).bind(value).run(), /CHECK constraint failed/);
  await db.exec(await readFile(new URL('../drizzle/0003_recess_clear.sql', import.meta.url), 'utf8'));
  const rows = (await f.details()).rows;
  assert.ok(rows.every(row => row.isBonus === false && row.bonus === null));
  assert.deepEqual(rows.map(row => [row.round, row.legacy, row.credited]), [[null, true, true], [1, false, true]]);
  const [student] = await f.students();
  assert.deepEqual([student.points, student.legacyPoints, student.attempts, student.correct, student.plays], [2, 1, 1, 1, 1]);
  const play = await plannedSession(f, p => p.chance[0]);
  await completeBasics(f, play, L[2], L[3]);
  await f.send({ ...f.answer(play, 3, L[4]), bonus: { kind: 'chance', round: 1, tile: 5 } });
  assert.equal((await f.students())[0].points, 5);
  assert.deepEqual((await db.prepare('SELECT id FROM recess_records WHERE id IN (7,23) ORDER BY id').all()).results,
    [{ id: 7 }, { id: 23 }]);
});
