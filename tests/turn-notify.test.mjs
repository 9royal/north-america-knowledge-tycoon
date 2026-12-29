import test from 'node:test';
import assert from 'node:assert/strict';
import {publishTurn, waitForTurn} from '../server/turn-notify.mjs';

test('old or missing hints stay bounded, an unavailable cache falls back and cancellation stops work', async () => {
  let calls = 0;
  const cache = {match: async () => { calls++; return new Response('10'); }};
  const sleep = async () => {};
  assert.equal(await waitForTurn(cache, 'test', 10, false, null, sleep), 'timeout');
  assert.equal(calls, 37);
  assert.equal(await waitForTurn(cache, 'test', 9, true, null, sleep), 'signal');
  assert.equal(await waitForTurn(cache, 'test', 1, true, {aborted:true}, sleep), 'cancelled');
  assert.equal(calls, 38);
  assert.equal(await waitForTurn({}, 'test', 1, true), 'unavailable');
  await publishTurn({}, 'test', 11);
});

test('a second-in-line seat gets faster late probes without shortening the DB fallback window', async () => {
  for (const next of [false, true]) {
    let elapsed = 0, calls = 0;
    const sleep = async ms => { elapsed += ms; };
    const cache = {match:async () => { calls++; }};
    assert.equal(await waitForTurn(cache, 'test', 1, next, null, sleep), 'timeout');
    assert.ok(calls <= 37);
    assert.ok(elapsed >= (next ? 2496 : 6552));
    if (!next) {
      elapsed = 0;
      cache.match = async () => elapsed >= 5250 ? new Response('2') : undefined;
      assert.equal(await waitForTurn(cache, 'test', 1, false, null, sleep), 'signal');
      assert.ok(elapsed - 5250 <= 98);
    }
  }
});

test('long-reading watch reduces renewals while preserving the same probe budget', async () => {
  let elapsed=0, calls=0;
  const cache={match:async()=>{calls++;}};
  const sleep=async ms=>{elapsed+=ms;};
  assert.equal(await waitForTurn(cache,'test',20,'reading',null,sleep),'timeout');
  assert.equal(calls,37);
  assert.equal(elapsed,3240);
  elapsed=0;
  cache.match=async()=>elapsed>=3100?new Response('21'):undefined;
  assert.equal(await waitForTurn(cache,'test',20,'reading',null,sleep),'signal');
  assert.ok(elapsed-3100<=90);
});
