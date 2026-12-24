/* Classroom ability descriptions and exact, text-only evidence highlighting. */
(function (root) {
  'use strict';
  const characters = Object.freeze([
    { id: 'tom', character: '湯姆', name: '鬼點子', short: '重擲一顆骰子', description: '下一次擲骰後，可重擲其中一顆一次，再選擇保留原點數或新點數。' },
    { id: 'huck', character: '哈克', name: '順流探路', short: '可多前進兩格', description: '下一次擲骰後，可選擇照原點數移動，或多前進兩格。' },
    { id: 'zorro', character: '蘇洛', name: '俠客迂迴', short: '前進或後退', description: '下一次擲骰後，可選擇向前或向後走相同格數。選好方向才處理落點事件。' },
    { id: 'dorothy', character: '桃樂絲', name: '銀鞋引路', short: '精準選擇落點', description: '下一次擲骰後，可選原落點、前一格或後一格；最低仍須前進一格。' },
    { id: 'anne', character: '安妮', name: '靈光一閃', short: '關鍵線索亮起', description: '下一題的閱讀資料會標亮關鍵線索，幫你找出文字間的關聯。' },
    { id: 'jo', character: '喬', name: '改寫結局', short: '一次修訂機會', description: '下一題若第一次答錯，可以修改答案一次；修訂答對獲得半額獎金，首次答錯仍會中斷連對。' }
  ].map(Object.freeze));
  const forCharacter = index => characters[index] || null;
  const progressText = player => player?.abilityReady ? '能力已就緒' : `連對 ${Math.min(1, Math.max(0, Number(player?.correctStreak) || 0))}／2`;

  // Evidence is curated on the server. Missing/mismatched text is never guessed.
  function evidenceRanges(passage, evidence) {
    if (typeof passage !== 'string' || !Array.isArray(evidence) || !evidence.length || evidence.length > 2) return [];
    const ranges = [];
    for (const quote of evidence) {
      if (typeof quote !== 'string' || !quote) return [];
      const start = passage.indexOf(quote);
      if (start < 0 || passage.indexOf(quote, start + 1) !== -1) return [];
      const end = start + quote.length;
      if (!ranges.some(range => range.start === start && range.end === end)) ranges.push({ start, end });
    }
    ranges.sort((a, b) => a.start - b.start);
    return ranges;
  }

  function highlightEvidence(host, passage, evidence) {
    const ranges = evidenceRanges(passage, evidence);
    if (!host || !ranges.length) return false;
    const doc = host.ownerDocument || root.document;
    if (!doc) return false;
    const nodes = Array.from(host.childNodes);
    // The approved low-grade renderer keeps Chinese and phonetics in one unit.
    // Highlight that entire unit so the annotation cannot be detached from it.
    const parts = nodes.map(node => {
      const unit = node.nodeType === 1 && node.classList.contains('unit');
      const han = unit ? node.querySelector('.han') : null;
      const text = unit ? han?.textContent : node.textContent;
      return { node, unit, text: typeof text === 'string' ? text : '' };
    });
    if (parts.map(part => part.text).join('') !== passage) return false;
    let offset = 0;
    const result = [];
    for (const { node, unit, text } of parts) {
      const from = offset, end = from + text.length;
      offset = end;
      if (unit) {
        if (ranges.some(range => range.start < end && range.end > from)) node.classList.add('abilityEvidence');
        result.push(node);
        continue;
      }
      const boundaries = [...new Set([from, end, ...ranges.flatMap(range => [range.start, range.end]).filter(at => at > from && at < end)])].sort((a, b) => a - b);
      const pieces = [];
      for (let i = 1; i < boundaries.length; i++) {
        const start = boundaries[i - 1], stop = boundaries[i];
        const value = text.slice(start - from, stop - from);
        const marked = ranges.some(range => start < range.end && stop > range.start);
        if (marked) {
          const mark = doc.createElement('mark');
          mark.className = 'abilityEvidence';
          mark.textContent = value;
          pieces.push(mark);
        } else pieces.push(doc.createTextNode(value));
      }
      if (node.nodeType === 1) {
        node.replaceChildren(...pieces);
        result.push(node);
      } else result.push(...pieces);
    }
    host.replaceChildren(...result);
    return true;
  }

  root.NACharacterAbilities = Object.freeze({ characters, forCharacter, progressText, evidenceRanges, highlightEvidence });
})(typeof globalThis !== 'undefined' ? globalThis : window);
