/* Classroom property decisions and personal asset details.
 * Owns presentation only: every online transaction is confirmed by the server. */
(function (root) {
  'use strict';
  const doc = root.document;
  let decision = null, assets = null, decisionConfig = null, assetConfig = null, assetButton = null;
  let decisionKey = '', focusBefore = null;
  const cabinPalettes = [
    { band: '#9e283a', wall: '#bd4248', side: '#813034', trim: '#fff0da' },
    { band: '#916117', wall: '#dfab40', side: '#a77a2d', trim: '#fff6e1' },
    { band: '#235eaa', wall: '#558bc2', side: '#315f91', trim: '#edf6fa' },
    { band: '#176949', wall: '#67a67a', side: '#3b7355', trim: '#edf7e7' },
    { band: '#68428a', wall: '#9b7db7', side: '#674d84', trim: '#f8efff' },
    { band: '#984822', wall: '#d57946', side: '#9f512e', trim: '#fff0df' }
  ];
  function paletteFor(members, ownerId) {
    const index = (members || []).findIndex(member => member.id === ownerId);
    return index < 0 ? null : cabinPalettes[index % cabinPalettes.length];
  }
  const text = (tag, value, className) => {
    const node = doc.createElement(tag);
    if (value !== undefined) node.textContent = String(value);
    if (className) node.className = className;
    return node;
  };
  const labelFor = action => ({ buy: '購買土地', build: '蓋彩色小屋', upgrade: '加蓋小屋' }[action] || '繼續');
  const money = value => Number.isSafeInteger(value) && value >= 0 ? `${value} 幣` : '待確認';
  function tintModel(model, palette) {
    if (!palette) return;
    model.style.setProperty('--cabin-wall', palette.wall);
    model.style.setProperty('--cabin-side', palette.side);
    model.style.setProperty('--cabin-trim', palette.trim);
    model.style.setProperty('--cabin-glass', '#c6e3e9');
  }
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
    tintModel(visual, config.palette);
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
  function assetIcon(kind, config, vehicle = config.player?.vehicle) {
    if (kind === 'coins') {
      const coin = text('span', '$', 'coinToken');
      coin.setAttribute('aria-hidden', 'true');
      return coin;
    }
    const icon = text('span', undefined, 'propertyAssetIcon');
    icon.setAttribute('aria-hidden', 'true');
    if (['land', 'house', 'extension'].includes(kind)) {
      const model = text('span', undefined, 'propertyModel' + (kind !== 'land' ? ' hasHouse' : '') + (kind === 'extension' ? ' hasExtension' : ''));
      tintModel(model, config.palette);
      model.append(text('i', undefined, 'propertyModelHouse'), text('i', undefined, 'propertyModelExtension'));
      icon.append(model);
    } else if (kind === 'vehicle') {
      const src = config.vehicles?.find(item => item.id === vehicle)?.art;
      if (src) {
        const art = text('img', undefined, 'propertyVehicleArt');
        art.src = src; art.alt = ''; icon.append(art);
      }
    } else {
      icon.append(text('span', '%', 'propertyVoucherIcon'));
    }
    return icon;
  }
  function renderAssetSummary(dialog, config, owned, vouchers) {
    const player = config.player || {};
    const vehicles = (config.vehicles || []).filter(item => player.ownedVehicles?.includes(item.id));
    const salesTotal = text('p', undefined, 'propertyAssetHero');
    salesTotal.append(assetIcon('coins', config), text('span', '總資產'), text('strong', money(player.totalAssets)));
    dialog.append(salesTotal);
    const summary = text('dl', undefined, 'propertyAssetTiles');
    const counts = [
      ['coins', '現金', money(player.coins)],
      ['land', '土地', `${owned.length} 處`],
      ['house', '房屋', `${owned.filter(item => item.level > 0).length} 棟`],
      ['vehicle', '載具', `${vehicles.length} 輛`],
      ['voucher', '優惠券', `${vouchers.reduce((sum, item) => sum + item.count, 0)} 張`]
    ];
    for (const [kind, label, amount] of counts) {
      const row = text('div');
      const title = text('dt'); title.append(assetIcon(kind, config), text('span', label));
      row.append(title, text('dd', amount)); summary.append(row);
    }
    dialog.append(summary);
    return vehicles;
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
    const owned = (config.properties || []).filter(item => item.ownerId === config.ownerId);
    const { vehicle, build, pass } = player.perks || {};
    const vouchers = [vehicle && { label: '購車' + (vehicle === 50 ? '半價' : '八折'), count: 1 },
      build && { label: '建築半價', count: 1 }, pass && { label: '免過路費', count: pass }].filter(Boolean);
    const visual = config.visual === true;
    const vehicles = visual ? renderAssetSummary(dialog, config, owned, vouchers) : [];
    if (!visual) {
      const summary = text('dl', undefined, 'propertyAssetTotals');
      for (const [label, value] of [['現金',player.coins], ['土地與房屋',player.propertyValue], ['已購載具',player.vehicleValue], ['總資產',player.totalAssets]]) {
        const row = text('div'); row.append(text('dt',label),text('dd',money(value))); summary.append(row);
      }
      dialog.append(summary);
    }
    dialog.append(text('h3', visual ? `土地與房屋 · ${money(player.propertyValue)}` : `土地 ${owned.length} 處`));
    if (!owned.length) dialog.append(text('p','還沒有土地；走到可購買的棋格時就能選擇。'));
    const list = text('ul', undefined, visual ? 'propertyAssetItems' : 'propertyList');
    for (const item of owned.slice().sort((a,b) => a.tileIndex-b.tileIndex)) {
      const name = config.names?.[item.tileIndex] || `第 ${item.tileIndex} 格`;
      const stage = ['土地','彩色小屋','加蓋小屋'][item.level] || '土地';
      const label = `${name} · ${stage} · ${money(item.invested)}`;
      const row = text('li', visual ? undefined : label);
      if (visual) row.append(assetIcon(item.level === 2 ? 'extension' : item.level ? 'house' : 'land', config),
        text('span', `${name} · ${stage}`), text('strong', money(item.invested), 'propertyAssetCost'));
      list.append(row);
    }
    dialog.append(list);
    if (visual) {
      dialog.append(text('h3', `載具 · ${money(player.vehicleValue)}`));
      const garage = text('ul', undefined, 'propertyAssetItems propertyAssetVehicles');
      for (const item of vehicles) {
        const row = text('li');
        row.append(assetIcon('vehicle', config, item.id), text('span', item.name + (item.id === player.vehicle ? ' · 使用中' : '')));
        garage.append(row);
      }
      dialog.append(garage);
      if (vouchers.length) {
        dialog.append(text('h3', '持有優惠券'));
        const coupons = text('ul', undefined, 'propertyAssetItems');
        for (const { label, count } of vouchers) {
          const row = text('li'); row.append(assetIcon('voucher', config), text('span', `${label} × ${count}`));
          coupons.append(row);
        }
        dialog.append(coupons);
      }
    }
    if (Array.isArray(player.saleItems)) {
      if (!visual && vouchers.length) dialog.append(text('p','自動使用優惠｜' + vouchers.map(item => item.label === '免過路費' ? `${item.label} × ${item.count}` : item.label).join('、'), 'propertyBalance'));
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
    const previous = assetConfig;
    assetConfig = config;
    if (!assetButton) {
      const host = doc.getElementById('vehicleBar');
      if (!host) return;
      assetButton = text('button', '我的總資產'); assetButton.type = 'button'; assetButton.id = 'propertyAssetsButton';
      assetButton.onclick = showAssets; host.append(assetButton);
    }
    assetButton.hidden = !config.visible;
    assetButton.disabled = !!config.disabled;
    const label = `總資產 ${money(config.player?.totalAssets)}`;
    if (assetButton.getAttribute('aria-label') !== label || previous?.visual !== config.visual) {
      assetButton.setAttribute('aria-label', label);
      if (config.visual) assetButton.replaceChildren(assetIcon('coins', config), text('span', label));
      else assetButton.textContent = label;
    }
    if (!config.visible) { close(assets); hideDecision(); }
    else if (assets?.open && (!previous || previous.player !== config.player || previous.properties !== config.properties || previous.canSell !== config.canSell || previous.revision !== config.revision)) showAssets();
  }
  function ownershipEdge([x, y]) {
    if (x === 0) return { x: x + .05, y: y + .08, w: .24, d: .84, outside: -1 };
    if (x === 8) return { x: x + .71, y: y + .08, w: .24, d: .84, outside: 1 };
    if (y === 0) return { x: x + .08, y: y + .05, w: .84, d: .24, outside: 1 };
    return { x: x + .08, y: y + .71, w: .84, d: .24, outside: -1 };
  }
  function drawProperties(ctx, project, coords, properties, members, activeTile, night) {
    if (!Array.isArray(properties)) return;
    const polygon = (points, fill, stroke='#244351', width=1) => {
      ctx.beginPath(); points.forEach((point,i) => i ? ctx.lineTo(...point) : ctx.moveTo(...point)); ctx.closePath();
      ctx.fillStyle = fill; ctx.fill(); ctx.strokeStyle=stroke;ctx.lineWidth=width;ctx.stroke();
    };
    const legacyBuilding = (x,y,level,hue) => {
      const w=.30,d=.27,h=level===2?25:20,z=7;
      const p=(a,b,c)=>project(a,b,c);
      polygon([p(x,y+d,z),p(x+w,y+d,z),p(x+w,y+d,z+h),p(x,y+d,z+h)],`hsl(${hue} 64% 58%)`);
      polygon([p(x+w,y,z),p(x+w,y+d,z),p(x+w,y+d,z+h),p(x+w,y,z+h)],`hsl(${hue} 52% 40%)`);
      polygon([p(x-.03,y-.03,z+h),p(x+w+.03,y-.03,z+h),p(x+w/2,y-.03,z+h+10)],'#f3eee2');
      polygon([p(x+w+.03,y-.03,z+h),p(x+w+.03,y+d+.03,z+h),p(x+w/2,y+d+.03,z+h+10),p(x+w/2,y-.03,z+h+10)],'#374c5b');
      polygon([p(x-.03,y+d+.03,z+h),p(x+w+.03,y+d+.03,z+h),p(x+w/2,y+d+.03,z+h+10)],'#fff5da');
      polygon([p(x+.06,y+d+.008,z+7),p(x+.15,y+d+.008,z+7),p(x+.15,y+d+.008,z+14),p(x+.06,y+d+.008,z+14)],'#f9efbd','#ffffff');
      if(level===2) legacyBuilding(x+.29,y+.02,1,(hue+28)%360);
    };
    const cabin = (x, y, z, palette, extension) => {
      const w = extension ? .20 : .27, d = extension ? .20 : .25, h = extension ? 14 : 21;
      const p = (a, b, c) => project(x + a, y + b, z + c);
      const front = (x1,x2,z1,z2) => [p(x1,d+.003,z1),p(x2,d+.003,z1),p(x2,d+.003,z2),p(x1,d+.003,z2)];
      polygon([p(0,d,0),p(w,d,0),p(w,d,h),p(0,d,h)], palette.wall);
      polygon([p(w,0,0),p(w,d,0),p(w,d,h),p(w,0,h)], palette.side);
      ctx.beginPath();
      for (let line = 4; line < h; line += 4) {
        ctx.moveTo(...p(0,d+.002,line)); ctx.lineTo(...p(w,d+.002,line)); ctx.lineTo(...p(w+.002,0,line));
      }
      ctx.strokeStyle = '#1e29384d'; ctx.stroke();
      const pitch = extension ? 7 : 10;
      polygon([p(-.02,d+.02,h),p(w+.02,d+.02,h),p(w/2,d+.02,h+pitch)], palette.trim);
      polygon([p(w+.025,-.03,h),p(w+.025,d+.03,h),p(w/2,d+.03,h+pitch),p(w/2,-.03,h+pitch)], '#304954', '#18313e');
      polygon([p(-.025,d+.03,h),p(w/2,d+.03,h+pitch),p(w/2,-.03,h+pitch),p(-.025,-.03,h)], '#45616c', '#18313e');
      polygon(front(.035,w*.47,h*.30,h*.67), night ? '#ffbc58' : '#bbdae1', palette.trim, 1.6);
      polygon(front(w*.63,w*.88,0,h*.56), palette.trim, '#294552', .75);
    };
    for (const property of properties.slice().sort((a,b) => {const aa=coords[a.tileIndex],bb=coords[b.tileIndex];return (aa?.[0]+aa?.[1])-(bb?.[0]+bb?.[1]);})) {
      const at = coords[property.tileIndex]; if(!at)continue;
      const hue=Math.round((property.ownerSeat||1)*137.508)%360;
      const x=at[0]+(at[0]===0?.65:at[0]===8?.04:.34),y=at[1]+(at[1]===0?.65:at[1]===8?.04:.34);
      const palette = paletteFor(members, property.ownerId);
      ctx.save();
      if (palette) {
        const edge = ownershipEdge(at), z = property.tileIndex === activeTile ? 9 : 4;
        const { x: sx, y: sy, w, d } = edge;
        polygon([project(sx,sy,z+.4),project(sx+w,sy,z+.4),project(sx+w,sy+d,z+.4),project(sx,sy+d,z+.4)], palette.band, palette.trim, 2);
        if (property.level > 0) {
          const houseX = at[0] + (at[0] === 0 ? .91 : at[0] === 8 ? -.17 : .35);
          const houseY = at[1] + (at[1] === 0 ? .91 : at[1] === 8 ? -.17 : .35);
          cabin(houseX, houseY, z+.6, palette, false);
          if (property.level === 2) cabin(houseX+.24, houseY+.04, z+.6, palette, true);
        }
      } else if(property.level>0)legacyBuilding(x,y,property.level,hue);
      else {const p=project(x+.15,y+.14,10);ctx.fillStyle=`hsl(${hue} 65% 45%)`;ctx.beginPath();ctx.ellipse(p[0],p[1],9,5,0,0,Math.PI*2);ctx.fill();ctx.strokeStyle='#fff6d6';ctx.lineWidth=2;ctx.stroke();}
      ctx.restore();
    }
  }
  function drawOwnershipLabels(ctx, project, coords, properties, members, activeTile) {
    if (!members?.length || !properties?.length) return;
    ctx.save();
    ctx.font = '800 15px system-ui, sans-serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    for (const property of properties) {
      const palette = paletteFor(members, property.ownerId), at = coords[property.tileIndex];
      if (!palette || !at || property.ownerSeat == null) continue;
      const edge = ownershipEdge(at);
      const [x, y] = project(edge.x + edge.w / 2, edge.y + edge.d / 2, property.tileIndex === activeTile ? 9 : 4);
      const labelX = x + edge.outside * 19;
      ctx.fillStyle = palette.band; ctx.strokeStyle = palette.trim; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.roundRect(labelX - 22, y - 11, 44, 22, 6); ctx.fill(); ctx.stroke();
      ctx.fillStyle = '#fff'; ctx.fillText(String(property.ownerSeat).padStart(2, '0') + ' 號', labelX, y + .5);
    }
    ctx.restore();
  }
  root.NAPropertyUI = Object.freeze({ closeAssets: () => close(assets), showDecision, hideDecision, setDecisionEnabled, updateAssets, drawProperties, drawOwnershipLabels, paletteFor, showAssets });
})(typeof globalThis !== 'undefined' ? globalThis : window);
