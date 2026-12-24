/* v0.13: shared, accessible results panel; callers own all game state. */
(function () {
  'use strict';

  let panel = null;
  let current = null;
  let returnFocus = null;
  const nodes = {};

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = String(text ?? '');
    return node;
  }

  function restoreFocus() {
    const target = returnFocus;
    returnFocus = null;
    if (!target || typeof target.focus !== 'function' || target.isConnected === false || target.disabled) return;
    if (target.closest?.('[hidden], [inert]')) return;
    if (target.getClientRects && target.getClientRects().length === 0) return;
    target.focus({ preventScroll: true });
  }

  function hide() {
    if (panel?.open) panel.close();
    restoreFocus();
  }

  function act(name) {
    if (!panel?.open) return;
    const callback = current?.[name];
    // Close and return focus before a callback starts another player or screen.
    hide();
    if (typeof callback === 'function') callback();
  }

  function create() {
    if (panel) return;
    panel = element('dialog', 'na-results-dialog');
    panel.id = 'naResultsDialog';
    panel.setAttribute('aria-labelledby', 'naResultsTitle');
    panel.setAttribute('aria-modal', 'true');

    const heading = element('header', 'na-results-heading');
    const headingText = element('div', 'na-results-heading-text');
    nodes.eyebrow = element('p', 'na-results-eyebrow');
    nodes.title = element('h2');
    nodes.title.id = 'naResultsTitle';
    nodes.title.tabIndex = -1;
    nodes.identity = element('p', 'na-results-identity');
    nodes.identity.id = 'naResultsIdentity';
    headingText.append(nodes.eyebrow, nodes.title, nodes.identity);

    nodes.close = element('button', 'na-results-close', '關閉');
    nodes.close.type = 'button';
    nodes.close.setAttribute('aria-label', '關閉結果，返回棋盤');
    nodes.close.addEventListener('click', hide);
    heading.append(headingText, nodes.close);

    nodes.body = element('div', 'na-results-body');
    nodes.body.tabIndex = 0;
    nodes.body.setAttribute('aria-label', '本局統計與說明');
    nodes.stats = element('dl', 'na-results-stats');
    nodes.message = element('p', 'na-results-message');
    nodes.message.id = 'naResultsMessage';
    nodes.honors = element('section', 'na-results-honors');
    nodes.honors.hidden = true;
    nodes.body.append(nodes.stats, nodes.honors, nodes.message);

    const actions = element('footer', 'na-results-actions');
    nodes.secondary = element('button', 'na-results-secondary');
    nodes.secondary.type = 'button';
    nodes.secondary.addEventListener('click', () => act('onSecondary'));
    nodes.primary = element('button', 'na-results-primary');
    nodes.primary.type = 'button';
    nodes.primary.addEventListener('click', () => act('onPrimary'));
    actions.append(nodes.secondary, nodes.primary);
    panel.append(heading, nodes.body, actions);

    panel.addEventListener('cancel', event => {
      // Escape has the same non-destructive behavior as the close control.
      event.preventDefault();
      hide();
    });
    panel.addEventListener('close', () => {
      // A queued close event from the previous panel must not affect a new one.
      if (!panel.open) restoreFocus();
    });
    document.body.append(panel);
  }

  function show(options = {}) {
    create();
    const wasOpen = panel.open;
    if (!wasOpen) returnFocus = options.returnFocus || document.activeElement;
    else if (options.returnFocus) returnFocus = options.returnFocus;
    current = { ...options };
    panel.dataset.resultKey = String(options.key ?? '');
    nodes.eyebrow.textContent = String(options.eyebrow ?? '北美知識大亨・冒險成果');
    nodes.title.textContent = String(options.title ?? '本局結果');
    nodes.identity.textContent = String(options.identity ?? '');
    nodes.identity.hidden = !nodes.identity.textContent;
    nodes.message.textContent = String(options.message ?? '');
    nodes.message.hidden = !nodes.message.textContent;
    nodes.primary.textContent = String(options.primaryLabel ?? '繼續冒險');
    nodes.secondary.textContent = String(options.secondaryLabel ?? '返回棋盤');

    const descriptions = [];
    if (!nodes.identity.hidden) descriptions.push(nodes.identity.id);
    if (!nodes.message.hidden) descriptions.push(nodes.message.id);
    if (descriptions.length) panel.setAttribute('aria-describedby', descriptions.join(' '));
    else panel.removeAttribute('aria-describedby');

    const cards = (Array.isArray(options.stats) ? options.stats : []).filter(Boolean).map(stat => {
      const card = element('div', 'na-results-stat');
      card.append(element('dt', '', stat.label ?? ''), element('dd', '', stat.value ?? ''));
      return card;
    });
    nodes.stats.replaceChildren(...cards);
    nodes.stats.hidden = cards.length === 0;
    const honors = Array.isArray(options.honors) ? options.honors : [];
    panel.dataset.hasHonors = String(honors.length > 0);
    nodes.honors.hidden = honors.length === 0;
    nodes.honors.replaceChildren();
    if (honors.length) {
      const heading = element('h3', '', (options.groupName || '本組') + '｜財產榮譽榜');
      const rule = element('p', 'honor-rule', '總資產＝現金＋房地投入＋已購載具價值。相同資產並列。');
      const list = element('ol', 'honor-ranking');
      const labels = ['湯姆','哈克','蘇洛','桃樂絲','安妮','喬'];
      const fullyKnown = honors.every(p => p.rank != null);
      for (const row of honors) {
        const own = row.id === options.ownId;
        const entry = element('li', 'honor-row' + (own ? ' honor-own' : '') + (fullyKnown && row.rank === 1 ? ' honor-winner' : ''));
        const place = row.rank == null || !fullyKnown ? '—' : row.rank === 1 ? '冠軍' : '第 ' + row.rank + ' 名';
        entry.append(element('strong', 'honor-rank', place),
          element('span', 'honor-member', String(row.seat).padStart(2,'0') + ' 號 · ' + (labels[row.character] || '') + (own ? '（你）' : '')),
          element('strong', 'honor-total', row.total == null ? '待確認' : row.total.toLocaleString('zh-TW') + ' 幣'));
        list.append(entry);
      }
      nodes.honors.append(heading, rule, list);
      if (!fullyKnown) nodes.honors.append(element('p', 'honor-rule', '部分資產尚未確認，暫不公布名次。'));
    }

    // While open, polling can refresh values without reopening or stealing focus.
    // A later explicit show(), even with the same key, reopens a closed panel.
    if (!wasOpen) {
      nodes.body.scrollTop = 0;
      panel.showModal();
      nodes.title.focus({ preventScroll: true });
    }
    return panel;
  }

  function reset() {
    hide();
    current = null;
    if (panel) panel.dataset.resultKey = '';
  }

  window.NAResults = { show, hide, isOpen: () => Boolean(panel?.open), reset };
})();
