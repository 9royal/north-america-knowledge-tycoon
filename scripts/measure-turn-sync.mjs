// Synthetic classroom traffic against the actual state handlers and local SQLite.
// The event clock models network RTT; server execution time is measured separately.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { runInNewContext } from 'node:vm';
import { handleApi } from '../server/classroom-service.mjs';
import { createMigratedD1 } from '../tests/helpers/sqlite-d1.mjs';

const migrations = fileURLToPath(new URL('../drizzle/', import.meta.url));
const bank = JSON.parse(await readFile(new URL('../server/question-bank.json', import.meta.url), 'utf8'));
const questionById = new Map(bank.map(question => [question.id, question]));
const frontend = await readFile(new URL('../public/game/classroom-online.js', import.meta.url), 'utf8');
const helpers = frontend.slice(frontend.indexOf('  function currentView('), frontend.indexOf('  function stopPolling('));
const { currentView, pollDelay } = runInNewContext(`${helpers}\n;({ currentView, pollDelay });`);
const end = 120000;
const baseTime = Date.parse('2026-12-25T00:00:00Z');
const serviceOrigin = 'https://sync-benchmark.example';
const vehicleOrder = ['scooter', 'snowmobile', 'jeep'];
const p95 = values => values.slice().sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1];
const round = value => Math.round(value * 10) / 10;

async function run(size, groupCount, adaptive, answerAfterRollMs = 12000) {
  const sqlite = await createMigratedD1(migrations);
  try {
    let clock = 0;
    let seed = 15825;
    const random = () => ((seed = (1664525 * seed + 1013904223) >>> 0) / 2 ** 32);
    const stats = { polls: 0, reads: 0, writes: 0, snapshots: 0, bytes: 0, latencies: [], handler: [] };
    const env = { DB: sqlite, CLASSROOM_SECRET: 'benchmark-only-ephemeral-not-a-live-secret' };
    const options = { now: () => baseTime + clock, random: () => 0, uuid: randomUUID };
    const teacher = { 'oai-authenticated-user-id': 'synthetic-benchmark' };
    async function request(path, body, headers = {}, poll = false) {
      let DB = sqlite;
      if (poll) DB = { prepare(sql) {
        if (sql.startsWith('SELECT')) stats.reads++;
        else stats.writes++;
        return sqlite.prepare(sql);
      } };
      const started = performance.now();
      const response = await handleApi(new Request(serviceOrigin + path, {
        method: body ? 'POST' : 'GET',
        headers: { 'x-na-classroom-version': '15', ...(body ? { 'content-type': 'application/json' } : {}), ...headers },
        ...(body ? { body: JSON.stringify({ requestId: randomUUID(), ...body }) } : {}),
      }), { ...env, DB }, bank, options);
      const json = await response.text();
      const result = JSON.parse(json);
      assert.equal(result.ok, true, result.error?.code);
      if (poll) {
        stats.handler.push(performance.now() - started);
        stats.bytes += Buffer.byteLength(json);
        stats.polls++;
        if (result.state) stats.snapshots++;
      }
      return result;
    }

    const room = (await request('/api/teacher/rooms', {
      title: '同步效能測試', classId: 701, capacity: size, groupCount, economyEnabled: true, cardEdition: adaptive ? 158 : 157,
    }, teacher)).room;
    const clients = new Map();
    for (let seat = 1; seat <= size; seat++) {
      const joined = await request(`/api/rooms/${room.code}/join`, { seat, character: seat % 6 });
      clients.set(joined.state.player.id, { auth: { authorization: `Bearer ${joined.token}` }, state: joined.state, expected: null });
    }
    // Provide mixed vehicles in the isolated fixture without adding unrelated purchase turns.
    const { state_json } = await sqlite.prepare('SELECT state_json FROM classroom_rooms WHERE id = ?').bind(room.id).first();
    const fixture = JSON.parse(state_json);
    for (const player of fixture.players) {
      const index = (player.seat - 1) % vehicleOrder.length;
      player.ownedVehicles = vehicleOrder.slice(0, index + 1);
      player.vehicle = vehicleOrder[index];
      player.diceCount = index + 1;
    }
    await sqlite.prepare('UPDATE classroom_rooms SET state_json = ? WHERE id = ?').bind(JSON.stringify(fixture), room.id).run();
    const { groups } = await request(`/api/teacher/rooms/${room.id}/action`, { action: 'start' }, teacher);
    for (const client of clients.values()) client.state = (await request('/api/student/state', null, client.auth)).state;

    const events = new Map();
    function schedule(at, callback) {
      if (at > end) return;
      if (!events.has(at)) events.set(at, []);
      events.get(at).push(callback);
    }
    async function poll(client, periodic = true) {
      const startedAt = clock;
      const query = adaptive ? `?view=${encodeURIComponent(currentView(client.state))}` : '';
      const result = await request(`/api/student/state${query}`, null, client.auth, true);
      const rtt = 60 + Math.round(random() * 50);
      schedule(startedAt + rtt, () => {
        if (result.state && result.state.room.revision >= client.state.room.revision) client.state = result.state;
        const { state, expected } = client;
        if (expected && state.group.activePlayerId === state.player.id && state.group.turnIndex === expected.turnIndex) {
          stats.latencies.push(clock - expected.at);
          client.expected = null;
        }
        if (periodic) {
          const next = adaptive ? clock + Math.ceil(pollDelay(state, 0, random())) : startedAt + 5000;
          schedule(next, () => poll(client));
        }
      });
    }
    for (const client of clients.values()) schedule(100 + Math.round(random() * 4200), () => poll(client));

    let transitions = 0;
    for (const group of groups) {
      for (let turn = 0; turn < 6; turn++) {
        const actor = clients.get(group.memberIds[turn % group.memberIds.length]);
        const incoming = clients.get(group.memberIds[(turn + 1) % group.memberIds.length]);
        const rollAt = 5000 + turn * 18000;
        let pending;
        schedule(rollAt, async () => {
          const result = await request('/api/student/roll', { diceCount: actor.state.player.diceCount }, actor.auth);
          actor.state = result.state;
          pending = result.state.pending;
          assert.equal(pending.status, 'question');
          if (!adaptive) schedule(clock + 1, () => poll(actor, false));
        });
        schedule(rollAt + answerAfterRollMs, async () => {
          const question = questionById.get(pending.question.id);
          const result = await request('/api/student/answer', {
            turnId: pending.id, questionRevision: pending.questionRevision,
            optionIndex: (question.correct_index + 1) % question.options.length,
          }, actor.auth);
          actor.state = result.state;
          assert.equal(result.state.group.activePlayerId, incoming.state.player.id);
          assert.equal(incoming.expected, null);
          incoming.expected = { turnIndex: result.state.group.turnIndex, at: clock };
          transitions++;
          if (!adaptive) schedule(clock + 1, () => poll(actor, false));
        });
      }
    }
    while (events.size) {
      clock = Math.min(...events.keys());
      const wave = events.get(clock);
      events.delete(clock);
      await Promise.all(wave.map(callback => callback()));
    }
    assert.equal(stats.latencies.length, transitions, 'Each new active seat must retrieve its turn');
    return { students: size, groups: groupCount, policy: adaptive ? 'v0.15.8 adaptive' : 'v0.15.7 fixed 5s', answerAfterRollMs, transitions,
      p95TurnMs: p95(stats.latencies), maxTurnMs: Math.max(...stats.latencies), p95LocalHandlerMs: round(p95(stats.handler)),
      statePolls: stats.polls, selectStatements: stats.reads, updateAttempts: stats.writes,
      fullSnapshots: stats.snapshots, responseKiB: round(stats.bytes / 1024) };
  } finally {
    sqlite.close();
  }
}

const results = [];
for (const [size, groups] of [[6, 1], [15, 3], [31, 6]]) {
  for (const adaptive of [false, true]) results.push(await run(size, groups, adaptive));
}
results.push(await run(31, 6, true, 500));
console.log('120 seconds of simulated classroom activity per row, 60–110 ms modelled RTT. D1 statements are local SQLite calls from state polls only.');
console.table(results);
