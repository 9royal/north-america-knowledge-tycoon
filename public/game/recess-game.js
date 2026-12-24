/* Loaded after classroom-online. Preserve its dispatch, including the local
 * vehicle trial. Only a registered recess answer can enter the outbox. */
(function () {
  'use strict';
  const cloud = globalThis.NARecessSync;
  const teacher = document.createElement('a');
  teacher.id = 'localRecord';
  teacher.href = '/teacher/index.html#recess';
  teacher.textContent = '教師後台・下課紀錄';
  teacher.target = '_blank';
  teacher.rel = 'noopener';
  $('localRecord').replaceWith(teacher);
  if (!cloud) {
    globalThis.NARecessBridge = Object.freeze({ bonusEligible: () => false });
    return;
  }

  let gameId = '', gameSession = null, gameStudent = '';
  let status = { pending: 0, syncing: false };
  let resultView = null;
  const label = (node, text) => {
    if (typeof globalThis.NAStudentReading?.label === 'function') globalThis.NAStudentReading.label(node, text);
    else if (node.textContent !== text) node.textContent = text;
  };
  const box = document.createElement('section');
  box.id = 'recessSyncStatus';
  box.className = 'recessSync';
  box.hidden = true;
  box.setAttribute('aria-label', '累積點數');
  const title = document.createElement('strong');
  const pointLabel = document.createElement('span');
  const pointValue = document.createElement('span');
  const note = document.createElement('span');
  const retry = document.createElement('button');
  const detail = document.createElement('small');
  title.id = 'recessCloudPoints';
  pointLabel.className = 'recessPointLabel';
  pointValue.className = 'recessPointValue';
  title.append(pointLabel, pointValue);
  note.id = 'recessSyncNote';
  note.setAttribute('role', 'status');
  retry.textContent = '重試';
  retry.type = 'button';
  retry.onclick = () => cloud.flush();
  detail.id = 'recessSyncDetail';
  detail.hidden = true;
  $('flashPointPanel').append(detail);
  box.append(title, note, retry);
  $('flashPointPanel').insertAdjacentElement('afterend', box);

  const active = () => Boolean(student && !trial && level && !window.NAVehicleControls?.isClass()
    && !document.body.classList.contains('classroom'));
  const isRecess = () => !window.NAVehicleControls?.isClass() && !document.body.classList.contains('classroom');
  function bonusSource(value) {
    if (!value || ![1, 2].includes(value.round)
      || !(value.kind === 'chance' && [5, 21].includes(value.tile)
        || value.kind === 'fate' && [13, 29].includes(value.tile))) return null;
    return { kind: value.kind, round: value.round, tile: value.tile };
  }
  function challengeState() {
    let value;
    try { value = globalThis.NARecessChallenge?.state(); } catch (_) {}
    return {
      questionNumber: value?.questionNumber ?? round,
      questionTotal: value?.questionTotal === 3 ? 3 : 2,
      bonusActive: value?.bonusActive === true,
      bonus: bonusSource(value?.bonus)
    };
  }
  function confirmedTotal() {
    if (!active()) return null;
    const value = cloud.summary(student.id);
    return value?.studentId === student.id && Number.isSafeInteger(value.total) && value.total >= 0 ? value.total : null;
  }
  function shortStatus(total) {
    if (status.error && /未能寫入本機|未能加入待傳清單|無法讀取本機|待傳資料無法讀取/.test(status.error)) {
      return '紀錄未能儲存，請保留此頁並找老師。';
    }
    if (status.error && /權限|舊點數|無法啟動/.test(status.error)) return '紀錄需要確認，請找老師。';
    if (status.pending) return '紀錄尚未送出，請稍候。';
    if (status.error) return total === null ? '點數尚未確認，請稍候。' : '部分紀錄尚未確認，請稍候。';
    return '';
  }
  function currentResult(options) {
    const registered = active();
    const total = confirmedTotal();
    const questions = challengeState().questionTotal;
    return {
      ...options,
      eyebrow: '',
      stats: [
        { label: '答對', value: `${score}／${questions} 題` },
        ...(registered ? [{ label: '累積點數', value: total === null ? '確認中' : `${total} 點` }] : [])
      ],
      message: registered ? shortStatus(total) : '自由試玩不集點。'
    };
  }
  function matchingResult(options) {
    return isRecess() && phase === 'finished' && options?.key === `flash:${session}`;
  }
  // The shared feedback model remains untouched. Adapt only recess results as
  // they are shown, so reopening a result always reads the latest confirmed total.
  const results = globalThis.NAResults;
  const showDescriptor = results && Object.getOwnPropertyDescriptor(results, 'show');
  if (typeof results?.show === 'function' && !Object.isFrozen(results) && showDescriptor?.writable !== false) {
    const previousShow = results.show;
    results.show = function (options = {}) {
      const recess = matchingResult(options);
      const panel = previousShow.call(this, recess ? currentResult(options) : options);
      if (recess && panel) {
        const eyebrow = panel.querySelector('.na-results-eyebrow');
        if (eyebrow) eyebrow.hidden = true;
      }
      resultView = recess && active() && panel ? {
        key: options.key, studentId: student.id, panel,
        value: panel.querySelector('.na-results-stat:last-child dd'),
        message: panel.querySelector('#naResultsMessage')
      } : null;
      return panel;
    };
  }
  function updateResult(total) {
    if (!resultView || !active() || phase !== 'finished' || resultView.key !== `flash:${session}`
      || resultView.studentId !== student.id || !resultView.panel.open) return;
    const { panel, value, message } = resultView;
    // Updating these exact nodes does not reopen the dialog, replace action
    // buttons, reset scroll, or move keyboard focus when a response arrives.
    if (value) label(value, total === null ? '確認中' : `${total} 點`);
    if (message) {
      const text = shortStatus(total);
      label(message, text); message.hidden = !text;
      const references = (panel.getAttribute('aria-describedby') || '').split(/\s+/)
        .filter(id => id && id !== message.id);
      if (text) references.push(message.id);
      if (references.length) panel.setAttribute('aria-describedby', references.join(' '));
      else panel.removeAttribute('aria-describedby');
    }
  }
  function update() {
    box.hidden = !active();
    if (box.hidden) { resultView = null; return; }
    const total = confirmedTotal();
    label(pointLabel, total === null ? '點數確認中' : '累積點數');
    label(pointValue, total === null ? '' : `${total} 點`);
    pointValue.hidden = total === null;
    const message = shortStatus(total);
    label(note, message); note.hidden = !message;
    const detailText = status.error || (status.pending
      ? `還有 ${status.pending} 筆紀錄待同步，請保留本機資料。` : '');
    detail.textContent = detailText; detail.hidden = !detailText;
    label(retry, '重試');
    retry.hidden = status.syncing || (!status.error && !status.pending);
    box.classList.toggle('recessSyncWarning', Boolean(status.error || status.pending));
    if (phase === 'finished' && !$('summary').hidden)
      label($('summaryText'), `答對 ${score}／${challengeState().questionTotal} 題`);
    updateResult(total);
  }

  function begin() {
    if (!active()) return false;
    if (gameSession !== session || gameStudent !== student.id || !gameId) {
      try {
        gameId = crypto.randomUUID();
      } catch (_) {
        status = { error: '此裝置無法啟動雲端同步，請先保留本機紀錄。' };
        update();
        return false;
      }
      gameSession = session;
      gameStudent = student.id;
    }
    return true;
  }

  globalThis.NARecessBridge = Object.freeze({
    bonusEligible(kind, roll, tile) {
      if (!active() || globalThis.navigator?.onLine === false || typeof cloud.bonusEligible !== 'function'
        || !bonusSource({ kind, round: roll, tile }) || !begin()) return false;
      try { return cloud.bonusEligible(student.id, gameId, roll, kind) === true; }
      catch (_) { return false; }
    }
  });

  const confirm = $('regConfirm').onclick;
  $('regConfirm').onclick = async function (...args) {
    const result = await confirm.apply(this, args);
    if ($('registration').hidden && phase === 'ready' && begin()) {
      update();
      void cloud.prepare(student.id, gameId);
    }
    return result;
  };
  const previousAnswer = answer;
  answer = function (index) {
    const challenge = challengeState();
    const base = [1, 2].includes(challenge.questionNumber) && !challenge.bonusActive;
    const bonus = challenge.questionNumber === 3 && challenge.questionTotal === 3
      && challenge.bonusActive && challenge.bonus;
    const track = active() && phase === 'question' && !answered && current
      && Number.isInteger(index) && index >= 0 && index < current.options.length
      && round >= 1 && round <= 2 && (base || bonus);
    const event = track && begin() ? {
      studentId: student.id, sessionId: gameId, round: challenge.questionNumber, questionId: current.id,
      selectedIndex: index, recordedAt: new Date().toISOString(),
      ...(bonus ? { bonus: challenge.bonus } : {})
    } : null;
    const result = previousAnswer(index);
    if (event && answered && phase === 'feedback') cloud.record(event);
    return result;
  };
  const previousSync = sync;
  sync = function (...args) {
    const result = previousSync.apply(this, args);
    update();
    return result;
  };
  cloud.subscribe(next => { status = next; update(); });
})();
