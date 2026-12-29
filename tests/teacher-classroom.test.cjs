'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/teacher/teacher.js'), 'utf8');
const html = fs.readFileSync(path.join(__dirname, '../public/teacher/index.html'), 'utf8');
const boot = source.indexOf("  renderClassPicker();\n  $('roomTitle')");
assert.ok(boot > 0, 'Teacher initialization boundary must exist');
// Run the production render functions without starting network requests or polling.
const production = source.slice(0, boot) + '\n  globalThis.teacher = { state, renderRoom, renderRooms, renderSeats, renderAssets, confirmEnd, renderStudent, playerStatusText, nextStagePrompt, seatNodes, renderStudentHistory, resetStudentHistory, loadStudentHistory, setHistory: value => { studentHistory = value; }, getHistory: () => studentHistory };\n})();';

class Element {
  constructor(tag = 'div') {
    this.tagName = tag; this.children = []; this.dataset = {}; this.attributes = {};
    this.hidden = false; this.className = ''; this._text = ''; this.value = '';
    this.style = { setProperty() {} };
    this.classList = {
      contains: name => this.className.split(/\s+/).includes(name),
      toggle: (name, on) => {
        const names = new Set(this.className.split(/\s+/).filter(Boolean));
        (on ?? !names.has(name)) ? names.add(name) : names.delete(name);
        this.className = [...names].join(' ');
      }
    };
  }
  get textContent() { return this._text + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this._text = String(value ?? ''); this.children = []; }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this._text = ''; this.children = children; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  getAttribute(name) { return this.attributes[name]; }
  addEventListener() {}
}
function descendants(node) { return node.children.flatMap(child => [child, ...descendants(child)]); }
function findClass(node, name) { return descendants(node).find(child => child.classList.contains(name)); }

function fixture(legacy = false) {
  const room = { id: 'test-room', code: 'TEST12', classId: 701, capacity: 31, status: 'active', stage: 1,
    assetMode: legacy ? 'shared' : 'individual', turnPolicy: legacy ? 'two-rounds' : 'cyclic-one',
    turnsPerStage: legacy ? 2 : null, groupCount: 1, actualGroupCount: 1,
    rules: { reward: 10, snowmobilePrice: 30, jeepPrice: 60 } };
  const players = [
    { id: 'student-one', seat: 1, groupId: 'group-one', character: 0, coins: 10, totalEarned: 40,
      vehicle: 'scooter', ownedVehicles: ['scooter'], pos: 5, answeredThisStage: 3, correctThisStage: 2,
      totalAnswered: 9, correctTotal: 7, status: 'ready', online: true },
    { id: 'student-two', seat: 2, groupId: 'group-one', character: 4, coins: 55, totalEarned: 85,
      vehicle: 'snowmobile', ownedVehicles: ['scooter', 'snowmobile'], pos: 12, answeredThisStage: 3,
      correctThisStage: 3, totalAnswered: 8, correctTotal: 6, status: 'waiting', online: true }
  ];
  const group = { id: 'group-one', name: '第 1 組', memberIds: players.map(p => p.id), members: players,
    activePlayerId: players[0].id, round: 4, turnIndex: 6, totalTurns: null, answeredThisStage: 6, status: legacy ? 'waiting' : 'ready' };
  const summary = { joined: 2, capacity: 31, participated: 2, completed: null, answered: 6, correct: 5, online: 2 };
  if (legacy) {
    Object.assign(players[0], { answeredThisStage: 2, status: 'complete' });
    Object.assign(players[1], { answeredThisStage: 1, status: 'waiting' });
    Object.assign(group, { activePlayerId: players[1].id, round: 2, turnIndex: 3, totalTurns: 4,
      answeredThisStage: 3, coins: 70, character: 2, vehicle: 'jeep' });
    Object.assign(summary, { completed: 1, answered: 3 });
  }
  return { room, players, groups: [group], summary };
}

function harness(data = fixture(), fetchImpl) {
  const nodes = new Map();
  for (const match of html.matchAll(/<([a-z][\w-]*)\b([^>]*\bid="([^"]+)"[^>]*)>/gi)) {
    const node = new Element(match[1]);
    node.hidden = /\bhidden\b/.test(match[2]);
    node.className = match[2].match(/\bclass="([^"]*)"/)?.[1] || '';
    for (const attr of match[2].matchAll(/\bdata-([a-z]+)="([^"]*)"/g)) node.dataset[attr[1]] = attr[2];
    nodes.set(match[3], node);
  }
  const $ = id => { assert.ok(nodes.has(id), `Missing teacher HTML id: ${id}`); return nodes.get(id); };
  const document = {
    getElementById: $, createElement: tag => new Element(tag), activeElement: null,
    querySelectorAll(selector) {
      if (selector === '[data-action]') return [...nodes.values()].filter(node => node.dataset.action);
      if (selector === '.room-option') return $('roomList').children;
      throw Error('Unexpected selector: ' + selector);
    }
  };
  const context = vm.createContext({ document, URL, location: { origin: 'https://classroom.example.test' }, AbortController, setTimeout, clearTimeout, fetch: fetchImpl });
  vm.runInContext(production, context, { filename: 'teacher.js' });
  const api = context.teacher;
  Object.assign(api.state, data, { rooms: [data.room], selectedRoomId: data.room.id,
    authenticated: true, connected: true, fresh: true });
  return { ...api, $ };
}

test('the sixth-grade roster shows 33 seat numbers at the existing room capacity', () => {
  const data = fixture();
  data.room.classId = 603;
  data.room.capacity = 30;
  const h = harness(data);
  h.renderSeats();
  assert.equal(h.$('seatGrid').children.length, 33);
  assert.match(h.$('rosterHelp').textContent, /座號 1–33，本場最多 30 人/);
});

test('individual rooms keep cycling beyond two answers and report participation instead of completion', () => {
  const h = harness(); h.renderRoom();
  assert.equal(h.$('legacyRoomNotice').hidden, true);
  assert.equal(h.$('sumCompleted').textContent, '2');
  assert.equal(h.$('participationHeading').textContent, '本段已作答');
  assert.equal(h.$('roomStage').textContent, '第 1 段');
  assert.equal(h.$('nextStage').textContent, '開始新段落');
  assert.match(h.$('phaseHelp').textContent, /輪完自動接下一輪/);
  const card = h.$('groupCards').children[0];
  assert.equal(findClass(card, 'group-turn').textContent, '輪到 01 號');
  assert.equal(findClass(card, 'group-progress').textContent, '第 4 輪 · 本段已答 6 題');
  assert.doesNotMatch(card.textContent, /本局完成|／0 題|／4 題/);
  const seat = h.seatNodes.get(1);
  assert.equal(seat.status.textContent, '輪到操作');
  assert.equal(seat.count.textContent, '3 題');
  assert.equal(seat.progress.hidden, true);
  assert.notEqual(seat.button.dataset.status, 'complete');
  assert.equal(h.playerStatusText(h.state.players[1], h.state.groups[0]), '等待輪序');
  for (const [status, label] of [['reading', '閱讀作答'], ['choosing', '選擇目的地']]) {
    assert.equal(h.playerStatusText({ ...h.state.players[0], status }, { ...h.state.groups[0], status }), label);
  }
  for (const [status, label] of [['paused', '已暫停'], ['ended', '場次已結束']]) {
    h.state.room.status = status;
    assert.equal(h.playerStatusText(h.state.players[0], h.state.groups[0]), label);
  }
});

test('individual student details and group preview read that student assets, never a group wallet', () => {
  const h = harness();
  Object.assign(h.state.groups[0], { coins: 999, character: 2, vehicle: 'jeep' });
  h.renderRoom(); h.state.selectedPlayerId = 'student-two'; h.renderStudent();
  const stats = Object.fromEntries(h.$('studentStats').children.map(entry => entry.children.map(node => node.textContent)));
  assert.equal(stats['個人遊戲幣'], '55 幣');
  assert.equal(stats['個人載具'], '雪地摩托車');
  assert.equal(stats['個人角色'], '安妮');
  assert.equal(stats['棋盤位置'], '12 格');
  assert.equal(stats['本段作答'], '3 題');
  assert.equal(stats['累計作答'], '8 題');
  assert.equal(stats['目前輪次'], '第 4 輪');
  assert.match(h.$('studentArt').src, /anne_snowmobile\.png$/);
  assert.equal(findClass(h.$('groupCards').children[0], 'group-wallet').textContent, '01 號個人：10 幣 · 滑板車');
  assert.doesNotMatch(h.$('studentStats').textContent, /小組遊戲幣|共用角色|999|／2 題/);
});

test('new-room participation filters do not cap rounds or mark students complete', () => {
  const h = harness(); h.state.players[1].answeredThisStage = 0; delete h.state.summary.participated;
  h.renderRoom();
  assert.equal(h.$('sumCompleted').textContent, '1');
  assert.equal(h.$('classProgress').getAttribute('aria-valuenow'), '1');
  assert.equal(h.$('filterIncomplete').textContent, '本段未作答');
  h.state.filter = 'incomplete'; h.renderSeats();
  assert.equal(h.seatNodes.get(1).li.hidden, true);
  assert.equal(h.seatNodes.get(2).li.hidden, false);
  h.state.filter = 'complete'; h.renderSeats();
  assert.equal(h.seatNodes.get(1).li.hidden, false);
  assert.equal(h.seatNodes.get(2).li.hidden, true);
  assert.notEqual(h.seatNodes.get(1).button.dataset.status, 'complete');
});

test('legacy rooms stay visibly shared and retain their two-round counts and original assets', () => {
  const h = harness(fixture(true)); h.renderRoom(); h.renderRooms();
  assert.equal(h.$('legacyRoomNotice').hidden, false);
  assert.match(h.$('roomClass').textContent, /舊版合作場次/);
  assert.match(h.$('roomList').textContent, /舊版合作場次/);
  assert.match(h.$('groupRule').textContent, /請建立新場次/);
  assert.equal(h.$('sumCompleted').textContent, '1');
  assert.equal(h.$('participationHeading').textContent, '本局完成');
  assert.equal(h.$('nextStage').textContent, '開啟下一局');
  assert.equal(h.seatNodes.get(1).count.textContent, '2／2 題');
  assert.equal(h.seatNodes.get(1).status.textContent, '本局完成');
  assert.equal(h.seatNodes.get(1).progress.hidden, false);
  h.state.selectedPlayerId = 'student-two'; h.renderStudent();
  const stats = Object.fromEntries(h.$('studentStats').children.map(entry => entry.children.map(node => node.textContent)));
  assert.equal(stats['小組遊戲幣'], '70 幣');
  assert.equal(stats['目前載具'], '吉普車');
  assert.equal(stats['共用角色'], '蘇洛');
  assert.match(h.$('studentArt').src, /zorro_jeep\.png$/);
  assert.equal(findClass(h.$('groupCards').children[0], 'group-progress').textContent, '第 2 輪 · 本局 3／4 題');
});

test('new-stage confirmation preserves personal assets and does not promise another two-turn allowance', () => {
  const h = harness();
  const pendingPrompt = h.nextStagePrompt(h.state.room, { remaining: [] });
  assert.match(pendingPrompt, /進行中的回合/);
  assert.match(pendingPrompt, /本段計數重設/);
  assert.match(pendingPrompt, /原輪序第 1 位/);
  assert.match(pendingPrompt, /個人的遊戲幣、載具與棋盤位置會保留/);
  assert.doesNotMatch(pendingPrompt, /每人.*2 次|同組已累積/);
  assert.match(h.nextStagePrompt(h.state.room, { remaining: [{ seat: 3 }] }), /03 號/);
  assert.match(h.nextStagePrompt(fixture(true).room, { remaining: [{ seat: 3 }] }), /同組已累積/);
});

test('ability progress and corrected answers remain distinct from first-attempt scores', () => {
  const data = fixture(); data.room.abilitiesEnabled = true;
  Object.assign(data.players[0], { character: 5, correctStreak: 0, abilityReady: false, abilityTriggers: 2, abilityUses: 1, revisionAttempts: 1, revisionCorrect: 1, status: 'revising' });
  data.groups[0].status = 'revising';
  const h = harness(data); h.state.selectedPlayerId = 'student-one'; h.renderRoom(); h.renderStudent();
  const stats = Object.fromEntries(h.$('studentStats').children.map(entry => entry.children.map(node => node.textContent)));
  assert.equal(h.$('sumCorrectLabel').textContent, '本段首次答對');
  assert.equal(stats['本段首次答對'], '2 題');
  assert.equal(stats['累計首次答對'], '7 題');
  assert.equal(stats['修訂答對'], '1 題');
  assert.equal(stats['能力觸發'], '2 次');
  assert.equal(stats['角色能力'], '改寫結局 · 使用中');
  assert.equal(h.playerStatusText(data.players[0], data.groups[0]), '修訂答案');
  assert.equal(h.$('studentHistorySection').hidden, false);
  assert.match(findClass(h.$('groupCards').children[0], 'group-ability').textContent, /改寫結局/);
  Object.assign(h.state.players[0], { character: 0, abilityActive: true, status: 'choosing' });
  h.renderStudent();
  assert.match(h.$('studentStats').textContent, /鬼點子 · 使用中/);
  Object.assign(h.state.players[0], { abilityActive: false, status: 'choosing' });
  h.renderStudent();
  assert.match(h.$('studentStats').textContent, /鬼點子 · 連對 0／2/);
  Object.assign(h.state.players[0], { abilityReady: true, status: 'waiting' });
  h.renderStudent();
  assert.match(h.$('studentStats').textContent, /下回合就緒/);
});

test('teacher history shows first wrong, revision correct and half reward without overwriting the first choice', () => {
  const data = fixture(); data.room.abilitiesEnabled = true;
  const h = harness(data); h.state.selectedPlayerId = 'student-one';
  h.setHistory({ roomId: 'test-room', playerId: 'student-one', records: [
    { stage: 1, questionId: 'H01-1', questionText: '<script>not executable</script>', firstSelectedAnswer: '首次錯誤選項', selectedAnswer: '首次錯誤選項', correct: false, revised: true, revisionCorrect: true, revisionSelectedIndex: 1, revisionSelectedAnswer: '修訂後選項', reward: 5, abilityUsed: true, abilityId: 'jo', status: 'complete', answeredAt: '2026-12-16T12:00:00Z' },
    { stage: 1, questionId: 'H02-1', questionText: '尚在修訂的題目', selectedAnswer: '初次錯誤', correct: false, reward: 0, status: 'revision' }
  ], loading: false, error: '' });
  h.renderStudent();
  const [completed, pending] = h.$('studentHistoryRows').children;
  assert.match(completed.textContent, /首次：首次錯誤選項（答錯）/);
  assert.match(completed.textContent, /修訂：修訂後選項（答對）/);
  assert.match(completed.textContent, /本題獲得 5 幣/);
  assert.match(completed.textContent, /使用「改寫結局」/);
  assert.equal(completed.children.find(node => node.tagName === 'h4').children.length, 0);
  assert.match(pending.textContent, /等待學生修改答案/);
  h.resetStudentHistory();
  assert.equal(h.$('studentHistoryRows').children.length, 0);
  assert.equal(h.getHistory().playerId, null);
});

test('an older history response cannot fill another student dialog', async () => {
  let resolveFetch;
  const data = fixture(); data.room.abilitiesEnabled = true; data.room.revision = 10;
  const h = harness(data, () => new Promise(resolve => { resolveFetch = resolve; }));
  h.state.selectedPlayerId = 'student-one'; h.$('studentDialog').open = true;
  const pending = h.loadStudentHistory();
  h.state.selectedPlayerId = 'student-two'; h.resetStudentHistory();
  resolveFetch({ ok: true, status: 200, json: async () => ({ ok: true, roomId: 'test-room', playerId: 'student-one', records: [{ questionText: '先前學生的資料' }] }) });
  await pending;
  assert.equal(h.getHistory().playerId, null);
  assert.equal(h.$('studentHistoryRows').children.length, 0);
});

test('teacher request reads the authorized student endpoint and caches the room revision', async () => {
  const data = fixture(); data.room.abilitiesEnabled = true; data.room.revision = 12;
  let calls = 0;
  const h = harness(data, async (url, options) => {
    calls++;
    assert.equal(url, '/api/teacher/rooms/test-room/players/student-one/history');
    assert.equal(options.credentials, 'same-origin');
    return { ok: true, status: 200, json: async () => ({ ok: true, roomId: 'test-room', playerId: 'student-one', records: [] }) };
  });
  h.state.selectedPlayerId = 'student-one'; h.$('studentDialog').open = true;
  await h.loadStudentHistory(); await h.loadStudentHistory();
  assert.equal(calls, 1);
  h.state.room.revision++;
  await h.loadStudentHistory();
  assert.equal(calls, 2);
  assert.equal(h.getHistory().revision, 13);
});

test('clickable team assets reflect the refreshed individual values and coupons without fetching histories',()=>{
  const h=harness();
  Object.assign(h.state.players[0],{totalAssets:90,coins:20,landCount:1,houseCount:1,propertyValue:40,vehicleValue:30,perks:{pass:2}});
  h.renderRoom();
  assert.ok(findClass(h.$('groupCards'),'inspect-assets'));
  h.renderAssets('group-one');
  assert.match(h.$('groupAssetRows').textContent,/90 幣20 幣40 幣1 塊地 · 1 棟房30 幣.*免過路費 ×2/);
  h.$('groupAssets').open=true;
  h.state.players[0].totalAssets=120;h.renderRoom();
  assert.match(h.$('groupAssetRows').textContent,/120 幣/);
});

test('a dropped end reply checks the saved status before issuing any retry',async()=>{
  for(const status of ['active','ended']){
    const posts=[];
    const h=harness(fixture(),async (url,options)=>{
      if(options.method==='POST'){
        posts.push(JSON.parse(options.body).requestId);
        if(posts.length===1)throw Error('lost reply');
      }
      return {ok:true,status:200,json:async()=>({ok:true,room:{status:options.method==='POST'?'ended':status}})};
    });
    assert.equal((await h.confirmEnd('test-room',{action:'end',requestId:'same'})).room.status,'ended');
    assert.deepEqual(posts,status==='active'?['same','same']:['same']);
  }
});
