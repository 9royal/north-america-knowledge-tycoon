/* 16:9 classroom presentation, with the original roll control on the board.
 * Reparent the live nodes only when switching mode; keep all existing handlers. */
(function () {
  'use strict';
  const $ = id => document.getElementById(id);
  const dock = $('diceDock'), roll = $('roll'), stage = $('stage');
  if (!dock || !roll || !stage) return;
  const originalDock = dock.parentNode, originalControls = roll.parentNode;
  const marker = document.createComment('classroom roll location');
  roll.before(marker);
  const tip = document.createElement('p');
  tip.className = 'classroomRotateHint';
  tip.textContent = '橫向轉動裝置，棋盤與骰子會更容易操作。';
  document.querySelector('main').after(tip);
  function refreshStage() {
    const classroom = document.body.classList.contains('classroom');
    if (classroom && dock.parentNode !== stage) {
      stage.append(dock);
      dock.append(roll);
    } else if (!classroom && dock.parentNode !== originalDock) {
      originalDock.prepend(dock);
      originalControls.insertBefore(roll, marker.nextSibling);
    }
    if (classroom) {
      dock.classList.toggle('diceReady', !roll.disabled);
      roll.setAttribute('aria-label', roll.textContent);
    } else {
      roll.removeAttribute('aria-label');
    }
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
