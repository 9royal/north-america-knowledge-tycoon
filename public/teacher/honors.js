/* Authenticated teacher presentation: group champions, then class podium.
 * Start only with a confirmed ended snapshot; polling never restarts playback. */
(function (root) {
  'use strict';
  const names = ['湯姆','哈克','蘇洛','桃樂絲','安妮','喬'];
  const keys = ['tom','huck','zorro','dorothy','anne','jo'];
  const $ = id => document.getElementById(id);
  const make = (tag, cls, text) => {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const slidesPerGroup = 5000;
  let slides = [], index = 0, timer = null, playing = false, room = null;
  function stop() { clearTimeout(timer); timer = null; }
  function seat(row) { return String(row.seat).padStart(2,'0') + ' 號'; }
  function card(label, rows, appearance, complete = true) {
    const panel = make('section', 'award-card ' + appearance);
    panel.append(make('h3','award-label',label));
    if (!complete) {
      panel.append(make('p','award-empty','部分資產尚未確認，暫不公布名次。'));
      return panel;
    }
    if (!rows.length) {
      panel.append(make('p','award-empty','本項無得獎者'));
      return panel;
    }
    panel.append(make('div','award-value',rows[0].total.toLocaleString('zh-TW') + ' 幣'));
    if (rows.length > 1) panel.append(make('p','award-tied','並列 · ' + rows.length + ' 人'));
    const people = make('div','award-people' + (rows.length > 4 ? ' award-many' : ''));
    for (const row of rows) {
      const person = make('div','award-person');
      if (rows.length <= 4 && keys[row.character]) {
        const art = make('img'); art.src = '/game/assets/vehicles/' + keys[row.character] + '_' + (['scooter','snowmobile','jeep'].includes(row.vehicle) ? row.vehicle : 'scooter') + '.png';
        art.alt = ''; person.append(art);
      }
      person.append(make('strong','award-seat',seat(row)), make('span','award-character',names[row.character] || ''));
      if (appearance !== 'group' && row.groupNumber != null) person.append(make('small','','第 ' + row.groupNumber + ' 組'));
      people.append(person);
    }
    panel.append(people);
    return panel;
  }
  function schedule() {
    stop();
    if (playing && index < slides.length - 1 && $('assetAwardsDialog').open) {
      timer = setTimeout(() => { index++; render(); }, slidesPerGroup);
    }
  }
  function render() {
    const slide = slides[index];
    if (!slide) return;
    const podium = slide.type === 'class';
    const final = index === slides.length - 1;
    $('awardsContext').textContent = room.classId + ' 班｜' + (room.title || '北美知識大亨');
    $('awardsTitle').textContent = podium ? slide.size + ' 人組總冠亞軍 · 共 ' + slide.groupCount + ' 組' : slide.name + '｜財產冠軍';
    $('awardCards').replaceChildren(...(podium
      ? [card('總冠軍',slide.champion,'gold',slide.complete), card('總亞軍',slide.runnerUp,'silver',slide.complete)]
      : [card('本組財產冠軍',slide.winners,'group',slide.complete)]));
    $('awardCards').classList.toggle('class-podium', podium);
    $('awardsStep').textContent = (index + 1) + ' / ' + slides.length;
    $('awardsPrev').disabled = index === 0;
    $('awardsNext').disabled = final;
    $('awardsPlay').textContent = final ? '從頭播放' : playing ? '暫停輪播' : '繼續輪播';
    root.NAAwardAudio?.slide(podium);
    if (final) playing = false;
    schedule();
  }
  function open(snapshot) {
    if (snapshot?.room?.status !== 'ended' || snapshot.room.assetMode !== 'individual') return false;
    const results = root.NAAssetHonors?.awards(snapshot.room, snapshot.players, snapshot.groups);
    if (!results || !results.divisions.length) return false;
    room = snapshot.room;
    slides = [...results.groups.map(group => ({type:'group', ...group})), ...results.divisions.map(division => ({type:'class', ...division}))];
    index = 0; playing = true;
    const dialog = $('assetAwardsDialog');
    if (!dialog.open) dialog.showModal();
    root.NAAwardAudio?.begin();
    render();
    return true;
  }
  function close() {
    root.NAAwardAudio?.end();
    stop(); playing = false; slides = []; index = 0; room = null;
    if ($('assetAwardsDialog').open) $('assetAwardsDialog').close();
    $('awardCards').replaceChildren();
  }
  function init() {
    if (!$('assetAwardsDialog')) return;
    $('awardsClose').addEventListener('click', close);
    $('awardsPrev').addEventListener('click', () => { if (index > 0) { playing = false; index--; render(); } });
    $('awardsNext').addEventListener('click', () => { if (index < slides.length - 1) { playing = false; index++; render(); } });
    $('awardsPlay').addEventListener('click', () => {
      if (!slides.length) return;
      if (index === slides.length - 1) { index = 0; playing = true; }
      else playing = !playing;
      render();
    });
    $('assetAwardsDialog').addEventListener('close', () => { if (!$('assetAwardsDialog').open) close(); });
    $('assetAwardsDialog').addEventListener('cancel', event => { event.preventDefault(); close(); });
  }
  init();
  root.NAHonorShow = Object.freeze({ open, close });
})(globalThis);
