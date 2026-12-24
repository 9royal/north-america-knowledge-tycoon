'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID, createHmac } = require('node:crypto');

const script = name => fs.readFileSync(path.join(__dirname, '../public/game/', name), 'utf8');
const ledger = script('flash-points.js');
const sync = script('recess-sync.js');
const bank = require('../server/question-bank.json');
const low = bank.filter(q => q.level === 'L');
const historic = 'NA_Knowledge_2026_points_v1';
const classroom = 'NA_classroom_active_v10';
const time = '2026-12-16T01:00:00.000Z';
const old = question => ({ student_id: '10110', question_id: question.id, points: 1 });
const item = (sessionId, round = 1) => ({
  studentId: '10110', sessionId, round, questionId: low[round - 1].id,
  selectedIndex: low[round - 1].correct_index, recordedAt: time
});

function storage(rows = []) {
  const data = new Map([[historic, JSON.stringify(rows)], [classroom, 'unrelated']]);
  return {
    get length() { return data.size; },
    key(i) { return Array.from(data.keys())[i] ?? null; },
    getItem(key) { return data.get(key) ?? null; },
    setItem(key, value) {
      if (this.full) throw Error('quota');
      data.set(key, value);
    },
    removeItem(key) { data.delete(key); },
    queued() { return Array.from(data.keys()).filter(k => k.includes('_recess_answer_')); }
  };
}

async function backend(t) {
  const { handleApi } = await import('../server/classroom-service.mjs');
  const { createMigratedD1 } = await import('./helpers/sqlite-d1.mjs');
  const DB = await createMigratedD1(path.join(__dirname, '../drizzle'));
  t.after(() => DB.close());
  const env = { DB, CLASSROOM_SECRET: randomUUID() + randomUUID(), RECESS_TEACHER_EMAIL: 'teacher@example.test' };
  return {
    calls: [], teacher: false, env,
    async fetch(route, init) {
      this.calls.push({ route, init, body: init.body ? JSON.parse(init.body) : null });
      if (this.before) {
        const response = await this.before(route, init);
        if (response) return response;
      }
      const request = new Request('https://school.example.test' + route, init);
      if (this.teacher) {
        request.headers.set('oai-authenticated-user-id', 'teacher-test');
        request.headers.set('oai-authenticated-user-email', env.RECESS_TEACHER_EMAIL);
      }
      const response = await handleApi(request, env, bank, { now: () => Date.parse(time) });
      if (this.dropAck && route.endsWith('/answer')) throw Error('response lost');
      return this.after ? this.after(route, response, init) : response;
    },
    async rows() { return (await DB.prepare('SELECT * FROM recess_records ORDER BY id').all()).results; },
    sent(suffix) { return this.calls.filter(x => x.route.endsWith(suffix)); }
  };
}

function eligiblePlay(server, kind = 'chance', roll = 1) {
  const studentId = '10110';
  for (let i = 1; i <= 512; i++) {
    const sessionId = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`;
    const plan = Object.fromEntries(['chance', 'fate'].map(event => [event, [1, 2].map(round =>
      createHmac('sha256', server.env.CLASSROOM_SECRET)
        .update(`recess-bonus:${studentId}:${sessionId}:${event}:${round}`).digest().readUInt32BE(0) % 7 === 0)]));
    if (plan[kind][roll - 1]) return { studentId, sessionId, plan,
      bonus: { kind, round: roll, tile: kind === 'chance' ? 21 : 29 } };
  }
  assert.fail('No eligible synthetic bonus session found');
}

const bonusItem = play => ({ ...item(play.sessionId, 3), bonus: { ...play.bonus } });
const publicPlan = (api, play) => Object.fromEntries(['chance', 'fate'].map(kind =>
  [kind, [1, 2].map(round => api.bonusEligible(play.studentId, play.sessionId, round, kind))]));

function page(storage, server, online = true) {
  const listeners = {}, timers = new Map();
  const context = vm.createContext({
    localStorage: storage, navigator: { onLine: online }, crypto: { randomUUID }, AbortController,
    addEventListener(name, callback) { listeners[name] = callback; },
    fetch: server.fetch.bind(server),
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  vm.runInContext(ledger, context);
  vm.runInContext(sync, context);
  const api = context.NARecessSync, changes = [];
  api.subscribe(x => changes.push(x));
  return { api, context, timers, changes, listeners, reconnect() { context.navigator.onLine = true; return listeners.online(); } };
}

test('prepare loads only an aggregate, shares its ticket, and records both right and wrong answers', async t => {
  const server = await backend(t), store = storage(), session = randomUUID();
  const { api, changes } = page(store, server);
  assert.equal(api.summary('10110'), null);
  const before = await api.prepare('10110', session);
  assert.deepEqual(Object.keys(before).sort(), ['studentId', 'total']);
  assert.equal(before.total, 0);
  const unsubscribe = api.subscribe(() => { throw Error('UI callback failure'); });
  const first = { ...item(session), extra: 'unneeded' };
  api.record(first);
  api.record(first);
  api.record({ ...item(session, 2), selectedIndex: 1 - low[1].correct_index });
  assert.equal(store.queued().length, 2, 'outbox is durable before fetch begins');
  for (const key of store.queued()) assert.doesNotMatch(store.getItem(key), /ticket|unneeded/);
  assert.equal((await api.flush()).ok, true);
  unsubscribe();
  assert.equal(api.summary('10110').total, 1);
  assert.equal(api.summary('10111'), null);
  assert.equal(changes.at(-1).pending, 0);
  assert.ok(changes.some(x => x.syncing));
  assert.deepEqual((await server.rows()).map(x => x.correct), [1, 0]);
  assert.equal(server.sent('/session').length, 1);
  assert.equal(store.queued().length, 0);
  assert.equal(store.getItem(classroom), 'unrelated');
  assert.equal(store.getItem(historic), '[]');
  api.record(first);
  await api.flush();
  assert.equal(server.sent('/answer').length, 2);
  assert.ok(server.calls.every(x => x.init.credentials === 'same-origin' && x.init.redirect === 'error'));
  assert.doesNotMatch(JSON.stringify(changes), /10110|ticket|sessionId/);
});

test('sixth grade seat 33 can register and save a middle-level recess answer', async t => {
  const server = await backend(t), store = storage(), sessionId = randomUUID();
  const { api } = page(store, server);
  const studentId = '60333', question = bank.find(q => q.level === 'M');
  assert.equal(await api.prepare('60334', randomUUID()), null);
  assert.equal(server.sent('/session').length, 0);
  assert.equal((await api.prepare(studentId, sessionId)).total, 0);
  api.record({ studentId, sessionId, round: 1, questionId: question.id,
    selectedIndex: question.correct_index, recordedAt: time });
  assert.equal(store.queued().length, 1);
  assert.equal((await api.flush()).ok, true);
  assert.equal(api.summary(studentId).total, 1);
  assert.equal(store.queued().length, 0);
});

test('the next check-in replaces the same tab’s cached points after a teacher reset', async t => {
  const server = await backend(t), store = storage(), sessionId = randomUUID();
  const browser = page(store, server);
  await browser.api.prepare('10110', sessionId);
  browser.api.record(item(sessionId));
  await browser.api.flush();
  assert.equal(browser.api.summary('10110').total, 1);

  browser.context.navigator.onLine = false;
  browser.api.record(item(sessionId, 2));
  await browser.api.flush();
  assert.equal(store.queued().length, 1);
  server.teacher = true;
  const response = await server.fetch('/api/teacher/recess/clear', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ studentIds: ['10110'], requestId: randomUUID() })
  });
  assert.equal(response.status, 200);
  server.teacher = false;

  browser.context.navigator.onLine = true;
  const next = await browser.api.prepare('10110', randomUUID());
  assert.equal(next.total, 0);
  await browser.api.flush();
  assert.equal(browser.api.summary('10110').total, 0);
  assert.equal(store.queued().length, 0);
  assert.deepEqual(await server.rows(), []);
});

test('offline records survive reload and missing acknowledgements without duplicate attempts', async t => {
  const server = await backend(t), store = storage(), first = item(randomUUID());
  let p = page(store, server, false);
  p.api.record(first);
  const offline = await p.api.flush();
  assert.equal(offline.ok, false);
  assert.equal(offline.pending, 1);
  assert.equal(server.calls.length, 0);
  p = page(store, server, false);
  server.dropAck = true;
  assert.equal((await p.reconnect()).pending, 1);
  assert.equal((await server.rows()).length, 1);
  assert.equal(store.queued().length, 1);
  server.dropAck = false;
  p = page(store, server);
  assert.equal((await p.api.flush()).pending, 0);
  assert.equal(store.queued().length, 0);
  assert.equal((await server.rows()).length, 1);
  const sent = server.sent('/answer');
  assert.equal(sent.length, 2);
  assert.equal(sent[0].body.requestId, sent[1].body.requestId);
});

test('retrying registration refreshes the cloud total without manufacturing an answer', async t => {
  const server = await backend(t), first = page(storage(), server);
  first.api.record(item(randomUUID()));
  await first.api.flush();
  const next = page(storage(), server, false);
  assert.equal(await next.api.prepare('10110', randomUUID()), null);
  assert.match(next.changes.at(-1).error, /雲端點數/);
  assert.equal((await next.api.flush()).ok, false);
  assert.equal((await next.reconnect()).ok, true);
  assert.equal(next.api.summary('10110').total, 1);
  assert.equal((await server.rows()).length, 1);
});

test('pending flush accepts a second round while the first request is in flight', async t => {
  const server = await backend(t), store = storage(), session = randomUUID();
  const { api } = page(store, server);
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  server.before = async route => {
    if (route.endsWith('/answer')) {
      server.before = null;
      entered();
      await new Promise(resolve => { release = resolve; });
    }
  };
  api.record(item(session));
  const flushing = api.flush();
  await started;
  api.record(item(session, 2));
  assert.equal(flushing, api.flush());
  release();
  assert.equal((await flushing).pending, 0);
  assert.equal((await server.rows()).length, 2);
});

test('two students can reuse a session and round without colliding', async t => {
  const server = await backend(t), store = storage(), session = randomUUID();
  const p = page(store, server, false);
  p.api.record(item(session));
  p.api.record({ ...item(session), studentId: '10111', selectedIndex: 1 - low[0].correct_index });
  assert.equal(store.queued().length, 2);
  await p.api.flush();
  const next = page(store, server);
  assert.equal((await next.api.flush()).ok, true);
  assert.equal((await server.rows()).length, 2);
  assert.equal(next.api.summary('10110').total, 1);
  assert.equal(next.api.summary('10111').total, 0);
  assert.equal(next.api.summary('10112'), null);
});

test('guests cannot backfill, teachers only import pre-upgrade valid points with known metadata', async t => {
  const server = await backend(t), rows = low.slice(0, 43).map(old);
  rows[0].private_note = 'do not transmit';
  rows[1].recorded_at = time;
  rows.push(old(low[0]), old({ id: 'not-a-bank-question' }));
  const store = storage(rows);
  const guest = page(store, server);
  assert.equal((await guest.api.flush()).ok, true);
  assert.deepEqual(server.calls.map(c => c.route), ['/api/recess/status']);
  guest.context.NAFlashPoints.award({ id: '10110', grade: 1, classId: 101, seat: 10 }, low[44].id);
  const raw = store.getItem(historic);
  server.teacher = true;
  const teacher = page(store, server);
  const status = await teacher.api.flush();
  assert.equal(status.imported, 43);
  assert.equal(status.ok, true);
  const batches = server.sent('/import').map(c => c.body.rows);
  assert.deepEqual(batches.map(rows => rows.length), [40, 3]);
  assert.deepEqual(Object.keys(batches[0][0]).sort(), ['question_id', 'student_id']);
  assert.equal(batches[0][1].recorded_at, time);
  const records = await server.rows();
  assert.ok(records.every(row => row.source === 'legacy' && row.correct === null));
  assert.equal(records[0].recorded_at, null);
  assert.equal(store.getItem(historic), raw);
  await page(store, server).api.flush();
  assert.equal(server.sent('/import').length, 2);
});

test('new attempts precede imports and a failed legacy batch resumes at the confirmed cursor', async t => {
  const server = await backend(t), store = storage(low.slice(0, 45).map(old));
  server.teacher = true;
  server.before = async route => {
    if (route.endsWith('/import') && server.sent('/import').length === 2) return new Response('', { status: 503 });
  };
  const first = page(store, server);
  first.api.record(item(randomUUID()));
  const result = await first.api.flush();
  assert.equal(result.ok, false);
  assert.equal(result.imported, 39, 'one of forty points was already credited as a live attempt');
  assert.equal(result.pending, 0);
  assert.deepEqual(server.calls.slice(0, 2).map(c => c.route), ['/api/recess/session', '/api/recess/answer']);
  const retry = await page(store, server).api.flush();
  assert.equal(retry.imported, 5);
  assert.deepEqual(server.sent('/import').map(c => c.body.rows.length), [40, 5, 5]);
});

test('storage failure is visible while the page retains an answer, and a later retry can recover', async t => {
  const server = await backend(t), store = storage();
  const p = page(store, server, false);
  store.full = true;
  p.api.record(item(randomUUID()));
  const state = await p.api.flush();
  assert.equal(state.ok, false);
  assert.match(state.error, /保留此頁/);
  assert.equal(state.pending, 1);
  assert.equal(store.queued().length, 0);
  store.full = false;
  await p.reconnect();
  assert.equal(p.changes.at(-1).ok, true);
  assert.equal((await server.rows()).length, 1);
});

test('bad replies, corrupt queue records and a broken old ledger remain intact without exposing details', async t => {
  const server = await backend(t), store = storage();
  const first = page(store, server, false);
  first.api.record(item(randomUUID()));
  await first.api.flush();
  const key = store.queued()[0] + '-damaged';
  store.setItem(key, '{');
  server.before = async route => route.endsWith('/answer') ? new Response('{"ok":false,"error":"private"}') : null;
  const retry = page(store, server);
  const state = await retry.api.flush();
  assert.equal(state.ok, false);
  assert.equal(state.pending, 2);
  assert.doesNotMatch(state.error, /private/);
  assert.equal(store.getItem(key), '{');
  server.before = null;
  assert.equal((await retry.api.flush()).pending, 1);
  const broken = storage();
  broken.setItem(historic, 'not JSON');
  server.teacher = true;
  const damaged = await page(broken, server).api.flush();
  assert.equal(damaged.ok, false);
  assert.equal(broken.getItem(historic), 'not JSON');
  assert.equal(server.sent('/import').length, 0);
});

test('expired session refreshes on timed retry, invalid submissions stay local', async t => {
  const server = await backend(t), store = storage();
  const { api, timers } = page(store, server);
  const session = randomUUID();
  for (const fields of [{ studentId: '10131' }, { questionId: 'NA-01-H1' }, { round: 3 }, { selectedIndex: 2 }]) {
    assert.equal(api.record({ ...item(session), ...fields }).ok, false);
  }
  assert.equal(server.calls.length, 0);
  server.before = async route => {
    if (route.endsWith('/answer')) {
      server.before = null;
      return new Response('', { status: 401 });
    }
  };
  api.record(item(session));
  assert.match((await api.flush()).error, /憑證/);
  assert.equal(timers.size, 1);
  const [retry] = timers.keys();
  assert.equal((await retry()).ok, true);
  assert.equal(server.sent('/session').length, 2);
  assert.equal((await server.rows()).length, 1);
});

test('bonus eligibility is synchronous, scoped to a prepared plan, and unavailable offline', async t => {
  const server = await backend(t), store = storage(), play = eligiblePlay(server);
  const p = page(store, server);
  let release, entered;
  const started = new Promise(resolve => { entered = resolve; });
  server.before = async route => {
    if (route.endsWith('/session')) {
      server.before = null;
      entered();
      await new Promise(resolve => { release = resolve; });
    }
  };
  const preparing = p.api.prepare(play.studentId, play.sessionId);
  await started;
  assert.equal(p.api.bonusEligible(play.studentId, play.sessionId, 1, 'chance'), false);
  release();
  assert.equal((await preparing).total, 0);
  assert.deepEqual(publicPlan(p.api, play), play.plan);
  for (const args of [[play.studentId, play.sessionId, 0, 'chance'],
    [play.studentId, play.sessionId, 3, 'chance'], [play.studentId, play.sessionId, '1', 'chance'],
    [play.studentId, play.sessionId, 1, '__proto__'], ['10111', play.sessionId, 1, 'chance'],
    [play.studentId, randomUUID(), 1, 'chance']]) assert.equal(p.api.bonusEligible(...args), false);
  p.context.navigator.onLine = false;
  assert.equal(p.api.bonusEligible(play.studentId, play.sessionId, 1, 'chance'), false);
  assert.deepEqual(publicPlan(page(storage(), server, false).api, play), {
    chance: [false, false], fate: [false, false]
  });
  assert.equal(store.queued().length, 0);
  assert.doesNotMatch(JSON.stringify(p.changes), /bonusPlan|chance|fate|ticket/);
});

test('older or malformed session plans keep ordinary answers working without granting a bonus', async t => {
  const server = await backend(t);
  const plans = [undefined, null, { chance: [true], fate: [true, true] },
    { chance: [true, false], fate: [false, 'true'] }, { chance: [true, false], fate: null }];
  for (const plan of plans) {
    server.after = async (route, response) => {
      if (!route.endsWith('/session')) return response;
      const value = await response.json();
      delete value.bonusPlan;
      if (plan !== undefined) value.bonusPlan = plan;
      return new Response(JSON.stringify(value));
    };
    const p = page(storage(), server), sessionId = randomUUID();
    assert.ok(await p.api.prepare('10110', sessionId));
    assert.deepEqual(publicPlan(p.api, { studentId: '10110', sessionId }), {
      chance: [false, false], fate: [false, false]
    });
    p.api.record(item(sessionId));
    p.api.record(item(sessionId, 2));
    assert.equal((await p.api.flush()).ok, true);
  }
  assert.equal((await server.rows()).length, plans.length * 2);
});

test('reversed stored rounds send both bases first and preserve a lost bonus acknowledgement across reload', async t => {
  const server = await backend(t), store = storage(), play = eligiblePlay(server, 'fate', 2);
  const first = page(store, server, false), extra = bonusItem(play);
  extra.bonus.private_note = 'do not transmit';
  first.api.record(extra);
  first.api.record(item(play.sessionId, 2));
  first.api.record(item(play.sessionId));
  await first.api.flush();
  assert.deepEqual(store.queued().map(key => JSON.parse(store.getItem(key)).round), [3, 2, 1]);
  const savedBonus = JSON.parse(store.getItem(store.queued()[0]));
  assert.deepEqual(savedBonus.bonus, play.bonus);
  assert.doesNotMatch(JSON.stringify(savedBonus), /private_note|ticket|bonusPlan/);
  server.after = async (route, response, init) => {
    if (route.endsWith('/answer') && JSON.parse(init.body).round === 3) throw Error('bonus acknowledgement lost');
    return response;
  };
  const retry = page(store, server);
  assert.equal((await retry.api.flush()).pending, 1);
  assert.deepEqual(server.sent('/answer').map(call => call.body.round), [1, 2, 3]);
  assert.equal((await server.rows()).length, 3);
  assert.equal(store.queued().length, 1);
  assert.deepEqual(JSON.parse(store.getItem(store.queued()[0])), savedBonus);
  server.after = null;
  const restored = page(store, server);
  assert.equal((await restored.api.flush()).ok, true);
  assert.equal(restored.api.summary('10110').total, 3);
  assert.equal((await server.rows()).length, 3);
  assert.deepEqual(server.sent('/answer').slice(-2).map(call => call.body.requestId),
    [savedBonus.requestId, savedBonus.requestId]);
  assert.deepEqual(server.sent('/answer').at(-1).body.bonus, play.bonus);
  assert.deepEqual(publicPlan(restored.api, play), play.plan);
  assert.equal(store.queued().length, 0);
});

test('new base answers take precedence when added during a base POST or a bonus ticket request', async t => {
  for (const duringTicket of [false, true]) {
    const server = await backend(t), play = eligiblePlay(server), p = page(storage(), server);
    if (!duringTicket) await p.api.prepare(play.studentId, play.sessionId);
    let release, entered;
    const started = new Promise(resolve => { entered = resolve; });
    server.before = async route => {
      if (route.endsWith(duringTicket ? '/session' : '/answer')) {
        server.before = null;
        entered();
        await new Promise(resolve => { release = resolve; });
      }
    };
    p.api.record(duringTicket ? bonusItem(play) : item(play.sessionId));
    const flushing = p.api.flush();
    await started;
    if (!duringTicket) p.api.record(bonusItem(play));
    p.api.record(item(play.sessionId, 2));
    if (duringTicket) p.api.record(item(play.sessionId));
    release();
    assert.equal((await flushing).ok, true);
    assert.deepEqual(server.sent('/answer').map(call => call.body.round), [1, 2, 3]);
    assert.equal((await server.rows()).length, 3);
  }
});

test('a rejected base retains its bonus, allows other students to sync, and recovers without losing metadata', async t => {
  const server = await backend(t), store = storage(), play = eligiblePlay(server), p = page(store, server);
  await p.api.prepare(play.studentId, play.sessionId);
  server.before = async (route, init) => {
    const body = init.body && JSON.parse(init.body);
    return route.endsWith('/answer') && body.studentId === play.studentId && body.round === 1
      ? new Response('', { status: 409 }) : null;
  };
  p.api.record(bonusItem(play));
  p.api.record(item(play.sessionId, 2));
  p.api.record(item(play.sessionId));
  p.api.record({ ...item(play.sessionId), studentId: '10111' });
  const result = await p.api.flush();
  assert.equal(result.pending, 2);
  assert.equal(server.sent('/answer').some(call => call.body.round === 3), false);
  assert.equal((await server.rows()).length, 2);
  assert.equal(p.api.summary('10111').total, 1);
  assert.deepEqual(JSON.parse(store.getItem(store.queued().find(key => key.endsWith(':3')))).bonus, play.bonus);
  server.before = null;
  assert.equal((await p.api.flush()).ok, true);
  assert.equal(p.api.summary(play.studentId).total, 3);
  assert.equal((await server.rows()).length, 4);
});

test('expired tickets renew the same bonus plan and keep the active plan during older outbox work', async t => {
  const server = await backend(t), store = storage(), play = eligiblePlay(server), p = page(store, server);
  await p.api.prepare(play.studentId, play.sessionId);
  assert.deepEqual(publicPlan(p.api, play), play.plan);
  for (let i = 0; i < 5; i++) p.api.record(item(randomUUID()));
  assert.equal((await p.api.flush()).ok, true);
  assert.deepEqual(publicPlan(p.api, play), play.plan, 'backlog tickets must not evict the current game plan');
  server.before = async route => {
    if (route.endsWith('/answer')) {
      server.before = null;
      return new Response('', { status: 401 });
    }
  };
  p.api.record(item(play.sessionId));
  p.api.record(item(play.sessionId, 2));
  p.api.record(bonusItem(play));
  assert.match((await p.api.flush()).error, /憑證/);
  assert.equal(p.api.bonusEligible(play.studentId, play.sessionId, 1, 'chance'), false);
  const [retry] = p.timers.keys();
  assert.equal((await retry()).ok, true);
  assert.deepEqual(publicPlan(p.api, play), play.plan);
  assert.equal(server.sent('/session').filter(call => call.body.sessionId === play.sessionId).length, 2);
  assert.equal(p.api.summary(play.studentId).total, 3);
  assert.equal(store.queued().length, 0);
});

test('third-round metadata is validated before entering the outbox and corrupt saved bonuses stay untouched', async t => {
  const server = await backend(t), store = storage(), play = eligiblePlay(server), p = page(store, server, false);
  for (const bonus of [null, undefined, {}, { ...play.bonus, round: 3 }, { ...play.bonus, round: '1' },
    { ...play.bonus, tile: 13 }, { ...play.bonus, tile: '21' }, { ...play.bonus, kind: 'other' }]) {
    assert.equal(p.api.record({ ...item(play.sessionId, 3), bonus }).ok, false);
  }
  assert.equal(p.api.record({ ...item(play.sessionId), bonus: play.bonus }).ok, false);
  assert.equal(store.queued().length, 0);
  p.api.record(bonusItem(play));
  await p.api.flush();
  const key = store.queued()[0], damaged = JSON.parse(store.getItem(key));
  damaged.bonus.tile = 13;
  const raw = JSON.stringify(damaged);
  store.setItem(key, raw);
  const restored = page(store, server);
  const status = await restored.api.flush();
  assert.equal(status.pending, 1);
  assert.match(status.error, /待傳資料無法讀取/);
  assert.equal(store.getItem(key), raw);
  assert.equal(server.calls.length, 0);
});
