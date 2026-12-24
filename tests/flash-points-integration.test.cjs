'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
const KEY = 'NA_Knowledge_2026_points_v1';
const STUDENT = Object.freeze({ id: '10110', grade: 1, classId: 101, seat: 10 });
const OTHER = Object.freeze({ id: '10111', grade: 1, classId: 101, seat: 11 });

function row(questionId, student = STUDENT) {
  return {
    student_id: student.id, grade: student.grade, class_id: student.classId,
    seat: student.seat, question_id: questionId, points: 1,
    recorded_at: '2026-12-16T01:00:00.000Z'
  };
}

function storageWith(rows = []) {
  const data = new Map([[KEY, JSON.stringify(rows)]]);
  return {
    data, reads: 0, writes: 0, failRead: false, failWrite: false,
    getItem(key) {
      this.reads++;
      if (this.failRead) throw new Error('Fixture read failure');
      return data.has(key) ? data.get(key) : null;
    },
    setItem(key, value) {
      if (this.failWrite) throw new Error('Fixture quota failure');
      this.writes++; data.set(key, String(value));
    }
  };
}

function question(id, tile, level = 'L') {
  return {
    id, tile_id: String(tile).padStart(2, '0'), tile_name: '閱讀 ' + tile,
    level, points: 1, passage: '閱讀資料', question: '哪個答案正確？',
    options: ['答案甲', '答案乙'], correct_index: 0,
    correct_answer: '答案甲', explanation: '資料指出答案甲。',
    image_assets: [], source: 'Isolated test fixture'
  };
}

const BANK = [
  question('L001', 1), question('L002', 1), question('L003', 1),
  question('L004', 2),
  { ...question('L005', 3), passage: '臺灣連線的測試閱讀資料甲。' },
  { ...question('L006', 8), passage: '台灣連線的測試閱讀資料乙。' },
  question('M001', 1, 'M'), question('H001', 1, 'H')
];

// Run the complete production registration, answering and reset handlers. Canvas
// and DOM rendering are lightweight fixtures, not a replacement for browser QA.
function fakeDOM(metrics) {
  const nodes = new Map(), all = [];
  const draw = new Proxy({ createLinearGradient: () => ({ addColorStop() {} }) }, {
    get(target, key) { return key in target ? target[key] : () => {}; }
  });
  function element(tag = 'div') {
    const attributes = new Map(), classes = new Set();
    const node = {
      tagName: tag.toUpperCase(), id: '', textContent: '', className: '',
      innerHTML: '', children: [], hidden: false, disabled: false, checked: false,
      value: '', dataset: {}, style: {}, scrollTop: 0,
      classList: {
        add(...names) { names.forEach(name => classes.add(name)); },
        remove(...names) { names.forEach(name => classes.delete(name)); },
        contains(name) { return classes.has(name) || node.className.split(' ').includes(name); },
        toggle(name, enabled) {
          const value = enabled === undefined ? !this.contains(name) : Boolean(enabled);
          if (value) classes.add(name); else {
            classes.delete(name);
            node.className = node.className.split(' ').filter(item => item !== name).join(' ');
          }
          return value;
        }
      },
      setAttribute(name, value) { attributes.set(name, String(value)); },
      getAttribute(name) { return attributes.get(name) ?? null; },
      append(...children) { this.children.push(...children); },
      appendChild(child) { this.append(child); return child; },
      replaceChildren(...children) { this.children = []; this.textContent = ''; this.append(...children); },
      click() { if (!this.disabled) return this.onclick?.(); },
      getAnimations() { return []; },
      animate() { metrics.animations++; return { cancel() {}, finished: Promise.resolve() }; },
      getContext() { return draw; }, focus() {}, remove() {},
      querySelectorAll(selector) {
        const children = this.children.flatMap(child => [child, ...child.querySelectorAll('*')]);
        if (selector === '*') return children;
        if (selector.startsWith('.')) return children.filter(child => child.classList.contains(selector.slice(1)));
        return children.filter(child => child.tagName.toLowerCase() === selector.toLowerCase());
      }
    };
    all.push(node); return node;
  }
  function $(id) {
    if (!nodes.has(id)) { const node = element(); node.id = id; nodes.set(id, node); }
    return nodes.get(id);
  }
  const document = {
    body: element('body'), createElement: element, getElementById: $,
    querySelector(selector) { return selector.startsWith('#') ? $(selector.slice(1)) : $(selector); },
    querySelectorAll(selector) {
      if (selector.startsWith('.')) return all.filter(node => node.classList.contains(selector.slice(1)));
      return [];
    }
  };
  return { $, document, element };
}

function harness(storage = storageWith(), options = {}) {
  const metrics = { animations: 0, frames: 0, timers: 0 };
  const dom = fakeDOM(metrics), listeners = new Map(), results = [], blobs = [], sounds = [];
  const shownResults = [], playedSounds = [], timers = new Set();
  let clock = 0, timerId = 0, resultsOpen = false, muted = false;
  const math = Object.create(Math);
  math.random = options.random || (() => 0);
  const context = vm.createContext({
    ...dom, localStorage: storage, BANK: options.bank || BANK, PHOTO: {}, Math: math,
    ASSETS: { sprites: Array.from({ length: 6 }, () => ['a', 'b', 'c', 'd']), scenes: ['scene'] },
    Image: class { constructor() { this.complete = false; this.naturalWidth = 0; } },
    console, Blob, performance: { now: () => clock },
    setTimeout(callback) {
      const id = ++timerId;
      if (options.fastAnimations) {
        metrics.timers++; timers.add(id);
        queueMicrotask(() => { if (timers.delete(id)) callback(); });
      }
      return id;
    },
    clearTimeout(id) { timers.delete(id); },
    requestAnimationFrame(callback) {
      metrics.frames++;
      return queueMicrotask(() => { clock += 1000; callback(clock); });
    },
    cancelAnimationFrame() {},
    URL: { createObjectURL(blob) { blobs.push(blob); return 'blob:fixture'; }, revokeObjectURL() {} },
    addEventListener(type, listener) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(listener);
    },
    NAFeedback: { setResults(config) { results.push(config); }, clearResults() {} },
    NASound: {
      play(kind, options) {
        const event = { kind, options }; sounds.push(event);
        if (!muted) playedSounds.push(event);
        return !muted;
      },
      stopAll() {}, mountToggle() {}
    },
    NAResults: {
      show(config) { shownResults.push(config); resultsOpen = true; },
      reset() { resultsOpen = false; },
      isOpen: () => resultsOpen
    },
    alert() {}, confirm: () => true
  });
  context.window = context;
  const run = source => vm.runInContext(source, context);
  vm.runInContext(read('public/game/flash-points.js'), context, { filename: 'flash-points.js' });
  if (options.realFeedback) {
    vm.runInContext(read('public/game/game-feedback.js'), context, { filename: 'game-feedback.js' });
    const feedback = context.NAFeedback;
    context.NAFeedback = Object.freeze({
      ...feedback,
      setResults(config, settings) { results.push(config); return feedback.setResults(config, settings); }
    });
  }
  vm.runInContext(read('public/game/legacy-game.js'), context, { filename: 'legacy-game.js' });
  function signIn(student = STUDENT, trial = false) {
    context.registrationFixture = student;
    context.trialFixture = trial;
    run("regMode=trialFixture?'trial':'points'; regGrade=registrationFixture.grade; regClass=registrationFixture.classId%100; regSeat=registrationFixture.seat; regCharacter=0; renderReg();");
    dom.$('regConfirm').click();
  }
  function answerQuestion(q, correct = true) {
    context.questionFixture = q;
    run('round++; busy=true; showQuestion(questionFixture);');
    context.answer(correct ? q.correct_index : 1 - q.correct_index);
  }
  function state() {
    return plain(run('({student,trial,localEarned,pointSaveFailed,flashPointState,score,round,phase})'));
  }
  function storageEvent(key = KEY) {
    for (const listener of listeners.get('storage') || []) listener({ key });
  }
  return {
    ...dom, context, run, storage, results, blobs, sounds, shownResults, playedSounds, metrics,
    signIn, answerQuestion, state, storageEvent,
    setRandom(value) { math.random = typeof value === 'function' ? value : () => value; },
    setMuted(value) { muted = value; },
    closeResults() { resultsOpen = false; }
  };
}

test('recess final correct answer leaves the celebration to results while a wrong answer still gets feedback', () => {
  for (const lastCorrect of [true, false]) {
    const h = harness();
    h.signIn(STUDENT, true);
    h.answerQuestion(BANK[0], true);
    assert.deepEqual(h.sounds.map(sound => sound.kind), ['correct']);
    h.$('continue').click();
    h.answerQuestion(BANK[1], lastCorrect);
    assert.deepEqual(h.sounds.map(sound => sound.kind), lastCorrect ? ['correct'] : ['correct', 'wrong']);
    assert.equal(h.results.length, 0, 'Final explanation remains until the player continues');
    h.$('continue').click();
    assert.equal(h.results[0].completionSound, 'completionApplause');
  }
});

test('local classroom uses the shared answer handler without suppressing later correct answers', () => {
  const h = harness();
  h.signIn(STUDENT, true);
  h.context.NAVehicleControls = { isClass: () => true };
  for (const q of BANK.slice(0, 3)) h.answerQuestion(q, true);
  assert.deepEqual(h.sounds.map(sound => sound.kind), ['correct', 'correct', 'correct']);
});

function stat(result, label) {
  const found = result.stats.find(item => item.label === label);
  assert.ok(found, 'Missing results statistic: ' + label);
  return found.value;
}

test('the playable entry loads the points module before the game and supplies all visible counters', () => {
  const html = read('public/game/index.html');
  const scripts = Array.from(html.matchAll(/<script\s+src="([^"]+)"/g), match => match[1].split('?')[0]);
  assert.ok(scripts.includes('flash-points.js'));
  assert.ok(scripts.indexOf('flash-points.js') < scripts.indexOf('legacy-game.js'));
  for (const id of ['flashPointPanel', 'flashSessionLabel', 'flashSessionPoints', 'flashTotalPoints', 'flashPointNote']) {
    assert.ok(html.includes('id="' + id + '"'), 'Missing playable DOM counter: ' + id);
  }
  assert.match(html, /本機累積點數/);
});

test('101 class seat 10 sees 2 then 4 across two visits, with each session still showing only 2 new points', () => {
  const storage = storageWith(), h = harness(storage);
  h.signIn();
  assert.equal(h.$('flashSessionPoints').textContent, '0 點');
  assert.equal(h.$('flashTotalPoints').textContent, '0 點');
  for (const q of BANK.slice(0, 2)) {
    h.answerQuestion(q); h.$('continue').click();
  }
  assert.equal(h.$('flashSessionPoints').textContent, '2 點');
  assert.equal(h.$('flashTotalPoints').textContent, '2 點');
  assert.equal(stat(h.results.at(-1), '本機新增點數'), '2 點');
  assert.equal(stat(h.results.at(-1), '本機累積點數'), '2 點');
  const ledger = storage.data.get(KEY);

  h.$('nextPlayer').click();
  assert.equal(h.$('flashPointPanel').hidden, true, 'The next registration does not show the previous student totals');
  assert.equal(storage.data.get(KEY), ledger, 'Reset cannot clear accumulated points');
  h.signIn();
  assert.equal(h.$('flashSessionPoints').textContent, '0 點');
  assert.equal(h.$('flashTotalPoints').textContent, '2 點');
  for (const q of BANK.slice(2, 4)) {
    h.answerQuestion(q); h.$('continue').click();
  }
  assert.equal(h.$('flashSessionPoints').textContent, '2 點');
  assert.equal(h.$('flashTotalPoints').textContent, '4 點');
  assert.equal(stat(h.results.at(-1), '本機新增點數'), '2 點');
  assert.equal(stat(h.results.at(-1), '本機累積點數'), '4 點');

  const reloaded = harness(storage);
  reloaded.signIn();
  assert.equal(reloaded.$('flashSessionPoints').textContent, '0 點');
  assert.equal(reloaded.$('flashTotalPoints').textContent, '4 點');
});

test('changing the registered student cannot inherit the previous student session or lifetime points', () => {
  const h = harness(storageWith([row('L001'), row('L002'), row('L006', OTHER)]));
  h.signIn();
  assert.equal(h.$('flashTotalPoints').textContent, '2 點');
  h.answerQuestion(BANK[2]);
  h.context.resetGame(true);
  h.signIn(OTHER);
  assert.equal(h.state().student.id, OTHER.id);
  assert.equal(h.$('flashSessionPoints').textContent, '0 點');
  assert.equal(h.$('flashTotalPoints').textContent, '1 點');
  h.answerQuestion(BANK[0]);
  assert.equal(h.$('flashTotalPoints').textContent, '2 點');
  assert.equal(h.context.NAFlashPoints.summary(STUDENT.id).total, 3);
});

test('wrong answers, duplicate rewarded questions and repeated answer taps do not inflate earned points', () => {
  const h = harness(storageWith([row('L001')]));
  h.signIn();
  h.answerQuestion(BANK[1], false);
  assert.equal(h.state().score, 0);
  assert.equal(h.$('flashSessionPoints').textContent, '0 點');
  assert.equal(h.$('flashTotalPoints').textContent, '1 點');
  h.$('continue').click();
  h.answerQuestion(BANK[0]);
  h.context.answer(0);
  assert.equal(h.state().score, 1, 'One answer can be accepted only once');
  assert.equal(h.state().localEarned, 0, 'A repeated correct question is still a review answer, not a new reward');
  assert.match(h.$('feedback').children[0].textContent, /已集點/);
  h.$('continue').click();
  assert.equal(stat(h.results.at(-1), '本局答對'), '1／2');
  assert.equal(stat(h.results.at(-1), '本機新增點數'), '0 點');
  assert.equal(stat(h.results.at(-1), '本機累積點數'), '1 點');
  assert.equal(JSON.parse(h.storage.data.get(KEY)).length, 1);
});

test('new visits prefer uncredited questions within the requested tile and never escape an exhausted tile or destination filter', () => {
  const h = harness(storageWith([row('L001')]));
  h.signIn();
  assert.equal(h.context.chooseQuestion(1).id, 'L002');
  assert.equal(h.context.chooseQuestion(1).id, 'L003', 'Avoid repeating a question already seen in this visit');

  const exhaustedTile = harness(storageWith(BANK.slice(0, 3).map(q => row(q.id))));
  exhaustedTile.signIn();
  const picked = exhaustedTile.context.chooseQuestion(1);
  assert.equal(picked.id, 'L001', 'A fully credited tile still asks a question belonging to that tile');
  assert.equal(picked.tile_id, '01');
  assert.equal(picked.level, 'L');
  assert.strictEqual(picked, BANK[0], 'Selection must not rewrite the original question');
  assert.equal(exhaustedTile.context.chooseQuestion(1).id, 'L002', 'Reviews retain the original unseen-first rule');

  const destination = harness(storageWith([row('L006')]));
  destination.signIn();
  const destinationQuestion = destination.context.chooseQuestion(null, [8, 16, 24]);
  assert.equal(destinationQuestion.id, 'L006', 'Chance destination filters are not widened to seek a fresh reward');
  assert.ok([8, 16, 24].includes(Number(destinationQuestion.tile_id)));
});

test('an exhausted fate category retains its own questions rather than switching to another theme', () => {
  const h = harness(storageWith([row('L004')]));
  h.signIn();
  const picked = h.context.chooseFate('history');
  assert.equal(picked.id, 'L004', 'An exhausted history category remains a history question');
  assert.strictEqual(picked, BANK[3]);
  assert.equal(picked.level, 'L');
});

test('Taiwan-link fate prefers fresh Taiwan questions and stays in the theme after all its questions were credited', () => {
  const partial = harness(storageWith([row('L005')]));
  partial.signIn();
  assert.equal(partial.context.chooseFate('taiwan').id, 'L006', 'Prefer the uncredited question within the Taiwan pool');

  const completed = harness(storageWith([row('L005'), row('L006')]));
  completed.signIn();
  const pool = completed.context.fatePool('taiwan');
  assert.equal(pool.length, 2, 'The fixture must contain a real Taiwan pool rather than the all-question fallback');
  const seen = new Set();
  for (let n = 0; n < pool.length; n++) {
    const picked = completed.context.chooseFate('taiwan');
    assert.ok(['L005', 'L006'].includes(picked.id));
    assert.match(picked.passage + ' ' + picked.question, /臺灣|台灣/);
    assert.strictEqual(picked, BANK.find(q => q.id === picked.id));
    assert.equal(seen.has(picked.id), false, 'Review all questions in the theme before repeating');
    seen.add(picked.id);
  }
  assert.match(completed.context.chooseFate('taiwan').passage, /臺灣|台灣/, 'Even after reuse, the Taiwan-link card retains its topic');
});

test('when all level questions were credited, reviews still play without awarding points a second time', () => {
  const h = harness(storageWith(BANK.filter(q => q.level === 'L').map(q => row(q.id))));
  h.signIn();
  const a = h.context.chooseQuestion(1), b = h.context.chooseQuestion(1);
  assert.notEqual(a.id, b.id, 'Review selection should still avoid current-visit repeats');
  for (const q of [a, b]) { h.answerQuestion(q); h.$('continue').click(); }
  assert.equal(h.$('flashSessionPoints').textContent, '0 點');
  assert.equal(h.$('flashTotalPoints').textContent, '6 點');
  assert.equal(stat(h.results.at(-1), '本局答對'), '2／2');
});

test('corrupt or unreadable storage reports an unknown total and is never replaced with an empty ledger', () => {
  const h = harness(storageWith([row('L001')]));
  h.signIn();
  h.storage.data.set(KEY, '{broken');
  h.storageEvent();
  assert.equal(h.$('flashTotalPoints').textContent, '暫時無法讀取');
  assert.match(h.$('flashPointNote').textContent, /讀取失敗/);
  assert.equal(h.$('flashPointPanel').classList.contains('pointWarning'), true);
  h.answerQuestion(BANK[1]);
  assert.equal(h.state().localEarned, 0);
  assert.equal(h.storage.data.get(KEY), '{broken');
  assert.match(h.$('feedback').children[0].textContent, /入帳失敗/);
  h.context.resetGame(false);
  h.signIn();
  assert.equal(h.$('registration').hidden, false);
  assert.match(h.$('regWarning').textContent, /儲存不可用/);
  assert.equal(h.storage.data.get(KEY), '{broken');

  const blocked = harness(storageWith([row('L001')]));
  blocked.signIn();
  blocked.storage.failRead = true;
  blocked.storageEvent();
  assert.equal(blocked.$('flashTotalPoints').textContent, '暫時無法讀取');
});

test('a failed write retains the stored total and a visible warning even after a successful read or later save', () => {
  const h = harness(storageWith([row('L001')]));
  h.signIn();
  h.storage.failWrite = true;
  h.answerQuestion(BANK[1]);
  assert.equal(h.state().score, 1);
  assert.equal(h.state().localEarned, 0);
  assert.equal(h.state().pointSaveFailed, true);
  assert.equal(h.$('flashTotalPoints').textContent, '1 點');
  assert.match(h.$('flashPointNote').textContent, /未存入/);
  h.context.readLedger(); h.context.sync();
  assert.match(h.$('flashPointNote').textContent, /未存入/, 'A later read cannot erase an earlier write failure');
  h.$('continue').click();
  h.storage.failWrite = false;
  h.answerQuestion(BANK[2]); h.$('continue').click();
  assert.equal(stat(h.results.at(-1), '本機新增點數'), '1 點');
  assert.equal(stat(h.results.at(-1), '本機累積點數'), '2 點');
  assert.match(h.results.at(-1).message, /未能儲存/);
  assert.match(h.$('flashPointNote').textContent, /未存入/);
});

test('free play shows correct answers and no collection while making no point-storage reads or writes', () => {
  const h = harness(storageWith([row('L001')]));
  h.storage.failRead = h.storage.failWrite = true;
  const before = { reads: h.storage.reads, writes: h.storage.writes };
  h.signIn(STUDENT, true);
  assert.equal(h.$('flashPointPanel').hidden, false);
  assert.equal(h.$('flashSessionLabel').textContent, '本局答對');
  assert.equal(h.$('flashTotalPoints').textContent, '不集點');
  assert.equal(h.context.chooseQuestion(1).id, 'L001', 'Free play retains the original category choice');
  for (const q of BANK.slice(0, 2)) { h.answerQuestion(q); h.$('continue').click(); }
  assert.equal(h.$('flashSessionPoints').textContent, '2 題');
  assert.equal(stat(h.results.at(-1), '試玩得分'), '2 分');
  assert.deepEqual({ reads: h.storage.reads, writes: h.storage.writes }, before);
  assert.equal(h.state().pointSaveFailed, false);
});

test('switching to the classroom hides flash counters and leaves flash storage and category rules untouched', () => {
  const h = harness(storageWith([row('L001')]));
  h.signIn();
  const vehicle = read('public/game/vehicle-ui.js');
  const start = vehicle.indexOf('  function updateModeUI()');
  const end = vehicle.indexOf('  renderReg = function', start);
  assert.ok(start >= 0 && end > start);
  h.context.classroomFixture = true;
  h.context.isClass = () => h.context.classroomFixture;
  vm.runInContext(vehicle.slice(start, end), h.context, { filename: 'vehicle-ui.js' });
  h.context.updateModeUI();
  assert.equal(h.$('flashPointPanel').hidden, true);
  const before = { bytes: h.storage.data.get(KEY), reads: h.storage.reads, writes: h.storage.writes };
  assert.equal(h.context.recordPoint(BANK[1]), 'classroom');
  assert.equal(h.context.refreshFlashPointSummary(), null);
  assert.equal(h.context.chooseQuestion(1).id, 'L001');
  h.storageEvent();
  assert.equal(h.$('flashPointPanel').hidden, true);
  assert.equal(h.storage.data.get(KEY), before.bytes);
  assert.equal(h.storage.reads, before.reads);
  assert.equal(h.storage.writes, before.writes);

  h.context.classroomFixture = false;
  h.context.updateModeUI();
  assert.equal(h.$('flashPointPanel').hidden, false);
  assert.equal(h.$('flashTotalPoints').textContent, '1 點');
});

test('a storage update refreshes the same student total without changing points earned in the current visit', () => {
  const h = harness(storageWith([row('L001')]));
  h.signIn();
  h.answerQuestion(BANK[1]);
  const rows = JSON.parse(h.storage.data.get(KEY));
  rows.push(row('L003')); h.storage.data.set(KEY, JSON.stringify(rows));
  h.storageEvent('unrelated-preference');
  assert.equal(h.$('flashTotalPoints').textContent, '2 點');
  h.storageEvent();
  assert.equal(h.$('flashTotalPoints').textContent, '3 點');
  assert.equal(h.$('flashSessionPoints').textContent, '1 點');
});

test('CSV exports agree with the displayed per-student total even when old rows contain a duplicate', async () => {
  const h = harness(storageWith([row('L001'), row('L001'), row('L002'), row('L001', OTHER)]));
  h.signIn();
  assert.equal(h.$('flashTotalPoints').textContent, '2 點');
  h.$('localRecord').click();
  assert.equal(h.blobs.length, 1);
  const csv = await h.blobs[0].text();
  assert.match(csv, /10110,2\r\n10111,1$/);
});

const ORIGINAL_BANK = JSON.parse(read('server/question-bank.json'));
const challenge = h => plain(h.context.NARecessChallenge.state());
const soundCount = (h, kind) => h.sounds.filter(sound => sound.kind === kind).length;

async function rollAndRead(h) {
  await h.$('roll').click();
  if (h.state().phase === 'event') {
    const choices = h.$('eventChoice').children;
    assert.ok(choices.length, 'The event must offer an action after its flip completes');
    await choices[0].click();
  }
  assert.equal(h.state().phase, 'question');
  return h.run('current');
}

function answerCurrent(h, correct = true) {
  const q = h.run('current');
  const index = correct ? q.correct_index : (q.correct_index + 1) % q.options.length;
  h.context.answer(index);
  return q;
}

for (const kind of ['chance', 'fate']) {
  for (const [grade, level] of [[1, 'L'], [3, 'M'], [7, 'H']]) {
    test(`${kind} bonus plays the original ${level} third question after exactly two dice rolls`, async () => {
      const h = harness(storageWith(), { bank: ORIGINAL_BANK, fastAnimations: true, realFeedback: true });
      const student = { id: `${grade}0110`, grade, classId: grade * 100 + 1, seat: 10 };
      const beforeBank = JSON.stringify(ORIGINAL_BANK), eligibilityCalls = [];
      const trial = level === 'M';
      h.context.NARecessBridge = {
        bonusEligible(...args) { eligibilityCalls.push(args); return true; }
      };
      h.signIn(student, trial);
      assert.deepEqual(challenge(h), { questionNumber: 0, questionTotal: 2, bonusActive: false, bonus: null });
      h.run(`pos=${kind === 'chance' ? 4 : 12};`);

      await h.$('roll').click();
      assert.equal(h.state().phase, 'event', 'Eligibility is drawn through the actual arrival handler');
      assert.equal(h.$('eventChoice').children[0].textContent, '繼續挑戰');
      assert.equal(challenge(h).questionNumber, 1);
      assert.equal(challenge(h).questionTotal, 3);
      assert.deepEqual(challenge(h).bonus, { kind, round: 1, tile: kind === 'chance' ? 5 : 13 });
      assert.deepEqual(eligibilityCalls, trial ? [] : [[kind, 1, kind === 'chance' ? 5 : 13]]);
      const afterArrival = { ...h.metrics };
      await h.$('eventChoice').children[0].click();
      assert.deepEqual(h.metrics, afterArrival, 'A bonus card starts the ordinary question without another move');
      const first = answerCurrent(h);
      h.$('continue').click();
      assert.equal(h.state().phase, 'ready');
      assert.equal(h.$('roll').disabled, false);
      const second = await rollAndRead(h);
      answerCurrent(h);
      assert.equal(soundCount(h, 'correct'), 2, 'The second ordinary answer still receives a cheer when a bonus remains');
      assert.equal(h.$('continue').textContent, '加碼挑戰');
      assert.equal(h.results.length, 0, 'The second explanation does not prematurely finish a bonus visit');
      assert.equal(soundCount(h, 'completionApplause'), 0);
      const beforeBonus = plain(h.run('({round,pos,usedChance:[...usedChance],usedFate:[...usedFate]})'));
      const beforeAnimations = { ...h.metrics }, beforeRolls = soundCount(h, 'roll');

      h.$('continue').click();
      const third = h.run('current');
      assert.equal(h.state().phase, 'question');
      assert.equal(challenge(h).questionNumber, 3);
      assert.equal(challenge(h).questionTotal, 3);
      assert.equal(challenge(h).bonusActive, true);
      assert.equal(h.context.recessIsFinalQuestion(), true);
      assert.equal(third.level, level);
      assert.strictEqual(third, ORIGINAL_BANK.find(q => q.id === third.id), 'The bonus uses the unchanged authoritative question object');
      assert.equal(new Set([first.id, second.id, third.id]).size, 3, 'The bonus cannot repeat either question already seen this visit');
      assert.deepEqual(plain(h.run('({round,pos,usedChance:[...usedChance],usedFate:[...usedFate]})')), beforeBonus);
      assert.deepEqual(h.metrics, beforeAnimations, 'Starting the bonus schedules no dice, tile movement or card animation');
      assert.equal(beforeRolls, 2);
      assert.equal(soundCount(h, 'roll'), 2);
      assert.equal(h.$('roll').disabled, true);
      await h.$('roll').click();
      assert.strictEqual(h.run('current'), third, 'A disabled third roll cannot replace the bonus question');
      h.$('continue').click();
      assert.strictEqual(h.run('current'), third, 'A repeated continue tap cannot skip an unanswered bonus question');
      assert.match(h.$('qmeta').textContent, /第 3／3 題/);
      answerCurrent(h);
      assert.equal(soundCount(h, 'correct'), 2, 'The final correct answer leaves celebration to the results');
      assert.equal(soundCount(h, 'completionApplause'), 0, 'Keep the final explanation visible before applauding');
      assert.equal(h.$('continue').textContent, '查看本局結果');
      h.$('continue').click();
      assert.equal(h.state().phase, 'finished');
      assert.equal(h.state().round, 2);
      assert.equal(stat(h.results.at(-1), trial ? '答對題數' : '本局答對'), '3／3');
      if (!trial) {
        assert.equal(stat(h.results.at(-1), '本機新增點數'), '3 點');
        assert.equal(h.context.NAFlashPoints.summary(student.id).total, 3);
      }
      assert.equal(h.shownResults.length, 1);
      assert.equal(soundCount(h, 'completionApplause'), 1);
      h.$('continue').click();
      assert.equal(h.shownResults.length, 1, 'A repeated continue tap cannot open another results session');
      h.closeResults();
      h.context.NAFeedback.setResults(h.results[0], { autoOpen: true });
      assert.equal(h.shownResults.length, 1, 'A same-session refresh cannot reopen a dismissed result');
      h.$('viewResults').click();
      assert.equal(h.shownResults.length, 2);
      assert.equal(soundCount(h, 'completionApplause'), 1, 'Reviewing the results never repeats applause');
      assert.equal(JSON.stringify(ORIGINAL_BANK), beforeBank, 'The complete authoritative bank remains unchanged');
    });
  }
}

test('trial bonus boundaries are one in seven for each event and remain limited to the two ordinary rolls', () => {
  for (const kind of ['chance', 'fate']) {
    for (const random of [0, 1 / 7 - Number.EPSILON, 1 / 7, 0.999999]) {
      const h = harness();
      h.signIn(STUDENT, true);
      h.run(`round=1;pos=${kind === 'chance' ? 5 : 13};`);
      h.setRandom(random);
      assert.equal(h.context.drawRecessBonus(kind), random < 1 / 7, `${kind} threshold at ${random}`);
      assert.equal(challenge(h).questionTotal, random < 1 / 7 ? 3 : 2);
    }
    for (const round of [0, 3, 4]) {
      const h = harness();
      h.signIn(STUDENT, true);
      h.run(`round=${round};pos=5;`);
      let randomCalls = 0;
      h.setRandom(() => { randomCalls++; return 0; });
      assert.equal(h.context.drawRecessBonus(kind), false);
      assert.equal(randomCalls, 0, 'Invalid rounds do not even draw a bonus chance');
      assert.equal(challenge(h).bonus, null);
    }
  }
});

test('registered eligibility is authoritative and can first grant a bonus on the second ordinary roll', async () => {
  for (const kind of ['chance', 'fate']) {
    const h = harness(storageWith(), { bank: ORIGINAL_BANK, fastAnimations: true });
    const eligibilityCalls = [];
    h.signIn();
    await rollAndRead(h);
    assert.equal(challenge(h).bonus, null, 'An ordinary knowledge tile cannot grant a bonus');
    answerCurrent(h); h.$('continue').click();
    h.context.NARecessBridge = {
      bonusEligible(...args) { eligibilityCalls.push(args); return args[1] === 2; }
    };
    h.run(`pos=${kind === 'chance' ? 4 : 12};`);
    await rollAndRead(h);
    assert.deepEqual(eligibilityCalls, [[kind, 2, kind === 'chance' ? 5 : 13]]);
    assert.equal(challenge(h).bonus.round, 2);
    answerCurrent(h);
    assert.equal(soundCount(h, 'correct'), 2);
    h.$('continue').click();
    assert.equal(challenge(h).questionNumber, 3);
    assert.equal(h.state().round, 2);
  }

  for (const eligible of [false, undefined]) {
    const h = harness();
    h.signIn(); h.run('round=1;pos=5;');
    if (eligible === false) h.context.NARecessBridge = { bonusEligible: () => false };
    let randomCalls = 0;
    h.setRandom(() => { randomCalls++; return 0; });
    assert.equal(h.context.drawRecessBonus('chance'), false);
    assert.equal(challenge(h).bonus, null);
    assert.equal(randomCalls, 0, 'Registered visits never replace absent or denied eligibility with a local random grant');
  }
});

test('a chance grant followed by a fate tile still produces exactly one additional question', async () => {
  const h = harness(storageWith(), { bank: ORIGINAL_BANK, fastAnimations: true, realFeedback: true });
  const calls = [];
  h.context.NARecessBridge = { bonusEligible(...args) { calls.push(args); return true; } };
  h.signIn(); h.run('pos=4;');
  const first = await rollAndRead(h);
  answerCurrent(h); h.$('continue').click();
  const granted = challenge(h).bonus;
  h.run('pos=12;');
  const second = await rollAndRead(h);
  assert.deepEqual(calls, [['chance', 1, 5]], 'A granted visit cannot draw a second eligibility from the other deck');
  assert.deepEqual(challenge(h).bonus, granted);
  assert.equal(h.run('usedFate.size'), 1, 'The later event retains its ordinary fate-card behavior');
  answerCurrent(h); h.$('continue').click();
  const third = h.run('current');
  assert.equal(new Set([first.id, second.id, third.id]).size, 3);
  answerCurrent(h); h.$('continue').click();
  assert.equal(challenge(h).questionTotal, 3);
  assert.equal(h.state().score, 3);
  assert.equal(h.state().round, 2);
  assert.equal(soundCount(h, 'roll'), 2);
  assert.equal(soundCount(h, 'completionApplause'), 1);
});

test('a previously rewarded bonus question is a review, and double answers do not add a point or an extra result', async () => {
  const credited = BANK.filter(q => q.level === 'L').map(q => row(q.id));
  const storage = storageWith(credited), h = harness(storage, { fastAnimations: true, realFeedback: true });
  h.context.NARecessBridge = { bonusEligible: () => true };
  h.signIn(); h.run('pos=4;');
  await rollAndRead(h); answerCurrent(h); h.$('continue').click();
  await rollAndRead(h); answerCurrent(h); h.$('continue').click();
  const third = answerCurrent(h);
  h.context.answer(third.correct_index);
  assert.equal(h.state().score, 3);
  assert.equal(h.state().localEarned, 0);
  assert.match(h.$('feedback').children[0].textContent, /此題已集點/);
  h.$('continue').click(); h.$('continue').click();
  assert.equal(stat(h.results[0], '本局答對'), '3／3');
  assert.equal(stat(h.results[0], '本機新增點數'), '0 點');
  assert.equal(stat(h.results[0], '本機累積點數'), '6 點');
  assert.deepEqual(JSON.parse(storage.data.get(KEY)), credited);
  assert.equal(h.results.length, 1);
  assert.equal(soundCount(h, 'completionApplause'), 1);
});

test('an incorrect bonus keeps its gentle feedback and muted completion never plays later when results are reviewed', async () => {
  for (const muted of [false, true]) {
    const h = harness(storageWith(), { fastAnimations: true, realFeedback: true });
    h.signIn(STUDENT, true); h.run('pos=12;');
    await rollAndRead(h); answerCurrent(h); h.$('continue').click();
    await rollAndRead(h); answerCurrent(h); h.$('continue').click();
    h.setMuted(muted);
    answerCurrent(h, false);
    assert.equal(soundCount(h, 'wrong'), 1);
    assert.equal(soundCount(h, 'correct'), 2);
    assert.equal(soundCount(h, 'completionApplause'), 0);
    assert.equal(h.results.length, 0);
    h.$('continue').click();
    assert.equal(stat(h.results[0], '答對題數'), '2／3');
    assert.equal(soundCount(h, 'completionApplause'), 1, 'Finishing is celebrated even when the bonus answer was incorrect');
    assert.equal(h.playedSounds.filter(sound => sound.kind === 'completionApplause').length, muted ? 0 : 1);
    h.setMuted(false); h.closeResults(); h.$('viewResults').click();
    h.context.NAFeedback.setResults(h.results[0], { autoOpen: true });
    assert.equal(soundCount(h, 'completionApplause'), 1, 'Unmuting and refreshing cannot replay the missed completion');
  }
});

test('reset clears pending and active bonus grants but retains the student point ledger', async () => {
  for (const active of [false, true]) {
    const h = harness(storageWith([row('L006')]), { fastAnimations: true, realFeedback: true });
    h.context.NARecessBridge = { bonusEligible: () => true };
    h.signIn(); h.run('pos=4;');
    await rollAndRead(h); answerCurrent(h); h.$('continue').click();
    if (active) {
      await rollAndRead(h); answerCurrent(h); h.$('continue').click();
      assert.equal(challenge(h).bonusActive, true);
    }
    const ledger = h.storage.data.get(KEY), position = h.run('pos');
    h.context.resetGame(true);
    assert.deepEqual(challenge(h), { questionNumber: 0, questionTotal: 2, bonusActive: false, bonus: null });
    assert.equal(h.run('seen.size'), 0);
    assert.equal(h.run('usedChance.size+usedFate.size'), 0);
    assert.equal(h.run('pos'), position);
    assert.equal(h.storage.data.get(KEY), ledger);
    assert.equal(soundCount(h, 'completionApplause'), 0, 'Cancelling an unfinished visit cannot announce completion');
    h.context.NARecessBridge = { bonusEligible: () => false };
    h.signIn();
    await rollAndRead(h); answerCurrent(h); h.$('continue').click();
    await rollAndRead(h); answerCurrent(h); h.$('continue').click();
    assert.equal(h.state().phase, 'finished');
    assert.equal(challenge(h).questionTotal, 2, 'The next player does not inherit the previous extra question');
    assert.equal(soundCount(h, 'completionApplause'), 1);
  }
});

test('classroom guards never draw bonus eligibility, and the local classroom continue handler keeps rotating beyond two questions', () => {
  for (const mode of ['vehicle', 'body']) {
    const h = harness();
    h.signIn(STUDENT, true); h.run('round=1;pos=5;');
    let randomCalls = 0, bridgeCalls = 0;
    h.setRandom(() => { randomCalls++; return 0; });
    h.context.NARecessBridge = { bonusEligible() { bridgeCalls++; return true; } };
    if (mode === 'vehicle') h.context.NAVehicleControls = { isClass: () => true };
    else h.document.body.classList.add('classroom');
    for (const kind of ['chance', 'fate']) assert.equal(h.context.drawRecessBonus(kind), false);
    assert.equal(challenge(h).bonus, null);
    assert.equal(randomCalls, 0);
    assert.equal(bridgeCalls, 0);
  }

  const h = harness();
  h.signIn(STUDENT, true);
  h.context.NAVehicleControls = { isClass: () => true };
  h.context.isClass = () => true;
  h.context.original = { next: h.$('continue').onclick };
  const source = read('public/game/vehicle-ui.js');
  const start = source.indexOf("  $('continue').onclick = function () {");
  const end = source.indexOf("  $('roll').onclick = async function () {", start);
  assert.ok(start >= 0 && end > start);
  h.run(source.slice(start, end));
  for (const q of BANK.slice(0, 4)) {
    h.answerQuestion(q); h.$('continue').click();
    assert.equal(h.state().phase, 'ready', 'Each class answer immediately returns to the next turn');
    assert.equal(challenge(h).bonus, null);
    assert.equal(h.results.length, 0);
  }
  assert.equal(h.state().round, 4);
  assert.equal(soundCount(h, 'correct'), 4, 'Later classroom questions retain their ordinary feedback');
  assert.equal(soundCount(h, 'completionApplause'), 0);
});
