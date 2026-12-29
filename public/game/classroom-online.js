/* v0.13.6: personal classroom abilities, one completed question per turn. */
(function () {
  'use strict';
  const ui = window.NAVehicleControls;
  const base = { renderReg, sync, answer, resetGame, confirm: $('regConfirm').onclick,
    roll: $('roll').onclick, next: $('continue').onclick, finish: $('finishClass').onclick,
    nextPlayer: $('nextPlayer').onclick };
  const sessionKey = 'NA_classroom_active_v10';
  const tokenPrefix = 'NA_classroom_token_v10_';
  const resumeKey = 'NA_classroom_recent_v158';
  let roomInfo = null, remote = null, credential = null;
  let connected = true, mutation = false, animating = false, joining = false, polling = false;
  let sideTimer, sideAttempt, readingRequest;
  let selectedDice = 1, viewKey = '', heldFeedback = null, dismissedFeedback = '';
  let displayedQuestionRevision = '', displayedQuestionTurnId = '';
  let requestRetry = null, pollTimer = null, lookupGeneration = 0, joinAttempt = null, connectionError = '';
  let pollFailures = 0;
  let tokenStorageOK = true;
  let resuming = false, recoverySeat = 0;
  const seenTolls = new Set();
  let tollInProgress = '';
  const active = () => !!credential && !!remote;
  const isIndividual = () => remote?.room.assetMode === 'individual';
  const isCyclic = () => remote?.room.turnPolicy === 'cyclic-one';
  const hasAbilities = () => isIndividual() && remote?.room.abilitiesEnabled === true;
  const abilityInfo = character => globalThis.NACharacterAbilities?.forCharacter(character);
  const assetOwner = state => state.room.assetMode === 'individual' ? state.player : state.group || state.player;
  const seatLabel = seat => String(seat ?? '').padStart(2, '0') + ' 號';
  const onlineEntry = () => ui.isClass() && regMode !== 'trial';
  const myTurn = () => !!remote?.group && remote.group.activePlayerId === remote.player.id;
  const mayAct = () => active() && connected && !mutation && !animating && remote.room.status === 'active' && myTurn();
  const statusNames = { lobby: '準備中', active: '進行中', paused: '教師暫停中', ended: '已結束' };
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const uuid = () => crypto.randomUUID();
  const normalizeCode = value => String(value || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6);
  const tokenKey = (code, seat) => tokenPrefix + code + '_' + seat;
  const enteredRecovery = () => $('recoveryCode').value.trim().toUpperCase();

  document.querySelector('.modePicker').insertAdjacentHTML('afterend', `
    <section id="quickClassroomResume" hidden aria-label="繼續課堂冒險">
      <button id="resumeClassroom" type="button">繼續上一場</button>
      <p id="resumeClassroomStatus" role="status"></p>
    </section>
    <section id="roomEntry" hidden aria-label="加入課堂場次">
      <label for="roomCode">輸入老師提供的房號</label>
      <div class="roomCodeRow"><input id="roomCode" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="6" placeholder="6 碼房號"><button id="findRoom" type="button">讀取場次</button></div>
      <p id="roomInfo" role="status">同組同一張棋盤，每人自己的角色與遊戲幣，完成一題就換下一位。</p>
      <details id="recoveryDetails"><summary>更換裝置或恢復座號</summary><label for="recoveryCode">老師提供的 8 碼換機碼</label><input id="recoveryCode" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="8" placeholder="輸入換機碼，再選原座號"><p>使用原座號和換機碼即可恢復角色與進度。</p></details>
    </section>`);
  $('vehicleBar').insertAdjacentHTML('beforebegin', `
    <section id="teamPanel" hidden aria-label="本組狀態"><div class="teamHeading"><div><span id="roomBadge"></span><h2 id="teamName"></h2></div><div id="personalProgress"></div></div><div id="personalAbility" hidden aria-live="polite"></div><ol id="teamMembers" aria-label="組員操作順序"></ol><div class="teamTurnRow"><strong id="turnNotice" role="status"></strong><button id="reviewTurn" type="button" hidden></button><button id="refreshClass" type="button">重新連線</button></div></section>`);
  $('questionCard').insertAdjacentHTML('afterbegin', '<div id="teamQuestionNotice" hidden role="status"></div>');
  $('eventChoice').insertAdjacentHTML('afterend', '<section id="abilityPanel" hidden aria-label="角色能力選擇"></section><div id="questionAbility" hidden role="status"></div>');
  $('regCharacters').insertAdjacentHTML('afterend', '<div id="regAbility" hidden aria-live="polite"></div>');
  $('modeClass').querySelector('small').textContent = '每題換人・個人賺幣換車';
  $('finishClass').textContent = '離開場次';
  document.querySelector('footer>span').textContent = 'v0.15.11 · 北美知識大亨｜閱讀、擲骰，出發探索。';
  $('gameTeacher').textContent = $('regTeacher').textContent = '教師專區';

  function readSaved(code, seat) {
    try { return localStorage.getItem(tokenKey(code, seat)); } catch { return null; }
  }
  function saveCredential(value) {
    credential = value;
    try { sessionStorage.setItem(sessionKey, JSON.stringify(value)); } catch { /* A new tab can still use local storage. */ }
    try {
      localStorage.setItem(tokenKey(value.code, value.seat), value.token);
      localStorage.setItem(resumeKey, JSON.stringify({ code: value.code, seat: value.seat }));
      tokenStorageOK = true;
    } catch { tokenStorageOK = false; }
  }
  function clearActiveCredential() {
    credential = null;
    try { sessionStorage.removeItem(sessionKey); } catch { /* Existing server record is unaffected. */ }
  }
  function recentCredential(roomCode) {
    try {
      const recent = JSON.parse(localStorage.getItem(resumeKey));
      const token = recent && readSaved(recent.code, recent.seat);
      if (token && (!roomCode || roomCode === recent.code)) return { ...recent, token };
      if (!roomCode && localStorage.getItem(resumeKey) !== null) return null;
      // v0.15.7 kept a token per seat but did not record the most recent one.
      const matches = Object.keys(localStorage).filter(key => key.startsWith(tokenPrefix))
        .map(key => key.slice(tokenPrefix.length).match(/^([A-Z0-9]{6})_(\d{1,2})$/))
        .filter(match => match && (!roomCode || roomCode === match[1]));
      if (matches.length === 1) {
        const [, code, seat] = matches[0];
        return { code, seat: Number(seat), token: readSaved(code, seat) };
      }
    } catch { /* Storage may be unavailable on shared devices. */ }
    return null;
  }
  function updateQuickResume() {
    const saved = recentCredential(normalizeCode($('roomCode').value));
    $('quickClassroomResume').hidden = !saved || active() || regMode === 'trial';
    $('resumeClassroom').disabled = resuming || joining;
    $('resumeClassroom').textContent = resuming ? '正在找回進度…' : saved ? `繼續上一場｜${seatLabel(saved.seat)}` : '繼續上一場';
  }
  async function resumeClassroom(saved) {
    if (!saved?.token || resuming || joining || active()) return false;
    resuming = true; updateQuickResume();
    $('resumeClassroomStatus').textContent = '';
    try {
      const result = await api('/api/student/state', { token: saved.token });
      saveCredential(saved);
      connectState(result.state);
      return true;
    } catch (error) {
      if ([401, 404].includes(error.status)) {
        clearActiveCredential();
        try {
          const key = tokenKey(saved.code, saved.seat);
          if (localStorage.getItem(key) === saved.token) localStorage.removeItem(key);
        } catch { /* Existing enrollment remains in the room. */ }
        $('modeClass').click(); $('roomCode').value = saved.code;
        recoverySeat = saved.seat;
        await lookupRoom();
        if (roomInfo?.code === saved.code) {
          $('recoveryDetails').open = true;
          $('recoveryCode').focus();
          $('regWarning').textContent = '請向老師取得換機碼，沿用原座號繼續。';
        }
      } else {
        $('resumeClassroomStatus').textContent = error.message;
        if ($('quickClassroomResume').hidden) $('roomInfo').textContent = error.message;
      }
      return false;
    } finally { resuming = false; updateQuickResume(); }
  }
  $('resumeClassroom').onclick = () => resumeClassroom(recentCredential(normalizeCode($('roomCode').value)));
  async function api(path, options = {}) {
    const controller = options.controller || new AbortController();
    const timeout = setTimeout(() => controller.abort(), typeof options.watch === 'string' && options.watch.split('.')[1] === '9' ? 24500 : 15000);
    const headers = { Accept: 'application/json', 'X-NA-Classroom-Version': '15' };
    const token = options.token === undefined ? credential?.token : options.token;
    if (options.watch) headers['X-NA-Watch'] = options.watch;
    if (token) headers.Authorization = 'Bearer ' + token;
    if (options.body) headers['Content-Type'] = 'application/json';
    try {
      const response = await fetch(path, { method: options.body ? 'POST' : 'GET', credentials: 'same-origin',
        headers, body: options.body ? JSON.stringify(options.body) : undefined, cache: 'no-store', signal: controller.signal });
      const type = response.headers.get('content-type') || '';
      if (!type.includes('application/json')) throw Object.assign(new Error('目前無法取得場次資料，請重新連線。'), { code: 'not_json' });
      const result = await response.json();
      // A previous server version may ignore watch headers. Never tight-loop.
      if (options.watch && result.unchanged && !['signal','timeout'].includes(response.headers.get('X-NA-Wake'))) result.watchOff = true;
      if (!response.ok || !result.ok) throw Object.assign(new Error(result.error?.message || '操作未完成，請再試一次。'), { code: result.error?.code, status: response.status });
      return result;
    } catch (error) {
      if (error.name === 'AbortError' || error instanceof TypeError) {
        throw Object.assign(new Error('連線暫時中斷。請重新連線確認進度；同一次操作不會重複計分。'), { code: 'network' });
      }
      throw error;
    } finally { clearTimeout(timeout); }
  }

  function renderRegistrationAbilities(enabled, preview) {
    const panel = $('regAbility');
    panel.hidden = !enabled;
    if (!enabled) return;
    for (const [index, button] of Array.from($('regCharacters').children).entries()) {
      const info = abilityInfo(index);
      if (!info) continue;
      button.append(make('small', 'regAbilityName', info.name));
      button.setAttribute('aria-description', `${info.name}。${info.description}`);
    }
    const info = abilityInfo(regCharacter);
    const summary = info ? `${info.name}｜${info.description}` : '點選角色可查看能力並試聽台詞。';
    const rule = preview ? '此處可預覽能力。連線課堂中，個人連對兩題後，下一回合可使用一次。'
      : '個人連對兩題後，下一回合可使用一次。';
    panel.replaceChildren(make('strong', '', summary), make('div', '', rule));
  }

  renderReg = function () {
    const wantsOnline = onlineEntry();
    if (wantsOnline && roomInfo) {
      regGrade = Math.floor(roomInfo.classId / 100);
      regClass = roomInfo.classId % 100;
    }
    base.renderReg(wantsOnline ? roomInfo?.capacity : 0);
    updateQuickResume();
    $('roomEntry').hidden = !wantsOnline;
    $('regGrades').closest('.regGroup').hidden = wantsOnline;
    if (wantsOnline) $('classGroup').hidden = true;
    document.querySelector('.regLayout').hidden = wantsOnline && !roomInfo;
    document.querySelector('.regBottom').hidden = wantsOnline && !roomInfo;
    const preview = ui.isClass() && regMode === 'trial';
    const shared = roomInfo && roomInfo.assetMode !== 'individual';
    renderRegistrationAbilities(preview || (wantsOnline && !shared && roomInfo?.abilitiesEnabled === true), preview);
    if (!wantsOnline) return;
    $('regTitle').textContent = '加入課堂冒險';
    $('regHelp').textContent = '加入老師的場次，和組員一起探索北美';
    $('regPoints').textContent = '加入場次';
    $('regResume').textContent = '';
    document.querySelector('#regHero .heroTag').textContent = shared ? '舊合作場次・共用資產・每人兩次' : '每人完成一題・輪流探索';
    document.querySelector('#regCharacters').previousElementSibling.textContent = shared
      ? '舊合作場次：共用輪序第一位的角色，原有組資產繼續保留'
      : '選擇自己的冒險夥伴，遊戲幣與載具各自累積';
    if (shared) $('regHelp').textContent = '加入舊合作場次：共用角色、載具與遊戲幣，沿用兩輪規則';
    if (!roomInfo) { $('regConfirm').disabled = true; return; }
    $('regPath').textContent = `${roomInfo.classId} 班${regSeat ? ' ' + regSeat + ' 號' : '・請選座號'}${regCharacter >= 0 ? '｜' + chars[regCharacter] : ''}`;
    const recovering = enteredRecovery().length === 8;
    $('regConfirm').disabled = joining || resuming || !regSeat || (regCharacter < 0 && !recovering && !readSaved(roomInfo.code, regSeat));
    $('regConfirm').textContent = joining ? '加入中…' : recovering || readSaved(roomInfo.code, regSeat) ? '回到我的組別' : '加入冒險';
  };

  async function lookupRoom() {
    const code = normalizeCode($('roomCode').value);
    $('roomCode').value = code;
    if (code.length !== 6) { $('roomInfo').textContent = '請輸入完整的 6 碼房號。'; return; }
    const generation = ++lookupGeneration;
    roomInfo = null; regSeat = 0; regCharacter = -1;
    globalThis.NACharacterVoice?.clear();
    $('findRoom').disabled = true;
    $('roomInfo').textContent = '正在讀取場次…'; renderReg();
    try {
      const result = await api('/api/rooms/' + encodeURIComponent(code) + '/info', { token: null });
      if (generation !== lookupGeneration) return;
      roomInfo = result.room;
      if (recoverySeat) { regSeat = recoverySeat; recoverySeat = 0; }
      $('roomInfo').textContent = `${roomInfo.classId} 班｜${roomInfo.title}｜${roomInfo.assetMode === 'individual' ? '每題換人・個人資產' : '舊合作場次・共用資產'}｜${statusNames[roomInfo.status]}｜已加入 ${result.joined}／${roomInfo.capacity} 人`;
      if (roomInfo.assetMode === 'individual' && ['active','paused'].includes(roomInfo.status) && result.joined < roomInfo.capacity)
        $('roomInfo').textContent += '｜仍可加入，系統會安排組別';
      if (roomInfo.firstLapRequired) $('roomInfo').textContent += '｜繞完自己的第一圈後可買地';
      if (roomInfo.cardEdition === 158) $('roomInfo').textContent += '｜每完成一圈 ＋20 幣';
      renderReg();
    } catch (error) { if (generation === lookupGeneration) $('roomInfo').textContent = error.message; }
    finally { if (generation === lookupGeneration) $('findRoom').disabled = false; }
  }
  $('findRoom').onclick = lookupRoom;
  $('recoveryCode').oninput = () => {
    if (!roomInfo || !regSeat) return;
    const returning = enteredRecovery().length === 8 || !!readSaved(roomInfo.code, regSeat);
    $('regConfirm').disabled = joining || resuming || (regCharacter < 0 && !returning);
    $('regConfirm').textContent = returning ? '回到我的組別' : '加入冒險';
  };
  $('roomCode').onkeydown = event => { if (event.key === 'Enter') { event.preventDefault(); lookupRoom(); } };
  $('roomCode').oninput = () => {
    const code = normalizeCode($('roomCode').value); $('roomCode').value = code;
    if (!roomInfo || code !== roomInfo.code) {
      lookupGeneration++; roomInfo = null; regSeat = 0; regCharacter = -1; joinAttempt = null; recoverySeat = 0;
      $('recoveryCode').value = ''; $('resumeClassroomStatus').textContent = '';
      globalThis.NACharacterVoice?.clear();
      $('findRoom').disabled = false; $('roomInfo').textContent = '輸入房號後，請先讀取場次。'; renderReg();
    }
  };
  $('regConfirm').onclick = async function () {
    if (!onlineEntry()) { base.confirm(); return; }
    if (joining || resuming || !roomInfo || !regSeat) return;
    const recoveryCode = enteredRecovery() || undefined;
    const savedToken = readSaved(roomInfo.code, regSeat);
    if (savedToken && !recoveryCode) return resumeClassroom({ code: roomInfo.code, seat: regSeat, token: savedToken });
    if (regCharacter < 0 && recoveryCode?.length !== 8) return;
    joining = true; renderReg();
    const code = roomInfo.code, seat = regSeat;
    const fields = { seat, character: Math.max(0, regCharacter), recoveryCode };
    const fingerprint = code + JSON.stringify(fields);
    if (joinAttempt?.fingerprint !== fingerprint) joinAttempt = { fingerprint, body: { ...fields, requestId: uuid() } };
    try {
      const result = await api('/api/rooms/' + encodeURIComponent(code) + '/join', {
        token: recoveryCode ? null : savedToken, body: joinAttempt.body
      });
      joinAttempt = null;
      saveCredential({ code, seat, token: result.token });
      $('recoveryCode').value = '';
      connectState(result.state, { preserveCharacterVoice: true });
    } catch (error) {
      $('regWarning').textContent = error.message;
      if (error.status >= 400 && error.status < 500) joinAttempt = null;
      if (error.code === 'seat_taken' || /recovery/.test(error.code || '')) $('recoveryDetails').open = true;
    } finally {
      joining = false;
      if (!active()) { $('regConfirm').disabled = false; $('regConfirm').textContent = '加入冒險'; }
    }
  };

  function connectState(state, { preserveCharacterVoice = false } = {}) {
    globalThis.NAPropertyUI?.hideDecision();
    globalThis.NASound?.stopAll({ preserveCharacterVoice }); globalThis.NAFeedback?.clearResults();
    session++; viewKey = ''; heldFeedback = null; dismissedFeedback = ''; requestRetry = null;
    clearDisplayedQuestion();
    connected = true; selectedDice = assetOwner(state).diceCount || 1;
    seenTolls.clear();
    for (const receipt of state.recentTolls || []) rememberToll(receipt.id);
    if (state.pending?.tollReceipt) rememberToll(state.pending.tollReceipt.id);
    $('registration').hidden = true;
    $('summary').hidden = true;
    $('overlay').hidden = true;
    document.body.classList.add('onlineClassroom');
    applyState(state, { reconnect: true });
    pollFailures = 0;
    schedulePoll();
    ui.notice(state.room.status === 'lobby' ? '已加入場次，等待老師開始。' : '已回到本組的冒險進度。');
  }

  function applyState(state, options = {}) {
    if (!credential) return false;
    // A slow poll must never undo an answer or a teacher action that arrived first.
    if (remote?.room.id === state.room.id && state.room.revision < remote.room.revision) return false;
    const changedStage = remote && remote.room.stage !== state.room.stage;
    const changedGroup = remote?.group?.id !== state.group?.id;
    const justEnded = remote?.room.status !== 'ended' && state.room.status === 'ended';
    if (tollInProgress && (state.room.status !== 'active' || state.pending?.tollReceipt?.id !== tollInProgress)) {
      tollInProgress = ''; globalThis.NABoardToll?.clear();
    }
    if (changedStage || changedGroup) {
      globalThis.NAPropertyUI?.hideDecision();
      if (remote) globalThis.NASound?.stopAll();
      globalThis.NAFeedback?.clearResults();
      session++; animating = false; viewKey = ''; heldFeedback = null; dismissedFeedback = ''; requestRetry = null;
      clearDisplayedQuestion();
      $('overlay').hidden = true; $('garage').hidden = true;
    }
    if (justEnded && animating) { session++; animating = false; }
    const hit = state.lastCardHit;
    const newHit = hit && !options.reconnect && remote && !changedGroup && !changedStage && remote.player.id === state.player.id &&
      remote.room.id === state.room.id && remote.lastCardHit?.id !== hit.id;
    if (state.reading) {
      const remaining = state.reading.remainingMs;
      const same = remote?.pending?.id === state.pending.id && remote.group?.revision === state.group?.revision &&
        remote.room.status === state.room.status && remote.reading;
      state.reading.until = remaining == null ? Infinity : Math.min(performance.now() + remaining, same?.until ?? Infinity);
    }
    if (state.side) {
      const until = performance.now() + state.side.remainingMs;
      state.side.until = remote?.pending?.id === state.pending.id && remote.side && remote.group?.revision === state.group?.revision && remote.room.status === state.room.status ? Math.min(until, remote.side.until) : until;
    }
    // The committed next player goes straight to the live dice. Keep the
    // previous question and explanation available from the turn panel.
    const incoming = state.room.sidePlay && state.room.status === 'active' &&
      !state.pending && state.group?.activePlayerId === state.player.id &&
      state.lastAnswer && state.lastAnswer.stage === state.room.stage &&
      state.lastAnswer.playerId !== state.player.id && !options.deferView &&
      !animating && !heldFeedback && (options.reconnect || remote?.group?.activePlayerId !== state.player.id);
    if (incoming) {
      dismissedFeedback = state.lastAnswer.turnId;
      clearTimeout(sideTimer);
      $('overlay').hidden = true;
    }
    remote = state; connected = true; connectionError = '';
    if (justEnded) globalThis.NASound?.stopAll();
    if (state.room.status === 'ended' && isIndividual()) { heldFeedback = null; dismissedFeedback = state.lastAnswer?.turnId || ''; }
    if (state.room.status === 'ended') { if (justEnded) globalThis.NAPropertyUI?.closeAssets?.(); globalThis.NAPropertyUI?.hideDecision(); }
    selectedDice = Math.min(selectedDice, window.NAClassroom.VEHICLES.find(v => v.id === (assetOwner(state).vehicle || 'scooter')).maxDice);
    const holdingEvent = ['question', 'property'].includes(state.pending?.status) && viewKey === questionViewKey(state.pending) + ':event';
    ui.applyOnline(state, !animating && !options.keepPosition && !holdingEvent, selectedDice);
    globalThis.NAClassroomScene?.setRound(state.group?.sceneRound);
    if (state.room.status !== 'active' || !myTurn() || state.pending) $('garage').hidden = true;
    if (incoming) {
      // Reconcile the authorized dice before rasterizing the whole board.
      // Never paint a stale frame over another turn or a running move.
      reconcileView();
      showMissedTolls(state);
      requestAnimationFrame(() => {
        if (remote === state && !animating && !tollInProgress) render();
      });
    } else {
      const feedback = !state.pending && state.lastAnswer && state.room.status === 'active' &&
        state.lastAnswer.stage === state.room.stage && dismissedFeedback !== state.lastAnswer.turnId &&
        viewKey !== state.lastAnswer.turnId + ':feedback' && !heldFeedback;
      if (!feedback || animating || options.deferView) sync();
      if (!animating && !options.deferView) { render(); reconcileView(); showMissedTolls(state); }
    }
    if (newHit && state.room.status === 'active' && !document.hidden) {
      ui.notice(hit.title + '｜' + hit.detail);
      globalThis.NASound?.play('negativeCard', { character: hit.character, key: 'card:' + hit.id });
    }
    return true;
  }

  function currentView(state) {
    const { room, group } = state;
    const revision = room.status === 'lobby' || !group ? room.revision : `${group.id}:${group.revision}`;
    return `${room.stage}:${room.status}:${revision}`;
  }

  function pollDelay(state, failures, random = Math.random()) {
    if (failures) return Math.min(2000 * 2 ** (failures - 1), 16000) + random * 500;
    const { room, group, player, pending } = state;
    if (room.status === 'ended') return 15000 + random * 2000;
    // Until the shared gate opens the actor cannot advance this turn.
    // Keep one pre-open status check, staggered across groups. A manual
    // refresh, foregrounding or reconnect still checks immediately.
    if (room.status === 'active' && group?.activePlayerId === player.id &&
        state.reading?.remainingMs != null && Number.isFinite(state.reading.until)) {
      const left = state.reading.until - performance.now();
      if (left > 6000) return left - 1250 + random * 550;
    }
    if (room.status !== 'active' || !group?.activePlayerId || group.activePlayerId === player.id) return 4400 + random * 1000;
    const next = group.turnIndex + 1;
    const nextId = group.turnPolicy === 'two-rounds' && next >= group.totalTurns ? null : group.memberIds[next % group.memberIds.length];
    if (nextId !== player.id) return 7400 + random * 1200;
    // Only the incoming seat checks frequently, while an answer can advance the turn.
    const roomScale = Math.max(1, (room.actualGroupCount ?? 1) / 8);
    const delay = ['question', 'revision'].includes(pending?.status) ? 700 + random * 75 : 1200 + random * 130;
    return delay * roomScale;
  }

  let watchController = null;
  function cancelWatch() {
    if (watchController) { watchController.abort(); watchController = null; polling = false; }
  }
  function stopPolling() {
    clearTimeout(pollTimer);
    pollTimer = null;
  }

  function schedulePoll() {
    stopPolling();
    if (!active() || remote.room.status === 'ended' || document.hidden || pollFailures === Infinity) return;
    pollTimer = setTimeout(() => refreshState({ background: true }), remote.watch && !pollFailures && !mutation
      ? 25 + Math.random() * 40 : pollDelay(remote, pollFailures));
  }

  async function refreshState({ background = false, scheduleOnly = false } = {}) {
    if (!background && !scheduleOnly) cancelWatch();
    if (!active() || polling) return;
    if (mutation || scheduleOnly || (background && document.hidden)) { schedulePoll(); return; }
    const path = '/api/student/state' + (background ? '?view=' + encodeURIComponent(currentView(remote)) : '');
    stopPolling();
    polling = true;
    const current = credential;
    const watch = background && !pollFailures && remote.watch;
    const controller = watch ? (watchController = new AbortController()) : null;
    const { result, error } = await api(path, { watch, controller }).then(result => ({ result }), error => ({ error }));
    if (controller && controller !== watchController) return;
    watchController = null;
    polling = false;
    try {
      if (credential !== current || mutation) return;
      if (error) {
        const message = error.status === 401 ? '加入憑證已失效，請離開後向老師取得換機碼。' : error.message;
        const statusChanged = connected || connectionError !== message;
        connected = false;
        pollFailures = error.status === 401 ? Infinity : Math.min(4, pollFailures + 1);
        connectionError = message;
        if (statusChanged) sync();
        return;
      }
      pollFailures = 0;
      if (result.unchanged) {
        if (result.watchOff) delete remote.watch;
        const statusChanged = !connected;
        connected = true;
        connectionError = '';
        if (statusChanged) sync();
      } else applyState(result.state);
    } finally { schedulePoll(); }
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) { cancelWatch(); stopPolling(); } else return refreshState(); });
  window.addEventListener('online', () => refreshState());
  window.addEventListener('offline', () => { if (active()) { connected = false; sync(); } });

  function seatOf(id) { return remote?.group?.members.find(p => p.id === id)?.seat; }
  // Keep the countdown local. No polling or board redraw on a clock tick.
  // A question starts once on the actor's device, after movement, tolls,
  // and image loading. A late reply must never replace another question.
  async function refreshAfterReadingConflict(token) {
    try {
      const result=await api('/api/student/state');
      if (credential?.token===token) applyState(result.state);
    } catch { connected=false; }
  }
  async function startReading() {
    const {pending,reading}=remote, owner=credential;
    if (readingRequest?.turn===pending.id || !mayAct() || document.hidden) return;
    const task=readingRequest={turn:pending.id};
    const current=()=>owner===credential && remote?.pending?.id===pending.id &&
      remote.pending.questionRevision===pending.questionRevision && remote.reading?.remainingMs===null &&
      remote.room.status==='active' && displayedQuestionTurnId===pending.id;
    try {
      const photos=Array.from($('qimages').querySelectorAll('img'));
      if (photos.length) await Promise.race([Promise.all(photos.map(im=>im.decode?.().catch(()=>{}))),wait(2500)]);
      await new Promise(resolve=>requestAnimationFrame(resolve));
      if (!current() || !mayAct() || document.hidden) return;
      const body={requestId:uuid(),index:reading.index,groupIndex:reading.groupIndex,
        turnId:pending.id,questionRevision:pending.questionRevision};
      const result=await api('/api/student/reading',{body});
      if (current() && applyState(result.state)) schedulePoll();
    } catch (err) {
      if (current()) {
        ui.notice('正在重新確認閱讀時間…');
        await wait(1000);
        if (current()) await refreshState();
      }
    } finally {
      if (readingRequest===task) {
        readingRequest=null;
        if (current() && !document.hidden && connected) {
          clearTimeout(sideTimer);
          sideTimer=setTimeout(()=>{ if (current()) paintReading(); },1500);
        }
      }
    }
  }
  function paintReading() {
    clearTimeout(sideTimer);
    if (!remote?.reading || phase!=='question' || $('overlay').hidden || !connected ||
        remote.room.status!=='active' || displayedQuestionTurnId!==remote.pending?.id ||
        displayedQuestionRevision!==remote.pending.questionRevision) return;
    const {reading,side,pending}=remote, now=performance.now(), main=myTurn();
    const notice=$('teamQuestionNotice'), opts=$('opts');
    const starting=reading.remainingMs===null;
    const left=starting ? 15000 : Math.max(0,reading.until-now);
    const remaining=side ? Math.max(0,side.until-now) : 0;
    const attempt=sideAttempt?.id===pending.id ? sideAttempt : null;
    const chosen=side?.picked ?? attempt?.option;
    const seconds=Math.ceil((left || remaining)/1000);
    let mode='locked', message;
    if (left) {
      const who=main?'主答':remote.room.sidePlay?'旁答':'閱讀';
      message=starting ? who+' · 準備閱讀中…' : who+' · 先讀短文，再選答案　'+seconds+' 秒後開放';
      if (starting && main) void startReading();
    } else if (main) {
      mode=answered || mutation ? 'sent' : 'open';
      message=mode==='sent'?'主答送出中…':'現在可以主答 · 答對 ＋'+remote.room.rules.reward+' 幣 · 點一次就送出';
    } else if (chosen!=null) {
      mode='sent';message=side?.picked!=null?'已旁答，等待主答揭曉':attempt.message;
    } else if (remaining) {
      mode='open';message='旁答答對 ＋2 幣 · '+seconds+' 秒後截止 · 主答送出即截止';
    } else {
      mode='closed';message=side?'旁答時間到，等待主答':'等待主答送出答案';
    }
    const enabled=mode==='open' && (main ? mayAct() && !answered : !!side && !mutation);
    notice.dataset.reading=opts.dataset.reading=mode;
    notice.style.setProperty('--read-width',(left ? left/15000 : enabled && side ? remaining/5000 : 0)*100+'%');
    if (notice.textContent!==message) notice.textContent=message;
    for (const button of opts.children) {
      if (button.disabled===enabled) button.disabled=!enabled;
      button.classList.toggle('sideSelected',Number(button.dataset.index)===chosen);
    }
    const activeMs=left || (enabled && side ? remaining : 0);
    if (!starting && activeMs>0) sideTimer=setTimeout(paintReading, Math.max(5,activeMs-(seconds-1)*1000));
  }
  function paintSide() {
    if (remote?.reading) return paintReading();
    clearTimeout(sideTimer);
    if (!remote?.side || phase !== 'question' || $('overlay').hidden || !connected ||
        remote.room.status !== 'active' || displayedQuestionTurnId !== remote.pending?.id ||
        displayedQuestionRevision !== remote.pending?.questionRevision) return;
    const {side,pending} = remote;
    const seconds = Math.max(0, Math.ceil((side.until - performance.now()) / 1000));
    const attempt = sideAttempt?.id === pending.id ? sideAttempt : null;
    const picked = side.picked ?? attempt?.option;
    const locked = picked != null || !seconds;
    $('teamQuestionNotice').textContent = side.picked != null ? '已旁答，等待主答揭曉' :
      attempt ? attempt.message : seconds ? '旁答答對 ＋2 幣 · ' + seconds + ' 秒 · 主答送出即截止' : '旁答時間到，等待主答';
    for (const b of $('opts').children) {
      b.disabled = locked;
      b.classList.toggle('sideSelected', Number(b.dataset.index) === picked);
    }
    if (!locked) sideTimer = setTimeout(paintSide, Math.max(20, side.until - performance.now() - (seconds-1)*1000));
  }
  async function submitSide(optionIndex) {
    const {side,pending} = remote;
    if (phase !== 'question' || !connected || remote.room.status !== 'active' || pending?.status !== 'question' ||
        displayedQuestionTurnId !== pending.id || displayedQuestionRevision !== pending.questionRevision ||
        (remote.reading && !(performance.now() >= remote.reading.until)) ||
        side.picked != null || sideAttempt?.id === pending.id || performance.now() >= side.until) return;
    const attempt = sideAttempt = { id: pending.id, option:optionIndex, message:'正在送出旁答…' };
    paintSide();
    try {
      await api('/api/student/side', { body: { requestId:uuid(), index:side.index, groupIndex:side.groupIndex,
        turnId:pending.id, questionRevision:pending.questionRevision, optionIndex } });
      attempt.message = '已旁答，等待主答揭曉';
    } catch (err) {
      attempt.message = err.code === 'side_closed' ? '旁答已截止或已送出' : '連線中斷，請重新連線確認旁答';
      if (remote?.pending?.id === pending.id && err.code !== 'side_closed') refreshState();
    }
    if (remote?.pending?.id === pending.id) paintSide();
  }
  function turnText() {
    if (!connected) return connectionError || '連線中斷，重新連線後繼續。';
    if (remote.room.status === 'lobby') return '等待老師開始。組別在開局前仍可能調整。';
    if (remote.room.status === 'paused') return '老師暫停了冒險，可以先和組員討論閱讀內容。';
    if (remote.room.status === 'ended') return '這個場次已結束，紀錄已保存在場次中。';
    if (!remote.group?.activePlayerId) return isCyclic() ? '等待老師開始本組輪序。' : '舊合作場次已完成兩輪，等待老師開啟下一局。';
    const seat = seatOf(remote.group.activePlayerId);
    if (isCyclic()) return myTurn()
      ? `輪到你（${seatLabel(seat)}）！完成一題就換下一位。`
      : `輪到 ${seatLabel(seat)}，完成一題就換下一位；你可以一起閱讀與討論。`;
    return myTurn() ? '輪到你操作！組員可以一起討論。' : `現在由 ${seatLabel(seat)}操作，你可以一起閱讀與討論。`;
  }

  let rosterState = null;
  sync = function () {
    base.sync();
    $('teamPanel').hidden = !active();
    if (!active()) {
      $('teamQuestionNotice').hidden = true;
      $('personalAbility').hidden = true;
      if (!onlineEntry()) $('regAbility').hidden = true;
      if (onlineEntry()) {
        $('modeSubtitle').textContent = '課堂冒險 · 每題換人・個人資產';
        $('regPoints').textContent = '加入場次';
        document.querySelector('#regHero .heroTag').textContent = roomInfo && roomInfo.assetMode !== 'individual' ? '舊合作場次・共用資產・每人兩次' : '每人完成一題・輪流探索';
      }
      return;
    }
    const team = remote.group;
    const personal = isIndividual(), cyclic = isCyclic(), player = remote.player;
    document.body.classList.add('onlineClassroom');
    $('modeSubtitle').textContent = personal ? '課堂冒險 · 每題換人・個人資產' : '舊合作場次 · 共用資產・每人兩次';
    $('identityLabel').textContent = `${remote.room.classId} 班 ${remote.player.seat} 號`;
    $('roomBadge').textContent = `房號 ${remote.room.code} · ${personal ? '個人冒險' : '舊合作場次'} · 第 ${remote.room.stage} ${personal ? '段' : '局'} · ${statusNames[remote.room.status]}`;
    $('teamName').textContent = team ? `${team.name}的北美冒險` : '等待分組';
    $('personalProgress').textContent = cyclic
      ? `你已完成 ${player.answeredThisStage} 題｜答對 ${player.correctThisStage} 題`
      : `你已完成 ${player.answeredThisStage}／2 次`;
    $('personalAbility').hidden = !hasAbilities();
    if (hasAbilities()) {
      const info = abilityInfo(player.character);
      const currentAbility = remote.pending?.playerId === player.id ? remote.pending.ability : null;
      const status = currentAbility ? '這回合能力生效' : player.abilityReady ? '能力已就緒，下次輪到你時使用' : `連對進度 ${player.correctStreak || 0}／2`;
      $('personalAbility').replaceChildren(make('strong', '', `${info?.name || '角色能力'}｜${status}`), make('span', '', info?.short || '連續答對兩題可觸發'));
      $('personalAbility').classList.toggle('abilityReady', player.abilityReady || !!currentAbility);
    }
    // Opening and closing feedback can call sync repeatedly for the same
    // snapshot. The roster depends only on that snapshot, not the overlay.
    if (rosterState !== remote) {
      const members = $('teamMembers'); members.replaceChildren();
      (team?.members || []).forEach(p => {
        const item = make('li', p.id === team.activePlayerId && remote.room.status !== 'lobby' ? 'currentMember' : '');
        if (personal) {
          const swatch = make('span', 'playerSwatch'); swatch.style.backgroundColor = ui.playerColor(p.seat, p.id, remote); swatch.setAttribute('aria-hidden', 'true'); item.append(swatch);
        }
        item.append(make('span', 'memberSeat', `${seatLabel(p.seat)}${p.id === player.id ? '（你）' : ''}`));
        const details = personal
          ? `${chars[p.character]} · ${p.coins} 幣 · ${window.NAClassroom.VEHICLES.find(v => v.id === p.vehicle)?.name || '滑板車'} · ${p.answeredThisStage} 題`
          : `${p.answeredThisStage}／2`;
        item.append(make('small', '', details)); members.append(item);
        if (hasAbilities()) {
          const ability = make('span', 'memberAbility', globalThis.NACharacterAbilities?.progressText(p) || `連對 ${p.correctStreak || 0}／2`);
          ability.classList.toggle('ready', !!p.abilityReady);
          item.append(ability);
        }
      });
      rosterState = remote;
    }
    $('turnNotice').textContent = remote.pending?.status === 'property' && !myTurn() ? `等待 ${seatLabel(remote.pending.seat)}處理土地` : turnText();
    globalThis.NAPropertyUI?.setDecisionEnabled(mayAct());
    const review = $('reviewTurn');
    review.hidden = !(remote.room.sidePlay && mayAct() && !remote.pending && !heldFeedback &&
      remote.lastAnswer?.turnId && dismissedFeedback === remote.lastAnswer.turnId &&
      remote.lastAnswer.stage === remote.room.stage && remote.lastAnswer.playerId !== player.id);
    if (!review.hidden) {
      const side = remote.sideResult?.turnId === remote.lastAnswer.turnId && remote.sideResult;
      review.textContent = (side ? side.reward ? '旁答 ＋2 幣' : '旁答未答對' : '上一題') + ' · 看解析';
      review.classList.toggle('sideReward', !!side);
      review.onclick = () => {
        if (mayAct() && !remote.pending && !heldFeedback && remote.lastAnswer?.turnId === dismissedFeedback)
          presentFeedback(remote.lastAnswer, true);
      };
    }
    $('refreshClass').hidden = connected && !requestRetry;
    $('refreshClass').disabled = mutation || polling;
    $('refreshClass').textContent = requestRetry ? '重試並確認進度' : '重新連線';
    $('hud').textContent = team ? personal
      ? `${team.name} · 第 ${team.round} 輪｜你：${chars[player.character]} · ${String(player.pos).padStart(2, '0')} ${names[player.pos]}`
      : `${team.name}｜${chars[team.character]}｜第 ${team.round} 輪｜${String(pos).padStart(2, '0')} ${names[pos]}` : '等待老師分組';
    $('roll').disabled = !mayAct() || !!remote.pending || !!heldFeedback || (!cyclic && player.turnsUsed >= 2);
    $('roll').textContent = remote.room.status === 'lobby' ? '等待老師開始' : !team?.activePlayerId ? (cyclic ? '等待輪序' : '本組完成') : myTurn() ? `擲 ${selectedDice} 顆骰子` : `等待 ${seatLabel(seatOf(team.activePlayerId))}`;
    $('garageButton').textContent = personal ? '我的車庫' : '本組車庫';
    $('walletLabel').textContent = personal ? '我的遊戲幣' : '本組遊戲幣';
    document.querySelector('.diceSelection>span').textContent = personal ? myTurn() ? '你這回合擲幾顆？' : '你下次擲幾顆？' : '這回合擲幾顆？';
    $('garageButton').disabled = !mayAct() || !!remote.pending || !!heldFeedback;
    $('finishClass').textContent = '離開場次'; $('finishClass').disabled = mutation || animating;
    $('changeIdentity').disabled = $('freePlay').disabled = true;
    document.querySelectorAll('#diceOptions button').forEach((button, index) => {
      const n = index + 1;
      button.disabled = !mayAct() || !!remote.pending || !!heldFeedback;
      button.setAttribute('aria-pressed', String(n === selectedDice));
      button.onclick = () => {
        if (!mayAct() || remote.pending || heldFeedback) return;
        selectedDice = n; ui.applyOnline(remote, false, selectedDice); sync();
      };
    });
    if (remote.pending && !animating) restoreDiceResult(remote.pending);
    ui.setSaveStatus(!connected ? '尚未確認最新進度，請重新連線。' : tokenStorageOK ? '場次進度已同步' : '場次進度已同步；這台裝置無法保留加入憑證，請保留本頁。', !connected || !tokenStorageOK);
    if ($('teamQuestionNotice').dataset?.reading) {
      delete $('teamQuestionNotice').dataset.reading;
      delete $('opts').dataset.reading;
      clearTimeout(sideTimer);
    }
    $('teamQuestionNotice').hidden = $('overlay').hidden;
    $('teamQuestionNotice').textContent = turnText();
    $('teamQuestionNotice').classList.toggle('yourTurn', myTurn());
    if (!$('overlay').hidden) {
      $('qmeta').textContent = `${team?.name || ''} · 第 ${team?.round || 1} 輪 · ${personal ? `你的 ${player.coins} 遊戲幣` : `本組 ${team?.coins || 0} 遊戲幣`}`;
      const nextTurn = $('feedback').querySelector('.nextTurnFeedback');
      if (nextTurn) nextTurn.textContent = turnText();
      if (phase === 'question') Array.from($('opts').children).forEach(b => {
        b.disabled = !!remote.reading || !mayAct() || answered || !displayedQuestionRevision
          || (remote.pending?.status === 'revision' && Number(b.dataset.index) === remote.pending.revision?.firstSelectedIndex);
      });
      if (remote.reading) paintReading();
      else if (remote.side) paintSide();
      if (phase === 'event' && remote.pending?.status === 'choice') Array.from($('eventChoice').children).forEach(b => { b.disabled = !mayAct(); });
      if (phase === 'ability') {
        $('abilityPanel').setAttribute('aria-busy', String(mutation || animating));
        $('abilityPanel').querySelectorAll('button').forEach(b => { b.disabled = !mayAct(); });
      }
      if (phase === 'feedback' && remote.room.status === 'ended') $('continue').textContent = personal ? '查看我的成果' : '查看本組結果';
    }
    const complete = !cyclic && team && !team.activePlayerId && remote.room.status !== 'lobby';
    $('summary').hidden = !(complete || remote.room.status === 'ended');
    if (!$('summary').hidden) {
      $('summary').querySelector('strong').textContent = remote.room.status === 'ended' ? '場次已結束' : '本組完成！';
      const finalTotal = personal ? globalThis.NAAssetHonors?.total(remote.room, player) : null;
      $('summaryText').textContent = personal
        ? `你完成 ${player.answeredThisStage} 題，答對 ${player.correctThisStage} 題，總資產 ${finalTotal != null ? finalTotal + ' 幣' : '待確認'}。你的角色與載具進度已留在這個場次。`
        : `你答對 ${player.correctThisStage}／${player.answeredThisStage} 題｜本組本局完成 ${team?.answeredThisStage || 0} 題，現有 ${team?.coins || 0} 幣。${remote.room.status === 'ended' ? '' : '等待老師開啟下一局。'}`;
      $('nextPlayer').textContent = '離開場次';
      const honors = personal && remote.room.status === 'ended'
        ? globalThis.NAAssetHonors?.rank(remote.room, team?.members || []) : null;
      const myAssets = finalTotal;
      globalThis.NAFeedback?.setResults({
        key: `classroom:${remote.room.id}:${remote.room.stage}:${remote.room.status === 'ended' ? 'ended' : 'complete'}`,
        title: remote.room.status === 'ended' ? '課堂冒險結束！' : '本組完成兩輪！',
        eyebrow: personal ? (honors?.length ? '本組財產榮譽榜' : '我的課堂成果') : '舊合作場次・本組成果',
        triggerLabel: personal ? (honors?.length ? '財產榮譽榜' : '查看我的成果') : '查看本組結果',
        identity: `${remote.room.classId} 班 ${seatLabel(player.seat)}｜${team?.name || '尚未分組'}${personal ? '・' + chars[player.character] : ''}`,
        stats: [
          { label: '你本段完成', value: `${player.answeredThisStage} 題` },
          { label: '你本段答對', value: `${player.correctThisStage} 題` },
          { label: personal && myAssets != null ? '你的總資產' : personal ? '你的遊戲幣' : '本組遊戲幣', value: `${personal ? (myAssets ?? player.coins) : team?.coins || 0} 幣` }
        ],
        ...(honors?.length ? { honors, completionSound:'completionApplause', ownId: player.id, groupName: team.name } : {}),
        message: remote.room.status === 'ended'
          ? '已完成的作答與進度已保存在這個場次；尚未作答的題目不計入成果。'
          : '本組已完成兩輪，等待老師開啟下一局。個人作答與原有組資產均已保留。',
        primaryLabel: '離開場次', onPrimary: leaveRoom, secondaryLabel: '返回棋盤'
      });
    }
  };

  function restoreDiceResult(pending) {
    const faces = visibleFaces(pending);
    Array.from($('classDice').children).forEach((shell, index) => {
      const face = faces[index];
      if (!face) return;
      const cube = shell.querySelector('.diceCube'), mover = shell.querySelector('.diceMover');
      // Only the acting player runs Web Animations. Avoid forced animation
      // and style flushes on the other seats when showing a shared result.
      if (pending.playerId === remote.player.id || animating) {
        cube.getAnimations().forEach(a => a.cancel());
        mover.getAnimations().forEach(a => a.cancel());
      }
      const [a, b] = angles[face - 1];
      cube.style.transform = `rotateX(${a}deg) rotateY(${b}deg)`;
      mover.style.transform = 'translate(0,0)';
    });
    const who = isIndividual() ? `${pending.playerId === remote.player.id ? '你' : seatLabel(pending.seat)}：` : '';
    const steps = Number.isInteger(pending.movementSteps) ? pending.movementSteps : pending.total;
    const rolled = faces.reduce((sum, face) => sum + face, 0);
    const movement = pending.status === 'ability' ? ' · 等待選擇路線'
      : steps < 0 ? ` · 後退 ${Math.abs(steps)} 格` : steps !== rolled ? ` · 前進 ${steps} 格` : '';
    const weather = pending.blizzard ? ' · 北極暴風雪' : '';
    $('result').textContent = who + faces.join(' ＋ ') + ` ＝ ${rolled}` + movement + weather;
    $('result').style.display = 'block';
    $('classDice').setAttribute('aria-label', `骰出 ${faces.join('、')} 點，合計 ${rolled} 點${movement}${weather}`);
  }

  function clearDisplayedQuestion() {
    displayedQuestionRevision = ''; displayedQuestionTurnId = '';
  }
  function questionViewKey(pending) {
    return pending.id + ':question:' + (pending.questionRevision || '') + (pending.status === 'revision' ? ':revision' : '');
  }
  function visibleFaces(pending) {
    const faces = pending.faces.slice(), reroll = pending.status === 'ability' ? pending.ability?.reroll : null;
    if (reroll && Number.isInteger(reroll.dieIndex) && faces[reroll.dieIndex] && Number.isInteger(reroll.newValue)) faces[reroll.dieIndex] = reroll.newValue;
    return faces;
  }
  function hideAbilityPrompt() {
    $('abilityPanel').hidden = true; $('abilityPanel').replaceChildren();
    $('questionAbility').hidden = true; $('questionAbility').replaceChildren();
  }
  function presentQuestionAbility(pending) {
    const ability = pending.ability;
    if (!ability || (ability.kind !== 'hint' && ability.kind !== 'revision')) return;
    const host = $('questionAbility');
    host.hidden = false;
    if (ability.kind === 'hint') {
      const evidence = Array.isArray(ability.evidence) ? ability.evidence.filter(quote => typeof quote === 'string' && quote && pending.question.passage.includes(quote)) : [];
      if (ability.phase === 'unavailable' || !evidence.length) {
        host.append(make('strong', '', `${ability.name}｜本題線索尚未更新`), make('span', '', '請閱讀原文作答。'));
        return;
      }
      const marked = globalThis.NACharacterAbilities?.highlightEvidence($('passage'), pending.question.passage, evidence);
      host.append(make('strong', '', `${ability.name}｜${marked ? '關鍵線索亮起了' : '閱讀線索'}`), make('span', '', marked ? '讀一讀標亮的文字，再選出你的答案。' : '讀一讀以下原文線索，再選出你的答案。'));
      if (!marked) {
        // Keep the approved phonetics intact if a future renderer cannot map a span.
        // Only the server-provided, exact passage extracts may be shown here.
        for (const quote of evidence) host.append(make('p', 'abilityHintQuote', quote));
      }
    } else if (pending.status === 'revision') {
      host.append(make('strong', '', '改寫結局｜再想想，還有一次修訂機會'),
        make('span', '', `重新閱讀後改選答案。修訂答對可得 ${Math.floor(remote.room.rules.reward / 2)} 幣；首次答錯已中斷連對。`));
      const first = pending.revision?.firstSelectedIndex;
      const prior = make('p', 'abilityAttemptNote', '第一次選擇：');
      const value = make('span');
      write(value, pending.question.options[first] || '', pending.question.zhuyin?.options?.[first]);
      prior.append(value); host.append(prior);
      Array.from($('opts').children).forEach(button => {
        if (Number(button.dataset.index) === first) {
          button.classList.add('firstAttempt');
          button.setAttribute('aria-description', '第一次選擇；請重新閱讀並改選另一個答案。');
        }
      });
    } else {
      host.append(make('strong', '', '改寫結局｜本題有一次修訂機會'), make('span', '', '先仔細閱讀。若第一次答錯，還能修訂一次，答對取得半額獎金。'));
    }
  }
  function presentQuestion(pending) {
    if (!pending?.question || typeof pending.questionRevision !== 'string' || !pending.questionRevision) {
      clearDisplayedQuestion();
      $('overlay').hidden = true; current = null; answered = false; busy = false; phase = 'ready'; viewKey = '';
      ui.notice('題目資料尚未完整同步，請重新整理頁面後再作答。');
      sync();
      refreshState();
      return;
    }
    hideAbilityPrompt();
    globalThis.NAPropertyUI?.hideDecision();
    const toll = pending.tollReceipt;
    const note = [
      pending.lapBonus ? seatLabel(pending.seat) + '完成一圈，起點獎勵 ＋' + pending.lapBonus + ' 幣' : '',
      pending.event ? `${pending.event.title}｜${pending.event.detail}` : '',
      toll?.sales?.length ? '銀行回收 ' + toll.sales.map(item => (names[item.tileIndex] || '') + item.label + ' ＋' + item.amount + ' 幣').join('、') : '',
      toll?.waived ? seatLabel(pending.seat) + '使用免繳通行券，本次免付過路費' : toll ? `${seatLabel(pending.seat)}支付 ${toll.amount} 幣過路費給 ${seatLabel(toll.payeeSeat)}${toll.amount < toll.required ? '（以現有現金支付）' : ''}` : '',
      pending.landLocked ? '完成自己的第一圈後才可買地' : ''
    ].filter(Boolean).join(' · ');
    showQuestion(pending.question, note);
    // Keep the independent shuffle in side play. Scoring uses original indices.
    if (!remote.room?.sidePlay) Array.from($('opts').children).sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index)).forEach(b => $('opts').append(b));
    presentQuestionAbility(pending);
    displayedQuestionRevision = pending.questionRevision; displayedQuestionTurnId = pending.id;
    viewKey = questionViewKey(pending); busy = true; sync();
  }
  function presentFeedback(answerData, keep = false) {
    const question = answerData.question;
    // Reuse the question, decoded illustrations and buttons only when
    // both the turn and its exact content revision are still on screen.
    const reuse = question && remote.room.sidePlay && phase === 'question' && !$('overlay').hidden &&
      displayedQuestionTurnId === answerData.turnId && displayedQuestionRevision &&
      displayedQuestionRevision === answerData.questionRevision && current?.id === question.id &&
      $('opts').children.length === question.options.length;
    clearDisplayedQuestion();
    if (!question) {
      const missingKey = answerData.turnId + ':feedback:missing';
      const needsRefresh = viewKey !== missingKey;
      viewKey = missingKey; heldFeedback = null;
      $('overlay').hidden = true; current = null; answered = false; busy = false; phase = 'ready';
      if (needsRefresh) {
        ui.notice('尚未取得這次作答的題目內容，正在重新同步；若仍未顯示，請重新整理頁面。');
        refreshState();
      }
      sync();
      return;
    }
    hideAbilityPrompt();
    if (reuse) {
      $('eventNotice').textContent = '';
      $('questionCard').scrollTop = 0;
      current = question;
    } else showQuestion(question);
    Array.from($('opts').children).sort((a, b) => Number(a.dataset.index) - Number(b.dataset.index)).forEach(b => {
      b.disabled = true;
      if (Number(b.dataset.index) === answerData.correctIndex) b.classList.add('right');
      else if (Number(b.dataset.index) === answerData.selectedIndex) b.classList.add('wrong');
      if (answerData.revised && Number(b.dataset.index) === answerData.revisionSelectedIndex && !answerData.revisionCorrect) b.classList.add('wrong');
      $('opts').append(b);
    });
    answered = true; phase = 'feedback'; busy = true;
    const who = answerData.playerId === remote.player?.id ? '你' : seatLabel(answerData.seat);
    const recipient = isIndividual() ? who : '本組';
    const heading = make('strong', '', answerData.revised
      ? answerData.revisionCorrect
        ? answerData.reward > 0 ? `修訂答對了！${recipient}獲得 ${answerData.reward} 幣` : `${who}修訂答對了！${answerData.duplicateReward ? '這題已領過獎勵。' : '這次沒有新增遊戲幣。'}`
        : `${who}已完成修訂，正確答案：`
      : answerData.correct
      ? answerData.reward > 0 ? `答對了！${recipient}獲得 ${answerData.reward} 幣` : `${who}答對了！這題已領過獎勵。`
      : `${who}已完成作答，正確答案：`);
    $('feedback').replaceChildren(heading); $('feedback').hidden = false;
    if (!answerData.correct) { const value = make('div'); write(value, answerData.correctAnswer, answerData.zhuyin?.correct_answer); $('feedback').append(value); }
    const explanation = make('div'); write(explanation, answerData.explanation, answerData.zhuyin?.explanation); $('feedback').append(explanation);
    if (answerData.revised || answerData.revisionCancelled) {
      $('feedback').append(make('p', 'revisionFeedback', answerData.revisionCancelled
        ? '修訂機會已隨教師結束或切換段落而結束；保留首次作答紀錄。'
        : '首次作答與修訂結果分別記錄；修訂不累積連對進度。'));
    }
    if (answerData.abilityTriggered) {
      const owner = remote.group?.members?.find(member => member.id === answerData.playerId);
      const info = abilityInfo(owner?.character ?? (answerData.playerId === remote.player?.id ? remote.player.character : -1));
      $('feedback').append(make('p', 'abilityUnlocked', `${who}連續答對兩題！${info?.name || '角色能力'}已就緒，下次輪到本人時生效。`));
    }
    if (remote.sideResult?.turnId === answerData.turnId) {
      const side = remote.sideResult;
      $('feedback').prepend(make('p', 'sideReward', side.reward ? '你的旁答答對了！ ＋2 幣' : '你的旁答未答對，不扣幣'));
    }
    if (isCyclic()) $('feedback').append(make('p', 'nextTurnFeedback', turnText()));
    $('continue').textContent = isCyclic()
      ? myTurn() ? '回到棋盤，開始下一題' : `回到棋盤，輪到 ${seatLabel(seatOf(remote.group?.activePlayerId))}`
      : remote.group?.activePlayerId ? '回到棋盤' : '查看本組結果';
    $('continue').hidden = false;
    viewKey = answerData.turnId + ':feedback';
    if (keep) heldFeedback = answerData;
    sync();
  }
  function abilityViewKey(pending) {
    return pending.id + ':ability:' + (pending.ability?.phase || 'choose');
  }
  function presentAbility(pending) {
    clearDisplayedQuestion(); hideAbilityPrompt();
    const ability = pending.ability;
    if (!ability || !Array.isArray(ability.options) || !ability.options.length) {
      $('overlay').hidden = true; viewKey = '';
      ui.notice('能力選項尚未完整同步，請重新連線後繼續。');
      refreshState(); return;
    }
    openOverlay(ability.name, '連續答對兩題的獎勵');
    phase = 'ability'; busy = true; answered = false; current = null;
    $('qbody').hidden = true; $('cardFlip').hidden = true; $('cardFlip').replaceChildren();
    $('eventChoice').hidden = true; $('eventChoice').replaceChildren();
    $('feedback').hidden = true; $('feedback').replaceChildren(); $('continue').hidden = true;
    const host = $('abilityPanel'); host.hidden = false;
    const actor = remote.group?.members?.find(member => member.id === pending.playerId);
    const info = abilityInfo(actor?.character);
    host.append(make('p', 'abilityIntro', info?.description || '選擇這次的移動方式。'));
    host.append(make('p', 'abilityRollSummary', `原骰點：${pending.faces.join(' ＋ ')} ＝ ${pending.total}`));
    if (ability.reroll) {
      host.append(make('p', 'abilityRerollResult', `第 ${ability.reroll.dieIndex + 1} 顆骰子：原本 ${ability.reroll.original} 點，重擲得到 ${ability.reroll.newValue} 點。選擇要保留的結果。`));
    }
    const controls = make('div', 'abilityChoices');
    if (ability.id === 'tom' && ability.phase !== 'rerolled') {
      pending.faces.forEach((face, dieIndex) => {
        const button = make('button', 'abilityReroll', `重擲第 ${dieIndex + 1} 顆（${face} 點）`);
        button.type = 'button';
        button.onclick = () => useMovementAbility(pending.id, { action: 'reroll', dieIndex });
        controls.append(button);
      });
    }
    for (const option of ability.options) {
      const button = make('button', 'abilityDestination'); button.type = 'button';
      button.append(make('strong', '', option.label), make('span', '', `${String(option.position).padStart(2, '0')} ${names[option.position] || '棋格'}`));
      button.onclick = () => useMovementAbility(pending.id, { action: 'choose', choice: option.id });
      controls.append(button);
    }
    host.append(controls, make('p', 'abilityFootnote', '選好後才移動與處理該格事件，這回合仍只完成一題。'));
    viewKey = abilityViewKey(pending); sync();
  }
  function useMovementAbility(turnId, fields) {
    if (!mayAct() || remote.pending?.id !== turnId || remote.pending.status !== 'ability') return;
    return mutate('/api/student/ability', { turnId, ...fields }, async result => {
      const pending = result.state.pending;
      if (!pending || remote.pending?.id !== turnId) { reconcileView(); return; }
      if (pending.status === 'ability') {
        await animateAbilityReroll(pending);
      } else await animateAbilityMove(pending, result.replayed ? null : result.transaction);
    });
  }
  function playTransaction(receipt) {
    if (!receipt || !active() || remote.room.status !== 'active' || receipt.playerId !== remote.player.id || !receipt.id) return false;
    if (receipt.type === 'toll' && !(receipt.amount > 0)) return false;
    const kind = receipt.type === 'vehicleEquip' ? 'vehicleSwitch' : receipt.type;
    if (!['landPurchase','houseBuild','houseUpgrade','vehiclePurchase','vehicleSwitch','toll'].includes(kind)) return false;
    return globalThis.NASound?.play(kind, { key: `transaction:${remote.room.id}:${receipt.id}`, vehicle: receipt.vehicle, character: receipt.character, paid: receipt.amount }) || false;
  }
  function presentProperty(pending) {
    clearDisplayedQuestion(); hideAbilityPrompt();
    $('overlay').hidden = true;
    current = null; answered = false; busy = true; phase = 'property'; viewKey = pending.id + ':property';
    const offer = pending.property;
    if (!offer || !globalThis.NAPropertyUI) { ui.notice('土地資料尚未完整同步，請重新連線。'); return; }
    if (!myTurn()) { globalThis.NAPropertyUI.hideDecision(); sync(); return; }
    globalThis.NAPropertyUI.showDecision({ key: viewKey, title: offer.name || names[offer.tileIndex], offer,
      palette: remote.room.cardEdition === 158 ? globalThis.NAPropertyUI.paletteFor(remote.group?.members, remote.player.id) : null,
      coins: remote.player.coins, canObserve: true, canAct: mayAct(),
      message: pending.lapBonus ? '完成一圈，起點獎勵 ＋' + pending.lapBonus + ' 幣已入帳' : '',
      onAction(action) {
        if (!mayAct() || remote.pending?.id !== pending.id || remote.pending.status !== 'property') return;
        return mutate('/api/student/property', { turnId: pending.id, action }, result => {
          if (!result.replayed) playTransaction(result.transaction);
          globalThis.NAPropertyUI.hideDecision();
          if (active() && remote.pending?.id === pending.id) presentLanding(remote.pending);
          else reconcileView();
        });
      }
    });
    sync();
  }
  function playLandingToll(pending) {
    const receipt = pending.tollReceipt;
    if (!receipt?.id || !remote.group?.sceneRound || remote.room.status !== 'active' || document.hidden || !globalThis.NABoardToll) return false;
    if (tollInProgress === receipt.id) return true;
    if (seenTolls.has(receipt.id)) return false;
    rememberToll(receipt.id);
    tollInProgress = receipt.id;
    viewKey = '';
    $('overlay').hidden = true;
    globalThis.NABoardToll.show(receipt, pending.seat, ui, () => playTransaction(receipt)).finally(() => {
      if (tollInProgress !== receipt.id) return;
      tollInProgress = '';
      reconcileView();
    }).catch(() => { /* A local effect failure cannot prevent the question. */ });
    return true;
  }
  function rememberToll(id) {
    seenTolls.add(id);
    if (seenTolls.size > 32) seenTolls.delete(seenTolls.values().next().value);
  }
  function showMissedTolls(state) {
    if (!state.recentTolls?.length || state.room.status !== 'active' || document.hidden) return;
    const receipts = state.recentTolls.filter(receipt => receipt.id !== state.pending?.tollReceipt?.id && !seenTolls.has(receipt.id));
    if (!receipts.length) return;
    // Extend the turn or open a modal only for a live landing. A late receiver
    // still sees the full transfer, even if several answers came between polls.
    for (const receipt of receipts) rememberToll(receipt.id);
    ui.notice(receipts.map(receipt => `${seatLabel(receipt.payerSeat)} → 你（${seatLabel(receipt.payeeSeat)}）＋${receipt.amount} 幣`).join(' · '));
  }
  function presentLanding(pending, receipt) {
    if (!pending) return;
    if (playLandingToll(pending)) return;
    if (!remote.group?.sceneRound || receipt?.type !== 'toll') playTransaction(receipt);
    if (pending.status === 'property') presentProperty(pending);
    else presentQuestion(pending);
  }
  function presentEvent(pending, receipt) {
    clearDisplayedQuestion(); hideAbilityPrompt();
    const event = pending.event || { type: 'chance', title: '選擇目的地', detail: '和組員討論要去哪裡。' };
    const inner = eventCard(event.type, { label: event.title, detail: (pending.lapBonus && pending.fromPos + pending.movementSteps >= 32 ? '起點獎勵 ＋' + pending.lapBonus + ' 幣｜' : '') + event.detail, icon: event.type === 'chance' ? '?' : '◇' });
    inner.animate([{ transform: 'rotateY(0deg) scale(.95)' }, { transform: 'rotateY(90deg) scale(1.04)', offset: .5 }, { transform: 'rotateY(180deg) scale(1)' }], {
      duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 1 : 620,
      fill: 'forwards', easing: 'ease-in-out'
    });
    viewKey = ['question','property'].includes(pending.status) ? questionViewKey(pending) + ':event' : pending.id + ':choice:event'; busy = true;
    if (pending.status === 'choice') {
      for (const destination of pending.choiceTargets || []) {
        const button = make('button', '', names[destination]);
        button.onclick = () => mutate('/api/student/destination', { turnId: pending.id, destination }, async result => {
          await travelEvent(result.state.pending);
          if (active() && remote.room.status === 'ended') { reconcileView(); return; }
          if (active() && remote.pending?.id === result.state.pending?.id) presentLanding(remote.pending, result.replayed ? null : result.transaction);
        });
        $('eventChoice').append(button);
      }
    } else {
      const button = make('button', '', pending.status === 'property' ? '前往土地交易' : pending.tollReceipt ? '查看過路費與挑戰' : '開始閱讀挑戰');
      button.onclick = async () => {
        if (animating) return;
        await travelEvent(pending);
        if (active() && remote.room.status === 'ended') { reconcileView(); return; }
        if (active() && remote.pending?.id === pending.id) presentLanding(remote.pending, receipt);
      };
      $('eventChoice').append(button);
    }
    sync();
  }

  function reconcileView() {
    if (!active() || animating) return;
    if (heldFeedback && heldFeedback.stage !== remote.room.stage) heldFeedback = null;
    if (isCyclic() && heldFeedback && remote.pending && remote.pending.id !== heldFeedback.turnId) {
      dismissedFeedback = heldFeedback.turnId; heldFeedback = null;
    }
    if (heldFeedback && heldFeedback.stage === remote.room.stage) {
      if (viewKey !== heldFeedback.turnId + ':feedback') presentFeedback(heldFeedback, true);
      return;
    }
    const pending = remote.pending;
    if (pending && remote.room.status !== 'lobby' && remote.room.status !== 'ended') {
      if (pending.status === 'ability') {
        if (viewKey !== abilityViewKey(pending)) presentAbility(pending);
      } else if (pending.status === 'property') {
        if (viewKey !== pending.id + ':property' && viewKey !== questionViewKey(pending) + ':event') presentProperty(pending);
      } else if (pending.status === 'choice') {
        if (viewKey !== pending.id + ':choice:event') presentEvent(pending);
      } else {
        const questionKey = questionViewKey(pending);
        if (viewKey !== questionKey && viewKey !== questionKey + ':event') {
          if (playLandingToll(pending)) return;
          const revised = displayedQuestionTurnId === pending.id && displayedQuestionRevision !== pending.questionRevision;
          presentQuestion(pending);
          if (revised) ui.notice('題目內容已更新，請重新閱讀後再選答案。');
        }
      }
      return;
    }
    const last = remote.lastAnswer;
    if (last && last.stage === remote.room.stage && dismissedFeedback !== last.turnId && remote.room.status !== 'lobby') {
      if (viewKey !== last.turnId + ':feedback') presentFeedback(last);
      return;
    }
    $('overlay').hidden = true; $('teamQuestionNotice').hidden = true;
    globalThis.NAPropertyUI?.hideDecision();
    hideAbilityPrompt();
    clearDisplayedQuestion();
    current = null; answered = false; busy = false; phase = 'ready'; viewKey = ''; sync();
    if (remote.room.status === 'ended' || (!isCyclic() && remote.group && !remote.group.activePlayerId && remote.room.status !== 'lobby')) {
      globalThis.NAFeedback?.openResultsOnce();
    }
  }

  async function mutate(path, fields, onSuccess, requestId = uuid()) {
    if (!active() || mutation) return;
    // A retry keeps its original version. Never resend an old choice against a revised pending question.
    if (path === '/api/student/answer' && remote.pending?.id === fields.turnId && remote.pending.questionRevision !== fields.questionRevision) {
      requestRetry = null; answered = false;
      presentQuestion(remote.pending);
      ui.notice('題目內容已更新，請重新閱讀後再選答案；剛才的選擇尚未送出。');
      return;
    }
    if (!mayAct() && !requestRetry) { ui.notice(turnText()); return; }
    mutation = true; requestRetry = null;
    // The question already locks movement. Lock only its options here so
    // posting the answer does not wait on another full HUD and roster sync.
    if (path === '/api/student/answer') {
      for (const button of $('opts').children) {
        button.disabled = true;
        if (remote.reading) button.classList.toggle('mainSelected',Number(button.dataset.index)===fields.optionIndex);
      }
      if (remote.reading) paintReading();
      $('finishClass').disabled = true;
      $('refreshClass').disabled = true;
    } else sync();
    const token = credential.token;
    let receivedState = false;
    try {
      const result = await api(path, { body: { ...fields, requestId } });
      if (credential?.token !== token) return;
      receivedState = true;
      connected = true;
      const accepted = applyState(result.state, { deferView: !!onSuccess, keepPosition: !!onSuccess });
      if (onSuccess && accepted) await onSuccess(result);
    } catch (error) {
      if (credential?.token !== token) return;
      if (error.code === 'network' || error.code === 'not_json') {
        connected = false;
        requestRetry = () => mutate(path, fields, onSuccess, requestId);
      }
      if (error.code === 'reading_locked' && remote.reading) {
        remote.reading.until=Infinity;
        await refreshAfterReadingConflict(token);
      }
      if (error.status === 409 && error.code === 'question_version_mismatch') {
        clearDisplayedQuestion(); viewKey = '';
        ui.notice('題目版本已更新，請重新整理頁面後再作答；本次未計分。');
      } else ui.notice(error.message);
      if (remote.reading) for (const b of $('opts').children) b.classList.remove('mainSelected');
      answered = false;
    } finally {
      mutation = false; sync();
      if (active() && connected) refreshState({ scheduleOnly: receivedState });
    }
  }
  $('refreshClass').onclick = async () => {
    if (requestRetry) {
      const retry = requestRetry; connected = true;
      await retry();
    } else await refreshState();
  };

  async function animateRoll(pending, receipt) {
    if (!pending) return;
    animating = true; busy = true; phase = 'moving';
    const stamp = session;
    pos = pending.fromPos;
    stageMovement(pending);
    $('overlay').hidden = true; $('result').style.display = 'none';
    if (!await animateDiceFaces(pending, stamp)) return;
    restoreDiceResult(pending);
    if (remote.pending?.status === 'ability') {
      animating = false; presentAbility(remote.pending); return;
    }
    if (!await ui.travel(Number.isInteger(pending.movementSteps) ? pending.movementSteps : pending.total, stamp)) return;
    animating = false;
    if (!active() || remote.room.status === 'ended' || remote.pending?.id !== pending.id) { reconcileView(); return; }
    await finishMovement(remote.pending, receipt, stamp);
  }
  function stageMovement(pending) {
    const event = pending.event;
    let state = remote;
    if (event?.targetStep) {
      // The response already contains the final positions. Keep the other
      // pawn at its old location until the drawer reaches the card square.
      const members = remote.group.members.map(p => p.seat === event.targetSeat ? { ...p, pos: event.fromPos } : p);
      state = { ...remote, group: { ...remote.group, members } };
    }
    ui.applyOnline(state, false, selectedDice); sync(); render();
  }
  async function finishMovement(pending, receipt, stamp) {
    const event = pending.event;
    if (!event) return presentLanding(pending, receipt);
    if (event.negative || event.step < 0) {
      globalThis.NASound?.play('negativeCard', {
        character: event.targetCharacter ?? assetOwner(remote).character, key: 'card:' + pending.id
      });
    }
    if (event.step < 0 || event.targetStep < 0) {
      ui.notice(event.title + '｜' + event.detail);
      if (event.targetStep < 0) {
        animating = true;
        ui.applyOnline(remote, false, selectedDice);
        await ui.retreatOther(event, stamp);
        if (stamp === session) animating = false;
      } else await travelEvent(pending);
      if (stamp !== session || !active() || remote.pending?.id !== pending.id || remote.room.status === 'ended') return;
    }
    presentEvent(remote.pending, receipt);
  }
  async function animateDiceFaces(pending, stamp, dieIndex = null) {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = reduced ? 140 : 1050;
    const faces = visibleFaces(pending);
    if (pending.playerId === remote.player.id) globalThis.NASound?.play('roll', { key: `roll:${remote.room.id}:${pending.id}${dieIndex === null ? '' : ':reroll'}`, durationMs: duration, diceCount: dieIndex === null ? faces.length : 1 });
    Array.from($('classDice').children).forEach((shell, index) => {
      if (dieIndex !== null && index !== dieIndex) return;
      const cube = shell.querySelector('.diceCube'), mover = shell.querySelector('.diceMover');
      cube.getAnimations().forEach(a => a.cancel()); mover.getAnimations().forEach(a => a.cancel());
      const [a, b] = angles[faces[index] - 1];
      cube.animate(reduced ? [{ transform: `rotateX(${a}deg) rotateY(${b}deg)` }] : [
        { transform: 'rotateX(-24deg) rotateY(32deg)' },
        { transform: `rotateX(${360 + index * 90}deg) rotateY(430deg) rotateZ(180deg)` },
        { transform: `rotateX(${720 + a}deg) rotateY(${720 + b}deg) rotateZ(360deg)` }
      ], { duration, fill: 'forwards', easing: 'cubic-bezier(.15,.3,.3,1)' });
      if (!reduced) mover.animate([{ transform: 'translate(0,0)' }, { transform: 'translate(-35px,-38px)', offset: .25 }, { transform: 'translate(-48px,20px)', offset: .5 }, { transform: 'translate(-15px,-12px)', offset: .75 }, { transform: 'translate(0,0)' }], { duration, fill: 'forwards' });
    });
    await wait(duration + 40);
    return session === stamp && active() && remote.room.status !== 'ended';
  }
  async function animateAbilityReroll(pending) {
    const stamp = session;
    animating = true; busy = true; phase = 'moving';
    $('overlay').hidden = true; $('result').style.display = 'none';
    if (pending.ability?.reroll && !await animateDiceFaces(pending, stamp, pending.ability.reroll.dieIndex)) return;
    if (session !== stamp || !active()) return;
    animating = false;
    if (!active() || remote.room.status === 'ended' || remote.pending?.id !== pending.id) { reconcileView(); return; }
    restoreDiceResult(remote.pending); presentAbility(remote.pending);
  }
  async function animateAbilityMove(pending, receipt) {
    if (!pending || !active()) return;
    const stamp = session;
    animating = true; busy = true; phase = 'moving'; pos = pending.fromPos;
    stageMovement(pending);
    $('overlay').hidden = true; restoreDiceResult(pending);
    if (!await ui.travel(Number.isInteger(pending.movementSteps) ? pending.movementSteps : pending.total, stamp)) return;
    animating = false;
    if (!active() || remote.room.status === 'ended' || remote.pending?.id !== pending.id) { reconcileView(); return; }
    await finishMovement(remote.pending, receipt, stamp);
  }
  async function travelEvent(pending) {
    if (!pending || !active() || remote.room.status === 'ended' || pending.finalPos === null || pos === pending.finalPos) return;
    animating = true; $('overlay').hidden = true; const stamp = session;
    if (pending.event?.step) await ui.travel(pending.event.step, stamp, 'event');
    else await ui.travelTo(pending.finalPos, stamp);
    if (session === stamp && active()) {
      pos = pending.finalPos; animating = false;
      render(); sync();
    }
  }

  $('roll').onclick = function () {
    if (!active()) return base.roll();
    if (!mayAct() || remote.pending || heldFeedback || (!isCyclic() && remote.player.turnsUsed >= 2)) return;
    return mutate('/api/student/roll', { diceCount: selectedDice }, result => animateRoll(result.state.pending, result.replayed ? null : result.transaction));
  };
  answer = function (optionIndex) {
    if (!active()) return base.answer(optionIndex);
    if (remote.reading && !(performance.now() >= remote.reading.until)) return;
    if (remote.side) return submitSide(optionIndex);
    if (!mayAct() || answered || !['question', 'revision'].includes(remote.pending?.status)) return;
    if (remote.pending.status === 'revision' && optionIndex === remote.pending.revision?.firstSelectedIndex) return;
    if (!displayedQuestionRevision || displayedQuestionTurnId !== remote.pending.id || displayedQuestionRevision !== remote.pending.questionRevision) {
      presentQuestion(remote.pending);
      ui.notice('題目內容已更新，請重新閱讀後再選答案；剛才的選擇尚未送出。');
      return;
    }
    const turnId = displayedQuestionTurnId, questionRevision = displayedQuestionRevision;
    const attempt = remote.pending.status === 'revision' ? 2 : 1;
    answered = true;
    const answerTicket = attempt === 1 && remote.answerTicket;
    return mutate('/api/student/answer', { turnId, questionRevision, optionIndex,
      ...(answerTicket ? { answerTicket } : {}), ...(attempt === 2 ? { attempt: 2 } : {}) }, result => {
      if (result.state.pending?.id === turnId && result.state.pending.status === 'revision') {
        if (result.state.pending.playerId === remote.player?.id) {
          globalThis.NASound?.play('wrong', { key: `answer:${remote.room.id}:${turnId}` });
        }
        heldFeedback = null; presentQuestion(result.state.pending); return;
      }
      const resultAnswer = result.lastAnswer || result.state.lastAnswer;
      if (resultAnswer?.stage === remote.room.stage && resultAnswer.turnId === turnId) {
        if (resultAnswer.turnId === turnId && resultAnswer.playerId === remote.player?.id) {
          const successful = resultAnswer.revised ? resultAnswer.revisionCorrect : resultAnswer.correct;
          globalThis.NASound?.play(successful ? 'correct' : 'wrong', { key: `answer:${remote.room.id}:${turnId}${resultAnswer.revised ? ':revision' : ''}` });
        }
        presentFeedback(resultAnswer, true);
      }
      else reconcileView();
    });
  };
  $('continue').onclick = function () {
    if (!active()) return base.next();
    if (phase !== 'feedback') return;
    dismissedFeedback = heldFeedback?.turnId || remote.lastAnswer?.turnId || '';
    heldFeedback = null; viewKey = ''; busy = false; current = null;
    clearDisplayedQuestion();
    $('overlay').hidden = true; reconcileView();
  };
  function leaveRoom() {
    if (!active() || mutation || animating) return;
    if (remote.room.status !== 'ended' && !confirm('離開這個場次？進度會留在場次中；同組仍會等到當值同學完成操作。')) return;
    globalThis.NAPropertyUI?.hideDecision();
    tollInProgress = ''; globalThis.NABoardToll?.clear();
    globalThis.NAClassroomScene?.setRound(null);
    globalThis.NASound?.stopAll(); globalThis.NAFeedback?.clearResults();
    session++; cancelWatch(); stopPolling();
    const ended = remote.room.status === 'ended';
    if (ended) {
      try {
        const recent = JSON.parse(localStorage.getItem(resumeKey));
        if (recent?.code === credential.code && recent.seat === credential.seat) localStorage.setItem(resumeKey, 'null');
      } catch { /* The server still holds the summary. */ }
    }
    clearActiveCredential(); rosterState = null; remote = null; heldFeedback = null; viewKey = ''; requestRetry = null;
    clearDisplayedQuestion();
    document.body.classList.remove('onlineClassroom'); $('teamPanel').hidden = true; $('teamQuestionNotice').hidden = true;
    hideAbilityPrompt(); $('personalAbility').hidden = true;
    $('roomCode').value = '';
    $('resumeClassroomStatus').textContent = '';
    roomInfo = null; recoverySeat = 0;
    base.resetGame(false);
    ui.notice(ended ? '已離開場次。' : '進度已保留。點「繼續上一場」即可回到原組別。');
  }
  $('finishClass').onclick = () => active() ? leaveRoom() : base.finish();
  $('nextPlayer').onclick = () => active() ? leaveRoom() : base.nextPlayer();
  resetGame = function (keepPos) { if (active()) leaveRoom(); else base.resetGame(keepPos); };
  window.NAOnline = Object.freeze({
    isActive: active,
    isIndividual,
    canUseVehicle: () => mayAct() && !remote.pending && !heldFeedback,
    sell(item, revision) {
      if (!mayAct() || remote.pending || heldFeedback) return;
      return mutate('/api/student/sell', { item:item.key, amount:item.amount, revision }, result => {
        ui.notice('銀行已回收' + item.label + '，入帳 ' + result.transaction.amount + ' 幣。');
      });
    },
    vehicle(vehicle, action) {
      if (!mayAct() || remote.pending || heldFeedback) return;
      return mutate('/api/student/vehicle', { vehicle, action }, result => {
        if (!result.replayed) playTransaction(result.transaction);
        ui.rebuildGarage();
        const who = isIndividual() ? '你' : '本組';
        $('garageNotice').textContent = action === 'purchase' ? `${who}已取得新車輛！` : `${who}已換好車輛。`;
      });
    }
  });

  async function initialize() {
    const code = normalizeCode(new URLSearchParams(location.search).get('room'));
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(sessionKey)); } catch { /* Fresh tab. */ }
    if (saved?.token && saved?.code && (!code || code === saved.code)) {
      $('modeClass').click(); $('roomCode').value = saved.code;
      await resumeClassroom({ ...saved, token: readSaved(saved.code, saved.seat) || saved.token });
      return;
    }
    if (code) { $('modeClass').click(); $('roomCode').value = code; await lookupRoom(); }
    else renderReg();
  }
  initialize();
})();
