'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const source = read('public/game/classroom-online.js');
const abilitySource = read('public/game/character-abilities.js');

// Reuse the existing UI fixtures without importing/registering their tests.
const fixtureFile = fs.readFileSync(path.join(__dirname, 'classroom-individual-ui.test.cjs'), 'utf8');
const fixtures = new Function('require', '__dirname', fixtureFile.slice(0, fixtureFile.indexOf('\ntest('))
  + '\nreturn { vehicleHarness, attachOnline, state, pending, question, answerData, section, plain };')(require, __dirname);
const { vehicleHarness, attachOnline, state, pending, answerData, section, plain } = fixtures;

function movement(id = 'huck', overrides = {}) {
  return {
    ...pending(), fromPos: 3, rolledPos: 7, finalPos: null, faces: [4], total: 4,
    status: 'ability', question: null, questionRevision: null, event: null,
    ability: { id, name: { tom: '鬼點子', huck: '順流探路', zorro: '俠客迂迴', dorothy: '銀鞋引路' }[id], kind: 'movement', phase: 'choose',
      options: [{ id: 'normal', label: '照原點數前進 4 格', steps: 4, position: 7, faces: [4] },
        { id: 'advance', label: '多前進 2 格，共 6 格', steps: 6, position: 9, faces: [4] }] },
    ...overrides
  };
}
function harness(snapshot = state()) {
  snapshot.room.abilitiesEnabled = snapshot.room.assetMode === 'individual';
  snapshot.player.correctStreak ??= 0;
  snapshot.player.abilityReady ??= false;
  const h = attachOnline(vehicleHarness(), snapshot);
  vm.runInContext(abilitySource, h.context, { filename: 'character-abilities.js' });
  const sounds = [];
  Object.assign(h.context, {
    NASound: { play(kind, options) { sounds.push({ kind, ...options }); } },
    leaveRoom() {},
    openOverlay(title, note) {
      h.$('overlay').hidden = false; h.$('qtitle').textContent = title; h.$('eventNotice').textContent = note;
    }
  });
  vm.runInContext(section(source, '  function reconcileView()', '  async function mutate('), h.context);
  return { ...h, sounds };
}

test('personal ability progress stays separate for duplicate characters and pending effects', () => {
  const s = state(); s.player.character = 0; s.player.correctStreak = 1;
  s.group.members[1].character = 0; s.group.members[1].abilityReady = true;
  const h = harness(s); h.context.sync();
  assert.match(h.$('personalAbility').children[0].textContent, /鬼點子.*1／2/);
  assert.equal(h.$('teamMembers').children[0].children.at(-1).textContent, '連對 1／2');
  assert.equal(h.$('teamMembers').children[1].children.at(-1).textContent, '能力已就緒');
  assert.equal(h.$('coinBalance').textContent, 20);
  s.player.abilityReady = true; h.context.sync();
  assert.match(h.$('personalAbility').children[0].textContent, /能力已就緒/);
  s.pending = movement('tom'); s.player.abilityReady = false;
  h.context.sync();
  assert.match(h.$('personalAbility').children[0].textContent, /這回合能力生效/);
});

test('movement choice is visible after the roll without moving or exposing a question', async () => {
  const s = state(); s.player.character = 1; s.pending = movement();
  const h = harness(s);
  await h.context.animateRoll(s.pending);
  assert.equal(h.context.pos, s.pending.fromPos);
  assert.equal(h.context.phase, 'ability');
  assert.equal(h.context.current, null);
  assert.equal(h.$('qbody').hidden, true);
  assert.equal(h.$('abilityPanel').hidden, false);
  const buttons = h.$('abilityPanel').querySelectorAll('button');
  assert.equal(buttons.length, 2);
  buttons[1].onclick();
  assert.equal(h.context.calls[0].route, '/api/student/ability');
  assert.deepEqual(plain(h.context.calls[0].fields), { turnId: 'turn-test', action: 'choose', choice: 'advance' });
  assert.deepEqual(h.sounds.map(sound => sound.kind), ['roll']);
});

test('Tom chooses exactly one die and reconnect sees both saved results without reroll controls', () => {
  const s = state();
  s.pending = movement('tom', { faces: [2, 4, 5], total: 11, ability: {
    id: 'tom', name: '鬼點子', kind: 'movement', phase: 'choose',
    options: [{ id: 'original', label: '保留原骰點', steps: 11, position: 14, faces: [2, 4, 5] }]
  } });
  const h = harness(s); h.context.presentAbility(s.pending);
  const rerolls = h.$('abilityPanel').querySelectorAll('.abilityReroll');
  assert.equal(rerolls.length, 3);
  rerolls[1].onclick();
  assert.deepEqual(plain(h.context.calls[0].fields), { turnId: 'turn-test', action: 'reroll', dieIndex: 1 });
  s.pending.ability.phase = 'rerolled'; s.pending.ability.reroll = { dieIndex: 1, original: 4, newValue: 6 };
  s.pending.ability.options.push({ id: 'rerolled', label: '使用重擲點數', steps: 13, position: 16, faces: [2, 6, 5] });
  h.context.viewKey = ''; h.context.reconcileView();
  assert.equal(h.$('abilityPanel').querySelectorAll('.abilityReroll').length, 0);
  assert.match(h.$('abilityPanel').querySelector('.abilityRerollResult').textContent, /第 2 顆.*4 點.*6 點/);
  const choices = h.$('abilityPanel').querySelectorAll('.abilityDestination');
  assert.equal(choices.length, 2);
  choices[0].onclick();
  assert.equal(h.context.calls.at(-1).fields.choice, 'original');
  assert.deepEqual(plain(h.context.visibleFaces(s.pending)), [2, 6, 5]);
  assert.deepEqual(s.pending.faces, [2, 4, 5], 'Previewing the reroll never mutates the server faces');
});

test('spectators, paused rooms and disconnected clients cannot send an ability selection', () => {
  for (const block of ['spectator', 'paused', 'offline']) {
    const s = state(); s.pending = movement();
    if (block === 'spectator') { s.pending.playerId = 'two'; s.pending.seat = 2; s.group.activePlayerId = 'two'; }
    if (block === 'paused') s.room.status = 'paused';
    const h = harness(s);
    if (block === 'offline') h.context.connected = false;
    h.context.presentAbility(s.pending);
    const buttons = h.$('abilityPanel').querySelectorAll('button');
    assert.ok(buttons.length && buttons.every(button => button.disabled), block);
    buttons[0].onclick();
    assert.equal(h.context.calls.length, 0, block);
  }
});

test('Zorro animates backwards with signed steps and never rerolls after choosing a route', async () => {
  const s = state(); s.player.character = 2; s.player.pos = 31;
  s.pending = { ...pending(), fromPos: 3, rolledPos: 31, finalPos: 31, faces: [4], total: 4,
    movementSteps: -4, ability: { id: 'zorro', name: '俠客迂迴', kind: 'movement', phase: 'applied' } };
  const h = harness(s), distances = [];
  h.context.ui = { ...h.ui, travel: async (steps, stamp) => { distances.push(steps); return h.ui.travel(steps, stamp); } };
  await h.context.animateAbilityMove(s.pending);
  assert.deepEqual(distances, [-4]);
  assert.equal(h.context.pos, 31);
  assert.equal(h.context.phase, 'question');
  assert.equal(h.sounds.filter(sound => sound.kind === 'roll').length, 0);
  assert.match(h.$('result').textContent, /後退 4 格/);
});

test('Dorothy shows only server-authorized destinations, including the one-step minimum', () => {
  const s = state(); s.player.character = 3;
  s.pending = movement('dorothy', { faces: [1], total: 1, ability: { id: 'dorothy', name: '銀鞋引路', kind: 'movement', phase: 'choose', options: [
    { id: 'normal', label: '前進 1 格', steps: 1, position: 4, faces: [1] },
    { id: 'longer', label: '前進 2 格', steps: 2, position: 5, faces: [1] }
  ] } });
  const h = harness(s); h.context.presentAbility(s.pending);
  const choices = h.$('abilityPanel').querySelectorAll('.abilityDestination');
  assert.equal(choices.length, 2);
  choices[1].onclick(); assert.equal(h.context.calls[0].fields.choice, 'longer');
});

test('Jo first mistake remains the same question without answer disclosure, then sends attempt two', () => {
  const s = state(); s.player.character = 5; s.pending = { ...pending(), ability: { id: 'jo', name: '改寫結局', kind: 'revision', phase: 'active' } };
  const h = harness(s); h.context.presentQuestion(s.pending);
  h.context.answer(0);
  const first = h.context.calls[0];
  const revision = { ...s.pending, status: 'revision', ability: { ...s.pending.ability, phase: 'revision' }, revision: { firstSelectedIndex: 0, firstSelectedAnswer: '甲', attempt: 2 } };
  h.context.remote = { ...s, pending: revision, lastAnswer: { ...answerData(), turnId: 'older-turn' } };
  first.callback({ state: h.context.remote, lastAnswer: null });
  assert.equal(h.context.phase, 'question');
  assert.equal(h.context.heldFeedback, null);
  assert.equal(h.$('feedback').children.length, 0);
  assert.match(h.$('questionAbility').children[0].textContent, /修訂機會/);
  assert.equal(h.$('opts').children[0].disabled, true);
  assert.equal(h.$('opts').children[1].disabled, false);
  assert.ok(h.$('opts').children.every(button => !button.classList.contains('right')));
  assert.equal(h.context.remote.group.activePlayerId, 'one');
  h.context.answer(0); assert.equal(h.context.calls.length, 1, 'An unchanged wrong choice is not sent as a revision');
  h.context.answer(1);
  assert.equal(h.context.calls[1].fields.attempt, 2);
  assert.equal(h.context.calls[1].fields.turnId, first.fields.turnId);
  assert.deepEqual(h.sounds.map(sound => sound.kind), ['wrong']);
  const result = { ...answerData(), correct: false, selectedIndex: 0, correctIndex: 1,
    correctAnswer: '乙', revised: true, revisionSelectedIndex: 1, revisionCorrect: true, reward: 5, revisionReward: 5 };
  h.context.remote = { ...h.context.remote, pending: null, lastAnswer: result,
    group: { ...s.group, activePlayerId: 'two' }, player: { ...s.player, coins: 25, correctStreak: 0 } };
  h.context.calls[1].callback({ state: h.context.remote, lastAnswer: result });
  assert.match(h.$('feedback').children[0].textContent, /修訂答對.*5 幣/);
  assert.match(h.$('feedback').querySelector('.revisionFeedback').textContent, /首次作答.*分別記錄/);
  assert.equal(h.$('roll').disabled, true);
  assert.deepEqual(h.sounds.map(sound => sound.kind), ['wrong', 'correct']);
  assert.notEqual(h.sounds[0].key, h.sounds[1].key);
});

test('saved Jo revision and final feedback reopen silently for an observer', () => {
  const s = state(); s.group.activePlayerId = 'two'; s.group.members[1].character = 5;
  s.pending = { ...pending(), playerId: 'two', seat: 2, status: 'revision', ability: { id: 'jo', name: '改寫結局', kind: 'revision', phase: 'revision' }, revision: { firstSelectedIndex: 0, firstSelectedAnswer: '甲', attempt: 2 } };
  const h = harness(s); h.context.reconcileView();
  assert.ok(h.$('opts').children.every(button => button.disabled));
  assert.match(h.context.viewKey, /:revision$/);
  h.context.answer(1); assert.equal(h.context.calls.length, 0);
  s.pending = null; s.lastAnswer = { ...answerData(), playerId: 'two', seat: 2, correct: false, revised: true, revisionCorrect: false };
  h.context.reconcileView();
  assert.match(h.$('feedback').children[0].textContent, /02 號.*修訂/);
  assert.equal(h.sounds.length, 0);
});

test('Jo zero-value half reward is not mislabeled as a previously rewarded question', () => {
  const h = harness();
  h.context.presentFeedback({ ...answerData(), correct: false, revised: true, revisionCorrect: true, reward: 0, duplicateReward: false });
  assert.match(h.$('feedback').children[0].textContent, /修訂答對.*沒有新增遊戲幣/);
  assert.doesNotMatch(h.$('feedback').children[0].textContent, /已領過/);
  h.context.presentFeedback({ ...answerData(), correct: false, revised: true, revisionCorrect: true, reward: 0, duplicateReward: true });
  assert.match(h.$('feedback').children[0].textContent, /已領過/);
});

test('Anne unavailable evidence preserves the question without claiming it is highlighted', () => {
  const s = state(); s.player.character = 4;
  s.pending = { ...pending(), ability: { id: 'anne', name: '靈光一閃', kind: 'hint', phase: 'unavailable', evidence: [] } };
  const h = harness(s); h.context.presentQuestion(s.pending);
  assert.match(h.$('questionAbility').children[0].textContent, /本題線索尚未更新/);
  assert.doesNotMatch(h.$('questionAbility').children[0].textContent, /亮起/);
  assert.equal(h.context.current.id, s.pending.question.id);
  assert.equal(h.$('opts').children.length, s.pending.question.options.length);
  assert.ok(h.$('opts').children.every(button => !button.disabled));
});

test('teacher cancellation clears the choice panel and ended rooms present results', () => {
  const s = state(); s.pending = movement();
  const h = harness(s); let opens = 0;
  h.context.NAFeedback = { openResultsOnce() { opens++; }, setResults() {} };
  h.context.presentAbility(s.pending);
  s.pending = null; s.lastAnswer = null; s.room.stage = 2;
  h.context.reconcileView();
  assert.equal(h.$('abilityPanel').hidden, true);
  assert.equal(h.$('overlay').hidden, true);
  assert.equal(h.context.phase, 'ready');
  s.room.status = 'ended'; h.context.reconcileView();
  assert.equal(h.$('roll').disabled, true);
  assert.equal(opens, 1);
});

test('ability unlock message uses the completed answer snapshot and does not invent current readiness', () => {
  const h = harness();
  h.context.presentFeedback({ ...answerData(), abilityTriggered: true }, true);
  assert.match(h.$('feedback').querySelector('.abilityUnlocked').textContent, /連續答對兩題.*鬼點子/);
  h.context.remote.player.abilityReady = true;
  h.context.presentFeedback({ ...answerData(), abilityTriggered: false });
  assert.equal(h.$('feedback').querySelector('.abilityUnlocked'), null);
});

// A tiny DOM for the real legacy phonetic renderer and evidence renderer.
function textDOM() {
  const doc = {};
  function node(tag, value = '') {
    const n = { nodeType: tag ? 1 : 3, tagName: tag?.toUpperCase(), ownerDocument: doc, className: '', childNodes: [], parentNode: null };
    let literal = value;
    Object.defineProperty(n, 'textContent', { get() { return n.nodeType === 3 ? literal : n.childNodes.map(child => child.textContent).join(''); }, set(value) {
      if (n.nodeType === 3) literal = String(value); else n.replaceChildren(doc.createTextNode(String(value)));
    } });
    n.classList = { contains: name => n.className.split(' ').includes(name), add(name) { if (!this.contains(name)) n.className = (n.className + ' ' + name).trim(); } };
    n.append = (...items) => items.forEach(child => {
      if (child.parentNode) child.parentNode.childNodes = child.parentNode.childNodes.filter(existing => existing !== child);
      child.parentNode = n; n.childNodes.push(child);
    });
    n.replaceChildren = (...items) => { for (const child of n.childNodes) child.parentNode = null; n.childNodes = []; n.append(...items); };
    n.querySelectorAll = selector => {
      const all = n.childNodes.flatMap(child => [child, ...child.querySelectorAll('*')]);
      return all.filter(child => child.nodeType === 1 && (selector === '*' || (selector[0] === '.' ? child.classList.contains(selector.slice(1)) : child.tagName === selector.toUpperCase())));
    };
    n.querySelector = selector => n.querySelectorAll(selector)[0] || null;
    return n;
  }
  doc.createElement = tag => node(tag);
  doc.createTextNode = text => node(null, text);
  return doc;
}

test('Anne highlights only exact server evidence, treating HTML-looking text as text', () => {
  const document = textDOM(), context = vm.createContext({ document });
  vm.runInContext(abilitySource, context);
  const api = context.NACharacterAbilities, passage = '資料：<img src=x onerror=alert(1)>。真正的線索在這裡。';
  const host = document.createElement('div'); host.textContent = passage;
  assert.equal(api.highlightEvidence(host, passage, ['真正的線索在這裡。']), true);
  assert.equal(host.textContent, passage);
  assert.equal(host.querySelectorAll('mark').length, 1);
  assert.equal(host.querySelector('mark').textContent, '真正的線索在這裡。');
  assert.equal(host.querySelector('img'), null);
  assert.equal(api.highlightEvidence(host, passage, ['不在原文裡的答案']), false);
  assert.deepEqual(plain(api.evidenceRanges('甲甲', ['甲'])), [], 'Ambiguous repeated extracts are not guessed');
});

test('Anne preserves Chinese and zhuyin units while highlighting low-grade evidence', () => {
  const document = textDOM(), context = vm.createContext({ document, level: 'L' });
  vm.runInContext(abilitySource + '\n' + section(read('public/game/legacy-game.js'), 'function makeSpan(', 'function openOverlay('), context);
  const host = document.createElement('div'), passage = '喉音是音樂。';
  const tokens = [
    { text: '喉', zhuyin: 'ㄏㄡˊ' }, { text: '音', zhuyin: 'ㄧㄣ' }, { text: '是', zhuyin: 'ㄕˋ' },
    { text: '音', zhuyin: 'ㄧㄣ' }, { text: '樂', zhuyin: 'ㄩㄝˋ' }, { text: '。', zhuyin: '' }
  ];
  context.write(host, passage, tokens);
  const units = host.querySelectorAll('.unit'), phonetics = units.map(unit => unit.querySelector('.phon').textContent);
  assert.equal(context.NACharacterAbilities.highlightEvidence(host, passage, ['是音樂']), true);
  assert.equal(host.querySelectorAll('.unit').length, units.length);
  assert.deepEqual(units.map(unit => unit.querySelector('.phon').textContent), phonetics);
  assert.deepEqual(units.filter(unit => unit.classList.contains('abilityEvidence')).map(unit => unit.querySelector('.han').textContent), ['是', '音', '樂']);
  assert.deepEqual(host.querySelectorAll('.han').map(han => han.textContent), ['喉', '音', '是', '音', '樂']);
});

test('Anne renderer does not flatten phonetics when passage mapping is invalid', () => {
  const document = textDOM(), context = vm.createContext({ document });
  vm.runInContext(abilitySource, context);
  const host = document.createElement('div'); host.textContent = '現有的不同文字';
  assert.equal(context.NACharacterAbilities.highlightEvidence(host, '題目原文', ['原文']), false);
  assert.equal(host.textContent, '現有的不同文字');
});
