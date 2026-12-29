'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');

const script = file => fs.readFileSync(path.join(__dirname, '../public/game', file), 'utf8');
const bank = require('../server/question-bank.json').filter(q => q.level === 'L');

// Use the real legacy registration, point, question and reset handlers. Stand in
// for browser painting and the asynchronous wrapper installed by classroom-online.
function game(options = {}) {
  const nodes = new Map(), data = new Map(), events = [], sessions = [], resultCalls = [], eligibilityCalls = [], sounds = [];
  const canvas = new Proxy({ createLinearGradient: () => ({ addColorStop() {} }) }, {
    get(target, key) { return target[key] || (() => {}); }
  });
  function element(tag) {
    const classes = new Set(), attributes = new Map();
    return {
      tag, children: [], style: {}, dataset: {}, hidden: false, textContent: '',
      classList: {
        add(name) { classes.add(name); }, remove(name) { classes.delete(name); },
        contains(name) { return classes.has(name); },
        toggle(name, on) { if (on) classes.add(name); else classes.delete(name); }
      },
      setAttribute(name, value) { attributes.set(name, String(value)); },
      getAttribute(name) { return attributes.get(name) ?? null; },
      removeAttribute(name) { attributes.delete(name); },
      getContext() { return canvas; }, getAnimations() { return []; },
      replaceWith(node) { nodes.set(node.id, node); },
      insertAdjacentElement(_, node) { nodes.set(node.id, node); },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.append(child); },
      replaceChildren(...children) { this.children = children; },
      querySelectorAll() { return []; }, focus() {}
    };
  }
  function $(id) {
    if (!nodes.has(id)) nodes.set(id, { ...element('div'), id });
    return nodes.get(id);
  }
  const document = {
    body: element('body'), createElement: element, getElementById: $,
    querySelector: selector => $(selector), querySelectorAll: () => []
  };
  // The adapter owns data presentation, not native dialog mechanics. Observe its
  // calls and the exact rendered nodes; results-panel.test.cjs covers native focus.
  const resultPanel = element('dialog'), resultValue = element('dd');
  const resultMessage = element('p'), resultEyebrow = element('p');
  resultMessage.id = 'naResultsMessage';
  resultPanel.open = false;
  resultPanel.querySelector = selector => ({
    '.na-results-stat:last-child dd': resultValue,
    '#naResultsMessage': resultMessage,
    '.na-results-eyebrow': resultEyebrow
  })[selector] || null;
  const results = {
    show(config) {
      assert.equal(this, results, 'The wrapper must retain the result API receiver.');
      resultCalls.push(config);
      resultPanel.open = true;
      resultValue.textContent = config.stats?.[1]?.value || '';
      resultMessage.textContent = config.message || '';
      resultMessage.hidden = !config.message;
      resultPanel.setAttribute('aria-describedby', 'naResultsIdentity' + (config.message ? ' naResultsMessage' : ''));
      document.activeElement = resultPanel;
      return resultPanel;
    },
    isOpen() { return resultPanel.open; },
    reset() { resultPanel.open = false; }
  };
  let subscriber, total = null, classroom = false, retries = 0;
  const context = vm.createContext({
    document, crypto: { randomUUID }, addEventListener() {}, setTimeout() {}, clearTimeout() {},
    navigator: { onLine: options.online !== false },
    localStorage: { getItem: key => data.get(key) ?? null, setItem: (key, value) => data.set(key, value) },
    Image: class { constructor() { this.complete = false; } },
    ASSETS: { sprites: Array.from({ length: 6 }, () => ['a', 'b', 'c', 'd']), scenes: ['land'] },
    BANK: bank, PHOTO: {}, NAVehicleControls: { isClass: () => classroom }, NAResults: results,
    NASound: { play(kind, config) { sounds.push({ kind, ...config }); }, stopAll() {}, mountToggle() {} },
    NARecessSync: options.cloud === false ? undefined : {
      subscribe(callback) { subscriber = callback; callback({ ok: true, pending: 0 }); },
      async prepare(studentId, sessionId) { sessions.push({ studentId, sessionId }); },
      bonusEligible(...args) { eligibilityCalls.push(args); return options.eligible === true; },
      record(event) {
        events.push({ ...event, atAward: context.NAFlashPoints.summary(event.studentId).total });
        subscriber({ syncing: true, pending: 1 });
      },
      summary(studentId) { return total === null ? null : { studentId, total }; },
      async flush() { retries++; }
    }
  });
  context.window = context;
  const run = source => vm.runInContext(source, context);
  run(script('game-feedback.js'));
  run(script('flash-points.js'));
  run(script('legacy-game.js'));
  const legacyConfirm = $('regConfirm').onclick;
  $('regConfirm').onclick = async () => { await Promise.resolve(); legacyConfirm(); };
  run(script('recess-game.js'));
  return {
    $, events, sessions, run, box: $('recessSyncStatus'), retryCount: () => retries, eligibilityCalls, sounds,
    document, resultCalls, resultPanel, resultValue, resultMessage,
    bonusEligible: (...args) => context.NARecessBridge.bonusEligible(...args),
    setOnline(value) { context.navigator.onLine = value; },
    reopenResults() { return context.NAFeedback.showResults(); },
    setClass(value) { classroom = value; document.body.classList.toggle('classroom', value); run('sync()'); },
    async register(seat, trial = false) {
      context.seatNumber = seat;
      context.free = trial;
      run("regGrade=1; regClass=1; regSeat=seatNumber; regCharacter=0; regMode=free?'trial':'points'; renderReg();");
      await $('regConfirm').onclick();
    },
    play(index, right = true) {
      context.q = { ...bank[index], image_assets: [] };
      run('round++; busy=true; seen.add(q.id); showQuestion(q)');
      const selected = right ? bank[index].correct_index : 1 - bank[index].correct_index;
      context.answer(selected);
      return selected;
    },
    report(state, points) { total = points; subscriber(state); }
  };
}

test('the registration flow lists sixth grade seats through 33', async () => {
  const g = game();
  g.$('changeIdentity').onclick();
  g.$('regGrades').children[4].onclick();
  g.$('regClasses').children[0].onclick();
  assert.equal(g.$('regSeats').children.at(-1).textContent, '30');
  g.$('regGrades').children[5].onclick();
  g.$('regClasses').children[2].onclick();
  const seats = g.$('regSeats').children;
  assert.deepEqual(seats.map(button => button.textContent), Array.from({ length: 33 }, (_, i) => String(i + 1).padStart(2, '0')));
  seats.at(-1).onclick();
  g.$('regCharacters').children[0].onclick();
  await g.$('regConfirm').onclick();
  assert.equal(g.sessions[0].studentId, '60333');
});

test('registered recess records both answers after grading and uses a new ID next visit', async () => {
  const g = game();
  assert.equal(g.box.hidden, true);
  await g.register(10);
  assert.equal(g.box.hidden, false);
  assert.equal(g.sessions.length, 1);
  g.play(0);
  g.run('answer(1)'); // double tap while already in feedback
  const wrong = g.play(1, false);
  assert.equal(g.events.length, 2);
  assert.deepEqual(g.events.map(x => x.round), [1, 2]);
  assert.deepEqual(g.events.map(x => x.atAward), [1, 1]);
  assert.equal(g.events[1].selectedIndex, wrong);
  assert.ok(g.events.every(x => x.studentId === '10110' && x.sessionId === g.sessions[0].sessionId));
  assert.ok(g.events.every(x => new Date(x.recordedAt).toISOString() === x.recordedAt));
  g.run('resetGame(false)');
  assert.equal(g.box.hidden, true);
  await g.register(10);
  g.play(2);
  assert.notEqual(g.events[2].sessionId, g.events[0].sessionId);
  assert.equal(g.events[2].atAward, 2);
  assert.equal(g.events[2].round, 1);
});

test('trial, classroom, invalid check-in and an ungranted third round do not submit', async () => {
  const g = game();
  await g.register(0);
  assert.equal(g.sessions.length, 0);
  await g.register(10, true);
  g.play(0);
  assert.equal(g.box.hidden, true);
  g.run('resetGame(false)');
  g.setClass(true);
  await g.register(10);
  g.play(1);
  assert.equal(g.box.hidden, true);
  assert.equal(g.sessions.length, 0);
  g.setClass(false);
  g.run('round=2');
  g.play(2);
  assert.equal(g.events.length, 0);
});

test('changing students before play separates IDs, cloud totals and local totals', async () => {
  const g = game();
  await g.register(10);
  await g.register(11);
  g.play(0);
  assert.equal(g.events[0].studentId, '10111');
  assert.equal(g.events[0].sessionId, g.sessions[1].sessionId);
  assert.notEqual(g.sessions[0].sessionId, g.sessions[1].sessionId);
  const [title, note, retry] = g.box.children;
  assert.equal(note.textContent, '紀錄尚未送出，請稍候。');
  assert.equal(retry.hidden, true);
  g.report({ ok: false, pending: 1, error: '請保留此頁' }, 3);
  assert.equal(retry.hidden, false);
  assert.equal(note.textContent, '紀錄尚未送出，請稍候。');
  assert.equal(g.$('flashPointPanel').children.at(-1).textContent, '請保留此頁');
  await retry.onclick();
  assert.equal(g.retryCount(), 1);
  g.report({ ok: true, pending: 0 }, 4);
  assert.equal(retry.hidden, true);
  assert.equal(title.children[0].textContent, '累積點數');
  assert.equal(title.children[1].textContent, '4 點');
  assert.equal(note.hidden, true);
  assert.equal(g.$('flashTotalPoints').textContent, '1 點');
});

test('unavailable totals stay unknown, while a confirmed zero is displayed as zero', async () => {
  const g = game();
  await g.register(10);
  const [title, note] = g.box.children;
  const [caption, value] = title.children;
  assert.equal(caption.textContent, '點數確認中');
  assert.equal(value.hidden, true);
  assert.equal(value.textContent, '');
  g.report({ ok: true, pending: 0 }, 0);
  assert.equal(caption.textContent, '累積點數');
  assert.equal(value.textContent, '0 點');
  assert.equal(value.hidden, false);
  assert.equal(note.hidden, true);
  g.report({ ok: false, pending: 0, error: '暫時無法取得雲端點數，請先參考本機紀錄。' }, null);
  assert.equal(caption.textContent, '點數確認中');
  assert.equal(value.hidden, true);
  assert.equal(note.textContent, '點數尚未確認，請稍候。');
});

test('a repeated cloud question cannot turn this device new points into official earnings', async () => {
  const g = game();
  await g.register(10);
  // These questions were already credited on another device. The local ledger
  // starts empty and earns two rows; the server total correctly remains five.
  g.report({ ok: true, pending: 0 }, 5);
  g.play(0); g.$('continue').onclick();
  g.play(1); g.$('continue').onclick();
  g.report({ ok: true, pending: 0 }, 5);
  assert.equal(g.$('flashSessionPoints').textContent, '2 點');
  assert.equal(g.$('flashTotalPoints').textContent, '2 點');
  assert.deepEqual(JSON.parse(JSON.stringify(g.resultCalls.at(-1).stats)), [
    { label: '答對', value: '2／2 題' }, { label: '累積點數', value: '5 點' }
  ]);
  assert.equal(g.$('summaryText').textContent, '答對 2／2 題');
  assert.equal(g.resultValue.textContent, '5 點');
});

test('late totals update an open result without showing it again, and never reopen a closed result', async () => {
  const g = game();
  await g.register(10);
  g.play(0); g.$('continue').onclick();
  g.play(1); g.$('continue').onclick();
  assert.equal(g.resultCalls.length, 1);
  assert.equal(g.resultValue.textContent, '確認中');
  const focusedAction = {};
  g.document.activeElement = focusedAction;
  g.resultPanel.scrollTop = 120;
  g.report({ ok: true, pending: 0 }, 2);
  assert.equal(g.resultValue.textContent, '2 點');
  assert.equal(g.resultMessage.hidden, true);
  assert.equal(g.resultPanel.getAttribute('aria-describedby'), 'naResultsIdentity');
  assert.equal(g.resultCalls.length, 1);
  assert.equal(g.document.activeElement, focusedAction);
  assert.equal(g.resultPanel.scrollTop, 120);
  g.resultPanel.open = false;
  g.report({ ok: true, pending: 0 }, 3);
  assert.equal(g.resultPanel.open, false);
  assert.equal(g.resultCalls.length, 1);
  g.reopenResults();
  assert.equal(g.resultCalls.length, 2);
  assert.equal(g.resultValue.textContent, '3 點');
});

test('student screen links to the authorized teacher view instead of exposing the local CSV', () => {
  const link = game().$('localRecord');
  assert.equal(link.tag, 'a');
  assert.equal(link.href, '/teacher/index.html#recess');
  assert.equal(link.onclick, undefined);
});

test('the bonus bridge only accepts valid connected recess events for the current registered game', async () => {
  const g = game({ eligible: true });
  assert.equal(g.bonusEligible('chance', 1, 5), false);
  await g.register(10);
  assert.equal(g.bonusEligible('chance', 1, 5), true);
  assert.deepEqual(g.eligibilityCalls.at(-1), ['10110', g.sessions[0].sessionId, 1, 'chance']);
  for (const args of [['chance', 1, 13], ['fate', 2, 21], ['chance', 3, 5], ['fate', '1', 13],
    ['chance', 1, '5'], ['other', 1, 5]]) assert.equal(g.bonusEligible(...args), false);
  assert.equal(g.eligibilityCalls.length, 1);
  g.setOnline(false);
  assert.equal(g.bonusEligible('fate', 2, 29), false);
  g.setOnline(true);
  g.setClass(true);
  assert.equal(g.bonusEligible('fate', 2, 29), false);
  g.setClass(false);
  g.run('resetGame(false)');
  await g.register(11);
  assert.equal(g.bonusEligible('fate', 2, 29), true);
  assert.deepEqual(g.eligibilityCalls.at(-1), ['10111', g.sessions[1].sessionId, 2, 'fate']);
  assert.notEqual(g.sessions[0].sessionId, g.sessions[1].sessionId);
  g.run('resetGame(false)');
  await g.register(10, true);
  assert.equal(g.bonusEligible('chance', 1, 21), false);
  assert.equal(g.eligibilityCalls.length, 2);
});

test('a missing sync module or unavailable plan keeps two-question play working', async () => {
  for (const options of [{ cloud: false }, { eligible: false }, { eligible: true, online: false }]) {
    const g = game(options);
    await g.register(10);
    g.run('round=1;pos=5');
    assert.equal(g.bonusEligible('chance', 1, 5), false);
    assert.equal(g.run("drawRecessBonus('chance')"), false);
    g.run('round=0');
    g.play(0); g.$('continue').onclick();
    g.play(1); g.$('continue').onclick();
    assert.equal(g.run('phase'), 'finished');
    assert.equal(g.run('NARecessChallenge.state().questionTotal'), 2);
    assert.equal(g.resultCalls.length, 1);
    assert.equal(g.sounds.filter(sound => sound.kind === 'completionApplause').length, 1);
    assert.equal(g.events.length, options.cloud === false ? 0 : 2);
  }
});

for (const [kind, tile, roll] of [['chance', 5, 1], ['fate', 29, 2]]) {
  test(`${kind} bonus records one third question in the same game and finishes with a three-question result`, async () => {
    const g = game({ eligible: true });
    await g.register(10);
    g.report({ ok: true, pending: 0 }, 0);
    g.run(`round=${roll};pos=${tile}`);
    assert.equal(g.run(`drawRecessBonus('${kind}')`), true);
    g.run('round=0');
    g.play(0); g.$('continue').onclick();
    g.play(1, false); g.$('continue').onclick();
    assert.equal(g.run('phase'), 'question');
    assert.equal(g.run('round'), 2);
    assert.equal(g.run('NARecessChallenge.state().questionNumber'), 3);
    assert.equal(g.resultCalls.length, 0, 'the second explanation must lead to the extra question');
    assert.equal(g.sounds.filter(sound => sound.kind === 'completionApplause').length, 0);
    // Granting an additional card during the bonus cannot add a fourth question.
    assert.equal(g.run("drawRecessBonus('chance')"), false);
    g.setOnline(false); // A granted third answer remains recordable for a later sync.
    g.run('answer(current.correct_index)');
    g.run('answer(current.correct_index)');
    assert.equal(g.events.length, 3);
    assert.deepEqual(g.events.map(event => event.round), [1, 2, 3]);
    assert.ok(g.events.every(event => event.sessionId === g.sessions[0].sessionId));
    assert.ok(g.events.slice(0, 2).every(event => !Object.hasOwn(event, 'bonus')));
    assert.deepEqual(JSON.parse(JSON.stringify(g.events[2].bonus)), { kind, round: roll, tile });
    assert.equal(g.events[2].atAward, 2);
    assert.ok(!g.events.slice(0, 2).some(event => event.questionId === g.events[2].questionId));
    g.$('continue').onclick();
    assert.equal(g.run('phase'), 'finished');
    assert.equal(g.run('round'), 2, 'the additional challenge is not a third dice roll');
    assert.equal(g.resultCalls.length, 1);
    assert.equal(g.resultCalls[0].stats[0].value, '2／3 題');
    assert.equal(g.$('summaryText').textContent, '答對 2／3 題');
    assert.equal(g.sounds.filter(sound => sound.kind === 'correct').length, 1,
      'the final correct answer waits for completion applause instead of overlapping a cheer');
    assert.equal(g.sounds.filter(sound => sound.kind === 'completionApplause').length, 1);
    const focused = {};
    g.document.activeElement = focused;
    g.resultPanel.scrollTop = 80;
    g.report({ ok: true, pending: 0 }, 2);
    assert.equal(g.resultValue.textContent, '2 點');
    assert.equal(g.resultCalls.length, 1);
    assert.equal(g.document.activeElement, focused);
    assert.equal(g.resultPanel.scrollTop, 80);
    g.resultPanel.open = false;
    g.report({ ok: true, pending: 0 }, 3);
    assert.equal(g.resultPanel.open, false);
    g.reopenResults();
    assert.equal(g.resultCalls.at(-1).stats[0].value, '2／3 題');
    assert.equal(g.sounds.filter(sound => sound.kind === 'completionApplause').length, 1);
    g.run('resetGame(false)');
    await g.register(10);
    assert.equal(g.run('NARecessChallenge.state().questionTotal'), 2);
  });
}

test('trial bonus answers and classroom questions never enter the recess outbox', async () => {
  const g = game({ eligible: true });
  await g.register(10, true);
  g.run('Math.random=()=>0;round=1;pos=21');
  assert.equal(g.run("drawRecessBonus('chance')"), true);
  g.run('round=0');
  g.play(0); g.$('continue').onclick();
  g.play(1); g.$('continue').onclick();
  g.run('answer(current.correct_index)');
  g.$('continue').onclick();
  assert.equal(g.resultCalls.at(-1).stats[0].value, '3／3 題');
  assert.equal(g.events.length, 0);
  assert.equal(g.sessions.length, 0);
  assert.equal(g.eligibilityCalls.length, 0);
  g.run('resetGame(false)');
  g.setClass(true);
  await g.register(10);
  g.run('round=1;pos=13');
  assert.equal(g.run("drawRecessBonus('fate')"), false);
  g.run('round=0');
  g.play(0);
  assert.equal(g.events.length, 0);
  assert.equal(g.sessions.length, 0);
});
