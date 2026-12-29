/* Ambient animation is independent of online turns. Only the calendar needs a server round. */
(function () {
  'use strict';
  const stage = document.getElementById('stage');
  const board = document.getElementById('board');
  const motionKey = 'NA_classroom_scenery_motion';
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const seasons = ['春', '夏', '秋', '冬'];
  const make = (tag, cls) => Object.assign(document.createElement(tag), { className: cls });
  const layer = make('div', 'classroomScenery');
  const ground = make('canvas', 'sceneGround');
  const island = make('div', 'sceneIsland');
  const foliage = make('div', 'sceneFoliage');
  const controls = make('div', 'sceneControls');
  const label = make('span', 'sceneRound');
  const toggle = make('button', 'sceneMotion');
  let cachedGround, preference;
  try { preference = localStorage.getItem(motionKey); } catch { /* Session only. */ }

  // Coordinates in the two original illustrations. Include water around each
  // silhouette so moving the texture never exposes a second fin or sail.
  function patch(parent, asset, w, h, kind, x, y, width, height, phase) {
    const box = make('div', 'scenePatch scenePatch-' + kind);
    const texture = make('div', 'sceneTexture');
    Object.assign(box.style, { left: x/w*100+'%', top: y/h*100+'%', width: width/w*100+'%', height: height/h*100+'%' });
    Object.assign(texture.style, {
      backgroundImage: 'url(' + asset + ')', backgroundSize: w/width*100+'% '+h/height*100+'%',
      backgroundPosition: x/(w-width)*100+'% '+y/(h-height)*100+'%',
      animationDelay: -phase+'s'
    });
    box.append(texture); parent.append(box);
    return texture;
  }

  // Keep moving highlights inside narrow local viewports, off the board canvas.
  function current(parent, kind, x, y, width, height, paths) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'sceneCurrent sceneCurrent-' + kind);
    svg.setAttribute('viewBox', [x,y,width,height].join(' '));
    svg.setAttribute('preserveAspectRatio', 'none');
    Object.assign(svg.style, { left:x/12+'%', top:y/6.79+'%', width:width/12+'%', height:height/6.79+'%' });
    paths.forEach((d, i) => {
      const path = document.createElementNS(ns,'path');
      path.setAttribute('d',d);
      path.style.animationDelay = -i*.37+'s';
      svg.append(path);
    });
    parent.append(svg);
  }

  function buildScenery() {
    layer.setAttribute('aria-hidden','true');
    ground.width = board.width; ground.height = board.height;
    layer.append(ground);
    const sea = (...args) => patch(layer, 'assets/ocean/ocean-v0139.png',1672,941,...args);
    const whale = sea('whale',12,-25,435,306,1.3);
    for (let i=0; i<5; i++) {
      const drop = make('i','sceneDrop');
      drop.style.setProperty('--drift', (i-2)*300+'%');
      drop.style.animationDelay = -(i*.13 + .6)+'s';
      whale.append(drop);
    }
    sea('boat',1230,-40,438,308,2.5);
    sea('dolphins',8,610,465,300,.45);
    sea('sailboat',1210,536,457,390,1.2);
    for (const [x,y,phase] of [[102,319,.3],[111,585,2.2],[504,53,1.4],[1165,77,3.1],
      [1593,269,1.8],[1582,567,.8],[557,856,2.9],[1130,854,1.1]]) {
      sea('wave',x-129,y-58,258,128,phase);
    }
    const land = (...args) => patch(island,'assets/base/scenes/scene_00.png',1200,679,...args);
    land('sheep',741,172,63,49,1.1);
    land('sheepSecond',778,199,66,47,3.7);
    land('steam',142,250,146,138,1.7);
    current(island,'river',385,309,344,139,[
      'M397 319 C432 335 501 334 474 355 Q456 369 542 381 S627 391 666 405 Q684 410 678 418 Q681 427 719 438',
      'M402 321 C447 337 492 342 469 354 Q448 371 541 384 T656 405 Q676 411 674 420 Q676 429 714 440'
    ]);
    current(island,'falls',688,426,78,66,[
      'M695 433 Q709 435 712 474','M704 435 Q719 437 722 478',
      'M715 437 Q730 440 732 472','M725 439 Q739 441 742 468'
    ]);
    current(island,'foam',681,459,136,124,[
      'M700 478 Q724 489 759 473 T811 463','M693 515 Q721 521 741 503',
      'M692 546 C771 573 674 537 808 576'
    ]);
    current(island,'lake',245,254,206,60,['M272 281 Q318 273 362 281 T428 278','M300 297 Q355 301 401 291']);
    for (const [x,y,w,h,delay] of [[60.8,70,7,2.6,.2],[60.8,70,7,2.6,1.1],[22.8,57.5,10,4,.8]]) {
      const ripple=make('div','sceneRipple');
      Object.assign(ripple.style,{left:x+'%',top:y+'%',width:w+'%',height:h+'%',animationDelay:-delay+'s'});
      island.append(ripple);
    }
    island.prepend(foliage);
    island.append(make('div','sceneSnow'),make('div','sceneWindows'));
    layer.append(island,make('div','sceneSeason'),make('div','sceneNight'));
    board.before(layer);
    toggle.type='button';
    toggle.onclick=()=>{
      preference=layer.dataset.motion==='full'?'simple':'full';
      try { localStorage.setItem(motionKey,preference); } catch { /* Session only. */ }
      applyMotionPreference();
    };
    controls.append(label,toggle); stage.append(controls);
    stage.classList.add('sceneEnabled');
    const visibility=()=>{ layer.dataset.hiddenDocument=String(document.hidden); };
    document.addEventListener('visibilitychange',visibility); visibility();
    reduceMotion.addEventListener?.('change',applyMotionPreference);
    applyMotionPreference();
  }

  function applyMotionPreference() {
    const simple = preference==='simple' || (preference!=='full' && reduceMotion.matches);
    layer.dataset.motion = simple ? 'simple' : 'full';
    toggle.textContent = simple ? '簡化動態' : '完整動態';
    toggle.title = simple ? '切換為完整動態' : '切換為簡化動態';
    toggle.setAttribute('aria-label','完整場景動態');
    toggle.setAttribute('aria-pressed',String(!simple));
  }

  function setRound(round) {
    if (!Number.isSafeInteger(round) || round < 1) {
      label.hidden=true; label.textContent='';
      delete layer.dataset.season; delete layer.dataset.light;
      return;
    }
    const cycle = (round-1)%16, season=Math.floor(cycle/4), night=cycle%4>=2;
    const caption='第 '+round+' 輪 · '+seasons[season]+'季'+(night?'夜晚':'白天');
    if (!label.hidden && label.textContent === caption) return;
    layer.dataset.season=String(season);
    layer.dataset.light=night?'night':'day';
    label.hidden=false;
    label.dataset.season=String(season);
    label.textContent=caption;
  }

  // One small, static alpha mask from the original island, never from the
  // player canvas. Preserve water, buildings, animals and the board lettering.
  function prepareFoliage(image) {
    if (!image?.naturalWidth || foliage.style.maskImage || foliage.style.webkitMaskImage) return;
    try {
      const mask = make('canvas', '');
      mask.width = 600; mask.height = 340;
      const ctx = mask.getContext('2d', {willReadFrequently:true});
      ctx.drawImage(image, 0, 0, mask.width, mask.height);
      const pixels = ctx.getImageData(0, 0, mask.width, mask.height);
      const data = pixels.data;
      for (let i = 0; i < data.length; i += 4) {
        const green = Math.min((data[i+1] - data[i] + 9) / 35, (data[i+1] - data[i+2] - 8) / 54);
        data[i+3] *= Math.max(0, Math.min(1, green));
        data[i] = data[i+1] = data[i+2] = 255;
      }
      ctx.putImageData(pixels, 0, 0);
      // Let the browser encode the original seasonal mask asynchronously.
      // Keep its URL for this document's lifetime, including bfcache restores.
      mask.toBlob(blob => {
        if (!blob) return;
        const url = 'url(' + URL.createObjectURL(blob) + ')';
        foliage.style.webkitMaskImage = foliage.style.maskImage = url;
        foliage.hidden = false;
      });
    } catch { /* The original seasonal lighting still works without pixel access. */ }
  }
  function drawGround(source,dirty) {
    // Allocate and animate the scenery only on the first visible paint.
    if (!layer.isConnected) buildScenery();
    if (dirty || source!==cachedGround) {
      const ctx=ground.getContext('2d');
      ctx.clearRect(0,0,ground.width,ground.height);
      ctx.drawImage(source,0,0);
      cachedGround=source;
    }
    return true;
  }
  foliage.hidden = true;
  label.hidden = true;
  const terrainImage = typeof land === 'undefined' ? null : land[0];
  const prepare = () => {
    // Pixel extraction and PNG encoding must not block a reconnect or roll.
    const work = () => prepareFoliage(terrainImage);
    if (typeof requestIdleCallback === 'function') requestIdleCallback(work, { timeout: 2200 });
    else setTimeout(work, 450);
  };
  if (terrainImage?.complete) prepare();
  else terrainImage?.addEventListener('load', prepare, {once:true});
  globalThis.NAClassroomScene=Object.freeze({setRound,drawGround});
  // The legacy game can have finished drawing before this module loaded.
  if (typeof render==='function' && !busy) render();
})();
