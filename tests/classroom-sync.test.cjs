'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');

const source = readFileSync(require.resolve('../public/game/classroom-online.js'), 'utf8');
const scheduler = source.slice(source.indexOf('  function currentView('), source.indexOf('  function seatOf('));

function harness() {
  const timers = new Map();
  const events = new Map();
  let timerId = 0;
  const state = {
    room: { status: 'active', stage: 1, revision: 10 },
    group: { id: 'g2', activePlayerId: 'first', turnIndex: 0, revision: 2, memberIds: ['first', 'next', 'waiting'] },
    player: { id: 'next' }, pending: { status: 'question' },
  };
  const context = {
    AbortController, remote: state, credential: {}, connected: true, mutation: false, polling: false, pollTimer: null, pollFailures: 0,
    connectionError: '', paths: [], refreshes: 0, snapshots: 0, response: { ok: true, unchanged: true },
    get delays() { return [...timers.values()].map(timer => timer.delay); },
    setTimeout(callback, delay) { timers.set(++timerId, { callback, delay }); return timerId; },
    clearTimeout(id) { timers.delete(id); },
    document: { hidden: false, addEventListener(name, callback) { events.set(name, callback); } },
    window: { addEventListener(name, callback) { events.set(name, callback); } },
    active: () => Boolean(context.credential && context.remote),
    async api(path) { context.paths.push(path); if (context.failure) throw context.failure; return context.response; },
    applyState(next) { context.remote = next; context.snapshots++; },
    sync() { context.refreshes++; },
  };
  runInNewContext(scheduler, context);
  return { context, events };
}

test('unchanged polls do not rebuild the board and an unchanged response restores connectivity', async () => {
  const { context } = harness();
  await context.refreshState({ background: true });
  assert.match(context.paths[0], /view=1%3Aactive%3Ag2%3A2$/);
  assert.equal(context.snapshots, 0);
  assert.equal(context.refreshes, 0);
  context.failure = Object.assign(new Error('連線中斷'), { code: 'network' });
  await context.refreshState({ background: true });
  assert.equal(context.connected, false);
  assert.equal(context.refreshes, 1);
  assert.ok(context.delays[0] >= 2000);
  context.failure = null;
  await context.refreshState({ background: true });
  assert.equal(context.connected, true);
  assert.equal(context.refreshes, 2);
  assert.equal(context.snapshots, 0);
  assert.ok(context.delays[0] >= 700 && context.delays[0] < 775);
  context.response = { ok: true, state: context.remote };
  await context.refreshState();
  assert.equal(context.paths.at(-1), '/api/student/state');
  assert.equal(context.snapshots, 1);
});

test('only the expected successor uses the fast answer polling cadence and hidden tabs stop', async () => {
  const { context, events } = harness();
  const state = context.remote;
  assert.equal(context.pollDelay(state, 0, 0), 700);
  assert.equal(context.pollDelay({ ...state, pending: null }, 0, 0), 1200);
  assert.equal(context.pollDelay({ ...state, player: { id: 'waiting' } }, 0, 0), 7400);
  assert.equal(context.pollDelay({ ...state, player: { id: 'first' } }, 0, 0), 4400);
  assert.equal(context.pollDelay({ ...state, room: { ...state.room, actualGroupCount: 16 } }, 0, 0), 1400);
  context.schedulePoll();
  assert.equal(context.delays.length, 1);
  context.document.hidden = true;
  events.get('visibilitychange')();
  assert.equal(context.delays.length, 0);
  await context.refreshState({ background: true });
  assert.equal(context.paths.length, 0);
  context.document.hidden = false;
  await events.get('visibilitychange')();
  assert.equal(context.paths.length, 1);
  assert.equal(context.delays.length, 1);
});

test('only one wait is in flight, hiding cancels it, and a late response cannot replace a resumed board', async () => {
  const {context, events} = harness();
  context.remote.watch = 'test-ticket';
  let finish, signal;
  context.api = (path, options) => new Promise(resolve => {
    assert.equal(options.watch, 'test-ticket');
    signal = options.controller.signal;
    finish = resolve;
  });
  const pending = context.refreshState({background:true});
  assert.equal(context.polling, true);
  context.document.hidden = true;
  events.get('visibilitychange')();
  assert.equal(signal.aborted, true);
  assert.equal(context.polling, false);
  assert.equal(context.delays.length, 0);
  context.document.hidden = false;
  context.api = async () => ({ ok:true, state:context.remote });
  await events.get('visibilitychange')();
  finish({ok:true, state:{room:{status:'ended'}}});
  await pending;
  assert.equal(context.remote.room.status, 'active');
  assert.equal(context.snapshots, 1);
  assert.equal(context.delays.length, 1);
  assert.ok(context.delays[0] >= 25 && context.delays[0] < 65);
  context.api = async () => ({ok:true,unchanged:true,watchOff:true});
  await context.refreshState({background:true});
  assert.ok(context.delays[0] >= 700);
});

test('the active reader staggers one pre-open check and resumes ordinary polling after unlock', () => {
  const {context}=harness();
  let now=0;
  context.performance={now:()=>now};
  const state={...context.remote,player:{id:'first'},reading:{remainingMs:15000,until:15000}};
  assert.equal(context.pollDelay(state,0,0),13750);
  assert.equal(context.pollDelay(state,0,1),14300);
  assert.equal(context.pollDelay(state,1,0),2000);
  now=15000;
  assert.equal(context.pollDelay(state,0,0),4400);
});
