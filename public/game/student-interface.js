/* Student-facing presentation. Keep existing controls, records and game rules. */
(function () {
  'use strict';
  const byId = id => document.getElementById(id);
  const shell = byId('gameShell');
  if (!shell) return;
  const left = shell.querySelector('.gameSideLeft');
  const right = shell.querySelector('.gameSideRight');
  const make = (tag, className, text) => {
    const el = document.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
  const label = (el, text, enabled = usesZhuyin()) => {
    if (!el) return;
    if (globalThis.NAStudentReading) globalThis.NAStudentReading.label(el, text, enabled);
    else el.textContent = text;
  };
  const rawText = el => {
    if (!el) return '';
    const copy = el.cloneNode(true);
    copy.querySelectorAll('.phon').forEach(node => node.remove());
    return copy.textContent;
  };

  // A place label is useful for beginning readers. Names and rounds were repeated here.
  shell.querySelector('.boardHeading')?.remove();
  shell.querySelector('.playerOverview .sideEyebrow')?.remove();
  byId('diceDock').querySelector('.sideEyebrow')?.remove();
  const place = shell.querySelector('.boardLocation');
  place.classList.add('currentPlace');
  const placeCaption = make('small', '', '目前位置');
  place.prepend(placeCaption);
  left.append(place);

  const wallet = shell.querySelector('.wallet');
  wallet.classList.add('studentWallet');
  byId('levels').insertAdjacentElement('afterend', wallet);

  const ability = make('details', 'studentDisclosure abilityDisclosure');
  const abilityTitle = make('summary');
  ability.append(abilityTitle, byId('personalAbility'));
  place.before(ability);
  const roster = make('details', 'studentDisclosure rosterDisclosure');
  const rosterTitle = make('summary', '', '同組玩家');
  roster.append(rosterTitle, byId('teamPanel'));
  left.append(roster);

  // All occasional actions share one settings menu, instead of surrounding the board.
  const tools = byId('gameFeedbackActions');
  const settings = make('details', 'studentSettings'); settings.id = 'studentSettings';
  const settingsTitle = make('summary', '', '設定');
  const settingsBody = make('div', 'studentSettingsBody');
  settings.append(settingsTitle, settingsBody); tools.append(settings);
  for (const node of [byId('gameCharacterVoiceReplay'), tools.querySelector('.naMusic'),
    byId('changeIdentity'), byId('freePlay'), byId('reset'), byId('finishClass'), byId('gameTeacher')]) {
    if (node) settingsBody.append(node);
  }
  const chooser = shell.querySelector('.characterChooser');
  settingsBody.append(chooser);
  const recordDetails = make('details', 'studentDisclosure recordDetails');
  const recordTitle = make('summary', '', '紀錄詳情');
  recordDetails.append(recordTitle, byId('flashPointPanel'));
  settingsBody.append(recordDetails);
  const pointWarning = make('p', 'studentPointWarning');
  pointWarning.setAttribute('role', 'status'); pointWarning.hidden = true;
  byId('levels').append(pointWarning);
  settingsBody.addEventListener('click', event => {
    if (event.target.closest('#changeIdentity,#freePlay,#reset,#finishClass,#gameTeacher')) settings.open = false;
  });
  document.addEventListener('pointerdown', event => {
    if (settings.open && !settings.contains(event.target)) settings.open = false;
  });
  document.addEventListener('keydown', event => { if (event.key === 'Escape') settings.open = false; });

  const quick = byId('layoutQuickChallenge');
  const progress = byId('layoutQuickProgress');
  quick.replaceChildren(progress);
  const sources = make('details', 'questionSources');
  const sourceTitle = make('summary', '', '資料來源');
  byId('sourceNote').before(sources); sources.append(sourceTitle, byId('sourceNote'));

  function shortTurn(text) {
    if (/^輪到你|^輪到你操作/.test(text)) return '輪到你';
    const next = text.match(/^(?:輪到 |現在由 )(\d+\s*號)/);
    if (next) return `輪到 ${next[1]}`;
    if (text.startsWith('等待老師開始。')) return '等待老師開始';
    if (text.startsWith('老師暫停了冒險')) return '老師已暫停';
    if (text.startsWith('這個場次已結束')) return '本場已結束';
    return text;
  }

  function refreshQuestion() {
    const low = usesZhuyin();
    if (byId('overlay').hidden) return;
    const info = byId('teamQuestionNotice');
    if (info && !info.hidden) info.textContent = shortTurn(rawText(info));
    if (!document.body.classList.contains('classroom')) {
      const state = globalThis.NARecessChallenge?.state();
      label(byId('qmeta'), `挑戰 ${state?.questionNumber ?? round} / ${state?.questionTotal ?? 2}`, low);
      if (state?.bonusActive) label(byId('eventNotice'), '加碼挑戰', low);
      else if (state?.bonus && rawText(byId('eventNotice')).includes('多挑戰一題')) label(byId('eventNotice'), rawText(byId('eventNotice')), low);
    }
    const cont = byId('continue');
    if (!cont.hidden) label(cont, !document.body.classList.contains('classroom') && typeof recessContinueLabel === 'function' ? recessContinueLabel(true) : '繼續', low);
    const feedbackTitle = byId('feedback').querySelector('strong');
    if (feedbackTitle && !document.body.classList.contains('classroom')) {
      const text = rawText(feedbackTitle);
      const creditNote = /失敗|請老師協助/.test(text) ? '請老師協助' : /已集(?:過)?點/.test(text) ? '這題已集過點' : '';
      label(feedbackTitle, text.startsWith('答對了！') ? `答對了！${creditNote}` : text, low);
    }
    label(sourceTitle, '資料來源', low);
    for (const btn of byId('eventChoice').querySelectorAll('button')) label(btn, rawText(btn), low);
    for (const caption of byId('qimages').querySelectorAll('figcaption')) {
      caption.textContent = rawText(caption).split('｜')[0];
    }
  }

  function refreshRegistration() {
    const low = !globalThis.NAVehicleControls?.isClass() && regGrade > 0 && regGrade <= 2;
    const registration = byId('registration');
    registration.classList.toggle('readingSupport', low);
    if (registration.hidden) return;
    label(byId('regTitle'), '冒險報到', low);
    label(byId('regConfirm'), rawText(byId('regConfirm')), low);
    label(byId('regPath'), rawText(byId('regPath')), low);
    for (const id of ['regPoints', 'regFree', 'characterVoiceReplay']) label(byId(id), rawText(byId(id)), low);
    registration.querySelectorAll('.modePicker strong, .regPlaceholder').forEach(node => label(node, rawText(node), low));
    const labels = registration.querySelectorAll('.regLabel');
    ['年級', '班級', '座號', '選擇角色'].forEach((text, i) => label(labels[i], text, low));
    byId('regCharacters').querySelectorAll('.regAvatar > span').forEach((node, i) => label(node, chars[i], low));
  }

  function refresh() {
    const classroom = document.body.classList.contains('classroom');
    const online = document.body.classList.contains('onlineClassroom');
    const low = usesZhuyin();
    document.body.classList.toggle('readingSupport', low);
    label(document.querySelector('main > header h1'), '北美知識大亨', low);
    label(byId('layoutCharacterName'), chars[character] || chars[0], low);
    label(byId('identityLabel'), rawText(byId('identityLabel')), low);
    label(byId('hud'), names[pos], low);
    label(placeCaption, '目前位置', low);
    label(settingsTitle, '設定', low);
    const challenge = globalThis.NARecessChallenge?.state();
    label(progress, `挑戰 ${challenge?.questionNumber ?? Math.min(round, 2)} / ${challenge?.questionTotal ?? 2}`, low);
    label(byId('roll'), rawText(byId('roll')).replace(/^擲 1 顆骰子$/, '擲骰子'), low);
    label(byId('nextPlayer'), '下一位', low);
    const resultLabel = online && rawText(byId('summaryResults')) === '財產榮譽榜' ? '財產榮譽榜' : '查看結果';
    label(byId('summaryResults'), resultLabel, low);
    label(byId('viewResults'), resultLabel, low);
    label(chooser.querySelector('summary'), '更換角色', low);
    label(recordTitle, '紀錄詳情', low);
    for (const id of ['changeIdentity','freePlay','reset']) label(byId(id), rawText(byId(id)), low);
    wallet.hidden = !classroom;
    recordDetails.hidden = classroom || byId('flashPointPanel').hidden;
    chooser.hidden = classroom || round > 0;
    if (round > 0 || busy) chooser.open = false;
    const warning = !classroom && byId('flashPointPanel').classList.contains('pointWarning');
    pointWarning.hidden = !warning;
    if (warning) label(pointWarning, '點數尚未確認，請老師協助', low);
    roster.hidden = !online || byId('teamPanel').hidden;
    ability.hidden = byId('personalAbility').hidden;
    if (!ability.hidden) {
      abilityTitle.textContent = (byId('personalAbility').querySelector('strong')?.textContent || '角色能力')
        .replace('｜連對進度', ' · 連對').replace('｜能力已就緒，下次輪到你時使用', ' · 可使用').replace('｜這回合能力生效', ' · 使用中')
        .replace(/連對\s+(\d+)／(\d+)/, '連對$1/$2');
      ability.classList.toggle('abilityReady', byId('personalAbility').classList.contains('abilityReady'));
    }
    const turn = byId('turnNotice');
    if (turn) turn.textContent = shortTurn(rawText(turn));
    const diceSelection = document.querySelector('.diceSelection');
    diceSelection.hidden = byId('diceOptions').children.length < 2;
    const garage = byId('garageButton');
    garage.textContent = `${byId('vehicleName').textContent} · 換車`;
    refreshQuestion();
    refreshRegistration();
  }
  const previousSync = sync;
  sync = function (...args) { const result = previousSync.apply(this, args); refresh(); return result; };
  const previousReg = renderReg;
  renderReg = function (...args) { const result = previousReg.apply(this, args); refreshRegistration(); return result; };
  globalThis.NAStudentInterface = Object.freeze({ refresh, refreshQuestion });
  if (globalThis.NAResults?.show) {
    const previousShow = globalThis.NAResults.show;
    globalThis.NAResults.show = function (...args) {
      const panel = previousShow.apply(this, args);
      if (panel && usesZhuyin()) {
        panel.querySelectorAll('#naResultsTitle, .na-results-identity, .na-results-stat dt, .na-results-stat dd, #naResultsMessage, button')
          .forEach(node => label(node, rawText(node), true));
      }
      return panel;
    };
  }
  byId('chars').addEventListener('click', () => refresh());
  globalThis.addEventListener('storage', event => {
    if (event.key === ledgerKey || event.key === null) refresh();
  });
  globalThis.NARecessSync?.subscribe(() => refresh());
  refresh();
})();
