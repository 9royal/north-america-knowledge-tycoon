/* Shared entry points for sound controls and end-of-game results. */
(function () {
  'use strict';
  const entry = document.getElementById('viewResults');
  const summaryEntry = document.getElementById('summaryResults');
  const controls = document.getElementById('gameFeedbackActions');
  let current = null, autoShownKey = '';

  function showResults() {
    if (!current) return false;
    const firstOpening = autoShownKey !== current.key;
    autoShownKey = current.key;
    globalThis.NAResults?.show({ ...current, returnFocus: entry });
    // Celebrate the completed session, never a background refresh or a review.
    if (firstOpening && current.completionSound === 'completionApplause') {
      globalThis.NASound?.play('completionApplause', { key: `complete:${current.key}` });
    }
    return true;
  }
  function openResultsOnce() {
    if (!current || autoShownKey === current.key) return false;
    return showResults();
  }
  function setResults(config, { autoOpen = false } = {}) {
    current = config;
    for (const button of [entry, summaryEntry]) {
      if (!button) continue;
      button.hidden = !config;
      button.textContent = config?.triggerLabel || '查看結果';
    }
    if (!config) return;
    if (autoOpen && autoShownKey !== config.key) openResultsOnce();
    else if (globalThis.NAResults?.isOpen()) {
      // A background refresh can update totals, but cannot reopen a dismissed modal.
      globalThis.NAResults.show({ ...config, returnFocus: entry });
    }
  }
  function clearResults() {
    current = null; autoShownKey = '';
    globalThis.NAResults?.reset();
    for (const button of [entry, summaryEntry]) if (button) button.hidden = true;
  }
  if (entry) entry.onclick = showResults;
  if (summaryEntry) summaryEntry.onclick = showResults;
  globalThis.NASound?.mountToggle(controls);
  globalThis.NAFeedback = Object.freeze({ setResults, showResults, openResultsOnce, clearResults });
})();
