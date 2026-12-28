/* Present the server's settled receipt over the original game pieces. */
(function () {
  'use strict';
  let host, presentation;
  const seatLabel = seat => String(seat).padStart(2, '0') + ' 號';
  function create(tag, className, content) {
    const node = document.createElement(tag);
    node.className = className;
    if (content) node.textContent = content;
    return node;
  }
  function place(node, { x, y }) {
    node.style.left = `${x / 1280 * 100}%`;
    node.style.top = `${y / 720 * 100}%`;
  }
  function clear() {
    presentation = null;
    host?.replaceChildren();
  }
  async function show(receipt, payerSeat, board, playSound) {
    clear();
    if (!host) {
      host = create('div', 'boardToll');
      document.getElementById('stage').append(host);
    }
    const id = presentation = Symbol('toll');
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    const status = create('div', 'boardTollStatus');
    status.setAttribute('role', 'status');
    host.append(status);
    try {
      if (receipt.sales?.length) {
        const recovered = receipt.sales.reduce((sum, sale) => sum + sale.amount, 0);
        status.textContent = `${seatLabel(payerSeat)} · 銀行回收 ${receipt.sales.length} 項資產，入帳 ${recovered} 幣`;
        await wait(620);
      }
      if (presentation !== id) return;
      const from = board.pawnAnchor(receipt.playerId), to = board.pawnAnchor(receipt.payeeId);
      const amount = receipt.amount;
      status.textContent = receipt.waived ? `${seatLabel(payerSeat)}使用免繳通行券`
        : `${seatLabel(payerSeat)}支付 ${amount} 幣給 ${seatLabel(receipt.payeeSeat)}`;
      if (amount > 0) {
        playSound();
        if (!reduced) board.shakePawn(receipt.playerId);
        if (!reduced && from && to) {
          const coin = create('span', 'boardTollCoin coinToken', '$');
          const start = { x: from.x, y: from.y - 14 }, end = { x: to.x, y: to.y - 14 };
          place(coin, start); coin.setAttribute('aria-hidden', 'true'); host.append(coin);
          const dx = (end.x - start.x) / 1280 * host.clientWidth;
          const dy = (end.y - start.y) / 720 * host.clientHeight;
          coin.animate([
            { transform: 'translate(-50%,-50%) scale(.8)', opacity: 0 },
            { transform: `translate(calc(-50% + ${dx / 2}px),calc(-50% + ${dy / 2 - 24}px))`, opacity: 1 },
            { transform: `translate(calc(-50% + ${dx}px),calc(-50% + ${dy}px)) scale(.8)`, opacity: .85 }
          ], { duration: 490, easing: 'ease-in-out', fill: 'forwards' });
          await wait(490);
          coin.remove();
        }
        if (presentation !== id) return;
        for (const [anchor, seat, delta, kind] of [[from, payerSeat, `−${amount}`, 'debit'], [to, receipt.payeeSeat, `＋${amount}`, 'credit']]) {
          if (!anchor) continue;
          const badge = create('span', `boardTollFloat ${kind}`, `${seatLabel(seat)} ${delta} 幣`);
          place(badge, { x: anchor.x, y: Math.max(45, anchor.y - anchor.height - 8) });
          badge.setAttribute('aria-hidden', 'true'); host.append(badge);
          if (!reduced) badge.animate([{ transform: 'translate(-50%, 0)' }, { transform: 'translate(-50%, -14px)' }], { duration: 520, fill: 'forwards', easing: 'ease-out' });
        }
      }
      await wait(amount > 0 ? 570 : 680);
    } finally { if (presentation === id) clear(); }
  }
  globalThis.NABoardToll = Object.freeze({ show, clear });
})();
