/* Existing vehicle artwork and local trial controls.
 * classroom-online.js supplies personal assets and the group board when connected.
 */
(function () {
  'use strict';
  const engine = window.NAClassroom;
  const keys = ['tom', 'huck', 'zorro', 'dorothy', 'anne', 'jo'];
  const vehicles = engine.VEHICLES;
  let mode = 'flash', progress = null, saveFailed = false, lastFocus = null;
  let onlineState = null, focusedPlayerId = null;
  let rules = engine.readRules().rules;
  let toastTimer;
  const artwork = {};
  const original = {
    sync, renderReg, openOverlay, showQuestion, answer, resetGame, recordPoint,
    confirm: $('regConfirm').onclick,
    roll: $('roll').onclick,
    next: $('continue').onclick,
    reset: $('reset').onclick
  };
  const isClass = () => mode === 'classroom';
  const artKey = (ch, vehicle) => keys[ch] + '_' + vehicle;
  const currentVehicle = () => vehicles.find(v => v.id === (progress?.vehicle || 'scooter'));
  const priceOf = id => id === 'snowmobile' ? rules.snowmobilePrice : id === 'jeep' ? rules.jeepPrice : 0;
  const individualRoom = state => state?.room?.assetMode === 'individual';
  const assetOwner = state => individualRoom(state) ? state.player : state.group || state.player;
  function playerColor(seat, playerId, state = onlineState) {
    const roster = state?.room.cardEdition === 158 ? state.group?.members : null;
    const palette = globalThis.NAPropertyUI?.paletteFor(roster, playerId);
    return palette?.band || `hsl(${Math.round((Number(seat) || 1) * 137.508) % 360} 65% 44%)`;
  }
  function el(tag, cls, content) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (content !== undefined) node.textContent = content;
    return node;
  }
  function toast(message) {
    clearTimeout(toastTimer);
    $('toast').textContent = message;
    $('toast').hidden = false;
    toastTimer = setTimeout(() => { $('toast').hidden = true; }, 4300);
  }
  function showModal(id) {
    lastFocus = document.activeElement;
    $(id).hidden = false;
    $(id).querySelector('button,input')?.focus();
  }
  function hideModal(id) {
    $(id).hidden = true;
    lastFocus?.focus();
  }
  function safeStudentId() {
    return regGrade > 0 && regClass > 0 && regSeat > 0
      ? String(regGrade * 100 + regClass) + String(regSeat).padStart(2, '0') : null;
  }
  function checkpoint(next) {
    progress = next;
    if (window.NAOnline?.isActive()) return true;
    if (trial) {
      saveFailed = false;
      $('saveStatus').textContent = '單人載具試玩｜離開後不保留進度';
      $('saveStatus').dataset.failed = 'false';
      return true;
    }
    const saved = engine.writeProgress(next);
    saveFailed = !saved.ok;
    if (saved.ok) progress = saved.state;
    $('saveStatus').textContent = saved.ok
      ? '進度已存於此裝置｜下次選同一班級座號即可繼續'
      : '這次進度尚未儲存，請保留本頁並使用「重試儲存」。';
    $('saveStatus').dataset.failed = String(!saved.ok);
    $('retrySave').hidden = saved.ok;
    return saved.ok;
  }

  document.querySelector('.regHeader').insertAdjacentHTML('afterend', `
    <div class="modePicker" role="group" aria-label="選擇遊戲模式">
      <button id="modeFlash" aria-pressed="true"><strong>下課快閃</strong><small>兩次擲骰・閱讀集點</small></button>
      <button id="modeClass" aria-pressed="false"><strong>課堂冒險</strong><small>每題換人・個人賺幣換車</small></button>
    </div>`);
  $('regWarning').insertAdjacentHTML('afterend', '<p id="regResume" aria-live="polite"></p><button id="regTeacher" class="teacherEntry">教師設定</button>');
  $('stage').insertAdjacentHTML('beforebegin', `
    <section id="vehicleBar" hidden aria-label="載具與遊戲幣">
      <div class="wallet"><span class="coinToken" aria-hidden="true">$</span><div><span id="coinBalance">0</span><small id="walletLabel">我的遊戲幣</small></div></div>
      <div class="vehicleName" id="vehicleName">滑板車</div>
      <div class="diceSelection"><span>這回合擲幾顆？</span><div id="diceOptions" role="group" aria-label="骰子數量"></div></div>
      <button id="garageButton">我的車庫</button>
    </section><div id="saveStatus" hidden role="status"></div>`);
  $('stage').insertAdjacentHTML('beforeend', '<div id="classDice" hidden aria-label="骰子"></div>');
  $('reset').insertAdjacentHTML('afterend', '<button id="finishClass" hidden>暫停並離開</button>');
  document.body.insertAdjacentHTML('beforeend', `
    <div id="garage" class="auxModal" hidden role="dialog" aria-modal="true" aria-labelledby="garageTitle">
      <section class="auxCard"><div class="auxHeading"><div><h2 id="garageTitle">我的車庫</h2><p id="garageIntro"></p></div><button id="closeGarage" class="closeModal">返回</button></div>
      <div id="garageCards" class="garageCards"></div><div id="garageNotice" role="status"></div></section>
    </div>
    <div id="teacher" class="auxModal" hidden role="dialog" aria-modal="true" aria-labelledby="teacherTitle">
      <section class="auxCard"><div class="auxHeading"><div><h2 id="teacherTitle">教師設定</h2><p>下方金額僅適用於單人載具試玩。</p><a class="teacherConsole" href="/teacher/index.html" target="_blank" rel="noopener">開啟教師控制室<span aria-hidden="true"> ↗</span></a></div><button id="closeTeacher" class="closeModal">返回</button></div>
      <div class="ruleFields"><label>答對一題<input id="ruleReward" type="number" min="1" max="1000" step="1" inputmode="numeric"></label>
      <label>雪地摩托車<input id="ruleSnow" type="number" min="1" max="100000" step="1" inputmode="numeric"></label>
      <label>吉普車<input id="ruleJeep" type="number" min="1" max="100000" step="1" inputmode="numeric"></label></div>
      <div class="teacherNote">目前初始值為答對 10 幣、雪地摩托車 30 幣、吉普車 60 幣，正式場次可在教師控制室另行設定。每位學生從滑板車開始，先取得雪地摩托車再升級吉普車；同一道題僅獎勵一次。課堂遊戲幣與下課集點各自記錄。</div>
      <div class="teacherActions"><button id="saveRules">套用設定</button><button id="defaultRules" class="secondary">填入初始值</button><button id="retrySave" class="secondary" hidden>重試儲存</button></div>
      <p id="teacherStatus" role="status"></p>
      <div id="teacherTools"><h3>題庫與紀錄</h3><div id="existingTeacherTools"></div>
      <details><summary>目前版本與素材狀態</summary><p>v0.15 選角播放英文短句，題目不朗讀。下課兩次擲骰，抽到加碼卡可多挑戰一題，每局最多三題。下課播放鄉村配樂，課堂由教師大螢幕播放。畫面顯示已確認的累積點數；老師可在教師控制室查看已同步的下課紀錄。</p>
      <p>課堂採隨機分組，每組一張棋盤，每人保有自己的角色、載具與遊戲幣。答完一題就換下一位，循環遊玩到老師暫停或結束。舊合作場次保留共用資產與兩輪規則。課堂和單人試玩的三款載具沿棋格貼地行駛，各有自己的行駛聲。</p>
      <p>題庫沿用原有 243 題，低年級保留注音。113 題有本機圖像（包含旗幟與參考圖），其餘照片來源與授權仍需審查；連線候選圖片預設關閉。</p>
      <p>18 個載具造型沿用局部修臉素材，目前只有右前方 3/4 朝向。喬的雪地摩托車原圖右緣已有截斷，本版照原圖展示。步行角色沿用 v0.8 素材，完整四方向仍需另外完成審查。</p></details></div></section>
    </div><div id="toast" hidden role="status"></div>`);
  $('existingTeacherTools').append(document.querySelector('.photoControl'));
  const footer = document.querySelector('footer');
  footer.replaceChildren(el('span', '', 'v0.13.5 · 北美知識大亨｜閱讀、擲骰，出發探索。'));
  const teacherButton = el('button', 'teacherEntry', '教師設定');
  teacherButton.id = 'gameTeacher';
  footer.append(teacherButton);
  document.querySelector('header>div>small').id = 'modeSubtitle';

  function renderDice(count) {
    const host = $('classDice');
    if (host.children.length === count) return;
    $('result').style.display = 'none';
    host.setAttribute('aria-label', `${count} 顆骰子，等待擲骰`);
    host.replaceChildren();
    for (let j = 0; j < count; j++) {
      const shell = el('div', 'miniDie'), mover = el('div', 'diceMover'), cube = el('div', 'diceCube');
      transforms.forEach((tr, i) => {
        const face = el('div', 'face'); face.style.transform = tr;
        pips[i].forEach(([x, y]) => { const pip = el('i', 'pip'); pip.style.left = x + '%'; pip.style.top = y + '%'; face.append(pip); });
        cube.append(face);
      });
      mover.append(cube); shell.append(mover); host.append(shell);
    }
  }

  function localProperties() {
    return (progress?.properties || []).map(item => ({ ...item, ownerId: progress.studentId, ownerSeat: student?.seat || 1, ownerCharacter: character }));
  }
  function updatePropertyAssets() {
    const enabled = isClass() && !!progress && (!onlineState || onlineState.room.economyEnabled === true);
    const visual = onlineState?.room.cardEdition === 158;
    globalThis.NAPropertyUI?.updateAssets({ visible: enabled, disabled: busy || saveFailed,
      player: onlineState?.player || (progress ? engine.assetSummary(progress) : null),
      properties: onlineState ? onlineState.group?.properties || [] : localProperties(),
      ownerId: onlineState?.player.id || progress?.studentId, names,
      visual, ...(visual ? {
        palette: globalThis.NAPropertyUI.paletteFor(onlineState.group?.members, onlineState.player.id),
        vehicles: vehicles.map(({ id, name }) => ({ id, name, art: VEHICLE_ART[artKey(onlineState.player.character, id)]?.file }))
      } : {}),
      revision: onlineState?.group?.revision,
      canSell: !!onlineState && !!window.NAOnline?.canUseVehicle(),
      onSell: (item, revision) => window.NAOnline.sell(item, revision) });
  }
  function updateModeUI() {
    document.body.classList.toggle('classroom', isClass());
    $('registration').classList.toggle('classroomEntry', isClass());
    $('modeFlash').setAttribute('aria-pressed', String(!isClass()));
    $('modeClass').setAttribute('aria-pressed', String(isClass()));
    $('vehicleBar').hidden = $('saveStatus').hidden = $('classDice').hidden = $('finishClass').hidden = !isClass();
    $('dice').hidden = isClass();
    $('reset').hidden = isClass();
    $('modeSubtitle').textContent = isClass() ? (regMode === 'trial' ? '單人載具試玩 · 不含分組輪序' : '課堂冒險 · 每題換人・個人資產') : '下課快閃 · 兩次擲骰・閱讀集點';
    document.querySelector('#regHero .heroTag').textContent = isClass() ? (regMode === 'trial' ? '單人探索・不含分組輪序' : '每人完成一題・輪流探索') : '擲骰兩次・探索北美';
    $('regPoints').textContent = isClass() ? '加入場次' : '集點冒險';
    $('regFree').textContent = $('freePlay').textContent = isClass() ? '單人載具試玩' : '自由試玩';
    if (isClass() && regMode === 'trial') $('finishClass').textContent = '離開試玩';
    syncFlashPoints();
  }

  renderReg = function () {
    original.renderReg();
    updateModeUI();
    $('regConfirm').textContent = '出發！';
    $('regResume').textContent = '';
    if (!isClass()) return;
    if (regMode === 'trial') $('regTitle').textContent = '單人載具試玩';
    $('regHelp').textContent = regMode === 'trial' ? '選年級與角色，獨自擲骰、閱讀與換車；不含分組輪序' : '選擇班級座號，進度保留在這台裝置';
    $('regCharacters').querySelectorAll('img').forEach((img, i) => { img.src = VEHICLE_ART[artKey(i, 'scooter')].file; });
    document.querySelector('#regCharacters').previousElementSibling.textContent = '新冒險家從滑板車出發';
    if (regMode === 'points') {
      const id = safeStudentId();
      if (id) {
        const found = engine.readProgress(id);
        if (found.ok && found.state) {
          const v = vehicles.find(x => x.id === found.state.vehicle);
          $('regResume').textContent = `找到上次進度：${v.name}・${found.state.coins} 遊戲幣・已完成 ${found.state.round} 回合`;
          $('regConfirm').textContent = '繼續冒險';
        } else if (!found.ok) {
          $('regWarning').textContent = '目前無法讀取本機進度，請使用自由試玩，既有紀錄不會被覆蓋。';
          $('regConfirm').disabled = true;
        }
      }
    }
  };

  sync = function () {
    original.sync();
    updateModeUI();
    $('gameTeacher').disabled = busy;
    updatePropertyAssets();
    if (!isClass()) return;
    const enabled = !!progress && !!level;
    const v = currentVehicle();
    $('coinBalance').textContent = progress?.coins || 0;
    $('vehicleName').textContent = v.name;
    if (trial && !onlineState) $('identityLabel').textContent = '單人載具試玩（不集點）';
    document.querySelector('.diceSelection>span').textContent = '這回合擲幾顆？';
    $('roll').disabled = busy || !enabled || saveFailed;
    $('roll').textContent = !enabled ? '請先報到' : `擲 ${progress.diceCount} 顆骰子`;
    $('hud').textContent = `${student ? student.id + '｜' : '單人載具試玩｜'}${chars[character]}｜第 ${round} 回合｜${String(pos).padStart(2, '0')} ${names[pos]}`;
    $('walletLabel').textContent = '我的遊戲幣';
    document.querySelectorAll('.char').forEach((button, i) => {
      button.disabled = true;
      button.classList.toggle('active', i === character);
      const img = button.querySelector('img');
      const file = VEHICLE_ART[artKey(i, progress?.vehicle || 'scooter')].file;
      if (img.getAttribute?.('src') !== file) img.src = file;
    });
    $('garageButton').disabled = busy || !enabled || saveFailed;
    $('finishClass').disabled = busy || !enabled;
    $('changeIdentity').disabled = !!level;
    $('freePlay').disabled = !!level;
    const host = $('diceOptions');
    // The online layer binds and enables these same buttons after sync.
    if (!onlineState || host.children.length !== v.maxDice) {
      host.replaceChildren();
      for (let n = 1; n <= v.maxDice; n++) {
        const b = el('button', '', String(n));
        b.setAttribute('aria-label', `${n} 顆骰子`);
        b.setAttribute('aria-pressed', String(n === (progress?.diceCount || 1)));
        b.disabled = busy || !enabled || saveFailed;
        b.onclick = () => {
          const changed = engine.setDiceCount(progress, n);
          if (changed.ok) { checkpoint(changed.state); sync(); }
        };
        host.append(b);
      }
    }
    renderDice(onlineState?.pending?.faces?.length || progress?.diceCount || 1);
    updateGarageAccess();
  };

  function switchMode(next) {
    if ($('registration').hidden) return;
    if (mode !== next) globalThis.NACharacterVoice?.stop();
    mode = next;
    onlineState = null; focusedPlayerId = null;
    globalThis.NAPropertyUI?.hideDecision();
    $('board').setAttribute('aria-label', '北美冒險棋盤');
    progress = null;
    saveFailed = false;
    document.querySelector('#regCharacters').previousElementSibling.textContent = '六位角色皆可自由選擇';
    renderReg(); sync(); render();
  }
  $('modeFlash').onclick = () => switchMode('flash');
  $('modeClass').onclick = () => switchMode('classroom');

  $('regConfirm').onclick = function () {
    if (!isClass()) {
      original.confirm();
      document.querySelectorAll('.char img').forEach((im, i) => { im.src = ASSETS.sprites[i][1]; });
      return;
    }
    if (regGrade < 1 || regGrade > 9 || regCharacter < 0 || regCharacter > 5) return;
    const id = safeStudentId();
    if (regMode === 'points' && !id) return;
    rules = engine.readRules().rules;
    trial = regMode === 'trial';
    const loaded = trial ? { ok: true, state: null } : engine.readProgress(id);
    if (!loaded.ok) { $('regWarning').textContent = '讀取進度失敗，請改用自由試玩。'; return; }
    const candidate = { ...(loaded.state || engine.createProgress(id || '10101', regCharacter)), character: regCharacter };
    student = trial ? null : { id, grade: regGrade, classId: regGrade * 100 + regClass, seat: regSeat };
    if (!checkpoint(candidate)) { $('regWarning').textContent = '這台裝置暫時無法儲存，請改用自由試玩。'; return; }
    character = regCharacter; level = band(regGrade);
    pos = progress.pos; round = progress.round; score = progress.correct;
    seen = new Set(progress.seen); current = null; answered = false; busy = false; phase = 'ready';
    $('summary').hidden = true; $('result').style.display = 'none';
    $('registration').hidden = true;
    sync(); render();
    toast(loaded.state ? '接續上次旅程，出發！' : '滑板車準備好了，閱讀賺幣升級座駕！');
  };

  showQuestion = function (question, note) {
    if (!isClass() || window.NAOnline?.isActive() || !progress || !globalThis.NAPropertyUI) return original.showQuestion(question, note);
    if (localLapNote) note = [localLapNote, note].filter(Boolean).join('｜');
    const offer = engine.propertyOffer(progress, pos, rules);
    if (offer?.reason === 'first_lap_required') {
      return original.showQuestion(question, [note, '完成第一圈後即可購買無主地'].filter(Boolean).join('｜'));
    }
    if (!offer?.action) return original.showQuestion(question, note);
    const stamp = session, turn = round, tileIndex = pos;
    busy = true; phase = 'property'; current = null; answered = false; $('overlay').hidden = true;
    let submitted = false;
    const show = message => globalThis.NAPropertyUI.showDecision({ key: `local:${stamp}:${turn}`, title: names[tileIndex], offer,
      coins: progress.coins, canObserve: true, canAct: true, message: message || localLapNote,
      onAction(action) {
        if (submitted || session !== stamp || round !== turn || !isClass()) return;
        if (action === 'skip') { submitted = true; globalThis.NAPropertyUI.hideDecision(); original.showQuestion(question, note); return; }
        submitted = true;
        const previous = progress;
        const changed = engine.tradeProperty({ ...progress, pos: tileIndex }, tileIndex, action, rules);
        if (!changed.ok) { submitted = false; show('目前無法交易，請確認遊戲幣。'); return; }
        if (!checkpoint(changed.state)) { progress = previous; submitted = false; show('交易尚未儲存，請先略過並請老師協助。'); return; }
        globalThis.NASound?.play(changed.type, { key: `property:local:${stamp}:${turn}:${tileIndex}`, character });
        globalThis.NAPropertyUI.hideDecision(); sync(); render(); original.showQuestion(question, note);
      }
    });
    show(); sync();
  };

  recordPoint = function (q) { return isClass() ? 'classroom' : original.recordPoint(q); };
  openOverlay = function (title, note) {
    original.openOverlay(title, note);
    if (isClass()) $('qmeta').textContent = `第 ${round} 回合・${progress?.coins || 0} 遊戲幣`;
  };
  answer = function (i) {
    if (!isClass()) { original.answer(i); return; }
    if (phase !== 'question' || answered || !current) return;
    const q = current, correct = i === q.correct_index;
    const before = progress.ownedVehicles.includes('snowmobile') ? rules.jeepPrice : rules.snowmobilePrice;
    const oldCoins = progress.coins;
    original.answer(i);
    const reward = engine.award(progress, q.id, correct, rules);
    if (reward.state) progress = reward.state;
    checkpoint({ ...progress, pos, round, seen: Array.from(seen), character });
    const strong = $('feedback').querySelector('strong');
    strong.textContent = correct
      ? reward.amount ? `答對了！獲得 ${reward.amount} 遊戲幣` : reward.reason === 'duplicate_question' ? '答對了！這題已領過遊戲幣' : '答對了！遊戲幣尚未入帳'
      : '正確答案：';
    if (saveFailed) $('feedback').append(el('p', '', '進度尚未儲存，回到棋盤後請開啟教師設定重試儲存。'));
    if (oldCoins < before && progress.coins >= before && !progress.ownedVehicles.includes('jeep')) {
      $('feedback').append(el('p', '', '遊戲幣已足夠升級！回到棋盤後可以打開「我的車庫」。'));
    }
    $('continue').textContent = '回到棋盤，繼續試玩';
    $('qmeta').textContent = `第 ${round} 回合・${progress.coins} 遊戲幣`;
    sync();
  };

  $('continue').onclick = function () {
    if (!isClass()) { original.next(); return; }
    if (phase !== 'feedback') return;
    $('overlay').hidden = true; $('summary').hidden = true; current = null; busy = false; phase = 'ready';
    sync(); render(); $('roll').focus();
  };

  $('roll').onclick = async function () {
    if (!isClass()) { await original.roll(); return; }
    if (busy || !level || !progress || saveFailed) return;
    globalThis.NAFeedback?.clearResults();
    busy = true; phase = 'moving'; round++;
    const stamp = session;
    $('classDice').setAttribute('aria-label', '骰子滾動中');
    const rolled = engine.rollDice(progress.vehicle, progress.diceCount);
    $('result').style.display = 'none';
    sync();
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const duration = reduced ? 160 : 1050;
    globalThis.NASound?.play('roll', { key: `roll:local:${stamp}:${round}`, durationMs: duration, diceCount: rolled.faces.length });
    Array.from($('classDice').children).forEach((shell, j) => {
      const cube = shell.querySelector('.diceCube'), mover = shell.querySelector('.diceMover');
      cube.getAnimations().forEach(a => a.cancel()); mover.getAnimations().forEach(a => a.cancel());
      const [a, b] = angles[rolled.faces[j] - 1];
      cube.animate(reduced ? [{ transform: `rotateX(${a}deg) rotateY(${b}deg)` }] : [
        { transform: 'rotateX(-24deg) rotateY(32deg)' },
        { transform: `rotateX(${360 + j * 90}deg) rotateY(430deg) rotateZ(180deg)` },
        { transform: `rotateX(${720 + a}deg) rotateY(${720 + b}deg) rotateZ(360deg)` }
      ], { duration, fill: 'forwards', easing: 'cubic-bezier(.15,.3,.3,1)' });
      if (!reduced) mover.animate([
        { transform: 'translate(0,0)' }, { transform: `translate(${-22 - j * 4}px,-36px)`, offset: .25 },
        { transform: 'translate(-42px,17px)', offset: .5 }, { transform: 'translate(-10px,-12px)', offset: .75 },
        { transform: 'translate(0,0)' }
      ], { duration, fill: 'forwards' });
    });
    await wait(duration + 40);
    if (session !== stamp) return;
    $('result').textContent = rolled.faces.join(' ＋ ') + (rolled.faces.length > 1 ? ` ＝ ${rolled.total} 格` : ` 點・前進 ${rolled.total} 格`);
    $('classDice').setAttribute('aria-label', `骰出 ${rolled.faces.join('、')} 點，合計 ${rolled.total} 格`);
    $('result').style.display = 'block';
    if (!await travel(rolled.total, stamp)) return;
    await onArrival(stamp);
  };

  function buildGarage() {
    if (!progress) return;
    const online = window.NAOnline?.isActive();
    const shared = online && !individualRoom(onlineState);
    $('garageTitle').textContent = shared ? '本組車庫' : '我的車庫';
    $('garageIntro').textContent = shared
      ? `本組共有 ${progress.coins} 遊戲幣，由當值同學操作。每顆骰子為 1–6 點。`
      : `${chars[character]}是你的冒險夥伴｜你有 ${progress.coins} 遊戲幣。${online ? '輪到你且尚未擲骰時可以換車。' : ''}每顆骰子為 1–6 點。`;
    $('garageCards').replaceChildren();
    vehicles.forEach((v, i) => {
      const owned = progress.ownedVehicles.includes(v.id), equipped = progress.vehicle === v.id;
      const prerequisite = i === 0 || progress.ownedVehicles.includes(vehicles[i - 1].id);
      const price = onlineState?.player?.vehiclePrices?.[v.id] ?? priceOf(v.id);
      const card = el('article', 'garageCard' + (equipped ? ' equipped' : ''));
      const img = el('img'); img.src = VEHICLE_ART[artKey(character, v.id)].file;
      img.alt = chars[character] + '搭乘' + v.name;
      const tag = el('span', 'statusTag', equipped ? '正在搭乘' : owned ? '已經擁有' : '等待解鎖');
      if (!owned && price < priceOf(v.id)) tag.textContent = '優惠價 · 原價 ' + priceOf(v.id) + ' 幣';
      card.append(img, tag, el('h3', '', v.name), el('p', '', v.maxDice === 1 ? '每回合擲 1 顆骰子。' : `每回合可選擇擲 1${v.maxDice === 3 ? '、2 或 3' : ' 或 2'} 顆骰子。`), el('div', 'price', owned ? '已擁有' : `${price} 遊戲幣`));
      const button = el('button');
      button.textContent = equipped ? '目前座駕' : owned ? '換乘這台' : !prerequisite ? '先取得雪地摩托車' : progress.coins < price ? `還差 ${price - progress.coins} 幣` : '購買並換乘';
      button.dataset.available = String(!equipped && (owned || (prerequisite && progress.coins >= price)));
      button.disabled = button.dataset.available !== 'true' || saveFailed || (online && !window.NAOnline.canUseVehicle());
      button.onclick = () => {
        if (window.NAOnline?.isActive()) return window.NAOnline.vehicle(v.id, owned ? 'equip' : 'purchase');
        if (busy || saveFailed) return;
        const changed = owned ? engine.equip(progress, v.id) : engine.purchase(progress, v.id, rules);
        if (!changed.ok) { $('garageNotice').textContent = '目前無法換乘，請檢查遊戲幣與升級順序。'; return; }
        const saved = checkpoint(changed.state);
        if (saved && changed.reason !== 'already_equipped') globalThis.NASound?.play(owned ? 'vehicleSwitch' : 'vehiclePurchase', { key: `vehicle:local:${session}:${progress.updatedAt}:${v.id}:${owned ? 'equip' : 'buy'}`, vehicle: v.id, character });
        $('garageNotice').textContent = saveFailed ? '換車進度尚未儲存，請先重試儲存。' : owned ? `已換乘${v.name}。` : `已購買${v.name}！可以選擇更多骰子了。`;
        buildGarage(); sync(); render();
      };
      card.append(button); $('garageCards').append(card);
    });
  }
  function updateGarageAccess() {
    if ($('garage').hidden) return;
    const allowed = !window.NAOnline?.isActive() || window.NAOnline.canUseVehicle();
    $('garageCards').querySelectorAll('button[data-available]').forEach(button => {
      button.disabled = button.dataset.available !== 'true' || saveFailed || !allowed;
    });
  }
  $('garageButton').onclick = () => {
    if (busy || !progress || (window.NAOnline?.isActive() && !window.NAOnline.canUseVehicle())) return;
    $('garageNotice').textContent = ''; buildGarage(); showModal('garage');
  };
  $('closeGarage').onclick = () => hideModal('garage');

  function openTeacher() {
    if (isClass() && regMode !== 'trial') { location.href='/teacher/index.html'; return; }
    if (busy) return;
    $('ruleReward').value = rules.reward; $('ruleSnow').value = rules.snowmobilePrice; $('ruleJeep').value = rules.jeepPrice;
    $('teacherStatus').textContent = '';
    $('retrySave').hidden = !saveFailed;
    showModal('teacher');
  }
  $('gameTeacher').onclick = $('regTeacher').onclick = openTeacher;
  $('closeTeacher').onclick = () => hideModal('teacher');
  $('defaultRules').onclick = () => {
    $('ruleReward').value = engine.DEFAULT_RULES.reward;
    $('ruleSnow').value = engine.DEFAULT_RULES.snowmobilePrice;
    $('ruleJeep').value = engine.DEFAULT_RULES.jeepPrice;
    $('teacherStatus').textContent = '已填入初始值，按「套用設定」才會儲存。';
  };
  $('saveRules').onclick = () => {
    const next = { reward: Number($('ruleReward').value), snowmobilePrice: Number($('ruleSnow').value), jeepPrice: Number($('ruleJeep').value) };
    const result = engine.saveRules(next);
    if (!result.ok) {
      $('teacherStatus').textContent = result.reason === 'invalid_rules'
        ? '請填整數：答對獎金 1–1000；雪地摩托車價格不得低於獎金，吉普車不得低於雪地摩托車（上限 100000）。'
        : '設定未儲存成功，請確認瀏覽器允許本機儲存。'; return;
    }
    rules = result.rules;
    $('teacherStatus').textContent = '已套用至這台裝置，下一題開始使用新獎金。';
    if (progress) buildGarage();
  };
  $('retrySave').onclick = () => {
    if (!progress) return;
    const ok = checkpoint(progress); sync();
    $('teacherStatus').textContent = ok ? '進度已儲存，可以繼續冒險。' : '仍無法儲存，請保留目前頁面。';
  };
  const reviewHandler = $('reviewAssets').onclick;
  $('reviewAssets').onclick = () => { hideModal('teacher'); reviewHandler(); };

  resetGame = function (keepPos) {
    progress = null; saveFailed = false;
    onlineState = null; focusedPlayerId = null;
    globalThis.NAPropertyUI?.hideDecision();
    $('board').setAttribute('aria-label', '北美冒險棋盤');
    $('garage').hidden = $('teacher').hidden = true;
    original.resetGame(keepPos);
  };
  $('finishClass').onclick = () => {
    if (!progress || busy) return;
    if (!checkpoint({ ...progress, pos, round, seen: Array.from(seen) })) { toast('進度尚未儲存，請先開啟教師設定重試。'); return; }
    globalThis.NASound?.stopAll();
    globalThis.NAFeedback?.setResults({
      key: `vehicle:${session}:${round}`, title: '看看你的冒險成果', eyebrow: '單人載具試玩', triggerLabel: '查看試玩成果',
      identity: `${student ? student.classId + ' 班 ' + student.seat + ' 號｜' : ''}${chars[character]}・${vehicles.find(v => v.id === progress.vehicle)?.name || '滑板車'}`,
      stats: [{ label: '完成題數', value: `${round} 題` }, { label: '答對題數', value: `${score} 題` }, { label: '目前遊戲幣', value: `${progress.coins} 幣` }],
      message: trial ? '這是自由試玩；離開後不保留試玩進度，下次從滑板車重新出發。' : '進度已儲存於這台裝置，下次選相同班級座號即可接著玩。',
      primaryLabel: '結束試玩', onPrimary: () => {
        const message = trial ? '試玩已結束，下次從滑板車重新出發。' : '進度已存好，下次選同一班級座號就能接著玩。';
        resetGame(false); toast(message);
      }, secondaryLabel: '繼續試玩'
    });
    globalThis.NAFeedback?.showResults();
  };

  document.addEventListener('keydown', event => {
    const activeModal = !$('teacher').hidden ? $('teacher') : !$('garage').hidden ? $('garage') : null;
    if (!activeModal) return;
    if (event.key === 'Escape') { event.preventDefault(); hideModal(activeModal.id); return; }
    if (event.key === 'Tab') {
      const focusables = Array.from(activeModal.querySelectorAll('button:not(:disabled),input,summary')).filter(n => !n.hidden && n.offsetParent !== null);
      const first = focusables[0], last = focusables.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    }
  });

  // One continuous journey for a roll or a chance card. A later session must
  // never inherit an earlier frame, position or sound.
  let journey = null, localLapNote = '';
  let pawnShake = null;
  // One original three-quarter view per vehicle. Reflect only the artwork
  // about its ground anchor. Keep labels, shadow and all other pawns upright.
  const arrivals = new Map();
  let arrivalSession;
  function parkedFacing(id, index) {
    const last = arrivals.get(id);
    if (arrivalSession === session && last?.tile === index) return last.facing;
    return window.NAVehicleMotion.tileHeading(coords, index).facing;
  }
  function drawBearing(ctx, px, py, height, angle) {
    ctx.save();
    ctx.translate(px, py + 2);
    ctx.rotate(angle);
    const tip = height * .43;
    ctx.beginPath(); ctx.moveTo(tip + 9, 0); ctx.lineTo(tip - 6, -7);
    ctx.lineTo(tip - 3, 0); ctx.lineTo(tip - 6, 7); ctx.closePath();
    ctx.lineJoin = 'round'; ctx.strokeStyle = '#173f55'; ctx.lineWidth = 3;
    ctx.fillStyle = '#ffe580'; ctx.stroke(); ctx.fill(); ctx.restore();
  }
  async function travel(steps, stamp, segment = 'roll') {
    if (session !== stamp || !isClass()) return false;
    const start = pos;
    const pending = onlineState?.pending;
    const driver = individualRoom(onlineState)
      ? onlineState.group?.members?.find(p => p.id === focusedPlayerId) : null;
    const vehicle = driver?.vehicle || progress?.vehicle || 'scooter';
    const route = window.NAVehicleMotion.createRoute(coords, start, steps, vehicle);
    const trip = pending ? onlineState.room.id + ':' + pending.id : 'local:' + stamp + ':' + round;
    const key = 'drive:' + trip + ':' + segment;
    const audible = !onlineState || (pending?.playerId === onlineState.player.id && onlineState.room.status === 'active');
    const ride = { stamp, endpoint: start, blend: 1, lean: 0 };
    route.sample(0, ride);
    if (route.durationMs && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
      journey = ride;
      if (audible) globalThis.NASound?.play('vehicle', { vehicle, key, durationMs: route.durationMs });
      const arrived = await new Promise(resolve => {
        const began = performance.now();
        function tick(now) {
          if (session !== stamp || journey !== ride || !isClass()) { resolve(false); return; }
          const t = Math.min(1, Math.max(0, (now - began) / route.durationMs));
          if (t === 1) { resolve(true); return; }
          const frame = route.sample(t, ride);
          pos = (start + Math.sign(steps) * frame.passed + coords.length) % coords.length;
          ride.lean = frame.lean;
          ride.endpoint = t < 0.5 ? start : route.endIndex;
          const at = coords[ride.endpoint];
          const proximity = Math.max(0, 1 - Math.hypot(frame.x - at[0] - .5, frame.y - at[1] - .5) / .85);
          ride.blend = proximity * proximity * (3 - 2 * proximity);
          render(frame.x, frame.y, 0);
          requestAnimationFrame(tick);
        }
        requestAnimationFrame(tick);
      });
      if (journey === ride) journey = null;
      if (!arrived || session !== stamp) {
        if (audible) globalThis.NASound?.stopVehicle?.(key);
        return false;
      }
    }
    pos = route.endIndex;
    if (steps) {
      route.sample(1, ride);
      if (arrivalSession !== stamp) { arrivals.clear(); arrivalSession = stamp; }
      arrivals.set(focusedPlayerId, { tile: pos, facing: ride.facing });
    }
    if (!onlineState && progress) {
      if (segment === 'roll') localLapNote = '';
      const before = progress.coins;
      progress = engine.recordTravel(progress, steps, pos);
      if (progress.coins > before) {
        localLapNote = '完成一圈，起點獎勵 ＋' + (progress.coins - before) + ' 幣';
        toast(localLapNote);
      }
    }
    render(); sync();
    return true;
  }

  async function retreatOther(event, stamp) {
    const member = onlineState?.group?.members?.find(p => p.seat === event.targetSeat);
    if (!member || stamp !== session) return;
    const actor = focusedPlayerId, landing = pos;
    focusedPlayerId = member.id;
    pos = event.fromPos;
    try {
      await travel(event.targetStep, stamp, 'event');
    } finally {
      if (stamp === session) {
        focusedPlayerId = actor; pos = landing;
        render(); sync();
      }
    }
  }

  function travelTo(destination, stamp) {
    const forward = (destination - pos + coords.length) % coords.length;
    return travel(forward <= coords.length / 2 ? forward : forward - coords.length, stamp, 'event');
  }

  function slot(size, index) {
    const columns = Math.ceil(Math.sqrt(size)), rows = Math.ceil(size / columns);
    const row = Math.floor(index / columns), inRow = Math.min(columns, size - row * columns);
    return {
      x: (index % columns - (inRow - 1) / 2) * 42,
      y: (row - (rows - 1) / 2) * 29,
      height: size === 1 ? 96 : size <= 4 ? 75 : size <= 9 ? 64 : 52
    };
  }

  // Only the active pawn follows the route. Blend shared parking positions
  // at the two endpoints so passing a third pawn never nudges or shrinks it.
  function boardPieces(state, focusId, boardCoords, project, motion) {
    if (!individualRoom(state)) return [];
    const members = state.group?.members?.length ? state.group.members : [state.player];
    const ride = journey?.stamp === session ? journey : null;
    const clusters = new Map();
    const pieces = members.map(player => {
      const at = boardCoords[player.pos] || boardCoords[0];
      const moving = player.id === focusId;
      const x = moving ? motion.x : at[0] + .5, y = moving ? motion.y : at[1] + .5;
      const [px, py] = project(x, y, 10);
      const piece = { id: player.id, seat: player.seat, label: String(player.seat).padStart(2, '0'),
        character: player.character, vehicle: player.vehicle || 'scooter', px, py,
        facing: moving && ride ? ride.facing : parkedFacing(player.id, moving ? pos : player.pos),
        angle: moving && ride ? ride.angle : null,
        lean: moving && ride ? ride.lean : 0, color: playerColor(player.seat, player.id, state),
        active: state.room.status !== 'lobby' && player.id === state.group?.activePlayerId,
        self: player.id === state.player.id };
      const key = moving && ride ? boardCoords[ride.endpoint]?.join(':') : (moving
        ? [x - .5, y - .5].join(':') : at.join(':'));
      if (!clusters.has(key)) clusters.set(key, []);
      clusters.get(key).push(piece);
      return piece;
    });
    for (const cluster of clusters.values()) {
      const docking = ride && cluster.some(piece => piece.id === focusId);
      const parked = docking ? cluster.filter(piece => piece.id !== focusId) : cluster;
      const blend = docking ? ride.blend : 1;
      cluster.forEach((piece, index) => {
        const together = slot(cluster.length, index);
        const separate = !docking ? together : piece.id === focusId ? slot(1, 0) : slot(parked.length, parked.indexOf(piece));
        piece.px += separate.x + blend * (together.x - separate.x);
        piece.py += separate.y + blend * (together.y - separate.y);
        piece.height = separate.height + blend * (together.height - separate.height);
      });
    }
    return pieces.sort((a, b) => a.py - b.py || a.px - b.px);
  }
  function drawVehicleArtwork(ctx, ch, vehicle, px, py, lean, height, shadow = true, facing = 1) {
    const key = artKey(ch, vehicle), im = artwork[key], meta = VEHICLE_ART[key];
    if (im && !im.src && meta?.file) im.src = meta.file;
    if (!im?.complete || !im.naturalWidth) return false;
    const width = height * im.naturalWidth / im.naturalHeight;
    ctx.save();
    if (shadow) {
      ctx.fillStyle = 'rgba(24,57,48,.22)';
      ctx.beginPath(); ctx.ellipse(px, py + 2, Math.min(38, width * .36), 9, 0, 0, Math.PI * 2); ctx.fill();
    }
    ctx.translate(px, py);
    if (facing < 0) ctx.scale(-1, 1);
    if (lean) ctx.rotate(lean);
    ctx.drawImage(im, -width * meta.anchor[0], -height * meta.anchor[1], width, height);
    ctx.restore(); return true;
  }
  // A single frame can finish decoding several vehicles. Only draw the
  // currently visible set, once, and let movement own its animation frames.
  let vehicleFrame = 0;
  function vehicleLoaded(key) {
    if (!isClass() || vehicleFrame || document.hidden || !$('registration').hidden) return;
    const members = individualRoom(onlineState) && onlineState.group?.members;
    if (members ? !members.some(m => artKey(m.character, m.vehicle) === key)
      : key !== artKey(character, currentVehicle()?.id)) return;
    vehicleFrame = requestAnimationFrame(() => {
      vehicleFrame = 0;
      if (isClass() && !journey && !document.hidden && $('registration').hidden) render();
    });
  }
  Object.entries(VEHICLE_ART).forEach(([key]) => {
    const img = new Image();
    artwork[key] = img;
    img.decoding = 'async';
    img.onload = () => vehicleLoaded(key);
    // Fetch only the vehicle/character pairs on this board, on first draw.
  });
  window.NAVehicleUI = Object.freeze({
    drawPlayers(ctx, project, boardCoords, motion) {
      if (!isClass() || !individualRoom(onlineState)) return false;
      const properties = onlineState.group?.properties || [];
      const roster = onlineState.room.cardEdition === 158 ? onlineState.group?.members : null;
      const night = (onlineState.group?.sceneRound - 1) % 4 >= 2;
      if (onlineState.room.economyEnabled) globalThis.NAPropertyUI?.drawProperties(ctx, project, boardCoords, properties, roster, pos, night);
      const pieces = boardPieces(onlineState, focusedPlayerId, boardCoords, project, motion);
      for (const piece of pieces) {
        ctx.save();
        ctx.fillStyle = piece.color; ctx.strokeStyle = piece.active ? '#fff09a' : '#effaf1';
        ctx.lineWidth = piece.active ? 4 : piece.self ? 3 : 1.5;
        ctx.beginPath(); ctx.ellipse(piece.px, piece.py + 2, piece.height * .26, 9, 0, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        const artX = piece.px + (pawnShake?.id === piece.id ? pawnShake.offset : 0);
        if (piece.angle != null) drawBearing(ctx, artX, piece.py, piece.height, piece.angle);
        if (!drawVehicleArtwork(ctx, piece.character, piece.vehicle, artX, piece.py, piece.lean, piece.height, false, piece.facing)) {
          const im = imgs[piece.character]?.[piece.facing < 0 ? 2 : 0];
          if (im?.complete && im.naturalWidth) {
            const height = piece.height * .7, width = height * im.naturalWidth / im.naturalHeight;
            ctx.drawImage(im, artX - width / 2, piece.py - height, width, height);
          }
        }
        ctx.restore();
      }
      globalThis.NAPropertyUI?.drawOwnershipLabels(ctx, project, boardCoords, properties, roster, pos);
      // Keep pawn badges legible even when matching characters share a tile.
      for (const piece of pieces) {
        ctx.save(); ctx.fillStyle = '#163d4b'; ctx.strokeStyle = piece.color; ctx.lineWidth = 3;
        ctx.beginPath(); ctx.roundRect(piece.px - 17, piece.py + 8, 34, 22, 6); ctx.fill(); ctx.stroke();
        ctx.font = '800 14px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        ctx.fillStyle = '#ffffff'; ctx.fillText(piece.label, piece.px, piece.py + 19);
        ctx.restore();
      }
      return true;
    },
    drawVehicle(ctx, ch, px, py) {
      if (!isClass() || !progress) return false;
      if (!onlineState) globalThis.NAPropertyUI?.drawProperties(ctx, P, coords, localProperties());
      const height = progress.vehicle === 'scooter' ? 103 : 100;
      const ride = journey?.stamp === session ? journey : null;
      const facing = ride?.facing ?? parkedFacing(focusedPlayerId, pos);
      if (ride) drawBearing(ctx, px, py, height, ride.angle);
      return drawVehicleArtwork(ctx, ch, progress.vehicle, px, py, ride?.lean || 0, height, true, facing);
    }
  });
  window.NAVehicleControls = Object.freeze({
    isClass,
    travel, travelTo, retreatOther,
    pawnAnchor(id) {
      const at = coords[pos] || coords[0];
      const pawn = boardPieces(onlineState, focusedPlayerId, coords, P, { x: at[0] + .5, y: at[1] + .5 })
        .find(item => item.id === id);
      return pawn ? { x: pawn.px, y: pawn.py, height: pawn.height } : null;
    },
    shakePawn(id) {
      const shake = { id, offset: 0 }, stamp = session;
      pawnShake = shake;
      const offsets = [4, -5, 4, -3, 2, 0];
      offsets.forEach((offset, index) => setTimeout(() => {
        if (pawnShake !== shake) return;
        if (session !== stamp || index === offsets.length - 1) pawnShake = null;
        if (session !== stamp || journey) return;
        shake.offset = offset;
        render();
      }, index * 52));
    },
    playerColor,
    updatePropertyAssets,
    selectedDice: () => progress?.diceCount || 1,
    applyOnline(state, movePosition = true, selectedDice) {
      const p = state.player, team = state.group;
      const owner = assetOwner(state), personal = individualRoom(state);
      const v = owner.vehicle || 'scooter', ch = owner.character ?? p.character;
      const focusId = personal ? state.pending?.playerId || team?.activePlayerId || p.id : null;
      const focus = personal ? team?.members?.find(member => member.id === focusId) || p : owner;
      const changedFocus = focusId !== focusedPlayerId;
      onlineState = state; focusedPlayerId = focusId;
      mode = 'classroom'; rules = state.room.rules; saveFailed = false;
      progress = { ...engine.createProgress(p.studentId, ch), vehicle:v,
        ownedVehicles:owner.ownedVehicles?.slice() || ['scooter'],
        diceCount:Math.max(1, Math.min(selectedDice || owner.diceCount || 1, vehicles.find(item => item.id === v).maxDice)),
        coins:owner.coins || 0, totalEarned:owner.totalEarned || 0,
        correct:personal ? p.correctThisStage : team?.correctThisStage || 0,
        round:personal ? p.answeredThisStage : team?.turnIndex || 0, pos:owner.pos || 0 };
      character=ch; const grade=Math.floor(state.room.classId/100);
      student={id:p.studentId,grade,classId:state.room.classId,seat:p.seat}; trial=false;level=band(grade);
      round=p.turnsUsed;score=p.correctThisStage; if(movePosition || changedFocus)pos=focus.pos || 0;
      const owners = state.room.cardEdition === 158 && team?.properties?.length
        ? '。土地所有權：' + team.properties.map(item => `${names[item.tileIndex]}是 ${String(item.ownerSeat).padStart(2, '0')} 號的土地`).join('；') : '';
      $('board').setAttribute('aria-label', personal
        ? '本組棋盤。' + (team?.members || [p]).map(member => `${String(member.seat).padStart(2, '0')} 號${member.id === p.id ? '（你）' : ''}，${chars[member.character]}，${vehicles.find(item => item.id === member.vehicle)?.name || '滑板車'}，位於${names[member.pos || 0]}`).join('；') + owners
        : '舊合作場次共用棋盤');
    },
    rebuildGarage: buildGarage,
    setSaveStatus(message, failed=false) { $('saveStatus').textContent=message; $('saveStatus').dataset.failed=String(failed); },
    notice: toast
  });
  renderReg(); sync(); render();
})();
