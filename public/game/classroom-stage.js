/* 16:9 classroom presentation, with the original roll control on the board.
 * Reparent the live nodes only when switching mode; keep all existing handlers. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const dock = $('diceDock'), roll = $('roll'), stage = $('stage');
  if (!dock || !roll || !stage) return;
  const originalDock = dock.parentNode;
  // Keep the one native roll button over the live cubes even when returning
  // to recess. All keyboard, touch, pending-request and turn guards stay on it.
  dock.append(roll);
  const tip = document.createElement('p');
  tip.className = 'classroomRotateHint';
  tip.textContent = '橫向轉動裝置，棋盤與骰子會更容易操作。';
  document.querySelector('main').after(tip);
  function refreshStage() {
    const classroom = document.body.classList.contains('classroom');
    if (classroom && dock.parentNode !== stage) {
      stage.append(dock);
    } else if (!classroom && dock.parentNode !== originalDock) {
      originalDock.prepend(dock);
    }
    dock.classList.toggle('diceReady', !roll.disabled);
    dock.dataset.diceCount = String(classroom ? $('classDice').childElementCount || 1 : 1);
    // Waiting text stays visible. A ready die is the only visual roll control.
    dock.classList.toggle('diceWaiting', classroom && roll.disabled && !roll.textContent.startsWith('擲'));
    if (classroom) roll.setAttribute('aria-label', roll.textContent);
    else roll.removeAttribute('aria-label');
    roll.title = roll.disabled ? '' : '點骰子擲骰';
  }
  const previousSync = sync;
  sync = function (...args) {
    const result = previousSync.apply(this, args);
    refreshStage();
    return result;
  };
  const previousReg = renderReg;
  renderReg = function (...args) {
    const result = previousReg.apply(this, args);
    refreshStage();
    return result;
  };
  refreshStage();
})();
