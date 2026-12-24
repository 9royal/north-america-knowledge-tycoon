'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));

function section(source, start, end) {
  const from = source.indexOf(start);
  const to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, 'Missing production section: ' + start);
  return source.slice(from, to);
}

function fakeDOM() {
  const nodes = new Map();
  let document;
  function element(tag = 'div') {
    const listeners = new Map();
    const classes = new Set();
    const attrs = new Map();
    const node = {
      tagName: tag.toUpperCase(), textContent: '', className: '', id: '',
      hidden: false, disabled: false, children: [], dataset: {}, style: {},
      parentElement: null, isConnected: true,
      classList: {
        add(...names) { names.forEach(name => classes.add(name)); },
        remove(...names) { names.forEach(name => classes.delete(name)); },
        contains(name) { return classes.has(name); },
        toggle(name, enabled) {
          const value = enabled === undefined ? !classes.has(name) : enabled;
          if (value) classes.add(name); else classes.delete(name);
          return value;
        }
      },
      setAttribute(name, value) { attrs.set(name, String(value)); },
      getAttribute(name) { return attrs.has(name) ? attrs.get(name) : null; },
      removeAttribute(name) { attrs.delete(name); },
      append(...children) {
        for (const child of children) {
          if (child.parentElement) child.parentElement.children = child.parentElement.children.filter(n => n !== child);
          this.children.push(child); child.parentElement = this;
        }
      },
      appendChild(child) { this.append(child); return child; },
      prepend(...children) { this.append(...children); this.children = [...children, ...this.children.filter(n => !children.includes(n))]; },
      replaceChildren(...children) { this.children.forEach(n => { n.parentElement = null; }); this.children = []; this.append(...children); },
      remove() {
        if (this.parentElement) this.parentElement.children = this.parentElement.children.filter(n => n !== this);
        this.parentElement = null; this.isConnected = false;
      },
      addEventListener(type, callback) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(callback);
      },
      removeEventListener(type, callback) {
        listeners.set(type, (listeners.get(type) || []).filter(fn => fn !== callback));
      },
      dispatchEvent(event) {
        event.target = event.target || this; event.currentTarget = this;
        for (const callback of listeners.get(event.type) || []) callback.call(this, event);
        return true;
      },
      click() {
        if (this.disabled) return;
        const event = { type: 'click', target: this, isTrusted: true, preventDefault() {}, stopPropagation() {} };
        if (this.onclick) this.onclick(event);
        this.dispatchEvent(event);
      },
      focus() { document.activeElement = this; },
      contains(child) { return child === this || this.children.some(n => n.contains(child)); },
      querySelectorAll(selector) {
        const descendants = this.children.flatMap(n => [n, ...n.querySelectorAll('*')]);
        if (selector === '*') return descendants;
        if (selector.startsWith('#')) return descendants.filter(n => n.id === selector.slice(1));
        if (selector.startsWith('.')) return descendants.filter(n => n.className.split(' ').includes(selector.slice(1)));
        return descendants.filter(n => n.tagName.toLowerCase() === selector.toLowerCase());
      },
      querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
      getAnimations() { return []; },
      animate() { return { cancel() {} }; }
    };
    return node;
  }
  function $(id) {
    if (!nodes.has(id)) {
      const node = element(id === 'viewResults' || id === 'summaryResults' ? 'button' : 'div');
      node.id = id; nodes.set(id, node);
    }
    return nodes.get(id);
  }
  const docEvents = new Map();
  document = {
    body: element('body'), documentElement: element('html'), readyState: 'complete',
    hidden: false, activeElement: null, createElement: element, getElementById: $,
    querySelector(selector) { return selector.startsWith('#') ? $(selector.slice(1)) : $(selector); },
    querySelectorAll() { return []; },
    addEventListener(type, callback) {
      if (!docEvents.has(type)) docEvents.set(type, []);
      docEvents.get(type).push(callback);
    },
    removeEventListener(type, callback) {
      docEvents.set(type, (docEvents.get(type) || []).filter(fn => fn !== callback));
    },
    dispatchEvent(event) { for (const callback of docEvents.get(event.type) || []) callback(event); }
  };
  $('summary').append(element('strong'));
  return { $, document, element };
}

function soundSpy() {
  const calls = [], played = [], keys = new Set();
  const api = {
    unlocks: 0, stops: 0,
    unlock() { this.unlocks++; },
    play(kind, options = {}) {
      calls.push({ kind, ...plain(options) });
      if (options.key && keys.has(options.key)) return false;
      if (options.key) keys.add(options.key);
      played.push({ kind, ...plain(options) });
      return true;
    },
    stopAll() { this.stops++; },
    mountToggle() {}, isMuted() { return false; }
  };
  return { api, calls, played };
}

function feedbackHarness() {
  const dom = fakeDOM(), sound = soundSpy();
  const shows = [];
  let open = false, resetCount = 0;
  const results = {
    show(config) { shows.push(config); open = true; },
    hide() { open = false; },
    reset() { open = false; resetCount++; },
    isOpen() { return open; }
  };
  const context = vm.createContext({
    ...dom, NASound: sound.api, NAResults: results,
    console, setTimeout, clearTimeout
  });
  context.window = context;
  vm.runInContext(read('public/game/game-feedback.js'), context, { filename: 'game-feedback.js' });
  return { ...dom, context, sound, results, shows, get resetCount() { return resetCount; }, feedback: context.NAFeedback };
}

function resultConfig(key = 'flash:1') {
  return {
    key, title: '冒險完成！', stats: [{ label: '答對', value: '2／2' }],
    primaryLabel: '下一位冒險家', onPrimary() {}
  };
}

function legacyHarness() {
  const h = feedbackHarness();
  const { context, $ } = h;
  Object.assign(context, {
    phase: 'feedback', round: 1, score: 1, current: { id: 'q1' }, busy: true,
    student: { id: '10101' }, chars: ['湯姆'], character: 0, trial: false,
    localEarned: 1, storageOK: true, session: 4, level: 'L', answered: true,
    pointSaveFailed: false, flashPointState: null,
    localStorage: {
      getItem() { return JSON.stringify([{ student_id: '10101', question_id: 'q1', points: 1 }]); }
    },
    seen: new Set(['q1']), usedChance: new Set(['event']), usedFate: new Set(['fate']),
    pos: 7, dir: 2, sync() {}, render() {}, openReg() {}
  });
  $('summary').hidden = true; $('overlay').hidden = false;
  const source = read('public/game/legacy-game.js');
  vm.runInContext(read('public/game/flash-points.js'), context, { filename: 'flash-points.js' });
  vm.runInContext(
    section(source, 'let recessBonus=', '\nlet ground=')
    + section(source, 'function refreshFlashPointSummary()', 'function syncFlashPoints()')
    + section(source, "$('continue').onclick=", "$('reset').onclick="),
    context, { filename: 'legacy-game.js' }
  );
  return h;
}

function onlineHarness() {
  const h = feedbackHarness();
  const { context, $, element } = h;
  const notices = [], requests = [], shown = [];
  const question = {
    id: 'same-question', tile_name: '閱讀', passage: '閱讀資訊', question: '哪個答案正確？',
    options: ['甲', '乙'], correct_index: 0, correct_answer: '甲', explanation: '原題解析'
  };
  const pending = {
    id: 'turn-one', playerId: 'student-one', seat: 1, status: 'question',
    questionRevision: 'revision-one', question
  };
  const player = {
    id: 'student-one', seat: 1, coins: 20, answeredThisStage: 3, correctThisStage: 2,
    turnsUsed: 3, vehicle: 'scooter', character: 0
  };
  const state = {
    room: { id: 'room-one', stage: 1, revision: 5, status: 'active', assetMode: 'individual', turnPolicy: 'cyclic-one' },
    player, group: { id: 'group-one', name: '第一組', activePlayerId: player.id,
      members: [player, { id: 'student-two', seat: 2 }], round: 4 },
    pending, lastAnswer: null
  };
  Object.assign(context, {
    remote: state, credential: { token: 'fixture-only' }, connected: true, mutation: false,
    animating: false, answered: false, busy: false, phase: 'ready', current: null,
    session: 5, viewKey: '', heldFeedback: null, dismissedFeedback: '', requestRetry: null,
    displayedQuestionRevision: '', displayedQuestionTurnId: '', refreshes: 0,
    active: () => true, mayAct: () => true, myTurn: () => context.remote.group.activePlayerId === context.remote.player.id,
    uuid: () => 'test-request', turnText: () => '輪到下一位',
    sync() {}, presentEvent() {}, ui: { notice: value => notices.push(value) },
    make(tag, cls, text) { const n = element(tag); n.className = cls || ''; n.textContent = text || ''; return n; },
    write(node, text) { node.textContent = text; },
    showQuestion(q) {
      shown.push(q); context.current = q; context.answered = false;
      context.phase = 'question'; $('overlay').hidden = false;
      $('feedback').replaceChildren();
      $('opts').replaceChildren(...q.options.map((_, index) => {
        const button = element('button'); button.dataset.index = String(index); return button;
      }));
    },
    refreshState() { context.refreshes++; return Promise.resolve(); },
    applyState(next) { context.remote = next; return true; },
    async api(route, options) {
      requests.push({ route, body: plain(options.body) });
      const answer = answerData();
      return { state: { ...context.remote, pending: null, lastAnswer: answer }, lastAnswer: answer };
    }
  });
  function answerData(overrides = {}) {
    return {
      turnId: 'turn-one', playerId: 'student-one', stage: 1, seat: 1,
      question, selectedIndex: 0, correctIndex: 0, correct: true, reward: 10,
      correctAnswer: '甲', explanation: '原題解析', ...overrides
    };
  }
  const source = read('public/game/classroom-online.js');
  const production = section(source, '  const isIndividual =', '  const onlineEntry =')
    + section(source, '  function seatOf(', '  function turnText()')
    + section(source, '  function clearDisplayedQuestion()', '  function presentEvent(')
    + section(source, '  function reconcileView()', '  async function mutate(')
    + section(source, '  async function mutate(', "  $('refreshClass').onclick")
    + section(source, '  answer = function (optionIndex)', '  function leaveRoom()');
  vm.runInContext(production, context, { filename: 'classroom-online.js' });
  return { ...h, notices, requests, shown, answerData };
}

test('results stay closed while collected, open once automatically, and reopen only on an explicit request', () => {
  const h = feedbackHarness(), config = resultConfig();
  h.feedback.setResults(config);
  assert.equal(h.shows.length, 0, 'Collecting current statistics must not cover reading feedback');
  assert.equal(h.$('viewResults').hidden, false);
  assert.equal(h.$('summaryResults').hidden, false);

  h.feedback.setResults(config, { autoOpen: true });
  assert.equal(h.shows.length, 1);
  h.results.hide();
  for (let poll = 0; poll < 3; poll++) h.feedback.setResults({ ...config }, { autoOpen: true });
  assert.equal(h.shows.length, 1, 'An unchanged poll cannot reopen a dismissed result');
  h.$('viewResults').click();
  assert.equal(h.shows.length, 2, 'The visible header button explicitly reopens the result');
  h.results.hide();
  h.$('summaryResults').click();
  assert.equal(h.shows.length, 3, 'The fallback summary button also reopens the result');
});

test('clearing a session hides both result entries and permits a new terminal event', () => {
  const h = feedbackHarness();
  h.feedback.setResults(resultConfig(), { autoOpen: true });
  h.feedback.clearResults();
  assert.equal(h.results.isOpen(), false);
  assert.equal(h.$('viewResults').hidden, true);
  assert.equal(h.$('summaryResults').hidden, true);
  h.feedback.showResults();
  assert.equal(h.shows.length, 1, 'Clearing also removes stale result actions');
  h.feedback.setResults(resultConfig('flash:2'), { autoOpen: true });
  assert.equal(h.shows.length, 2);
});

test('flash opens results only after the second explanation is dismissed', () => {
  const h = legacyHarness();
  h.$('continue').onclick();
  assert.equal(h.context.phase, 'ready');
  assert.equal(h.shows.length, 0);

  Object.assign(h.context, { phase: 'feedback', round: 2, score: 2, busy: true });
  h.$('overlay').hidden = false;
  assert.equal(h.shows.length, 0, 'Answer feedback remains the visible reading step');
  h.$('continue').onclick();
  assert.equal(h.$('overlay').hidden, true);
  assert.equal(h.context.phase, 'finished');
  assert.equal(h.shows.length, 1);
  assert.match(JSON.stringify(h.shows[0]), /2/);
  h.$('continue').onclick();
  assert.equal(h.shows.length, 1, 'An extra continue tap cannot create another result');
});

test('recess completion applauds once for either score and never on result review', () => {
  for (const score of [0, 2]) {
    const h = legacyHarness();
    Object.assign(h.context, { phase: 'feedback', round: 2, score, busy: true });
    assert.equal(h.sound.played.length, 0, 'The explanation is read before applause');
    h.$('continue').onclick();
    assert.deepEqual(h.sound.played.map(item => item.kind), ['completionApplause']);
    h.results.hide();
    h.feedback.showResults();
    h.feedback.setResults(h.shows[0], { autoOpen: true });
    assert.equal(h.sound.played.length, 1, 'Review and totals refresh stay silent');
    h.shows[0].onPrimary();
    assert.equal(h.sound.api.stops, 1, 'Next player stops the old session sounds');
    assert.equal(h.sound.played.at(-1).kind, 'confirm');
    Object.assign(h.context, { phase: 'feedback', round: 2, score: 1, busy: true });
    h.$('continue').onclick();
    assert.equal(h.sound.played.filter(item => item.kind === 'completionApplause').length, 2,
      'A new player receives their own completion applause');
  }
});

test('flash reset stops sounds, clears results, and preserves the next player position when requested', () => {
  const h = legacyHarness();
  h.feedback.setResults(resultConfig(), { autoOpen: true });
  h.context.resetGame(true);
  assert.equal(h.sound.api.stops, 1);
  assert.equal(h.results.isOpen(), false);
  assert.equal(h.$('viewResults').hidden, true);
  assert.equal(h.context.pos, 7);
  assert.equal(h.context.phase, 'setup');
  assert.equal(h.context.round, 0);
  assert.equal(h.context.session, 5);
});

for (const correct of [true, false]) {
  test('online ' + (correct ? 'correct' : 'wrong') + ' sound waits for an accepted server response for the displayed turn', async () => {
    const h = onlineHarness();
    let release;
    h.context.api = () => new Promise(resolve => { release = resolve; });
    h.context.presentQuestion(h.context.remote.pending);
    const sending = h.context.answer(correct ? 0 : 1);
    assert.equal(h.sound.played.length, 0, 'Submitting an option is not yet a scored result');
    const answer = h.answerData({ correct, selectedIndex: correct ? 0 : 1, reward: correct ? 10 : 0 });
    release({ state: { ...h.context.remote, pending: null, lastAnswer: answer }, lastAnswer: answer });
    await sending;
    assert.equal(h.sound.played.length, 1);
    assert.equal(h.sound.played[0].kind, correct ? 'correct' : 'wrong');
    assert.ok(h.sound.played[0].key.includes(answer.turnId));
    assert.equal(h.context.phase, 'feedback');
  });
}

test('answer errors and rejected stale responses never announce correct or wrong', async () => {
  for (const mode of ['network', 'version', 'stale']) {
    const h = onlineHarness();
    h.context.presentQuestion(h.context.remote.pending);
    if (mode === 'stale') h.context.applyState = () => false;
    else h.context.api = async () => {
      throw Object.assign(new Error('Expected fixture failure'), mode === 'network'
        ? { code: 'network' } : { status: 409, code: 'question_version_mismatch' });
    };
    await h.context.answer(0);
    assert.equal(h.sound.played.length, 0, mode);
  }
});

test('a success callback cannot play a result belonging to a different turn, student, or stage', async () => {
  for (const override of [{ turnId: 'older-turn' }, { playerId: 'student-two' }, { stage: 2 }]) {
    const h = onlineHarness();
    h.context.presentQuestion(h.context.remote.pending);
    h.context.api = async () => {
      const answer = h.answerData(override);
      return { state: { ...h.context.remote, pending: null, lastAnswer: answer }, lastAnswer: answer };
    };
    await h.context.answer(0);
    assert.equal(h.sound.played.length, 0, JSON.stringify(override));
  }
});

test('spectator polling and reconnect feedback are readable without playing another student result', () => {
  const h = onlineHarness(), saved = h.answerData({ playerId: 'student-two', seat: 2 });
  h.context.remote = { ...h.context.remote, pending: null, lastAnswer: saved };
  h.context.reconcileView();
  h.context.reconcileView();
  assert.equal(h.context.phase, 'feedback');
  assert.equal(h.$('overlay').hidden, false);
  assert.ok(h.$('opts').children.every(button => button.disabled));
  assert.equal(h.shown.length, 1, 'Unchanged polls preserve the visible explanation');
  assert.equal(h.sound.played.length, 0);
  h.context.viewKey = '';
  h.context.reconcileView();
  assert.equal(h.shown.length, 2, 'Restoring the explanation is allowed');
  assert.equal(h.sound.played.length, 0, 'Restoring history is silent');
});

test('idempotent answer callbacks reuse the sound key while a new turn of the same question gets its own sound', () => {
  const h = onlineHarness();
  let accept;
  h.context.mutate = (route, fields, onSuccess) => { accept = onSuccess; };
  h.context.presentQuestion(h.context.remote.pending);
  h.context.answer(0);
  const answer = h.answerData();
  const response = { state: { ...h.context.remote, pending: null, lastAnswer: answer }, lastAnswer: answer };
  accept(response);
  accept(response);
  assert.equal(h.sound.calls.length, 2, 'Both accepted callbacks reach the sound contract');
  assert.equal(h.sound.calls[0].key, h.sound.calls[1].key, 'Retries must share one deduplication key');
  assert.equal(h.sound.played.length, 1, 'The sound module deduplicates the repeated turn');

  h.context.remote.pending = { ...h.context.remote.pending, id: 'turn-two' };
  h.context.presentQuestion(h.context.remote.pending);
  h.context.answer(0);
  const nextAnswer = h.answerData({ turnId: 'turn-two' });
  accept({ state: { ...h.context.remote, pending: null, lastAnswer: nextAnswer }, lastAnswer: nextAnswer });
  assert.equal(h.sound.played.length, 2, 'A repeated question ID still belongs to a distinct new turn');
  assert.notEqual(h.sound.played[0].key, h.sound.played[1].key);
});

test('terminal classroom results wait for the last explanation, then remain dismissed across polls', () => {
  for (const mode of ['individual-ended', 'shared-complete']) {
    const h = onlineHarness(), saved = h.answerData();
    h.context.remote = {
      ...h.context.remote, pending: null, lastAnswer: saved,
      room: { ...h.context.remote.room,
        status: mode === 'individual-ended' ? 'ended' : 'active',
        assetMode: mode === 'individual-ended' ? 'individual' : 'shared',
        turnPolicy: mode === 'individual-ended' ? 'cyclic-one' : 'two-rounds' },
      group: { ...h.context.remote.group, activePlayerId: null }
    };
    // The production sync handler records the terminal totals before reconcileView.
    h.feedback.setResults(resultConfig('classroom:' + mode));
    h.context.reconcileView();
    h.context.reconcileView();
    assert.equal(h.context.phase, 'feedback', mode);
    assert.equal(h.shows.length, 0, 'The last explanation must remain readable: ' + mode);
    h.$('continue').onclick();
    assert.equal(h.$('overlay').hidden, true, mode);
    assert.equal(h.shows.length, 1, mode);
    h.results.hide();
    h.context.reconcileView();
    h.context.reconcileView();
    assert.equal(h.shows.length, 1, 'A dismissed terminal result cannot reopen on polling: ' + mode);
    assert.equal(h.sound.played.length, 0, 'A terminal poll is silent: ' + mode);
  }
});

test('cyclic personal classrooms do not end after two answers or when the teacher pauses', () => {
  for (const status of ['active', 'paused']) {
    const h = onlineHarness();
    h.context.remote.pending = null;
    h.context.remote.lastAnswer = null;
    h.context.remote.room.status = status;
    h.context.remote.player.turnsUsed = 20;
    h.context.remote.player.answeredThisStage = 20;
    h.feedback.setResults(resultConfig('unused-terminal'));
    h.context.reconcileView();
    assert.equal(h.shows.length, 0, status + ' classrooms must not request a final result');
    assert.equal(h.context.phase, 'ready');
  }
});
