/* v0.13.6 teacher dashboard. Personal abilities and first/revision answers stay separate. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const state = { authenticated: false, rooms: [], room: null, players: [], groups: [], summary: {}, selectedRoomId: '', grade: 7, classNumber: 1, filter: 'all', busy: false, connected: false, fresh: false, polling: false, selectedPlayerId: null, recovery: null, titleTouched: false, groupCountDirty: false, lastRoomsSync: 0, snapshotSequence: 0 };
  const roomStatusLabels = { lobby: '報到與分組', active: '遊戲進行中', paused: '已暫停', ended: '已結束' };
  const playerStatusLabels = { not_started: '尚未開始', ready: '輪到操作', reading: '閱讀作答', choosing: '選擇目的地', ability: '選擇能力效果', revision: '修訂答案', revising: '修訂答案', property: '土地與建屋', complete: '本局完成', waiting: '等待輪序' };
  const characterNames = { tom: '湯姆', huck: '哈克', zorro: '蘇洛', dorothy: '桃樂絲', anne: '安妮', jo: '喬' };
  const characterKeys = ['tom', 'huck', 'zorro', 'dorothy', 'anne', 'jo'];
  const abilityNames = { tom: '鬼點子', huck: '順流探路', zorro: '俠客迂迴', dorothy: '銀鞋引路', anne: '靈光一閃', jo: '改寫結局' };
  const vehicleNames = { scooter: '滑板車', snowmobile: '雪地摩托車', jeep: '吉普車' };
  const groupColors = ['#b78d46', '#53869a', '#789267', '#a36a6b', '#8075a1', '#b28560', '#589384', '#938345'];
  const dateFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false });
  const timeFormat = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Taipei', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  let toastTimer = null;
  let createAttempt = null;
  let recoveryAttempt = null;
  let actionAttempt = null;
  let groupAttempt = null;
  let seatClassId = null;
  const seatNodes = new Map();
  let historySequence = 0;
  let studentHistory = { roomId: null, playerId: null, revision: null, records: [], loading: false, error: '' };

  class ApiError extends Error {
    constructor(message, status = 0, code = 'network_error', details = null) { super(message); this.status = status; this.code = code; this.details = details; }
  }
  function uuid() {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(16)); bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map(v => v.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  }
  function number(value, fallback = 0) { const n = Number(value); return Number.isFinite(n) ? n : fallback; }
  function isIndividualRoom(room = state.room) { return room?.assetMode === 'individual' && room.turnPolicy === 'cyclic-one'; }
  function roomModeLabel(room) { return isIndividualRoom(room) ? (room.economyEnabled ? '同組共盤・個人資產' : '同組共盤・個人載具') : '舊版合作場次'; }
  function stageLabel(room) { return '第 ' + number(room?.stage, 1) + (isIndividualRoom(room) ? ' 段' : ' 局'); }
  function seatLabel(seat) { return String(number(seat)).padStart(2, '0'); }
  function date(value) { if (value === null || value === undefined || value === '') return null; const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d; }
  function formattedDate(value) { const d = date(value); return d ? dateFormat.format(d) : '—'; }
  function characterKey(value) { return Number.isInteger(value) ? characterKeys[value] || null : Object.hasOwn(characterNames, value) ? value : null; }
  function imagePath(character, vehicle) { return '/game/assets/vehicles/' + (characterKey(character) || 'tom') + '_' + (vehicleNames[vehicle] ? vehicle : 'scooter') + '.png'; }
  function element(tag, className, text) { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; }
  function showToast(message) { clearTimeout(toastTimer); $('toast').textContent = message; $('toast').hidden = false; toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4200); }
  function notice(message, retry = true) { $('noticeText').textContent = message; $('notice').hidden = false; $('retry').hidden = !retry; }
  function clearNotice() { $('notice').hidden = true; }
  function setConnection(kind) {
    state.connected = kind === 'online'; $('connection').dataset.state = kind;
    $('connectionText').textContent = ({ online: '已連線', checking: '連線中', offline: '連線中斷', error: '暫時無法更新' })[kind] || '連線中';
    updateControls();
  }
  function loseAuth() {
    state.authenticated = false; state.fresh = false; state.recovery = null;
    if ($('groupAssets').open) $('groupAssets').close();
    globalThis.NAHonorShow?.close();
    state.snapshotSequence++;
    resetStudentHistory();
    window.NARecessPanel.close();
    $('workspace').hidden = true; $('authPanel').hidden = false; $('loadingPanel').hidden = true; $('signinTop').hidden = false; $('identity').hidden = true;
    if ($('studentDialog').open) $('studentDialog').close();
    window.NAGoogleLogin?.authenticated(false);
  }
  async function request(path, options = {}) {
    const controller = new AbortController(); const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(path, { method: options.body ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', signal: controller.signal, headers: { Accept: options.csv ? 'text/csv' : 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) }, ...(options.body ? { body: JSON.stringify(options.body) } : {}) });
      if (response.status === 401) { loseAuth(); throw new ApiError('教師登入已失效，請重新登入教師帳號。', 401, 'unauthorized'); }
      if (options.csv && response.ok) {
        if (!(response.headers.get('content-type') || '').toLowerCase().includes('csv')) throw new ApiError('伺服器未回傳 CSV，請重新登入後再試。', response.status, 'invalid_response');
        return response;
      }
      let result;
      try { result = await response.json(); } catch (_) { throw new ApiError('伺服器回應格式不正確，尚未取得最新資料。', response.status, 'invalid_response'); }
      if (!response.ok || result.ok !== true) throw new ApiError(result.error?.message || '操作未完成，請稍後再試。', response.status, result.error?.code, result.error?.details);
      return result;
    } catch (error) {
      if (error instanceof ApiError) throw error;
      throw new ApiError(error.name === 'AbortError' ? '連線逾時，尚未確認操作結果。請重新連線查看最新狀態。' : '無法連線到伺服器。畫面保留上次資料，請檢查網路後重新連線。');
    } finally { clearTimeout(timer); }
  }
  function reportError(error, isSnapshot = false) {
    if (isSnapshot) {
      state.fresh = false;
      if ($('groupAssets').open) $('assetSync').textContent = '連線中斷，顯示上次同步的財產';
    }
    if (!error.status || error.status >= 500) setConnection(error.status ? 'error' : 'offline');
    notice(error.message || '無法更新，請稍後再試。', error.status !== 401);
    updateControls();
  }
  function selectedClassId() { return state.grade * 100 + state.classNumber; }
  function capacity() { return 40; }
  function renderClassPicker() {
    $('gradeButtons').replaceChildren(); $('classButtons').replaceChildren();
    for (let grade = 1; grade <= 9; grade++) {
      const button = element('button', 'choice-button', grade + ' 年級'); button.type = 'button'; button.setAttribute('aria-pressed', String(grade === state.grade));
      button.addEventListener('click', () => { state.grade = grade; state.classNumber = 1; renderClassPicker(); }); $('gradeButtons').append(button);
    }
    for (let cls = 1; cls <= (state.grade <= 6 ? 3 : 10); cls++) {
      const button = element('button', 'choice-button', String(state.grade * 100 + cls)); button.type = 'button'; button.setAttribute('aria-pressed', String(cls === state.classNumber));
      button.addEventListener('click', () => { state.classNumber = cls; renderClassPicker(); }); $('classButtons').append(button);
    }
    $('selectedClass').textContent = selectedClassId() + ' 班'; $('capacityLabel').textContent = '最多 ' + capacity() + ' 人';
    if (!state.titleTouched) $('roomTitle').value = selectedClassId() + ' 班・北美冒險';
    renderGroupEstimate();
  }
  function renderGroupEstimate() {
    const requested = Number($('createGroupCount').value); const people = capacity();
    if (!Number.isInteger(requested) || requested < 1 || requested > 40) { $('groupEstimate').textContent = '組數請輸入 1–40 的整數；實際依已加入人數均分。'; return; }
    const groups = Math.min(requested, people), base = Math.floor(people / groups), larger = people % groups; const distribution = [];
    if (larger) distribution.push(larger + ' 組 ' + (base + 1) + ' 人'); if (groups - larger) distribution.push((groups - larger) + ' 組 ' + base + ' 人');
    $('groupEstimate').textContent = '以 ' + people + ' 人估算：' + distribution.join('、') + '。實際依加入人數均分。';
  }
  function renderRooms() {
    const focusedRoomId = document.activeElement?.classList.contains('room-option') ? document.activeElement.dataset.roomId : null;
    $('roomList').replaceChildren(); $('roomsEmpty').hidden = state.rooms.length > 0;
    for (const room of state.rooms) {
      const button = element('button', 'room-option'); button.type = 'button'; button.dataset.roomId = room.id; button.setAttribute('aria-current', String(room.id === state.selectedRoomId)); button.disabled = state.busy;
      button.append(element('strong', '', room.title || room.classId + ' 班'));
      const meta = element('span', 'room-meta'); meta.append(element('span', '', roomStatusLabels[room.status] || room.status), element('span', '', stageLabel(room)));
      const time = element('time', '', '最近更新 ' + formattedDate(room.updatedAt)); button.append(element('span', 'room-mode', roomModeLabel(room)), meta, time);
      button.addEventListener('click', () => selectRoom(room.id)); $('roomList').append(button);
    }
    if (focusedRoomId) [...$('roomList').children].find(button => button.dataset.roomId === focusedRoomId)?.focus({ preventScroll: true });
  }
  async function loadRooms() {
    const data = await request('/api/teacher/rooms'); if (!state.authenticated) return;
    state.rooms = Array.isArray(data.rooms) ? data.rooms : []; state.lastRoomsSync = Date.now(); renderRooms(); setConnection('online');
  }
  function applySnapshot(data) {
    if (!data.room || data.room.id !== state.selectedRoomId) return;
    if (state.room && Number.isFinite(data.room.revision) && Number.isFinite(state.room.revision) && data.room.revision < state.room.revision) return;
    if (actionAttempt?.roomId === data.room.id) {
      const expectedStatus = { start: 'active', pause: 'paused', resume: 'active', end: 'ended' }[actionAttempt.action];
      if ((expectedStatus && data.room.status === expectedStatus && actionAttempt.beforeStatus !== expectedStatus) || (actionAttempt.action === 'next_stage' && number(data.room.stage) > actionAttempt.beforeStage)) actionAttempt = null;
    }
    const justEnded = state.room?.id === data.room.id && state.room.status !== 'ended' && data.room.status === 'ended';
    state.room = data.room; state.players = Array.isArray(data.players) ? data.players : []; state.groups = Array.isArray(data.groups) ? data.groups : []; state.summary = data.summary || {}; state.fresh = true;
    const existing = state.rooms.findIndex(room => room.id === data.room.id); if (existing >= 0) state.rooms[existing] = data.room; else state.rooms.unshift(data.room);
    setConnection('online'); $('lastSync').textContent = timeFormat.format(new Date()) + ' 已更新 · 每 5 秒更新'; renderRoom(); renderRooms();
    if ($('studentDialog').open) { renderStudent(); void loadStudentHistory(); }
    if (justEnded && isIndividualRoom()) showAssetAwards();
  }
  async function loadSnapshot() {
    if (!state.selectedRoomId) return;
    const id = state.selectedRoomId; const sequence = ++state.snapshotSequence;
    try { const data = await request('/api/teacher/rooms/' + encodeURIComponent(id)); if (sequence === state.snapshotSequence && state.authenticated) applySnapshot(data); }
    catch (error) { if (sequence === state.snapshotSequence) { reportError(error, true); if (!state.room) { $('noRoom').querySelector('h2').textContent = '目前無法載入場次'; $('noRoom').querySelector('p').textContent = '請重新連線，或從左側選擇其他場次。'; } } }
  }
  async function selectRoom(id) {
    if ($('groupAssets').open) $('groupAssets').close();
    globalThis.NAHonorShow?.close();
    if (state.busy) return; state.selectedRoomId = String(id); state.room = null; state.players = []; state.groups = []; state.fresh = false; seatClassId = null; state.recovery = null; state.groupCountDirty = false; groupAttempt = null;
    if ($('studentDialog').open) $('studentDialog').close();
    resetStudentHistory();
    try { sessionStorage.setItem('NA_teacher_room_v010', state.selectedRoomId); } catch (_) {}
    $('roomView').hidden = true; $('noRoom').hidden = false; $('noRoom').querySelector('h2').textContent = '正在載入場次'; $('noRoom').querySelector('p').textContent = '請稍候，正在取得最新進度。';
    renderRooms(); updateControls(); await loadSnapshot();
  }
  function groupForPlayer(player) { return state.groups.find(group => group.id === player.groupId) || null; }
  function playerStatusText(player, group) {
    if (!isIndividualRoom() && number(player.answeredThisStage) >= 2) return '本局完成';
    if (isIndividualRoom()) {
      if (state.room.status === 'lobby') return '等待開局';
      if (state.room.status === 'paused') return '已暫停';
      if (state.room.status === 'ended') return '場次已結束';
    }
    if (state.room?.status === 'active' && group?.activePlayerId === player.id && !['reading', 'choosing', 'ability', 'revision', 'revising', 'property'].includes(group.status) && !['reading', 'choosing', 'ability', 'revision', 'revising', 'property'].includes(player.status)) return '輪到操作';
    return playerStatusLabels[player.status] || '等待中';
  }
  function groupMembers(group) {
    const members = Array.isArray(group.members) ? group.members : []; const byId = new Map([...members, ...state.players].map(player => [player.id, player]));
    return Array.isArray(group.memberIds) ? group.memberIds.map(id => byId.get(id)).filter(Boolean) : members;
  }
  function showAssetAwards() {
    if (!state.authenticated || !state.fresh || state.room?.status !== 'ended' || !isIndividualRoom()) return;
    if ($('studentDialog').open) $('studentDialog').close();
    if ($('groupAssets').open) $('groupAssets').close();
    globalThis.NAHonorShow?.open({ room: state.room, players: state.players, groups: state.groups });
  }
  function renderRoom() {
    const room = state.room; if (!room) return;
    const individual = isIndividualRoom(room);
    $('noRoom').hidden = true; $('roomView').hidden = false; $('activeRoomTitle').textContent = room.title || room.classId + ' 班・北美冒險'; $('roomClass').textContent = room.classId + ' 班 · ' + roomModeLabel(room);
    $('roomStatus').textContent = roomStatusLabels[room.status] || room.status; $('roomStatus').dataset.status = room.status; $('roomStage').textContent = stageLabel(room); $('roomCode').textContent = room.code || '';
    $('legacyRoomNotice').hidden = individual;
    $('showAssetAwards').hidden = !(individual && room.status === 'ended' && state.players.length);
    $('nextStage').textContent = individual ? '開始新段落' : '開啟下一局';
    $('nextStage').title = individual ? '重設本段計數，各組從原輪序第 1 位開始；保留個人資產。平常輪流會自動繼續，不需按此按鈕。' : '重設每人兩次配額，保留小組資產。';
    $('joinUrl').value = new URL('/game/index.html?room=' + encodeURIComponent(room.code || ''), location.origin).href;
    const rules = room.rules || {}; $('roomRules').textContent = (room.readingSeconds === 15 ? (room.sidePlay ? '閱讀 15 秒後同步開放 · 旁答 2 幣，最多 5 秒，主答送出即截止 · ' : '先閱讀 15 秒 · ') : room.sidePlay ? '旁答 2 幣（20 秒內，主答送出即截止） · ' : '') + (individual ? '個人答對獲得 ' : '答對為本組獲得 ') + number(rules.reward) + ' 幣 · 雪地摩托車 ' + number(rules.snowmobilePrice) + ' 幣 · 吉普車 ' + number(rules.jeepPrice) + ' 幣';
    const help = individual
      ? { lobby: '請先讓全班報到並確認分組。每人保留自己的角色、位置、遊戲幣與載具；開局後仍可加入，原有組員的輪序不變。', active: '各組同時進行。當值者擲骰並答一題後換下一位，輪完自動接下一輪，直到教師暫停或結束；不需為每一輪開新段落。', paused: '目前已暫停。學生暫時不能擲骰、作答或換車；繼續遊戲後從原當值者接續。', ended: '這個場次已結束，不能再擲骰或開始新段落，仍可查看及匯出紀錄。' }
      : { lobby: '舊版合作場次：請確認分組，開局後名單、輪序與共用角色固定。使用個人載具規則請建立新場次。', active: '舊版合作場次：每位組員依序完成兩輪，每人每局 2 次；同組共用角色、遊戲幣與載具。', paused: '舊版合作場次已暫停，繼續遊戲後依原規則接續。', ended: '這個舊版合作場次已結束，仍可查看及匯出紀錄。' };
    $('phaseHelp').textContent = help[room.status] || '';
    $('groupRule').textContent = individual ? '每位組員擲骰並完成一題後，立刻輪到下一位；全組輪完自動接下一輪。角色、位置、遊戲幣與載具各自保留，直到教師暫停或結束。' : '舊版合作場次依原規則進行兩輪，每人每局共 2 次；同組保留既有共用角色、遊戲幣、載具與位置。要使用個人載具規則，請建立新場次。';
    const s = state.summary; const joined = number(s.joined, state.players.length);
    const counted = individual ? number(s.participated, state.players.filter(p => number(p.answeredThisStage) > 0).length) : number(s.completed);
    $('roomSummary').setAttribute('aria-label', individual ? '本段摘要' : '本局摘要');
    $('participationHeading').textContent = individual ? '本段已作答' : '本局完成'; $('participationHelp').textContent = individual ? '至少作答 1 題的人數' : '每人完成 2 題';
    $('sumAnsweredLabel').textContent = individual ? '本段作答' : '本局作答'; $('sumCorrectLabel').textContent = individual && room.abilitiesEnabled ? '本段首次答對' : individual ? '本段答對' : '本局答對';
    $('filterIncomplete').textContent = individual ? '本段未作答' : '尚未完成'; $('filterComplete').textContent = individual ? '本段已作答' : '已完成';
    $('sumJoined').textContent = String(joined); $('sumCapacity').textContent = '／' + number(s.capacity, room.capacity) + ' 人'; $('sumCompleted').textContent = String(counted); $('sumAnswered').textContent = String(number(s.answered)); $('sumCorrect').textContent = String(number(s.correct)); $('sumOnline').textContent = String(number(s.online));
    $('progressLabel').textContent = counted + '／' + joined + (individual ? ' 人本段已作答' : ' 人完成本局');
    $('classProgress').setAttribute('aria-label', individual ? '本段至少作答一次的人數' : '本局完成人數'); $('classProgress').setAttribute('aria-valuemax', String(Math.max(joined, 1))); $('classProgress').setAttribute('aria-valuenow', String(Math.min(counted, joined))); $('progressFill').style.width = (joined ? Math.min(100, counted / joined * 100) : 0) + '%';
    renderGroups(); renderSeats(); updateControls();
  }
  function renderAssets(id) {
    const group = state.groups.find(g => g.id === id);
    const dialog = $('groupAssets');
    if (!group || !isIndividualRoom()) { if (dialog.open) dialog.close(); return; }
    dialog.dataset.groupId = id;
    const members = groupMembers(group);
    $('groupAssetsTitle').textContent = group.name + ' · ' + members.length + ' 人財產明細';
    $('assetSync').textContent = $('lastSync').textContent;
    const money = n => Number.isSafeInteger(n) ? n.toLocaleString('zh-TW') + ' 幣' : '—';
    $('groupAssetRows').replaceChildren(...members.map(p => {
      const tr = element('tr');
      const seat = element('th', '', seatLabel(p.seat) + ' 號');
      seat.scope = 'row';
      const art = element('img'); art.src = imagePath(p.character,p.vehicle); art.alt = '';
      seat.append(art);
      const total = globalThis.NAAssetHonors?.total(state.room,p) ?? p.totalAssets;
      const plots = element('td','',money(p.propertyValue));
      if (p.landCount != null) plots.append(element('small','',p.landCount + ' 塊地 · ' + p.houseCount + ' 棟房'));
      const vehicle = element('td','',money(p.vehicleValue));
      vehicle.append(element('small','',vehicleNames[p.vehicle] || '滑板車'));
      const perks = p.perks || {};
      const coupons = [perks.pass && '免過路費 ×' + perks.pass, perks.build && '建屋半價', perks.vehicle && '購車' + (perks.vehicle === 50 ? '半價' : '八折')].filter(Boolean);
      tr.append(seat,element('td','asset-total',money(total)),element('td','',money(p.coins)),plots,vehicle,element('td','',coupons.join('、') || '—'));
      return tr;
    }));
  }
  function renderGroups() {
    const room = state.room; if (!room) return;
    const individual = isIndividualRoom(room);
    const focused = document.activeElement?.dataset?.assetGroup;
    $('groupCards').replaceChildren(); $('groupsEmpty').hidden = state.groups.length > 0;
    $('groupSummary').textContent = state.players.length + ' 人已加入 · 設定 ' + number(room.requestedGroupCount, number(room.groupCount, 6)) + ' 組 · 實際 ' + number(room.actualGroupCount, state.groups.length) + ' 組'; $('groupLock').textContent = room.status === 'lobby' ? '開局前可重抽' : individual && room.status !== 'ended' && state.players.length < room.capacity ? '可中途加入' : '組別已固定';
    $('groupForm').hidden = room.status !== 'lobby';
    if (!state.groupCountDirty && document.activeElement !== $('lobbyGroupCount')) $('lobbyGroupCount').value = String(number(room.groupCount, 6));
    for (const [index, group] of state.groups.entries()) {
      const card = element('article', 'group-card'); card.style.setProperty('--group-color', groupColors[index % groupColors.length]);
      const members = groupMembers(group); const active = members.find(player => player.id === group.activePlayerId); const total = individual ? null : number(group.totalTurns, members.length * 2); const answered = number(group.answeredThisStage, members.reduce((sum, player) => sum + number(player.answeredThisStage), 0)); const complete = !individual && total > 0 && answered >= total;
      const top = element('div', 'group-top'); const info = element('div'); info.append(element('h3', '', (group.name || '第 ' + (index + 1) + ' 組') + ' · ' + members.length + ' 人'));
      let turn = complete ? '本局完成' : active ? '輪到 ' + seatLabel(active.seat) + ' 號' : '等待組員';
      if (room.status === 'lobby') turn = members[0] ? '第 1 位：' + seatLabel(members[0].seat) + (individual ? ' 號' : ' 號選角') : '等待組員';
      else if (room.status === 'ended') turn = '場次已結束'; else if (room.status === 'paused' && !complete) turn = '已暫停 · ' + turn;
      info.append(element('div', 'group-turn', turn));
      const owner = individual ? active || (room.status === 'lobby' ? members[0] : null) : group;
      if (owner) {
        info.append(element('div', 'group-wallet', (individual ? seatLabel(owner.seat) + ' 號個人：' : '本組：') + number(owner.coins) + ' 幣 · ' + (vehicleNames[owner.vehicle] || '滑板車')));
        if (individual && room.abilitiesEnabled) info.append(element('div', 'group-ability', abilityStatusText(owner)));
      }
      const character = owner?.character ?? (!individual && room.status === 'lobby' ? members[0]?.character : null);
      top.append(info); if (characterKey(character)) { const art = element('img', 'group-art'); art.src = imagePath(character, owner?.vehicle); art.alt = individual ? seatLabel(owner.seat) + ' 號的角色與載具' : '本組共用角色與載具'; top.append(art); } card.append(top);
      const chips = element('div', 'member-chips'); for (const [order, player] of members.entries()) { const chip = element('span', 'member-chip', (order + 1) + '｜' + seatLabel(player.seat) + ' 號'); chip.classList.toggle('current', !complete && (room.status === 'lobby' ? order === 0 : player.id === group.activePlayerId)); chips.append(chip); } card.append(chips);
      const roundText = room.status === 'lobby' ? '依上列順序輪流' : '第 ' + number(group.round, 1) + ' 輪'; card.append(element('p', 'group-progress', roundText + (individual ? ' · 本段已答 ' + answered + ' 題' : ' · 本局 ' + answered + '／' + total + ' 題')));
      if (individual) {
        const button = element('button','inspect-assets','查看全組財產 ›');
        button.type = 'button'; button.dataset.assetGroup = group.id;
        button.setAttribute('aria-label', group.name + ' 查看全組財產');
        button.setAttribute('aria-haspopup','dialog');
        button.addEventListener('click', () => { renderAssets(group.id); $('groupAssets').showModal(); });
        card.append(button);
      }
      $('groupCards').append(card);
      if (focused === group.id) card.querySelector('.inspect-assets')?.focus({preventScroll:true});
    }
    if ($('groupAssets').open) renderAssets($('groupAssets').dataset.groupId);
  }
  function renderSeats() {
    if (!state.room) return;
    const grade = Math.floor(number(state.room.classId) / 100);
    const maxSeat = Math.max(state.room.capacity, grade < 6 ? 30 : grade === 6 ? 33 : 40);
    const individual = isIndividualRoom();
    $('rosterHelp').textContent = '座號 1–' + maxSeat + '，本場最多 ' + state.room.capacity + ' 人；個人紀錄分別保留。';
    if (seatClassId !== state.room.classId) {
      seatClassId = state.room.classId; seatNodes.clear(); $('seatGrid').replaceChildren();
      for (let seat = 1; seat <= maxSeat; seat++) {
        const li = element('li', 'seat-item'); const button = element('button', 'seat-card'); button.type = 'button'; const top = element('div', 'seat-top'); const dot = element('span', 'online-dot'); dot.setAttribute('aria-hidden', 'true'); top.append(element('span', 'seat-number', seatLabel(seat)), dot);
        const group = element('div', 'seat-group'); const status = element('div', 'seat-status'); const detail = element('div', 'seat-detail'); const count = element('span'); const progress = element('span', 'seat-progress'); progress.setAttribute('aria-hidden', 'true'); progress.append(element('i'), element('i')); detail.append(count, progress); button.append(top, group, status, detail); li.append(button); $('seatGrid').append(li);
        button.addEventListener('click', () => { const player = state.players.find(p => number(p.seat) === seat); if (player) openStudent(player.id); }); seatNodes.set(seat, { li, button, dot, group, status, count, progress });
      }
    }
    let visible = 0;
    for (const [seat, nodes] of seatNodes) {
      const player = state.players.find(p => number(p.seat) === seat); const counted = !!player && number(player.answeredThisStage) >= (individual ? 1 : 2); const show = state.filter === 'all' || (state.filter === 'joined' && !!player) || (state.filter === 'incomplete' && !!player && !counted) || (state.filter === 'complete' && counted);
      nodes.li.hidden = !show; if (show) visible++; nodes.button.disabled = !player; nodes.button.dataset.status = player ? (!individual && counted ? 'complete' : player.status) : 'absent'; nodes.dot.dataset.online = String(!!player?.online);
      const group = player ? groupForPlayer(player) : null; nodes.group.textContent = player ? (group?.name || (player.groupId ? '已分組' : '尚未分組')) : '尚未加入'; nodes.status.textContent = player ? playerStatusText(player, group) : '等待報到'; nodes.count.textContent = player ? number(player.answeredThisStage) + (individual ? ' 題' : '／2 題') : '—';
      nodes.progress.hidden = individual; [...nodes.progress.children].forEach((dot, i) => dot.classList.toggle('done', !!player && number(player.answeredThisStage) > i)); nodes.button.setAttribute('aria-label', seatLabel(seat) + ' 號，' + nodes.group.textContent + '，' + nodes.status.textContent + (player ? '，已作答 ' + number(player.answeredThisStage) + ' 題，' + (player.online ? '在線' : '離線') : ''));
    }
    $('filterEmpty').hidden = visible > 0;
  }
  function updateControls() {
    const can = state.authenticated && state.connected && !state.busy; const manage = can && state.fresh && !!state.room; const status = state.room?.status;
    $('createFields').disabled = !can; $('refreshNow').disabled = state.busy; $('refreshRooms').disabled = state.busy;
    for (const button of document.querySelectorAll('.room-option')) button.disabled = state.busy;
    const visible = { start: status === 'lobby', pause: status === 'active', resume: status === 'paused' }; const allowed = { ...visible, start: status === 'lobby' && state.players.length > 0, end: status && status !== 'ended', next_stage: status === 'active' || status === 'paused' };
    for (const button of document.querySelectorAll('[data-action]')) { if (button.dataset.action === 'end') button.textContent = state.busy && actionAttempt?.action === 'end' ? '結束中…' : '結束場次'; button.disabled = !manage || !allowed[button.dataset.action]; button.hidden = Object.hasOwn(visible, button.dataset.action) && !visible[button.dataset.action]; }
    $('showAssetAwards').disabled = !manage || status !== 'ended';
    $('exportCsv').disabled = !manage; $('copyCode').disabled = !state.room; $('copyJoinUrl').disabled = !state.room; $('lobbyGroupCount').disabled = !manage || status !== 'lobby'; $('shuffleGroups').disabled = !manage || status !== 'lobby';
    $('issueRecovery').disabled = !manage || !state.selectedPlayerId; $('issueRecovery').textContent = state.busy ? '處理中…' : '產生新的換機碼'; $('createRoom').textContent = state.busy ? '處理中…' : '建立場次';
  }
  async function createRoom(event) {
    event.preventDefault(); if (state.busy || !state.connected) return; $('createError').hidden = true;
    const rules = { reward: $('sidePlay').checked ? 10 : Number($('reward').value), snowmobilePrice: Number($('snowmobilePrice').value), jeepPrice: Number($('jeepPrice').value) };
    if (rules.snowmobilePrice < rules.reward || rules.jeepPrice < rules.snowmobilePrice) { $('createError').textContent = '雪地摩托車價格不得低於答對獎金，吉普車價格不得低於雪地摩托車。'; $('createError').hidden = false; return; }
    const body = { title: $('roomTitle').value.trim(), classId: selectedClassId(), capacity: capacity(), groupCount: Number($('createGroupCount').value), economyEnabled: true, cardEdition: 158, readingSeconds: 15, sidePlay: $('sidePlay').checked, rules };
    if (!body.title) { $('roomTitle').focus(); return; }
    const fingerprint = JSON.stringify(body); if (!createAttempt || createAttempt.fingerprint !== fingerprint) createAttempt = { fingerprint, body: { ...body, requestId: uuid() } };
    state.busy = true; updateControls();
    try { const data = await request('/api/teacher/rooms', { body: createAttempt.body }); createAttempt = null; state.rooms.unshift(data.room); state.busy = false; $('createPanel').open = false; clearNotice(); await selectRoom(data.room.id); showToast('場次已建立，請讓學生用房號加入。'); }
    catch (error) { if (error.status >= 400 && error.status < 500) createAttempt = null; $('createError').textContent = error.message; $('createError').hidden = false; reportError(error); }
    finally { state.busy = false; updateControls(); }
  }
  async function confirmEnd(id, body) {
    const path = '/api/teacher/rooms/' + encodeURIComponent(id);
    const send = () => request(path + '/action', {body});
    try { return await send(); }
    catch (error) {
      if (error.status && error.status < 500 && error.code !== 'revision_conflict') throw error;
      notice('正在確認結束狀態，請稍候。',false);
      const current = await request(path);
      if (current.room.status === 'ended') return current;
      // A missing reply never creates a second operation.
      return send();
    }
  }
  async function roomAction(action) {
    if (!state.room || state.busy || !state.fresh) return; const id = state.room.id;
    if (action === 'end' && !window.confirm('確定結束這個場次？\n結束後學生不能再擲骰，也不能' + (isIndividualRoom() ? '開始新段落' : '開啟下一局') + '。既有紀錄仍可查看與匯出。')) return;
    if (!actionAttempt || actionAttempt.roomId !== id || actionAttempt.action !== action) actionAttempt = { roomId: id, action, beforeStatus: state.room.status, beforeStage: number(state.room.stage), body: { action, requestId: uuid() } };
    state.busy = true; state.snapshotSequence++; updateControls();
    try {
      let data;
      try { data = action === 'end' ? await confirmEnd(id, actionAttempt.body) : await request('/api/teacher/rooms/' + encodeURIComponent(id) + '/action', { body: actionAttempt.body }); }
      catch (error) {
        if (action !== 'next_stage' || error.code !== 'participants_incomplete') throw error;
        actionAttempt = null;
        if (!window.confirm(nextStagePrompt(state.room, error.details))) return;
        actionAttempt = { roomId: id, action, beforeStatus: state.room.status, beforeStage: number(state.room.stage), body: { action, force: true, requestId: uuid() } }; data = await request('/api/teacher/rooms/' + encodeURIComponent(id) + '/action', { body: actionAttempt.body });
      }
      actionAttempt = null; state.snapshotSequence++; applySnapshot(data); clearNotice(); showToast(({ start: '遊戲已開始，各組可依輪序出發。', pause: '已暫停全班遊戲。', resume: '已恢復遊戲。', end: '場次已結束，紀錄已保留。', next_stage: isIndividualRoom(data.room) ? '已開始' + stageLabel(data.room) + '，各組從第 1 位重新輪流，個人資產已保留。' : '已開啟第 ' + number(data.room?.stage) + ' 局，每人重新獲得 2 次。' })[action]);
    } catch (error) { if (error.status >= 400 && error.status < 500) actionAttempt = null; reportError(error, !error.status || error.status >= 500); }
    finally { state.busy = false; updateControls(); }
  }
  function nextStagePrompt(room, details) {
    const remaining = Array.isArray(details?.remaining) ? details.remaining : [];
    const seats = remaining.slice(0, 12).map(p => seatLabel(p.seat) + ' 號').join('、') + (remaining.length > 12 ? '…' : '');
    if (isIndividualRoom(room)) {
      const message = remaining.length ? '尚有 ' + remaining.length + ' 人需要完成作答：' + seats + '。' : '仍有進行中的回合尚未完成。';
      return message + '\n仍要開始新段落嗎？未完成的題目會取消，本段計數重設，各組從原輪序第 1 位重新開始；個人的遊戲幣、載具與棋盤位置會保留。';
    }
    const message = remaining.length ? '還有 ' + remaining.length + ' 人未完成本局：' + seats + '。' : '目前尚未符合全員完成本局的條件。';
    return message + '\n仍要開啟下一局嗎？未完成的題目會取消；同組已累積的遊戲幣、載具與棋盤位置會保留。';
  }
  async function shuffleGroups(event) {
    event.preventDefault(); if (!state.room || state.room.status !== 'lobby' || state.busy || !state.fresh) return;
    const groupCount = Number($('lobbyGroupCount').value); if (!Number.isInteger(groupCount) || groupCount < 1 || groupCount > 40) { $('lobbyGroupCount').reportValidity(); return; }
    const roomId = state.room.id; if (!groupAttempt || groupAttempt.roomId !== roomId || groupAttempt.groupCount !== groupCount) groupAttempt = { roomId, groupCount, body: { action: 'shuffle_groups', groupCount, requestId: uuid() } };
    state.busy = true; updateControls();
    try { const data = await request('/api/teacher/rooms/' + encodeURIComponent(roomId) + '/action', { body: groupAttempt.body }); groupAttempt = null; state.groupCountDirty = false; state.snapshotSequence++; applySnapshot(data); clearNotice(); showToast(state.players.length ? '已重新隨機分組：' + state.players.length + ' 人、' + state.groups.length + ' 組。' : '分組數已更新，等待學生加入。'); }
    catch (error) { if (error.status >= 400 && error.status < 500) groupAttempt = null; reportError(error, !error.status || error.status >= 500); }
    finally { state.busy = false; updateControls(); }
  }
  function openStudent(id) { state.selectedPlayerId = id; state.recovery = null; recoveryAttempt = null; resetStudentHistory(); $('recoveryResult').hidden = true; $('recoveryError').hidden = true; renderStudent(); $('studentDialog').showModal(); updateControls(); void loadStudentHistory(); }
  function abilityStatusText(player) {
    const name = abilityNames[characterKey(player.character)] || '角色能力';
    if (player.abilityReady) return name + ' · 下回合就緒';
    if (player.abilityActive || ['ability', 'revision', 'revising', 'property'].includes(player.status)) return name + ' · 使用中';
    return name + ' · 連對 ' + Math.min(1, Math.max(0, number(player.correctStreak))) + '／2';
  }
  function resetStudentHistory() {
    historySequence++;
    studentHistory = { roomId: null, playerId: null, revision: null, records: [], loading: false, error: '' };
    if ($('studentHistoryRows')) $('studentHistoryRows').replaceChildren();
    if ($('studentHistoryStatus')) $('studentHistoryStatus').textContent = '';
  }
  async function loadStudentHistory(force = false) {
    if (!state.authenticated || !state.room?.abilitiesEnabled || !state.selectedPlayerId || !$('studentDialog').open) return;
    const roomId = state.room.id, playerId = state.selectedPlayerId, revision = state.room.revision;
    const same = studentHistory.roomId === roomId && studentHistory.playerId === playerId;
    if (same && (studentHistory.loading || (!force && studentHistory.revision === revision))) return;
    const sequence = ++historySequence;
    studentHistory = { roomId, playerId, revision: same ? studentHistory.revision : null, records: same ? studentHistory.records : [], loading: true, error: '' };
    renderStudentHistory();
    try {
      const data = await request('/api/teacher/rooms/' + encodeURIComponent(roomId) + '/players/' + encodeURIComponent(playerId) + '/history');
      if (sequence !== historySequence || !state.authenticated || state.room?.id !== roomId || state.selectedPlayerId !== playerId || !$('studentDialog').open) return;
      if (data.roomId !== roomId || data.playerId !== playerId || !Array.isArray(data.records)) throw new ApiError('個人作答紀錄格式不正確，請重新載入。', 502, 'invalid_history');
      studentHistory = { roomId, playerId, revision, records: data.records, loading: false, error: '' };
    } catch (error) {
      if (sequence !== historySequence || !state.authenticated || state.room?.id !== roomId || state.selectedPlayerId !== playerId || !$('studentDialog').open) return;
      studentHistory.loading = false;
      studentHistory.error = error.message || '個人紀錄暫時無法讀取。';
    }
    renderStudentHistory();
  }
  function renderStudentHistory() {
    const section = $('studentHistorySection');
    if (!section) return;
    section.hidden = !state.room?.abilitiesEnabled;
    if (section.hidden) return;
    const valid = studentHistory.roomId === state.room?.id && studentHistory.playerId === state.selectedPlayerId;
    const records = valid ? studentHistory.records : [];
    $('studentHistoryStatus').textContent = valid && studentHistory.error ? studentHistory.error : valid && studentHistory.loading ? '正在更新個人作答紀錄…' : records.length ? '共 ' + records.length + ' 題；首次作答與修訂結果分開保留。' : '尚無作答紀錄。';
    $('studentHistoryRefresh').disabled = !state.authenticated || !state.connected || studentHistory.loading;
    $('studentHistoryRows').replaceChildren();
    for (const answer of records) {
      const card = element('article', 'answer-record');
      card.append(element('p', 'answer-record-meta', '第 ' + number(answer.stage, 1) + ' 段 · ' + String(answer.questionId || '') + ' · ' + formattedDate(answer.answeredAt)));
      card.append(element('h4', '', answer.questionText || answer.question?.question || '閱讀題'));
      const first = answer.firstSelectedAnswer ?? answer.selectedAnswer ?? '未提供';
      const firstCorrect = answer.firstCorrect ?? answer.correct;
      card.append(element('p', firstCorrect ? 'answer-correct' : 'answer-incorrect', '首次：' + first + '（' + (firstCorrect ? '答對' : '答錯') + '）'));
      if (answer.status === 'revision' || answer.revisionPending) card.append(element('p', 'answer-revision', '修訂：等待學生修改答案'));
      else if (answer.revisionCancelled) card.append(element('p', 'answer-revision', '修訂：教師結束或切換段落，未完成修訂'));
      else if (answer.revised || answer.revisionSelectedIndex !== undefined && answer.revisionSelectedIndex !== null) card.append(element('p', 'answer-revision', '修訂：' + (answer.revisionSelectedAnswer || '未提供') + '（' + (answer.revisionCorrect ? '答對' : '答錯') + '）'));
      const ability = answer.abilityUsed ? abilityNames[answer.abilityId] || '角色能力' : '';
      card.append(element('p', 'answer-record-reward', '本題獲得 ' + number(answer.reward) + ' 幣' + (ability ? ' · 使用「' + ability + '」' : '')));
      $('studentHistoryRows').append(card);
    }
  }
  function renderStudent() {
    const player = state.players.find(p => p.id === state.selectedPlayerId); if (!player || !state.room) return;
    const individual = isIndividualRoom(); const group = groupForPlayer(player); const owner = individual ? player : group; const character = owner?.character ?? player.character;
    $('studentClass').textContent = state.room.classId + ' 班 · ' + (group?.name || '尚未分組') + (individual ? '' : ' · 舊版合作場次'); $('studentHeading').textContent = seatLabel(player.seat) + ' 號'; $('studentArt').src = imagePath(character, owner?.vehicle); $('studentStatus').textContent = playerStatusText(player, group) + ' · ' + (player.online ? '目前在線' : '最近連線 ' + formattedDate(player.lastSeen));
    const members = group ? groupMembers(group) : []; const order = members.findIndex(member => member.id === player.id);
    const stats = [
      [individual ? '本段作答' : '本局作答', number(player.answeredThisStage) + (individual ? ' 題' : '／2 題')],
      [individual && state.room.abilitiesEnabled ? '本段首次答對' : individual ? '本段答對' : '本局答對', number(player.correctThisStage) + ' 題'],
      ['累計作答', number(player.totalAnswered) + ' 題'], [individual && state.room.abilitiesEnabled ? '累計首次答對' : '累計答對', number(player.correctTotal) + ' 題'],
      [individual ? '個人遊戲幣' : '小組遊戲幣', owner ? number(owner.coins) + ' 幣' : '尚未分組'],
      [individual ? '個人載具' : '目前載具', owner ? vehicleNames[owner.vehicle] || '—' : '尚未分組'],
      ['組內輪序', order >= 0 ? '第 ' + (order + 1) + ' 位／' + members.length + ' 人' : '尚未分組'],
      [individual ? '個人角色' : '共用角色', owner ? characterNames[characterKey(owner.character)] || '尚未決定' : '尚未分組']
    ];
    if (individual) stats.push(['棋盤位置', String(number(player.pos)).padStart(2, '0') + ' 格'], ['目前輪次', group ? '第 ' + number(group.round, 1) + ' 輪' : '尚未分組']);
    if (individual && state.room.economyEnabled) {
      const properties = (group?.properties || []).filter(property => property.ownerId === player.id);
      stats.push(['個人總資產', Number.isSafeInteger(player.totalAssets) ? player.totalAssets + ' 幣' : '尚未確認'],
        ['土地／房屋', properties.length + ' 塊土地 · ' + properties.filter(property => property.level > 0).length + ' 棟房屋']);
    }
    if (individual && state.room.abilitiesEnabled) stats.push(['角色能力', abilityStatusText(player)], ['能力觸發', number(player.abilityTriggers) + ' 次'], ['能力使用', number(player.abilityUses) + ' 次'], ['修訂作答', number(player.revisionAttempts) + ' 次'], ['修訂答對', number(player.revisionCorrect) + ' 題']);
    $('studentStats').replaceChildren(); for (const [label, value] of stats) { const entry = element('div'); entry.append(element('dt', '', label), element('dd', '', value)); $('studentStats').append(entry); }
    renderStudentHistory();
  }
  async function issueRecovery() {
    if (!state.room || !state.selectedPlayerId || state.busy || !state.fresh) return;
    const roomId = state.room.id, playerId = state.selectedPlayerId; if (!recoveryAttempt || recoveryAttempt.playerId !== playerId) recoveryAttempt = { playerId, requestId: uuid() };
    state.busy = true; $('recoveryError').hidden = true; updateControls();
    try { const data = await request('/api/teacher/rooms/' + encodeURIComponent(roomId) + '/players/' + encodeURIComponent(playerId) + '/recovery', { body: { requestId: recoveryAttempt.requestId } }); state.recovery = { code: String(data.recoveryCode), expiresAt: data.expiresAt, playerId }; recoveryAttempt = null; $('recoveryCode').textContent = state.recovery.code; $('recoveryResult').hidden = false; updateRecoveryExpiry(); }
    catch (error) { if (error.status >= 400 && error.status < 500) recoveryAttempt = null; $('recoveryError').textContent = error.message; $('recoveryError').hidden = false; reportError(error); }
    finally { state.busy = false; updateControls(); }
  }
  function updateRecoveryExpiry() { if (!state.recovery) return; const expiry = date(state.recovery.expiresAt); const left = expiry ? Math.max(0, Math.ceil((expiry.getTime() - Date.now()) / 1000)) : 0; $('recoveryExpiry').textContent = left > 0 ? Math.floor(left / 60) + ' 分 ' + String(left % 60).padStart(2, '0') + ' 秒後到期 · 一次使用' : '換機碼已到期，請重新產生。'; $('copyRecovery').disabled = left <= 0; }
  async function copyText(value, input) {
    try { await navigator.clipboard.writeText(value); showToast('已複製。'); }
    catch (_) { if (input) { input.focus(); input.select(); notice('瀏覽器未允許直接複製。網址已選取，請使用複製功能。', false); } else { notice('瀏覽器未允許直接複製，請選取畫面上的文字複製。', false); } }
  }
  async function exportCsv() {
    if (!state.room || state.busy) return; const room = state.room; state.busy = true; updateControls();
    try { const response = await request('/api/teacher/rooms/' + encodeURIComponent(room.id) + '/export', { csv: true }); const blob = await response.blob(); const url = URL.createObjectURL(blob); const link = element('a'); link.href = url; link.download = room.classId + '_北美知識大亨_' + room.code + '_作答紀錄.csv'; document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 30000); showToast('已下載這個場次的作答紀錄。'); }
    catch (error) { reportError(error); } finally { state.busy = false; updateControls(); }
  }
  async function refresh(manual = false) {
    if (recessSelected()) {
      if (manual && state.authenticated) await switchPanel();
      return;
    }
    if (!state.authenticated || state.polling || state.busy) return; state.polling = true;
    try { if (manual || Date.now() - state.lastRoomsSync > 30000 || !state.selectedRoomId) await loadRooms(); if (state.selectedRoomId && (manual || state.room?.status !== 'ended' || !state.fresh)) await loadSnapshot(); if (manual && state.connected && (!state.selectedRoomId || state.fresh)) clearNotice(); }
    catch (error) { reportError(error, true); } finally { state.polling = false; }
  }
  const recessSelected = () => location.hash === '#recess';
  function showTab() {
    const recess = recessSelected();
    $('classTab').setAttribute('aria-current', recess ? 'false' : 'page');
    $('recessTab').setAttribute('aria-current', recess ? 'page' : 'false');
    $('roomIntro').hidden = recess;
    const target = '/teacher/' + (recess ? '#recess' : '');
    $('signinTop').href = $('authPanel').querySelector('a').href = target;
    $('authPanel').querySelector('h2').textContent = recess ? '請登入指定教師帳號查看下課紀錄' : '登入後，準備全班的冒險。';
    $('authPanel').querySelector('p').textContent = recess ? '依班級與座號查看累積點數，匯出學生的作答明細。' : '建立場次、隨機分組、查看作答進度與匯出紀錄。';
  }
  async function switchPanel() {
    showTab();
    if (!state.authenticated) return;
    clearNotice();
    state.snapshotSequence++;
    $('workspace').hidden = recessSelected();
    if (recessSelected()) {
      if ($('groupAssets').open) $('groupAssets').close();
    globalThis.NAHonorShow?.close();
      if ($('studentDialog').open) $('studentDialog').close();
      return window.NARecessPanel.open(request, state.recessAllowed);
    }
    window.NARecessPanel.close();
    try {
      await loadRooms();
      if (recessSelected() || !state.authenticated) return;
      let stored = state.selectedRoomId;
      try { stored ||= sessionStorage.getItem('NA_teacher_room_v010') || ''; } catch (_) {}
      const chosen = state.rooms.find(room => room.id === stored) || state.rooms.find(room => room.status !== 'ended') || state.rooms[0];
      if (chosen) { $('createPanel').open = false; await selectRoom(chosen.id); }
    } catch (error) { if (!recessSelected()) reportError(error); }
  }
  async function initialize() {
    showTab();
    setConnection('checking');
    try {
      const data = await request('/api/me');
      if (!data.authenticated) { loseAuth(); return; }
      state.authenticated = true;
      state.recessAllowed = data.teacher;
      $('identity').textContent = data.user?.displayName || '教師';
      $('identity').hidden = false; $('signinTop').hidden = true; window.NAGoogleLogin?.authenticated(true);
      $('loadingPanel').hidden = $('authPanel').hidden = true;
      await switchPanel();
    } catch (error) { $('loadingPanel').hidden = true; if (!state.authenticated) { $('authPanel').hidden = false; window.NAGoogleLogin?.authenticated(false); } reportError(error); }
  }
  function setAnswerReward() {
    $('reward').readOnly = $('sidePlay').checked;
    if ($('sidePlay').checked) $('reward').value = '10';
  }
  $('sidePlay').addEventListener('change', setAnswerReward);
  setAnswerReward();
  renderClassPicker();
  $('roomTitle').addEventListener('input', () => { state.titleTouched = true; }); $('createForm').addEventListener('submit', createRoom); $('createGroupCount').addEventListener('input', renderGroupEstimate);
  $('showAssetAwards').addEventListener('click', showAssetAwards);
  $('refreshRooms').addEventListener('click', () => refresh(true)); $('refreshNow').addEventListener('click', () => refresh(true)); $('retry').addEventListener('click', () => state.authenticated ? refresh(true) : initialize()); $('dismissNotice').addEventListener('click', clearNotice);
  $('copyCode').addEventListener('click', () => state.room && copyText(state.room.code)); $('copyJoinUrl').addEventListener('click', () => copyText($('joinUrl').value, $('joinUrl'))); $('joinUrl').addEventListener('click', () => $('joinUrl').select());
  document.querySelectorAll('[data-action]').forEach(button => button.addEventListener('click', () => roomAction(button.dataset.action))); $('exportCsv').addEventListener('click', exportCsv);
  $('rosterFilters').addEventListener('click', event => { const button = event.target.closest('[data-filter]'); if (!button) return; state.filter = button.dataset.filter; document.querySelectorAll('[data-filter]').forEach(node => node.setAttribute('aria-pressed', String(node === button))); renderSeats(); });
  $('groupForm').addEventListener('submit', shuffleGroups); $('lobbyGroupCount').addEventListener('input', () => { state.groupCountDirty = true; });
  $('issueRecovery').addEventListener('click', issueRecovery); $('copyRecovery').addEventListener('click', () => state.recovery && copyText(state.recovery.code)); $('studentHistoryRefresh').addEventListener('click', () => loadStudentHistory(true)); $('studentDialog').addEventListener('close', () => { state.selectedPlayerId = null; state.recovery = null; recoveryAttempt = null; resetStudentHistory(); $('recoveryCode').textContent = ''; $('recoveryResult').hidden = true; });
  window.addEventListener('offline', () => { state.fresh = false; setConnection('offline'); notice('網路已中斷。以下是上次取得的資料，重新連線後會繼續更新。'); }); window.addEventListener('online', () => refresh(true)); document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(false); });
  setInterval(() => { if (!document.hidden) refresh(false); updateRecoveryExpiry(); }, 5000);
  window.addEventListener('hashchange', switchPanel);
  initialize();
})();
