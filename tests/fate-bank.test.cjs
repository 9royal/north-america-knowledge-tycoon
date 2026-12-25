'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { webcrypto } = require('node:crypto');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const legacySource = read('public/game/legacy-game.js');
const serverSource = read('server/classroom-service.mjs');
const dataContext = vm.createContext({});
vm.runInContext(read('public/game/data.js') + '\nglobalThis.bankData = { BANK, PHOTO };', dataContext);
const { BANK, PHOTO } = plain(dataContext.bankData);
const serverBank = JSON.parse(read('server/question-bank.json'));
const canonical = new Map(BANK.map(q => [q.id, q]));
const originals = new Map(BANK.map(q => [q.id, JSON.stringify(q)]));
const kinds = ['truth', 'image', 'compare', 'taiwan', 'history', 'random'];

function section(source, start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Could not locate production code: ${start}`);
  return source.slice(from, to);
}

// Exercise the production selectors without initializing the browser UI.
function localFate(level) {
  // This canonical-bank check exercises the unchanged free-play category rules.
  // Registered-student historical priority is covered by flash-points-integration.
  const context = vm.createContext({ BANK, PHOTO, level, student: null, trial: true,
    seen: new Set(), pick: items => items[0] });
  vm.runInContext(section(legacySource, 'function pickFlashQuestion(', 'function chooseQuestion(')
    + section(legacySource, 'const FATE=', 'function eventCard(')
    + '\nglobalThis.fate = { FATE, fatePool, chooseFate };', context, { filename: 'legacy-game.js' });
  return { ...context.fate, seen: context.seen };
}

async function onlineFate() {
  // The extracted service functions retain their production economy dependency;
  // load its actual exports instead of replacing the landing guard with a stub.
  const economy = await import('../server/property-economy.mjs');
  const context = vm.createContext({ TextEncoder, crypto: webcrypto, ...economy, ...await import('../server/classroom-cards.mjs'), LEGACY_BANK: JSON.parse(read('server/question-bank-v0.10.json')) });
  const preamble = serverSource.slice(serverSource.indexOf('const DEFAULT_RULES'), serverSource.indexOf('function validateRules('));
  vm.runInContext(preamble
    + section(serverSource, 'async function digest(', 'async function mac(')
    + section(serverSource, 'function safeQuestion(', 'function stateFor(')
    + section(serverSource, 'const pick =', 'async function createRoom(')
    + '\nglobalThis.fate = { makeTurn, publicPending, publicAnswer, answerResult };', context, { filename: 'classroom-service.mjs' });
  return context.fate;
}

for (const level of ['L', 'M', 'H']) {
  test(`${level}: every local fate category returns unchanged canonical BANK questions, including after reuse`, () => {
    const fate = localFate(level);
    assert.deepEqual(Array.from(fate.FATE, event => event.kind), kinds);
    assert.equal(fate.FATE.find(event => event.kind === 'truth').label, '閱讀判斷');

    for (const kind of kinds) {
      fate.seen.clear();
      const pool = Array.from(fate.fatePool(kind));
      assert.ok(pool.length, `${level}/${kind} has no questions`);
      const ids = new Set();
      for (let n = 0; n < pool.length; n++) {
        const question = fate.chooseFate(kind);
        assert.equal(question.level, level);
        assert.strictEqual(question, canonical.get(question.id), `${question.id} was replaced by a derived question`);
        assert.equal(JSON.stringify(question), originals.get(question.id), `${question.id} content was changed`);
        assert.ok(!ids.has(question.id), `${question.id} repeated before the category was exhausted`);
        ids.add(question.id);
      }
      assert.equal(ids.size, pool.length);
      const repeated = fate.chooseFate(kind);
      assert.ok(ids.has(repeated.id));
      assert.strictEqual(repeated, canonical.get(repeated.id));
      assert.equal(JSON.stringify(repeated), originals.get(repeated.id));
    }
  });
}

for (const [level, classId, assetMode] of [['L', 101], ['M', 301], ['H', 701]].flatMap(([level, classId]) => ['individual', 'shared'].map(assetMode => [level, classId, assetMode]))) {
  test(`${level} ${assetMode}: online fate events use canonical question versions, answers and explanations`, async () => {
    const local = localFate(level), online = await onlineFate();
    for (const [index, kind] of kinds.entries()) {
      const personal = assetMode === 'individual';
      const room = { class_id: classId, stage: 1, data: personal ? { assetMode: 'individual' } : {} };
      const group = { ...(personal ? { turnPolicy: 'cyclic-one' } : { pos: 12 }), seen: [], turnIndex: 0, turnsUsed: 0, revision: 0 };
      const player = { id: 'test-player', seat: 1, turnsUsed: 0, ...(personal ? { pos: 12 } : {}) };
      const random = [0, (index + 0.5) / kinds.length, 0];
      await online.makeTurn(room, player, group, 1, serverBank, {
        random: () => {
          assert.ok(random.length, 'Unexpected random draw');
          return random.shift();
        },
        uuid: () => 'test-turn'
      });
      assert.equal(random.length, 0);
      assert.equal(group.pending.fromPos, 12);
      assert.equal(group.pending.rolledPos, 13);
      if (personal) {
        assert.equal(player.pos, 13);
        assert.ok(!Object.hasOwn(group, 'pos'), 'Individual fate travel must not create a shared board position');
      } else {
        assert.equal(group.pos, 13);
        assert.ok(!Object.hasOwn(player, 'pos'), 'Legacy fate travel must keep the shared position');
      }
      assert.equal(group.pending.event.kind, kind);
      assert.equal(group.pending.event.title, local.FATE.find(event => event.kind === kind).label);

      const question = canonical.get(group.pending.questionId);
      assert.ok(question, 'Selected question must exist in the client BANK');
      assert.equal(question.level, level);
      const pending = plain(online.publicPending(room, group.pending, serverBank));
      assert.equal(pending.questionRevision, group.pending.questionRevision);
      assert.deepEqual(plain(room.data.questionSnapshots[pending.questionRevision]), question);
      for (const field of ['id', 'tile_id', 'tile_name', 'passage', 'question', 'options', 'image_assets', 'source']) {
        assert.deepEqual(pending.question[field], question[field], `${question.id}: pending ${field} differs from BANK`);
      }
      for (const field of ['correct_index', 'correct_answer', 'explanation']) {
        assert.ok(!(field in pending.question), 'Answers remain withheld until the student submits');
      }
      const result = plain(online.publicAnswer(room, online.answerResult(serverBank.find(q => q.id === question.id), group.pending, player, question.correct_index, true, 10, false)));
      assert.equal(result.questionRevision, pending.questionRevision);
      assert.deepEqual(result.question, pending.question);
      assert.equal(result.questionText, question.question);
      assert.equal(result.selectedAnswer, question.options[question.correct_index]);
      assert.equal(result.correctIndex, question.correct_index);
      assert.equal(result.correctAnswer, question.correct_answer);
      assert.equal(result.explanation, question.explanation);
      assert.deepEqual(result.zhuyin.correct_answer, question.zhuyin?.correct_answer || null);
      assert.deepEqual(result.zhuyin.explanation, question.zhuyin?.explanation || null);
    }
  });
}
