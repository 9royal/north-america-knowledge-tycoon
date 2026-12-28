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
