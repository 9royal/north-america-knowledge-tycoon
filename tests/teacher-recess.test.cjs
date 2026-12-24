'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const read = file => fs.readFileSync(path.join(__dirname, '../public/teacher', file), 'utf8');
const html = read('index.html');
const tick = () => new Promise(resolve => setImmediate(resolve));
const route = '/api/teacher/recess';
const at = '2026-12-16T01:00:00.000Z';
const students = [
  { studentId:'10110', classId:101, seat:10, attempts:3, correct:2, points:1, legacyPoints:0, plays:2, lastAt:at },
  { studentId:'10111', classId:101, seat:11, attempts:1, correct:0, points:0, legacyPoints:0, plays:1, lastAt:at },
  { studentId:'10210', classId:102, seat:10, attempts:0, correct:0, points:2, legacyPoints:2, plays:0, lastAt:null }
];
const item = { classId:101, seat:10, sessionId:'DO-NOT-EXPORT', questionId:'NA-01-L1', tileName:'北美洲',
  recordedAt:at, round:1, correct:true, credited:true, legacy:false };
function element(tag = 'div') {
  return {
    tag, hidden:false, children:[], textContent:'', value:'', dataset:{}, attrs:{}, open:false, disabled:false,
    setAttribute(k,v) { this.attrs[k] = v; }, addEventListener(name, listener) { this['on' + name] = listener; },
    append(...nodes) { this.children.push(...nodes); }, replaceChildren(...nodes) { this.children = nodes; this.textContent = ''; },
    querySelector(name) { return this[name] ||= element(name); },
    click() { if (!this.disabled) return this.onclick?.(); },
    showModal() { this.open = true; }, close() { this.open = false; }, remove() {}
  };
}
async function harness(options = {}) {
  const nodes = new Map(), calls = [], listeners = {}, files = [], confirmations = [], clearRequests = [];
  for (const [tag,id] of html.matchAll(/<[^>]*\bid="([^"]+)"[^>]*>/g)) {
    assert.ok(!nodes.has(id), 'Duplicate ID ' + id);
    nodes.set(id, Object.assign(element(), { hidden: /\bhidden\b/.test(tag) }));
  }
  const $ = id => { assert.ok(nodes.has(id), 'Missing teacher element ' + id); return nodes.get(id); };
  const location = { hash:options.hash || '#recess' };
  const state = { status:200, ...options };
  const context = vm.createContext({
    document: { body:element('body'), createElement:element, getElementById:$, addEventListener() {}, querySelectorAll:() => [] },
    location, setTimeout:() => 0, clearTimeout() {}, setInterval(fn) { listeners.poll = fn; },
    addEventListener(type,fn) { listeners[type] = fn; }, sessionStorage:{ getItem:() => null },
    URLSearchParams, AbortController, Blob, crypto:{ randomUUID },
    confirm(message) { confirmations.push(message); return state.confirmed === true; },
    URL:{ createObjectURL(blob) { files.push(blob); return 'blob:test'; }, revokeObjectURL() {} },
    NARecessSync:{ async flush() { calls.push('flush'); return { ok:true,imported:0 }; } },
    async fetch(path, init) {
      calls.push(path);
      const url = new URL(path,'https://teacher.example.test');
      const respond = (data,status = 200) => ({ ok:status === 200, status, async json() { return { ok:status === 200,...data }; } });
      if (path === '/api/me') return respond({ authenticated:!state.guest,teacher:state.teacher ?? true });
      if (path === '/api/teacher/rooms') return respond({ rooms:[] });
      if (state.status !== 200) return respond({ error:{ code:state.code,message:'無法取得資料' } },state.status);
      if (path === route) {
        if (state.block) await state.block;
        return respond({ students:state.students || students,updatedAt:at });
      }
      if (path === route + '/clear' && init.method === 'POST') {
        const selection = JSON.parse(init.body);
        clearRequests.push(selection);
        state.students = (state.students || students).filter(s => !selection.studentIds.includes(s.studentId));
        return respond({ studentsCleared: selection.studentIds.length });
      }
      if (url.pathname === route + '/details') {
        if (state.rows) return respond({ rows: state.rows, nextBefore: null });
        if (!url.searchParams.has('before')) return respond({ rows:[item,{ ...item, credited:false }],nextBefore:20 });
        return respond({ rows:[{ ...item,correct:false,credited:false,tileName:'=1+1' },
          { ...item, legacy:true, round:null, recordedAt:null,correct:null }],nextBefore:null });
      }
      throw Error('Unexpected endpoint ' + path);
    }
  });
  context.window = context;
  for (const file of ['recess.js','teacher.js']) vm.runInContext(read(file),context,{ filename:file });
  await tick();
  async function switchTab(hash) { location.hash = hash; await listeners.hashchange(); }
  return { $,calls,files,state,confirmations,clearRequests,switchTab,poll:listeners.poll };
}

test('teacher page loads the official sync scripts and checks identity before reading recess data', async () => {
  assert.match(html,/flash-points\.js[^]*recess-sync\.js[^]*recess\.js[^]*teacher\.js/);
  const h = await harness();
  assert.deepEqual(h.calls,['/api/me','flush',route]);
  assert.equal(h.$('workspace').hidden,true);
  assert.equal(h.$('recessReport').hidden,false);
  assert.equal(h.$('recessTab').attrs['aria-current'],'page');
  h.poll(); await tick();
  assert.deepEqual(h.calls,['/api/me','flush',route]);
  await h.switchTab('#classroom');
  assert.equal(h.$('recessPanel').hidden,true);
  assert.equal(h.$('recessStudents').children.length,0);
  assert.equal(h.$('workspace').hidden,false);
  assert.equal(h.calls.at(-1),'/api/teacher/rooms');
  await h.switchTab('#recess');
  assert.deepEqual(h.calls.slice(-2),['flush',route]);
});

test('guests and non-owner accounts see no private data or export', async () => {
  for (const options of [{ guest:true },{ teacher:false },{ status:403 }]) {
    const h = await harness(options);
    assert.equal(h.$('workspace').hidden,true);
    assert.equal(h.$('recessReport').hidden,true);
    assert.equal(h.$('recessStudents').children.length,0);
    if (options.guest) {
      assert.equal(h.$('authPanel').hidden,false);
      assert.match(h.$('signinTop').href,/#recess$/);
    } else assert.match(h.$('recessStatus').textContent,/權限/);
    if (!options.status) assert.deepEqual(h.calls,['/api/me']);
  }
});

test('filters include wrong-only and legacy-only students and preserve genuine zeroes', async () => {
  const { $ } = await harness();
  $('recessClass').value = '101'; $('recessClass').onchange();
  assert.equal($('recessStudents').children.length,2);
  $('recessSeat').value = '11'; $('recessSeat').onchange();
  const cells = () => $('recessStudents').children[0].children.slice(1).map(cell => cell.textContent);
  assert.deepEqual(cells().slice(0,8),['101','11','0','0','1','1','0','1']);
  $('recessClear').click();
  $('recessClass').value = '102'; $('recessClass').onchange();
  assert.deepEqual(cells().slice(0,9),['102','10','2','2','0','0','0','0','未記錄']);
  $('recessSeat').value = '30'; $('recessSeat').onchange();
  assert.equal($('recessCsv').disabled,true);
  assert.equal($('recessEmpty').hidden,false);
});

test('the teacher seat filter offers seat 33 for sixth grade', async () => {
  const sixth = { ...students[0], studentId:'60333', classId:603, seat:33 };
  const { $ } = await harness({ students:[...students, sixth] });
  $('recessClass').value = '603';
  $('recessClass').onchange();
  assert.equal($('recessSeat').children.at(-1).value, '33');
  $('recessSeat').value = '33';
  $('recessSeat').onchange();
  assert.equal($('recessStudents').children.length, 1);
});

test('clearing requires confirmation and sends only checked students in the current filter', async () => {
  const { $, state, confirmations, clearRequests } = await harness();
  const checks = node => [node, ...node.children.flatMap(checks)].filter(item => item.type === 'checkbox');
  function select(index) {
    const [checkbox] = checks($('recessStudents').children[index]);
    assert.ok(checkbox.attrs['aria-label']);
    checkbox.checked = true;
    checkbox.onchange({ target: checkbox, currentTarget: checkbox });
  }
  assert.equal($('recessDelete').disabled, true);
  select(2);
  $('recessClass').value = '101';
  $('recessClass').onchange();
  select(1);
  await $('recessDelete').click();
  assert.match(confirmations[0], /歸零/);
  assert.deepEqual(clearRequests, []);
  state.confirmed = true;
  await $('recessDelete').click();
  assert.equal(clearRequests.length, 1);
  assert.deepEqual(clearRequests[0].studentIds, ['10111']);
  assert.match(clearRequests[0].requestId, /^[0-9a-f-]{36}$/i);
  assert.deepEqual(state.students.map(s => s.studentId), ['10110', '10210']);
  assert.equal($('recessStudents').children.length, 1);
});

test('student details follow an exclusive cursor and distinguish answer results from older credits', async () => {
  const { $,calls } = await harness();
  await $('recessStudents').children[0].children.at(-1).children[0].click();
  assert.equal(calls.at(-1),route + '/details?studentId=10110');
  assert.equal($('recessMore').hidden,false);
  await $('recessMore').click();
  assert.equal(calls.at(-1),route + '/details?studentId=10110&before=20');
  assert.equal($('recessMore').hidden,true);
  assert.deepEqual($('recessRows').children.map(row => row.children[4].textContent),
    ['答對','答對（已集點）','答錯','舊點數']);
});

test('export keeps the active filters on every page, quotes untrusted cells and omits session IDs', async () => {
  const { $,calls,files } = await harness();
  $('recessClass').value = '101'; $('recessClass').onchange();
  $('recessSeat').value = '10'; $('recessSeat').onchange();
  await $('recessCsv').click();
  assert.deepEqual(calls.slice(-2),[route + '/details?classId=101&seat=10',route + '/details?classId=101&seat=10&before=20']);
  const csv = Buffer.from(await files[0].arrayBuffer()).toString('utf8');
  assert.equal(csv.charCodeAt(0),0xfeff);
  assert.equal(csv.split('\r\n').length,5);
  assert.match(csv,/"'=1\+1"/);
  assert.doesNotMatch(csv,/DO-NOT-EXPORT/);
});

test('expired login clears the previous report and closes its dialog', async () => {
  const h = await harness();
  await h.$('recessStudents').children[0].children.at(-1).children[0].click();
  assert.equal(h.$('recessDialog').open,true);
  h.state.status = 401;
  await h.$('recessMore').click();
  assert.equal(h.$('authPanel').hidden,false);
  assert.equal(h.$('recessDialog').open,false);
  assert.equal(h.$('recessRows').children.length,0);
  assert.equal(h.$('recessPanel').hidden,true);
});

test('a slow recess response cannot repopulate the panel after leaving it', async () => {
  let resolve;
  const h = await harness({ block:new Promise(r => { resolve = r; }) });
  await h.switchTab('#classroom');
  resolve(); await tick();
  assert.equal(h.$('workspace').hidden,false);
  assert.equal(h.$('recessPanel').hidden,true);
  assert.equal(h.$('recessStudents').children.length,0);
});

test('missing service configuration and temporary errors never resemble an empty valid result', async () => {
  const h = await harness({ status:503, code:'teacher_configuration' });
  assert.match(h.$('recessStatus').textContent,/尚未設定/);
  assert.equal(h.$('recessReport').hidden,true);
  h.state.code = 'network_error';
  await h.$('recessRefresh').click();
  assert.match(h.$('recessStatus').textContent,/無法取得/);
  assert.equal(h.$('recessReport').hidden,true);
  h.state.status = 200; h.state.students = [];
  await h.$('recessRefresh').click();
  assert.equal(h.$('recessReport').hidden,false);
  assert.equal(h.$('recessEmpty').hidden,false);
});

test('bonus detail rows are labeled without turning basic or legacy records into extra challenges', async () => {
  const valid = { kind: 'chance', round: 1, tile: 5 };
  const rows = [
    { ...item, round: 3, isBonus: true, bonus: valid },
    { ...item, round: 3, isBonus: true, bonus: { kind: 'fate', round: 2, tile: 29 }, correct: false, credited: false },
    { ...item, round: 1, isBonus: true, bonus: valid },
    { ...item, round: 2, isBonus: false, bonus: null },
    { ...item, round: null, isBonus: true, bonus: valid, legacy: true, recordedAt: null, correct: null },
    { ...item, round: 3, isBonus: true, bonus: { kind: 'chance', round: 2, tile: 13 } }
  ];
  const { $ } = await harness({ rows });
  await $('recessStudents').children[0].children.at(-1).children[0].click();
  assert.deepEqual($('recessRows').children.map(row => row.children[1].textContent),
    ['加碼題', '加碼題', '1', '2', '—', '3']);
  assert.deepEqual($('recessRows').children.map(row => row.children[4].textContent),
    ['答對', '答錯', '答對', '答對', '舊點數', '答對']);
});

test('bonus CSV uses the round label and never includes untrusted source metadata or session identifiers', async () => {
  const rows = [
    { ...item, round: 3, isBonus: true, bonus: { kind: 'chance', round: 1, tile: 21,
      note: '=PRIVATE-METADATA', ticket: 'DO-NOT-EXPORT' } },
    { ...item, round: 3, isBonus: true, bonus: { kind: '=PRIVATE-METADATA', round: 1, tile: 5 },
      tileName: '<script>alert(1)</script>' },
    { ...item, round: 2, isBonus: false, bonus: null },
    { ...item, round: null, isBonus: false, bonus: null, legacy: true, correct: null }
  ];
  const { $, files } = await harness({ rows });
  await $('recessCsv').click();
  const csv = Buffer.from(await files[0].arrayBuffer()).toString('utf8');
  assert.equal(csv.charCodeAt(0), 0xfeff);
  assert.equal(csv.split('\r\n').length, rows.length + 1);
  assert.equal((csv.match(/加碼題/g) || []).length, 1);
  assert.match(csv, /"加碼題","NA-01-L1"/);
  assert.match(csv, /"2","NA-01-L1"/);
  assert.doesNotMatch(csv, /PRIVATE-METADATA|DO-NOT-EXPORT|ticket|sessionId/);
  assert.equal(csv.split('\r\n')[0], '\uFEFF"班級","座號","紀錄時間（臺灣）","回合","題號","主題","結果","獲得點數"');
});
