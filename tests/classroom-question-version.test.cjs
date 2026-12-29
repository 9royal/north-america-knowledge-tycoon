'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/game/classroom-online.js'), 'utf8');
const plain = value => JSON.parse(JSON.stringify(value));
function section(start, end) {
  const from = source.indexOf(start), to = source.indexOf(end, from);
  assert.ok(from >= 0 && to > from, `Missing production section: ${start}`);
  return source.slice(from, to);
}
const production = section('  const isIndividual =', '  const onlineEntry =')
  + section('  function clearDisplayedQuestion()', '  function presentEvent(')
  + section('  function reconcileView()', '  async function mutate(')
  + section('  async function mutate(', "  $('refreshClass').onclick")
  + section('  answer = function (optionIndex)', "  $('continue').onclick");

function element() {
  const classes = new Set();
  return {
    children: [], hidden: true, dataset: {},
    classList: { add: value => classes.add(value), contains: value => classes.has(value) },
    append(child) { this.children = this.children.filter(item => item !== child); this.children.push(child); },
    replaceChildren(...children) { this.children = children; }
  };
}
function pending(revision = 'rev-1', text = '目前閱讀題') {
  return { id: 'turn-1', status: 'question', questionRevision: revision,
    question: { id: 'same-question-id', question: text, options: ['選項甲', '選項乙'] } };
}
function resultAnswer(question = pending().question) {
  return { turnId: 'turn-1', stage: 1, seat: 1, questionId: question.id, question,
    selectedIndex: 0, correctIndex: 1, correct: false, reward: 0,
    correctAnswer: '選項乙', explanation: '該次作答使用的解析。' };
}
function harness() {
  const nodes = new Map(), calls = [], notices = [], shown = [];
  const $ = id => { if (!nodes.has(id)) nodes.set(id, element()); return nodes.get(id); };
  const state = { room: { stage: 1, status: 'active' }, group: { activePlayerId: 'student-2' }, pending: pending() };
  const context = vm.createContext({
    $, remote: state, credential: { token: 'test-token' }, connected: true, mutation: false,
    animating: false, answered: false, busy: false, phase: 'ready', current: null,
    viewKey: '', heldFeedback: null, dismissedFeedback: '', requestRetry: null,
    displayedQuestionRevision: '', displayedQuestionTurnId: '', refreshes: 0,
    active: () => true, mayAct: () => true, uuid: () => 'test-request-id', turnText: () => '',
    sync() {}, presentEvent() {}, ui: { notice: value => notices.push(value) },
    make() { return element(); }, write(node, text) { node.textContent = text; },
    showQuestion(question) {
      shown.push(question); context.current = question; context.answered = false;
      context.phase = 'question'; $('overlay').hidden = false;
      $('opts').replaceChildren(...question.options.map((_, index) => {
        const button = element(); button.dataset.index = String(index); return button;
      }).reverse());
    },
    refreshState() { context.refreshes++; return Promise.resolve(); },
    applyState(next) { context.remote = next; return true; },
    async api(route, options) {
      calls.push({ route, body: plain(options.body) });
      const answer = resultAnswer(context.remote.pending.question);
      return { state: { ...context.remote, pending: null, lastAnswer: answer }, lastAnswer: answer };
    }
  });
  // Accessing an updated local BANK must never rebuild historical feedback.
  Object.defineProperty(context, 'BANK', { get() { throw new Error('Feedback read local BANK'); } });
  vm.runInContext(production, context, { filename: 'classroom-online.js' });
  return { context, $, calls, notices, shown };
}

test('feedback displays the server question snapshot and refreshes safely when it is absent', () => {
  const h = harness(), saved = resultAnswer({ ...pending().question, question: '作答當時的舊版題目' });
  h.context.presentFeedback(saved, true);
  assert.equal(h.shown[0].question, '作答當時的舊版題目');
  assert.equal(h.context.phase, 'feedback');
  assert.ok(h.$('opts').children[1].classList.contains('right'));
  assert.equal(h.$('feedback').children.at(-1).textContent, saved.explanation);

  h.context.presentFeedback({ ...saved, question: undefined }, true);
  assert.equal(h.shown.length, 1, 'No replacement question should be guessed');
  assert.equal(h.$('overlay').hidden, true);
  assert.equal(h.context.refreshes, 1);
  h.context.remote = { ...h.context.remote, pending: null, lastAnswer: saved };
  h.context.reconcileView();
  assert.equal(h.shown.length, 2, 'Recovered snapshot can be displayed');
});

test('same-turn revision changes redraw the question, and a stale click never submits an option', async () => {
  const h = harness();
  h.context.presentQuestion(h.context.remote.pending);
  h.context.remote.pending = pending('rev-2', '更新後的閱讀題');
  await h.context.answer(0);
  assert.equal(h.calls.length, 0);
  assert.equal(h.shown.at(-1).question, '更新後的閱讀題');
  assert.match(h.notices.at(-1), /重新閱讀/);

  h.context.remote.pending = pending('rev-3', '再更新後的閱讀題');
  h.context.reconcileView();
  assert.equal(h.context.displayedQuestionRevision, 'rev-3');
  assert.equal(h.context.viewKey, 'turn-1:question:rev-3');
  const renderCount = h.shown.length;
  h.context.reconcileView();
  assert.equal(h.shown.length, renderCount, 'Unchanged polls preserve the current view');
  await h.context.answer(0);
  assert.deepEqual(h.calls[0].body, {
    turnId: 'turn-1', questionRevision: 'rev-3', optionIndex: 0, requestId: 'test-request-id'
  });
});

test('network retry retains the displayed revision and request ID, but cancels a choice known to be stale', async () => {
  for (const revised of [false, true]) {
    const h = harness(), success = h.context.api;
    h.context.api = async (route, options) => {
      h.calls.push({ route, body: plain(options.body) });
      throw Object.assign(new Error('暫時斷線'), { code: 'network' });
    };
    h.context.presentQuestion(h.context.remote.pending);
    await h.context.answer(1);
    const retry = h.context.requestRetry;
    assert.equal(typeof retry, 'function');
    if (revised) {
      h.context.remote.pending = pending('rev-2');
      h.context.reconcileView();
    }
    h.context.api = success; h.context.connected = true;
    await retry();
    if (revised) {
      assert.equal(h.calls.length, 1, 'Old option must not be posted again');
      assert.equal(h.context.requestRetry, null);
      assert.match(h.notices.at(-1), /重新閱讀/);
    } else {
      assert.equal(h.calls.length, 2);
      assert.deepEqual(h.calls[1].body, h.calls[0].body);
    }
  }
});

test('a 409 question_version_mismatch asks for page refresh and does not claim a scored answer', async () => {
  const h = harness();
  h.context.api = async () => { throw Object.assign(new Error('old server message'), {
    status: 409, code: 'question_version_mismatch'
  }); };
  h.context.presentQuestion(h.context.remote.pending);
  await h.context.answer(0);
  assert.match(h.notices.at(-1), /重新整理頁面.*本次未計分/);
  assert.equal(h.context.requestRetry, null);
  assert.equal(h.context.displayedQuestionRevision, '');
  assert.equal(h.context.answered, false);
  assert.equal(h.context.refreshes, 1);
});

test('the displayed first answer forwards its ticket, never the second attempt', async () => {
  for(const status of ['question','revision']){
    const h=harness();
    h.context.remote.pending.status=status;
    h.context.remote.answerTicket='test-only';
    h.context.presentQuestion(h.context.remote.pending);
    await h.context.answer(0);
    assert.equal(h.calls[0].body.answerTicket,status==='question'?'test-only':undefined);
  }
});

test('side answers lock on the first tap, use the original option and expire locally without polling', async () => {
  let now=0, tick, calls=[];
  const opts=[0,1].map(index=>({dataset:{index},classList:{toggle(){}}}));
  const dom={opts:{children:opts},overlay:{hidden:false},teamQuestionNotice:{}};
  const context={remote:{room:{status:'active'},pending:pending('v1'),side:{until:20000,index:3,groupIndex:0,picked:null}},
    $:id=>dom[id],phase:'question',connected:true,displayedQuestionTurnId:'turn-1',displayedQuestionRevision:'v1',
    performance:{now:()=>now},setTimeout:f=>{tick=f},clearTimeout:()=>{},uuid:()=> 'id',
    api:async(path,req)=>calls.push([path,req.body.optionIndex])};
  context.displayedQuestionRevision=context.remote.pending.questionRevision;
  vm.runInNewContext('let sideTimer,sideAttempt;'+section('  function paintSide()', '  function turnText()'),context);
  context.paintSide();assert.match(dom.teamQuestionNotice.textContent,/20 秒/);
  now=20000;tick();await context.submitSide(0);
  assert.ok(opts.every(x=>x.disabled));assert.equal(calls.length,0);
  context.remote.side.until=30000;
  await Promise.all([context.submitSide(1),context.submitSide(0)]);
  assert.deepEqual(calls,[['/api/student/side',1]]);
  assert.ok(opts.every(x=>x.disabled));assert.match(dom.teamQuestionNotice.textContent,/已旁答/);
});

test('the main and side buttons share a 15 s opening time and a first tap freezes all choices', async () => {
  for (const main of [true,false]) {
    let now=0, tick;
    const calls=[], opts=[0,1].map(index=>({dataset:{index},classList:{toggle(){}},disabled:false}));
    const dom={opts:{children:opts,dataset:{}},overlay:{hidden:false},teamQuestionNotice:{dataset:{},style:{setProperty(){}}}};
    const remote={room:{status:'active',sidePlay:true,rules:{reward:10}},pending:pending('v1'),
      reading:{remainingMs:15000,until:15000},side:main?null:{until:20000,index:3,groupIndex:0,picked:null}};
    const context={remote,$:id=>dom[id],phase:'question',connected:true,answered:false,mutation:false,
      displayedQuestionTurnId:remote.pending.id,displayedQuestionRevision:remote.pending.questionRevision,
      myTurn:()=>main,mayAct:()=>main,performance:{now:()=>now},setTimeout:f=>{tick=f},clearTimeout:()=>{},
      uuid:()=> 'id',api:async(path,req)=>calls.push([path,req.body.optionIndex])};
    vm.runInNewContext('let sideTimer,sideAttempt;'+section('  function paintReading()', '  function turnText()'),context);
    context.paintReading();
    assert.match(dom.teamQuestionNotice.textContent,/15 秒後開放/);
    now=14999; tick();
    assert.equal(dom.opts.dataset.reading,'locked');
    assert.ok(opts.every(x=>x.disabled));
    if (!main) await context.submitSide(0);
    assert.equal(calls.length,0);
    now=15000; tick();
    assert.equal(dom.opts.dataset.reading,'open');
    assert.ok(opts.every(x=>!x.disabled));
    if (main) {
      now=24000; context.paintReading();
      assert.ok(opts.every(x=>!x.disabled));
      context.mutation=true; context.paintReading();
    } else {
      assert.match(dom.teamQuestionNotice.textContent,/5 秒後截止/);
      await Promise.all([context.submitSide(1),context.submitSide(0)]);
      assert.deepEqual(calls,[['/api/student/side',1]]);
    }
    assert.equal(dom.opts.dataset.reading,'sent');
    assert.ok(opts.every(x=>x.disabled));
  }
});
