'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const read = file => fs.readFileSync(path.join(__dirname, '..', file), 'utf8');
const vehicleSource = read('public/game/vehicle-ui.js');
const propertySource = read('public/game/property-ui.js');
const onlineSource = read('public/game/classroom-online.js');
const legacySource = read('public/game/legacy-game.js');
const engine = vm.runInNewContext(read('public/game/classroom-engine.js') + '\nNAClassroom;', {});
const motion = vm.runInNewContext(read('public/game/vehicle-motion.js') + '\nNAVehicleMotion;', {});
const art = vm.runInNewContext(read('public/game/vehicle-art.js') + '\nVEHICLE_ART;', {});
const plain = value => JSON.parse(JSON.stringify(value));
const chars = ['湯姆', '哈克', '蘇洛', '桃樂絲', '安妮', '喬'];
const coords = Array.from({ length: 32 }, (_, i) => i <= 8 ? [0, 8 - i] : i <= 16 ? [i - 8, 0] : i <= 24 ? [8, i - 16] : [32 - i, 8]);
const project = (x, y, z = 0) => [640 + (x - y) * 59, 343 + (x + y - 9) * 32 - z];
function section(source, start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing production section: ${start}`);
  return source.slice(from, to);
}
function element(tagName = 'div', className = '', text = '') {
  const attrs = new Map(), classes = new Set(className.split(' ').filter(Boolean));
  const node = {
    tagName, className, textContent: text, children: [], dataset: {}, style: {}, hidden: true,
    classList: {
      add: name => classes.add(name), contains: name => classes.has(name),
      remove: name => classes.delete(name),
      toggle(name, enabled) { if (enabled) classes.add(name); else classes.delete(name); }
    },
    append(...items) { for (const child of items) { this.children = this.children.filter(item => item !== child); this.children.push(child); } },
    replaceChildren(...children) { this.children = children; },
    setAttribute(name, value) { attrs.set(name, String(value)); },
    getAttribute(name) { return attrs.get(name); },
    querySelector(selector) { return this.querySelectorAll(selector)[0] || null; },
    querySelectorAll(selector) {
      const descendants = this.children.flatMap(child => [child, ...child.querySelectorAll('*')]);
      if (selector === '*') return descendants;
      if (selector.startsWith('.')) return descendants.filter(child => child.className.split(' ').includes(selector.slice(1)));
      if (selector === 'button[data-available]') return descendants.filter(child => child.tagName === 'button' && 'available' in child.dataset);
      return descendants.filter(child => child.tagName === selector);
    },
    focus() {}, getAnimations: () => [], animate: () => ({ cancel() {} })
  };
  return node;
}
function student(id, seat, overrides = {}) {
  return { id, studentId: '701' + String(seat).padStart(2, '0'), seat, character: 0,
    coins: 20, totalEarned: 20, vehicle: 'scooter', ownedVehicles: ['scooter'], diceCount: 1, pos: 3,
    turnsUsed: 3, answeredThisStage: 3, correctThisStage: 2, ...overrides };
}
function state() {
  const first = student('one', 1), second = student('two', 2, { coins: 70, totalEarned: 160,
    vehicle: 'jeep', ownedVehicles: ['scooter', 'snowmobile', 'jeep'], diceCount: 3, pos: 8 });
  return { room: { id: 'test-room', code: 'TEST12', assetMode: 'individual', turnPolicy: 'cyclic-one',
    classId: 701, stage: 1, status: 'active', revision: 10, rules: plain(engine.DEFAULT_RULES) },
    player: first, group: { id: 'group-one', name: '第一組', memberIds: ['one', 'two'], members: [first, second],
      activePlayerId: 'one', round: 4, turnIndex: 6, totalTurns: null }, pending: null, lastAnswer: null };
}
function question() { return { id: 'test-q', tile_name: '測試閱讀', passage: '閱讀資料', question: '選出答案', options: ['甲', '乙'] }; }
function pending() { return { id: 'turn-test', playerId: 'one', seat: 1, status: 'question', faces: [1], total: 1, questionRevision: 'test-revision', question: question() }; }
function answerData() { return { turnId: 'turn-test', playerId: 'one', seat: 1, stage: 1,
  question: question(), correct: true, selectedIndex: 0, correctIndex: 0, correctAnswer: '甲', explanation: '閱讀解析', reward: 10 }; }

function vehicleHarness() {
  const nodes = new Map(), $ = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const charButtons = chars.map(() => { const button = element('button'); button.append(element('img')); return button; });
  $('summary').append(element('strong'));
  const document = {
    body: element(), activeElement: null,
    querySelector: selector => $(selector),
    querySelectorAll: selector => selector === '.char' ? charButtons : selector === '#diceOptions button' ? $('diceOptions').children : []
  };
  const context = vm.createContext({
    $, document, window: { NAClassroom: engine, NAVehicleMotion: motion }, engine, vehicles: engine.VEHICLES, VEHICLE_ART: art, coords,
    chars, names: Array.from({ length: 32 }, (_, n) => '格' + n), mode: 'classroom', regMode: 'trial',
    progress: engine.createProgress('70101', 0), rules: engine.DEFAULT_RULES, onlineState: null, focusedPlayerId: null,
    saveFailed: false, student: null, trial: true, level: 'H', character: 0, pos: 0, round: 0, score: 0,
    localEarned: 0, storageOK: true, pointSaveFailed: false, flashPointState: null,
    busy: false, phase: 'ready', current: null, session: 1, answered: false,
    artwork: Object.fromEntries(Object.keys(art).map(key => [key, { complete: true, naturalWidth: 90, naturalHeight: 100, key }])),
    imgs: [], artKey: (ch, vehicle) => ['tom', 'huck', 'zorro', 'dorothy', 'anne', 'jo'][ch] + '_' + vehicle,
    isClass: () => context.mode === 'classroom', currentVehicle: () => engine.VEHICLES.find(v => v.id === context.progress?.vehicle) || engine.VEHICLES[0],
    priceOf: id => id === 'snowmobile' ? context.rules.snowmobilePrice : id === 'jeep' ? context.rules.jeepPrice : 0,
    band: grade => grade <= 2 ? 'L' : grade <= 6 ? 'M' : 'H', el: element, toast() {},
    original: { sync() {}, next() {}, roll() {}, showQuestion(question, note) { context.shownQuestions.push({question,note}); } },
    shownQuestions: [], propertyDialogs: [], transforms: Array(6).fill('none'), pips: Array(6).fill([[50, 50]]),
    angles: Array(6).fill([0, 0]), render() {}, wait: async () => {}, matchMedia: () => ({ matches: true }),
    moveSteps: () => assert.fail('vehicles must not use walking hops'),
    arrivals: 0, onArrival: async () => { context.arrivals++; },
    showModal() {}, hideModal() {}, checkpoint() {}
  });
  // The vehicle mode updater also updates the recess panel. Keep that production
  // dependency present so classroom branches prove the panel remains isolated.
  vm.runInContext(section(legacySource, 'function refreshFlashPointSummary()', 'function recordPoint('),
    context, { filename: 'legacy-game.js' });
  const source = section(vehicleSource, '  const individualRoom =', '  function el(')
    + section(vehicleSource, '  function renderDice(', '  renderReg = function ()')
    + section(vehicleSource, '  sync = function ()', '  function switchMode(')
    + section(vehicleSource, '  showQuestion = function (question, note)', '  recordPoint = function (q)')
    + section(vehicleSource, "  $('continue').onclick = function ()", '  function buildGarage(')
    + section(vehicleSource, '  function buildGarage(', '  function openTeacher(')
    + section(vehicleSource, '  let journey =', '  Object.entries(VEHICLE_ART)')
    + section(vehicleSource, '  window.NAVehicleUI = Object.freeze(', '  renderReg(); sync(); render();')
    + '\nwindow.testPieces = boardPieces;';
  vm.runInContext('(function () {\n' + source + '\n})();', context, { filename: 'vehicle-ui.js' });
  return { context, $, document, ui: context.window.NAVehicleControls };
}
function attachOnline(h, remote) {
  const { context, $, ui } = h;
  ui.applyOnline(remote);
  Object.assign(context, {
    ui, remote, credential: { token: 'fixture-only' }, connected: true, mutation: false, animating: false,
    heldFeedback: null, dismissedFeedback: '', selectedDice: remote.player.diceCount, viewKey: '',
    displayedQuestionRevision: '', displayedQuestionTurnId: '', requestRetry: null, polling: false,
    connectionError: '', tokenStorageOK: true, roomInfo: null, calls: [], base: { sync: context.sync },
    make: element, sync: context.sync, refreshState() {},
    mutate(route, fields, callback) { context.calls.push({ route, fields, callback }); },
    write(node, text) { node.textContent = text; },
    showQuestion(q) {
      context.current = q; context.phase = 'question'; context.answered = false; $('overlay').hidden = false;
      $('feedback').replaceChildren();
      $('opts').replaceChildren(...q.options.map((_, index) => { const button = element('button'); button.dataset.index = String(index); return button; }));
    }
  });
  const source = section(onlineSource, '  const active =', '  const make =')
    + section(onlineSource, '  function seatOf(', '  function presentEvent(')
    + section(onlineSource, '  async function animateRoll(', "  $('roll').onclick = function ()")
    + section(onlineSource, "  $('roll').onclick = function ()", "  $('continue').onclick = function ()")
    + section(onlineSource, '  window.NAOnline = Object.freeze(', '  async function initialize(');
  vm.runInContext(source, context, { filename: 'classroom-online.js' });
  return h;
}

test('classroom character selection plays voice immediately and explains the abilities in the correct modes', () => {
  const h = vehicleHarness(), { context, $, document } = h;
  const selections = [];
  document.createElement = element;
  $('regGrades').closest = () => $('gradesGroup');
  $('#regCharacters').previousElementSibling = element('p');
  Object.assign(context, {
    ui: h.ui, regGrade: 7, regClass: 1, regSeat: 1, regCharacter: -1, roomInfo: null, joining: false, resuming: false,
    classCount: () => 10, seatCount: () => 40,
    ASSETS: { sprites: chars.map((_, index) => ['', `character-${index}.png`]) }, make: element,
    abilityInfo: character => context.NACharacterAbilities.forCharacter(character),
    onlineEntry: () => context.mode === 'classroom' && context.regMode === 'points',
    readSaved: () => null, enteredRecovery: () => '', updateQuickResume() {},
    NACharacterVoice: { select(index) { selections.push({ index, priorTile: $('regCharacters').children[index] }); } }
  });
  vm.runInContext(read('public/game/character-abilities.js')
    + section(legacySource, 'function renderReg(classroomCapacity=0){', "$('changeIdentity').onclick=")
    + '\nconst base = { renderReg };\n'
    + section(onlineSource, '  function renderRegistrationAbilities(', '  async function lookupRoom()'), context);
  context.renderReg();
  assert.equal($('regAbility').hidden, false);
  assert.equal($('regCharacters').querySelectorAll('.regAbilityName').length, 6);
  const jo = $('regCharacters').children[5];
  jo.onclick();
  assert.deepEqual(selections.map(selection => selection.index), [5]);
  assert.equal(selections[0].priorTile, jo, 'play starts inside the click before the old tile is replaced');
  assert.match($('regAbility').children[0].textContent, /改寫結局.*修改答案一次/);
  assert.match($('regAbility').children[1].textContent, /預覽能力。連線課堂中/);

  context.regMode = 'points';
  context.roomInfo = { code: 'TEST12', classId: 701, assetMode: 'individual', abilitiesEnabled: true };
  context.renderReg();
  assert.equal($('regAbility').hidden, false);
  $('regCharacters').children[0].onclick();
  assert.deepEqual(selections.map(selection => selection.index), [5, 0]);
  assert.match($('regAbility').children[0].textContent, /鬼點子.*重擲/);
  assert.doesNotMatch($('regAbility').children[1].textContent, /預覽/);

  context.roomInfo = { ...context.roomInfo, assetMode: 'shared', abilitiesEnabled: false };
  context.renderReg();
  assert.equal($('regAbility').hidden, true);
  assert.equal($('regCharacters').querySelectorAll('.regAbilityName').length, 0);
});

test('first classroom attach keeps the selected voice while later group updates stop it normally', async () => {
  const snapshot = state();
  snapshot.room.status = 'lobby';
  const h = attachOnline(vehicleHarness(), snapshot), { context, $ } = h;
  const stops = [];
  $('recoveryCode').value = '';
  Object.assign(context, {
    remote: null, roomInfo: snapshot.room, regMode: 'points', regSeat: 1, regCharacter: 3, joining: false, resuming: false, joinAttempt: null,
    NASound: { stopAll: options => stops.push(options?.preserveCharacterVoice === true) },
    base: { sync: context.base.sync },
    pollTimer: null, pollFailures: 0, readSaved: () => null, enteredRecovery: () => '', seenTolls: new Set(), tollInProgress: '',
    saveCredential: value => { context.credential = value; },
    api: async () => ({ token: 'fixture-only', state: snapshot }),
    uuid: () => 'fixture-join', setTimeout: () => 1, clearTimeout() {}, renderReg() {}, reconcileView() {}
  });
  vm.runInContext(section(onlineSource, "  $('regConfirm').onclick = async function ()", '  async function refreshState('), context);
  await $('regConfirm').onclick();
  assert.deepEqual(stops, [true]);
  assert.equal(context.remote, snapshot);

  context.applyState({ ...snapshot, group: { ...snapshot.group, id: 'updated-group' } });
  assert.deepEqual(stops, [true, false]);
});

function resumeHarness() {
  const h = vehicleHarness(), { context, $ } = h;
  const localStorage = Object.create(null), sessionStorage = Object.create(null);
  for (const storage of [localStorage, sessionStorage]) Object.defineProperties(storage, {
    getItem: { value: key => storage[key] ?? null },
    setItem: { value: (key, value) => { storage[key] = String(value); } },
    removeItem: { value: key => { delete storage[key]; } }
  });
  const stateFixture = state();
  $('modeClass').click = () => { context.mode = 'classroom'; };
  $('roomCode').value = '';
  Object.assign(context, {
    credential: null, localStorage, sessionStorage, resuming: false, joining: false, status: 200,
    regMode: 'points', active: () => Boolean(context.connectedState),
    normalizeCode: text => String(text || '').trim().toUpperCase(), seatLabel: seat => `${seat} 號`,
    roomInfo: null, recoverySeat: 0, sent: [],
    lookupRoom: async () => { context.roomInfo = stateFixture.room; context.regSeat = context.recoverySeat; },
    api: async (route, options) => {
      context.sent.push({ route, ...options });
      if (context.status !== 200) throw Object.assign(new Error('連線未完成'), { status: context.status });
      return { ok: true, state: stateFixture };
    },
    connectState: result => { context.connectedState = result; }
  });
  vm.runInContext(section(onlineSource, '  const sessionKey =', '  let roomInfo =')
    + section(onlineSource, '  const tokenKey =', '  const enteredRecovery =')
    + section(onlineSource, '  function readSaved(', '  async function api('), context);
  return h;
}

test('quick resume finds legacy local enrollment in a new tab and reads progress without rejoining', async () => {
  const { context, $ } = resumeHarness();
  context.localStorage.setItem('NA_classroom_token_v10_TEST12_1', 'fixture-token');
  assert.equal(context.recentCredential('').seat, 1);
  await $('resumeClassroom').onclick();
  assert.deepEqual(plain(context.sent), [{ route: '/api/student/state', token: 'fixture-token' }]);
  assert.equal(context.connectedState.player.coins, 20);
  assert.equal(context.connectedState.group.activePlayerId, 'one');
  assert.equal(JSON.parse(context.localStorage.getItem('NA_classroom_recent_v158')).seat, 1);
  assert.equal($('quickClassroomResume').hidden, true);
});

test('quick resume keeps credentials on a temporary error and opens recovery on an expired credential', async () => {
  const { context, $ } = resumeHarness();
  const key = 'NA_classroom_token_v10_TEST12_1';
  context.localStorage.setItem(key, 'fixture-token');
  context.status = 503;
  await $('resumeClassroom').onclick();
  assert.equal(context.localStorage.getItem(key), 'fixture-token');
  assert.equal($('quickClassroomResume').hidden, false);
  context.status = 401;
  await $('resumeClassroom').onclick();
  assert.equal(context.localStorage.getItem(key), null);
  assert.equal(context.regSeat, 1);
  assert.equal($('recoveryDetails').open, true);
  assert.match($('regWarning').textContent, /換機碼/);
});

test('personal UI keeps each student wallet, character, vehicle and position separate', () => {
  const h = vehicleHarness(), snapshot = state();
  snapshot.group.activePlayerId = 'two';
  const original = JSON.stringify(snapshot);
  h.ui.applyOnline(snapshot);
  assert.equal(h.context.progress.coins, 20);
  assert.equal(h.context.progress.vehicle, 'scooter');
  assert.equal(h.context.character, snapshot.player.character);
  assert.equal(h.context.progress.pos, 3);
  assert.equal(h.context.pos, 8, 'The highlighted/moving pawn follows the active player, not the personal wallet');
  const next = plain(snapshot);
  next.group.members[1].coins += 10;
  h.ui.applyOnline(next);
  assert.equal(h.context.progress.coins, 20, 'Another student earning coins must not change this wallet');
  assert.equal(JSON.stringify(snapshot), original, 'Rendering never redistributes or mutates server assets');
});

test('legacy shared rooms keep their original group assets without distributing them to members', () => {
  const h = vehicleHarness(), snapshot = state();
  snapshot.room.assetMode = 'shared'; snapshot.room.turnPolicy = 'two-rounds';
  Object.assign(snapshot.group, { character: 4, vehicle: 'jeep', coins: 130, totalEarned: 220,
    ownedVehicles: ['scooter', 'snowmobile', 'jeep'], diceCount: 3, pos: 14 });
  h.ui.applyOnline(snapshot);
  assert.equal(h.context.progress.coins, 130);
  assert.equal(h.context.character, 4);
  assert.equal(h.context.progress.pos, 14);
  assert.equal(snapshot.player.coins, 20);
  assert.deepEqual(plain(h.context.window.testPieces(snapshot, null, coords, project, { x: .5, y: .5, hop: 0 })), []);
});

test('a scooter spectator sees the active jeep player’s three dice while keeping their own one-die selection', () => {
  const h = vehicleHarness(), snapshot = state();
  snapshot.group.activePlayerId = 'two';
  snapshot.pending = { ...pending(), playerId: 'two', seat: 2, faces: [3, 2, 6], total: 11 };
  attachOnline(h, snapshot); h.context.sync();
  assert.equal(h.$('classDice').children.length, 3);
  assert.equal(h.context.progress.diceCount, 1);
  assert.equal(h.$('diceOptions').children.length, 1);
  assert.equal(h.$('coinBalance').textContent, 20);
  assert.match(h.$('result').textContent, /02 號.*3.*2.*6.*11/);
  assert.ok(h.$('diceOptions').children.every(button => button.disabled));
});

test('matching characters on one tile have distinct seats and bases, with all labels drawn above artwork', () => {
  const h = vehicleHarness(), snapshot = state();
  snapshot.group.members[1] = { ...snapshot.group.members[1], character: 0, vehicle: 'scooter', pos: 3 };
  h.ui.applyOnline(snapshot);
  const motion = { x: coords[3][0] + .5, y: coords[3][1] + .5, hop: 0 };
  const pieces = h.context.window.testPieces(snapshot, 'one', coords, project, motion);
  assert.deepEqual(Array.from(pieces, p => p.label).sort(), ['01', '02']);
  assert.equal(new Set(pieces.map(p => p.color)).size, 2);
  assert.equal(new Set(pieces.map(p => `${p.px},${p.py}`)).size, 2);
  assert.ok(pieces.every(p => p.character === 0));
  const operations = [], canvas = new Proxy({
    drawImage: image => operations.push(['image', image.key]), fillText: label => operations.push(['label', label])
  }, { get(target, key) { return target[key] || (() => {}); } });
  assert.equal(h.context.window.NAVehicleUI.drawPlayers(canvas, project, coords, motion), true);
  assert.deepEqual(operations.map(op => op[0]), ['image', 'image', 'label', 'label']);
  assert.match(h.$('board').getAttribute('aria-label'), /01 號（你）.*02 號/);
});

test('cyclic classroom continues past two answers and switches controls and reward text to the next student', () => {
  const h = attachOnline(vehicleHarness(), state());
  h.context.sync();
  assert.equal(h.$('roll').disabled, false, 'Three previous answers do not impose a two-turn cap');
  assert.equal(h.$('summary').hidden, true);
  assert.doesNotMatch(h.$('personalProgress').textContent, /／2/);
  h.$('roll').onclick();
  assert.equal(h.context.calls[0].route, '/api/student/roll');

  const next = plain(h.context.remote);
  next.player.coins += 10; next.player.answeredThisStage++;
  next.group.members[0] = next.player; next.group.activePlayerId = 'two'; next.group.turnIndex++;
  h.context.remote = next; h.ui.applyOnline(next); h.context.presentFeedback(answerData(), true);
  assert.match(h.$('feedback').children[0].textContent, /你獲得 10 幣/);
  assert.match(h.$('turnNotice').textContent, /輪到 02 號/);
  assert.match(h.$('feedback').querySelector('.nextTurnFeedback').textContent, /輪到 02 號/);
  assert.equal(h.$('coinBalance').textContent, 30);
  assert.equal(h.$('roll').disabled, true);
  assert.equal(h.$('garageButton').disabled, true);
  const calls = h.context.calls.length;
  h.$('roll').onclick(); h.context.answer(0); h.context.window.NAOnline.vehicle('snowmobile', 'purchase');
  assert.equal(h.context.calls.length, calls, 'An observer cannot roll, answer or purchase');

  next.player = next.group.members[1];
  h.context.remote = next; h.ui.applyOnline(next); h.context.presentFeedback(answerData());
  assert.match(h.$('feedback').children[0].textContent, /01 號獲得 10 幣/);
  assert.doesNotMatch(h.$('feedback').children[0].textContent, /本組獲得/);
  assert.equal(h.$('coinBalance').textContent, 70, 'The next student retains their own money');
});

test('old two-round classrooms remain clearly labelled and capped', () => {
  const snapshot = state(); snapshot.room.assetMode = 'shared'; snapshot.room.turnPolicy = 'two-rounds';
  Object.assign(snapshot.group, { coins: 90, vehicle: 'scooter', ownedVehicles: ['scooter'], character: 0, pos: 3, activePlayerId: null });
  const h = attachOnline(vehicleHarness(), snapshot); h.context.sync();
  assert.match(h.$('modeSubtitle').textContent, /舊合作場次/);
  assert.equal(h.$('walletLabel').textContent, '本組遊戲幣');
  assert.equal(h.$('roll').disabled, true);
  assert.equal(h.$('summary').hidden, false);
});

test('single-player vehicle trial can play a third turn while recess still stops after two', async () => {
  const h = vehicleHarness();
  h.context.round = 2; h.context.phase = 'feedback'; h.context.busy = true;
  h.$('continue').onclick();
  assert.equal(h.context.phase, 'ready');
  assert.equal(h.$('summary').hidden, true);
  assert.equal(h.$('roll').disabled, false);
  assert.match(h.$('modeSubtitle').textContent, /單人載具試玩.*不含分組輪序/);
  await h.$('roll').onclick();
  assert.equal(h.context.round, 3); assert.equal(h.context.arrivals, 1);

  const flash = vehicleHarness();
  flash.context.mode = 'flash'; flash.context.round = 2; flash.context.phase = 'feedback';
  flash.context.sync = () => {};
  vm.runInContext(section(legacySource, 'let recessBonus=', '\nlet ground=')
    + section(legacySource, "$('roll').onclick=async()=>", 'const special=')
    + section(legacySource, "$('continue').onclick=()=>", 'function resetGame('), flash.context);
  flash.$('continue').onclick();
  assert.equal(flash.context.phase, 'finished');
  assert.equal(flash.$('summary').hidden, false);
  await flash.$('roll').onclick();
  assert.equal(flash.context.round, 2);
  assert.equal(flash.context.arrivals, 0);
});

test('every student API request advertises version 15 without changing saved credential keys', async () => {
  const calls = [], context = vm.createContext({
    AbortController, setTimeout, clearTimeout, credential: { token: 'fixture-only' },
    fetch: async (route, options) => { calls.push({ route, options }); return { ok: true, headers: { get: () => 'application/json' }, json: async () => ({ ok: true }) }; }
  });
  vm.runInContext(section(onlineSource, '  async function api(', '  renderReg = function ()'), context);
  await context.api('/api/student/state');
  await context.api('/api/student/answer', { body: { requestId: 'fixture-request' } });
  assert.ok(calls.every(call => call.options.headers['X-NA-Classroom-Version'] === '15'));
  assert.match(onlineSource, /sessionKey = 'NA_classroom_active_v10'/);
  assert.match(onlineSource, /tokenPrefix = 'NA_classroom_token_v10_'/);
});

// Use the real route sampler and render callbacks, and a controllable frame clock.
function driving(h) {
  const sounds = [], stopped = [], frames = [], animation = [];
  const c = h.context;
  c.performance = { now: () => 0 };
  c.requestAnimationFrame = fn => animation.push(fn);
  c.matchMedia = () => ({ matches: false });
  c.NASound = {
    play(kind, options) { sounds.push({ kind, ...options }); },
    stopVehicle(key) { stopped.push(key); }
  };
  c.render = (x = coords[c.pos][0] + .5, y = coords[c.pos][1] + .5, hop = 0) => {
    const pieces = c.onlineState ? c.window.testPieces(c.onlineState, c.focusedPlayerId, coords, project, {x,y,hop}) : [];
    frames.push({ x, y, hop, pieces });
  };
  return { ...h, sounds, stopped, frames, animation, frame(t) {
    assert.ok(animation.length, 'a frame was scheduled');
    animation.shift()(t);
  } };
}

test('local roll plays one grounded vehicle ride and chance destinations take the shortest perimeter route', async () => {
  const h = driving(vehicleHarness());
  const roll = h.$('roll').onclick();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(h.sounds.map(s => s.kind), ['roll', 'vehicle']);
  const ride = h.sounds[1];
  assert.equal(ride.vehicle, 'scooter');
  for (const t of [0, 0.25, 0.5, 0.75, 1]) h.frame(ride.durationMs * t);
  await roll;
  assert.equal(h.context.arrivals, 1);
  const rolledProgress = h.context.progress.lapProgress;
  assert.ok(rolledProgress >= 1 && rolledProgress <= 6);
  assert.ok(h.frames.every(f => f.hop === 0));
  h.context.pos = 2;
  const event = h.ui.travelTo(31, 1);
  const ev = h.sounds.at(-1);
  assert.notEqual(ev.key, ride.key);
  assert.equal(ev.durationMs, motion.createRoute(coords, 2, -3, 'scooter').durationMs);
  h.frame(ev.durationMs * 0.5);
  assert.equal(h.frames.at(-1).x, 0.5);
  h.frame(ev.durationMs);
  assert.equal(await event, true);
  assert.equal(h.context.pos, 31);
  assert.equal(h.context.progress.lapProgress, rolledProgress - 3);
  assert.equal(h.sounds.length, 3);
});

test('local trial explains the land lock in the reading question and offers purchases after the lap', async () => {
  const h = vehicleHarness();
  h.context.NAPropertyUI = { updateAssets() {}, showDecision: config => h.context.propertyDialogs.push(config) };
  const q = question();
  h.context.progress = { ...h.context.progress, coins: 30, totalEarned: 30, lapProgress: 28, pos: 28 };
  h.context.pos = 28;
  await h.ui.travelTo(31, 1);
  h.context.showQuestion(q, '機會卡');
  assert.equal(h.context.propertyDialogs.length,0);
  assert.deepEqual(plain(h.context.shownQuestions), [{question:q,note:'機會卡｜完成第一圈後即可購買無主地'}]);

  await h.ui.travel(2, 1);
  h.context.showQuestion(q);
  assert.equal(h.context.progress.lapProgress,32);
  assert.equal(h.context.progress.coins,50);
  assert.match(h.context.propertyDialogs[0].message,/起點獎勵 ＋20 幣/);
  assert.equal(h.context.propertyDialogs[0].offer.action,'buy');
  assert.equal(h.context.propertyDialogs[0].offer.canAfford,true);
});

test('an active jeep rolls through an occupied tile without resizing and smoothly parks at destination', async () => {
  const s = state();
  s.group.activePlayerId = 'two';
  s.player = s.group.members[1];
  s.player.pos = 12;
  s.group.members[0].pos = 10;
  s.group.members.push(student('three', 3, { pos: 12 }));
  s.pending = { ...pending(), playerId: 'two', fromPos: 8, rolledPos: 12, finalPos: 12, faces: [1, 1, 2], total: 4 };
  const h = driving(attachOnline(vehicleHarness(), s));
  const ride = h.context.animateRoll(s.pending);
  await new Promise(resolve => setImmediate(resolve));
  const sound = h.sounds.at(-1);
  assert.equal(sound.vehicle, 'jeep');
  assert.equal(sound.durationMs, motion.createRoute(coords, 8, 4, 'jeep').durationMs);
  h.frame(sound.durationMs * .5);
  const crossing = h.frames.at(-1);
  assert.ok(crossing.pieces.every(p => p.height === 96));
  assert.equal(crossing.hop, 0);
  h.frame(sound.durationMs * .84);
  const parking = h.frames.at(-1).pieces.find(p => p.id === 'two');
  assert.ok(parking.height > 75 && parking.height < 96);
  h.frame(sound.durationMs);
  await ride;
  assert.equal(h.context.pos, 12);
  assert.equal(h.frames.at(-1).pieces.find(p => p.id === 'two').height, 75);
  assert.deepEqual(h.sounds.map(s => s.kind), ['roll', 'vehicle']);
});

test('event travel keeps the active player moving while spectators and reduced-motion trips stay silent', async () => {
  const s = state();
  s.group.activePlayerId = 'two';
  s.pending = { ...pending(), playerId: 'two', event: { step: -2 }, finalPos: 6 };
  const h = driving(attachOnline(vehicleHarness(), s));
  const ride = h.context.travelEvent(s.pending);
  h.frame(140);
  h.frame(1500);
  await ride;
  assert.equal(h.context.pos, 6);
  assert.equal(h.sounds.length, 0);
  assert.ok(h.frames.every(f => f.hop === 0));
  const local = driving(vehicleHarness());
  local.context.matchMedia = () => ({matches: true});
  await local.ui.travel(5, 1);
  assert.equal(local.context.pos, 5);
  assert.equal(local.animation.length, 0);
  assert.equal(local.sounds.length, 0);
});

test('cancelling a ride stops only its sound and cannot write a stale position into a new session', async () => {
  const h = driving(vehicleHarness());
  const ride = h.ui.travel(6, 1);
  h.frame(230);
  h.context.session++;
  h.context.pos = 22;
  h.frame(450);
  assert.equal(await ride, false);
  assert.deepEqual(h.stopped, [h.sounds[0].key]);
  assert.equal(h.context.pos, 22);
  assert.equal(h.animation.length, 0);
});

test('confirmed classroom end exposes the actual group asset honor list, not earned cash or another group', () => {
  const remote = state();
  remote.room.status = 'ended'; remote.room.economyEnabled = true;
  Object.assign(remote.group.members[0], { totalAssets: 80, totalEarned: 500 });
  Object.assign(remote.group.members[1], { totalAssets: 140, totalEarned: 160 });
  const h = attachOnline(vehicleHarness(), remote);
  vm.runInContext(read('public/game/asset-honors.js'), h.context);
  let config;
  h.context.leaveRoom = () => {};
  h.context.NAFeedback = { setResults(value) { config = value; } };
  h.context.sync();
  assert.equal(config.eyebrow, '本組財產榮譽榜');
  assert.equal(config.ownId, 'one');
  assert.deepEqual(plain(config.honors.map(p => [p.id,p.total,p.rank])), [['two',140,1],['one',80,2]]);
  assert.equal(config.stats[2].value,'80 幣');
  assert.equal(h.$('roll').disabled,true);
});

test('v158 draws the same owner color and seat label for land, a cabin and an extension', () => {
  const { NAPropertyUI: ui } = vm.runInNewContext(propertySource + '\nglobalThis', {});
  const players = [15, 4, 8, 16, 23, 31].map(seat => ({ id: `seat-${seat}`, seat }));
  const colors = players.map(player => ui.paletteFor(players, player.id).band);
  assert.equal(new Set(colors).size, 6);
  assert.equal(ui.paletteFor(players, 'another-group'), null);
  const property = (tileIndex, index, level) => ({ tileIndex, ownerId: players[index].id, ownerSeat: players[index].seat, level });
  const properties = [property(3, 0, 0), property(11, 1, 1), property(22, 2, 2)];
  const fills = [], labels = [];
  const ctx = {
    save() {}, restore() {}, beginPath() {}, moveTo() {}, lineTo() {}, closePath() {}, stroke() {}, roundRect() {},
    fill() { fills.push(this.fillStyle); },
    fillText(label, x, y) { labels.push({ label, x, y }); }
  };
  ui.drawProperties(ctx, project, coords, properties, players, 3, true);
  for (const color of colors.slice(0, 3)) assert.ok(fills.includes(color));
  assert.ok(fills.includes('#ffbc58'), 'Occupied cabins use warm windows at night');
  ui.drawOwnershipLabels(ctx, project, coords, properties, players, 3);
  assert.deepEqual(labels.map(item => item.label), ['15 號', '04 號', '08 號']);
  assert.ok(labels.every(({ x, y }) => x > 0 && x < 1280 && y > 0 && y < 720));
});

test('mirror only a left-bound pawn about its ground contact and keep seat labels upright', () => {
  const h = vehicleHarness(), s = state();
  s.group.members[0].pos=3; s.group.members[1].pos=19;
  h.ui.applyOnline(s);
  let scale=1;
  const stack=[],images=[],labels=[];
  const ctx=new Proxy({
    save(){stack.push(scale);}, restore(){scale=stack.pop();},
    scale(x,y){assert.equal(y,1);scale*=x;},
    drawImage(img){images.push([img.key,scale]);}, fillText(label){labels.push([label,scale]);}
  }, {get:(o,k)=>o[k]||(()=>{})});
  h.context.window.NAVehicleUI.drawPlayers(ctx,project,coords,{x:.5,y:5.5});
  assert.deepEqual(images.map(a=>a[1]).sort(),[-1,1]);
  assert.deepEqual(labels.map(a=>a[1]),[1,1]);
  assert.equal(scale,1);
});

test('walking views match the projected left and right edges, including reverse and direct flights', () => {
  const view=vm.runInNewContext(section(legacySource,'function walkingView(', 'async function moveSteps(')+'\nwalkingView',{P:project});
  for (let i=0;i<32;i++) {
    const a=coords[i],b=coords[(i+1)%32];
    assert.equal(view(a,b),i<16?0:2);
    assert.equal(view(b,a),i<16?2:0);
  }
  assert.equal(view(coords[8],coords[24]),1);
  assert.equal(view(coords[24],coords[8]),3);
});

test('feedback sync reuses the roster until the next authoritative game state', () => {
  const first = state();
  const h = attachOnline(vehicleHarness(), first);
  h.context.sync();
  const item = h.$('teamMembers').children[0];
  assert.ok(item);
  h.$('overlay').hidden = false;
  h.context.sync();
  assert.equal(h.$('teamMembers').children[0], item);
  const next = state();
  next.group.activePlayerId = next.group.members[1].id;
  next.group.members[0].coins = 73;
  h.context.remote = next;
  h.ui.applyOnline(next);
  h.context.sync();
  assert.notEqual(h.$('teamMembers').children[0], item);
  assert.match(h.$('teamMembers').children[0].children.find(node => node.tagName === 'small').textContent, /73 幣/);
});
