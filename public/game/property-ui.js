/* Classroom property decisions and personal asset details.
 * Owns presentation only: every online transaction is confirmed by the server. */
(function (root) {
  'use strict';
  const doc = root.document;
  let decision = null, assets = null, decisionConfig = null, assetConfig = null, assetButton = null;
  let decisionKey = '', focusBefore = null;
  const text = (tag, value, className) => {
    const node = doc.createElement(tag);
    if (value !== undefined) node.textContent = String(value);
    if (className) node.className = className;
    return node;
  };
  const labelFor = action => ({ buy: '購買土地', build: '蓋彩色小屋', upgrade: '加蓋小屋' }[action] || '繼續');
  const money = value => Number.isSafeInteger(value) && value >= 0 ? `${value} 幣` : '待確認';
  function close(dialog) {
    if (!dialog) return;
    if (dialog.open && typeof dialog.close === 'function') dialog.close();
    else dialog.removeAttribute('open');
  }
  function open(dialog) {
    if (dialog.open) return;
    focusBefore = doc.activeElement;
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
  }
  function ensureDecision() {
    if (decision) return decision;
    decision = text('dialog', undefined, 'propertyDialog');
    decision.id = 'propertyDecision';
    decision.setAttribute('aria-labelledby', 'propertyTitle');
    decision.addEventListener('cancel', event => {
      event.preventDefault();
      if (decisionConfig?.canAct) decisionConfig.onAction?.('skip');
    });
    doc.body.append(decision);
    return decision;
  }
  function showDecision(config) {
    decisionConfig = config;
    const dialog = ensureDecision(), offer = config.offer;
    if (!offer || !config.canObserve) { hideDecision(); return; }
    const nextKey = String(config.key || '');
    const hadFocus = dialog.contains(doc.activeElement);
    const focusedAction = hadFocus ? doc.activeElement?.dataset?.propertyAction : null;
    dialog.replaceChildren();
    const heading = text('h2', config.title || '土地', 'propertyTitle'); heading.id = 'propertyTitle';
    dialog.append(heading);
    const level = offer.level;
    const description = offer.action === 'buy' ? '這塊土地還沒有主人。'
      : level === 0 ? '你的土地可以蓋一棟彩色小屋。'
      : level === 1 ? '你的小屋可以再加蓋一次。' : '你已完成這塊土地的建設。';
    dialog.append(text('p', description));
    if (offer.base) dialog.append(text('p', '建築補助券已折抵 ' + (offer.base - offer.cost) + ' 幣，成交才使用。', 'propertyNotice'));
    const visual = text('div', undefined, 'propertyModel' + (level >= 1 ? ' hasHouse' : '') + (level >= 2 ? ' hasExtension' : ''));
    visual.setAttribute('aria-hidden', 'true');
    visual.append(text('i', undefined, 'propertyModelHouse'), text('i', undefined, 'propertyModelExtension'));
    dialog.append(visual);
    dialog.append(text('p', `現金 ${money(config.coins)}`, 'propertyBalance'));
    const actions = text('div', undefined, 'propertyActions');
    if (offer.action) {
      const buy = text('button', `${labelFor(offer.action)} · ${money(offer.cost)}`);
      buy.type = 'button'; buy.dataset.propertyAction = offer.action;
      buy.disabled = !config.canAct || !offer.canAfford;
      buy.onclick = () => { if (decisionConfig?.canAct && decisionConfig.offer?.canAfford) decisionConfig.onAction?.(decisionConfig.offer.action); };
      actions.append(buy);
      if (!offer.canAfford) dialog.append(text('p', `還差 ${Math.max(0, offer.cost - (config.coins || 0))} 幣`, 'propertyNotice'));
    }
    const skip = text('button', '先閱讀挑戰', 'secondary');
    skip.type = 'button'; skip.dataset.propertyAction = 'skip'; skip.disabled = !config.canAct;
    skip.onclick = () => { if (decisionConfig?.canAct) decisionConfig.onAction?.('skip'); };
    actions.append(skip); dialog.append(actions);
    if (config.message) dialog.append(text('p', config.message, 'propertyNotice'));
    open(dialog);
    if (decisionKey !== nextKey) { decisionKey = nextKey; (dialog.querySelector('button:not(:disabled)') || dialog).focus(); }
    else if (focusedAction) dialog.querySelector(`[data-property-action="${focusedAction}"]`)?.focus();
  }
  function setDecisionEnabled(enabled) {
    if (!decisionConfig || !decision?.open) return;
    decisionConfig.canAct = !!enabled;
    decision.querySelectorAll('[data-property-action]').forEach(button => {
      button.disabled = !enabled || (button.dataset.propertyAction !== 'skip' && !decisionConfig.offer?.canAfford);
    });
  }
  function hideDecision() {
    close(decision); decisionKey = ''; decisionConfig = null;
  }
  function ensureAssets() {
    if (assets) return assets;
    assets = text('dialog', undefined, 'propertyDialog propertyAssetsDialog'); assets.id = 'propertyAssetsDialog';
    assets.setAttribute('aria-labelledby', 'propertyAssetsTitle');
    assets.addEventListener('close', () => { if (focusBefore?.isConnected) focusBefore.focus(); });
    doc.body.append(assets);
    return assets;
  }
  function showAssets() {
    if (!assetConfig?.visible) return;
    const dialog = ensureAssets(), config = assetConfig, player = config.player || {};
    const hadFocus = dialog.open && dialog.contains(doc.activeElement);
    dialog.replaceChildren();
    const top = text('div', undefined, 'propertyAssetsHeading');
    const heading = text('h2', '我的總資產'); heading.id = 'propertyAssetsTitle';
    const back = text('button', '返回', 'secondary'); back.type = 'button'; back.onclick = () => close(dialog);
    top.append(heading, back); dialog.append(top);
    const summary = text('dl', undefined, 'propertyAssetTotals');
    for (const [label, value] of [['現金',player.coins], ['土地與房屋',player.propertyValue], ['已購載具',player.vehicleValue], ['總資產',player.totalAssets]]) {
      const row = text('div'); row.append(text('dt',label),text('dd',money(value))); summary.append(row);
    }
    dialog.append(summary);
    const owned = (config.properties || []).filter(item => item.ownerId === config.ownerId);
    dialog.append(text('h3',`土地 ${owned.length} 處`));
    if (!owned.length) dialog.append(text('p','還沒有土地；走到可購買的棋格時就能選擇。'));
    const list = text('ul', undefined, 'propertyList');
    for (const item of owned.slice().sort((a,b) => a.tileIndex-b.tileIndex)) {
      const name = config.names?.[item.tileIndex] || `第 ${item.tileIndex} 格`;
      const stage = ['土地','彩色小屋','加蓋小屋'][item.level] || '土地';
      list.append(text('li',`${name} · ${stage} · ${money(item.invested)}`));
    }
    dialog.append(list);
    if (Array.isArray(player.saleItems)) {
      const { vehicle, build, pass } = player.perks || {};
      const vouchers = [vehicle && ('購車' + (vehicle === 50 ? '半價' : '八折')), build && '建築半價', pass && ('免過路費 × ' + pass)].filter(Boolean);
      if (vouchers.length) dialog.append(text('p','自動使用優惠｜' + vouchers.join('、'), 'propertyBalance'));
      dialog.append(text('h3','銀行變現'));
      dialog.append(text('p','土地與載具按實付金額七折回收，房屋五折，無條件捨去。過路費不足時銀行自動回收。'));
      if (!player.saleItems.length) dialog.append(text('p','目前沒有可變現的資產。滑板車會一直保留。'));
      else if (!config.canSell) dialog.append(text('p','輪到你時，可在擲骰前變現。'));
      const sales = text('div', undefined, 'propertyActions');
      for (const item of player.saleItems) {
        const name = (config.names?.[item.tileIndex] || '') + item.label;
        const btn = text('button', name + ' · 變現 ' + money(item.amount));
        btn.type = 'button'; btn.disabled = !config.canSell || !item.amount;
        btn.onclick = () => {
          if (!assetConfig?.canSell || btn.disabled) return;
          if (!root.confirm('確定將' + name + '賣給銀行？現金增加 ' + item.amount + ' 幣，總資產減少 ' + (item.paid - item.amount) + ' 幣。')) return;
          btn.disabled = true;
          close(dialog);
          config.onSell(item, config.revision);
        };
        sales.append(btn);
      }
      dialog.append(sales);
    }
    open(dialog);
    if (hadFocus) back.focus();
  }
  function updateAssets(config) {
    assetConfig = config;
    if (!assetButton) {
      const host = doc.getElementById('vehicleBar');
      if (!host) return;
      assetButton = text('button', '我的總資產'); assetButton.type = 'button'; assetButton.id = 'propertyAssetsButton';
      assetButton.onclick = showAssets; host.append(assetButton);
    }
    assetButton.hidden = !config.visible;
    assetButton.disabled = !!config.disabled;
    assetButton.textContent = `總資產 ${money(config.player?.totalAssets)}`;
    if (!config.visible) { close(assets); hideDecision(); }
    else if (assets?.open) showAssets();
  }
  function drawProperties(ctx, project, coords, properties) {
    if (!Array.isArray(properties)) return;
    const polygon = (points, fill, stroke='#244351') => {
      ctx.beginPath(); points.forEach((point,i) => i ? ctx.lineTo(...point) : ctx.moveTo(...point)); ctx.closePath();
      ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle=stroke;ctx.lineWidth=1;ctx.stroke();
    };
    const building = (x,y,level,hue) => {
      const w=.30,d=.27,h=level===2?25:20,z=7;
      const p=(a,b,c)=>project(a,b,c);
      polygon([p(x,y+d,z),p(x+w,y+d,z),p(x+w,y+d,z+h),p(x,y+d,z+h)],`hsl(${hue} 64% 58%)`);
      polygon([p(x+w,y,z),p(x+w,y+d,z),p(x+w,y+d,z+h),p(x+w,y,z+h)],`hsl(${hue} 52% 40%)`);
      polygon([p(x-.03,y-.03,z+h),p(x+w+.03,y-.03,z+h),p(x+w/2,y-.03,z+h+10)],'#f3eee2');
      polygon([p(x+w+.03,y-.03,z+h),p(x+w+.03,y+d+.03,z+h),p(x+w/2,y+d+.03,z+h+10),p(x+w/2,y-.03,z+h+10)],'#374c5b');
      polygon([p(x-.03,y+d+.03,z+h),p(x+w+.03,y+d+.03,z+h),p(x+w/2,y+d+.03,z+h+10)],'#fff5da');
      polygon([p(x+.06,y+d+.008,z+7),p(x+.15,y+d+.008,z+7),p(x+.15,y+d+.008,z+14),p(x+.06,y+d+.008,z+14)],'#f9efbd','#ffffff');
      if(level===2) building(x+.29,y+.02,1,(hue+28)%360);
    };
    for (const property of properties.slice().sort((a,b) => {const aa=coords[a.tileIndex],bb=coords[b.tileIndex];return (aa?.[0]+aa?.[1])-(bb?.[0]+bb?.[1]);})) {
      const at = coords[property.tileIndex]; if(!at)continue;
      const hue=Math.round((property.ownerSeat||1)*137.508)%360;
      const x=at[0]+(at[0]===0?.65:at[0]===8?.04:.34),y=at[1]+(at[1]===0?.65:at[1]===8?.04:.34);
      ctx.save();
      if(property.level>0)building(x,y,property.level,hue);
      else {const p=project(x+.15,y+.14,10);ctx.fillStyle=`hsl(${hue} 65% 45%)`;ctx.beginPath();ctx.ellipse(p[0],p[1],9,5,0,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#fff6d6';ctx.lineWidth=2;ctx.stroke();}
      ctx.restore();
    }
  }
  root.NAPropertyUI = Object.freeze({ closeAssets: () => close(assets), showDecision, hideDecision, setDecisionEnabled, updateAssets, drawProperties, showAssets });
})(typeof globalThis !== 'undefined' ? globalThis : window);
