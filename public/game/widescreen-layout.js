/* Presentation only: move existing controls after every game module has mounted.
 * Never clone controls, alter game state, or write student records here. */
(function () {
  'use strict';
  const main = document.querySelector('body > main');
  const stage = document.getElementById('stage');
  if (!main || !stage || document.getElementById('gameShell')) return;
  const byId = id => document.getElementById(id);
  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const shell = make('div', 'gameShell'); shell.id = 'gameShell';
  const left = make('aside', 'gameSide gameSideLeft'); left.setAttribute('aria-label', '我的冒險狀態');
  const middle = make('section', 'boardRegion'); middle.setAttribute('aria-label', '北美冒險棋盤');
  const right = make('aside', 'gameSide gameSideRight'); right.setAttribute('aria-label', '擲骰與回合操作');
  // Keep moved nodes connected so the existing modules can still find their IDs.
  shell.append(left, middle, right);
  main.querySelector('header').insertAdjacentElement('afterend', shell);
  const portrait = make('section', 'playerOverview');
  const portraitImage = make('img'); portraitImage.id = 'layoutPortrait'; portraitImage.alt = '';
  const portraitText = make('div');
  const portraitName = make('strong'); portraitName.id = 'layoutCharacterName';
  portraitText.append(make('span', 'sideEyebrow', '我的冒險夥伴'), portraitName);
  portrait.append(portraitImage, portraitText);
  left.append(portrait, byId('levels'), byId('teamPanel'));

  const boardHeading = make('div', 'boardHeading');
  boardHeading.append(make('span', 'boardEyebrow', '跟著湯姆與哈克探索北美'), make('span', 'boardLegend', '機會 × 2 · 命運 × 2'));
  const surface = make('div', 'boardSurface');
  const location = make('div', 'boardLocation'); location.append(byId('hud'));
  middle.append(boardHeading, surface, location);
  surface.append(stage);

  const turnRow = document.querySelector('.teamTurnRow');
  const actionBody = make('div', 'actionRailBody');
  const diceDock = make('section', 'diceDock'); diceDock.id = 'diceDock'; diceDock.setAttribute('aria-label', '立體骰子');
  diceDock.append(make('span', 'sideEyebrow', '擲骰，出發探索'), byId('dice'), byId('classDice'), byId('result'));
  const quick = make('section', 'quickChallenge'); quick.id = 'layoutQuickChallenge';
  quick.append(make('span', 'sideEyebrow', '下課快閃'), make('strong', '', '兩次擲骰 · 兩次挑戰'));
  const quickProgress = make('span'); quickProgress.id = 'layoutQuickProgress'; quick.append(quickProgress);
  actionBody.append(diceDock, byId('vehicleBar'), quick);
  const controls = document.querySelector('.controls');
  const chooser = make('details', 'characterChooser');
  chooser.append(make('summary', '', '更換冒險夥伴'), byId('chars'));
  controls.prepend(chooser);
  right.append(turnRow, actionBody, controls, byId('summary'), byId('saveStatus'));
  document.body.classList.add('widescreenGame');

  let lastCharacter = -1;
  function refreshPresentation() {
    const selected = Number.isInteger(character) ? character : 0;
    if (selected !== lastCharacter) {
      lastCharacter = selected;
      portraitImage.src = ASSETS.sprites[selected][1];
      portraitName.textContent = chars[selected];
    }
    const classroom = document.body.classList.contains('classroom');
    const online = document.body.classList.contains('onlineClassroom');
    quick.hidden = classroom;
    quickProgress.textContent = `已擲骰 ${Math.min(round, 2)}／2 次 · 答對 ${score} 題`;
    turnRow.hidden = !online || byId('teamPanel').hidden;
    chooser.hidden = classroom;
    if (busy || round > 0) chooser.open = false;
  }
  const previousSync = sync;
  sync = function (...args) {
    const result = previousSync.apply(this, args);
    refreshPresentation();
    return result;
  };
  byId('chars').addEventListener('click', refreshPresentation);
  refreshPresentation();
  const version = main.querySelector('footer > span');
  if (version) version.textContent = 'v0.13.7 · 北美知識大亨';
})();
