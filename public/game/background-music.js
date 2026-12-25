/* A single instrumental track, shared by the two controls on the game page.
 * The teacher page always waits for an explicit request, even after a reload. */
(function (root) {
  'use strict';
  const doc = root.document;
  if (!doc?.body || root.NABackgroundMusic) return;
  const teacher = /^\/teacher(?:\/|$)/.test(root.location.pathname);
  const identity = teacher && doc.getElementById('identity');
  // Both pages load this script from game/. Resolve beside the script so an
  // extracted file:// preview keeps its own asset folder instead of /game/.
  const trackFile = 'assets/audio/country-adventure.mp3';
  const scriptSrc = doc.currentScript?.src;
  const trackSrc = scriptSrc ? new root.URL(trackFile, scriptSrc).href
    : (teacher ? '../game/' : '') + trackFile;
  const controls = [];
  const key = 'NA_Knowledge_2026_music_' + (teacher ? 'teacher' : 'recess') + '_v1';
  let volume = 25, enabled = !teacher;
  try {
    const saved = JSON.parse(root.localStorage.getItem(key));
    if (Number.isInteger(saved?.volume) && saved.volume >= 0 && saved.volume <= 100) volume = saved.volume;
    if (!teacher && saved?.enabled === false) enabled = false;
  } catch (_) {}
  function save() {
    try { root.localStorage.setItem(key, JSON.stringify({ volume, enabled })); } catch (_) {}
  }

  const audio = doc.createElement('audio');
  audio.setAttribute('data-bgm', 'country-adventure');
  audio.hidden = true; audio.preload = 'none'; audio.loop = true;
  doc.body.append(audio);
  let state = 'idle', generation = 0, timer = null, fade = null;
  let muted = !!root.NASound?.isMuted(), duck = false;
  let voiceDuck = false, applauseDuck = false;
  const active = () => state === 'playing' || state === 'loading';
  const classroom = () => !teacher && (doc.body.classList.contains('classroom') || !!root.NAVehicleControls?.isClass());
  let presenting = false, resumeAfter = false;
  const allowed = () => !presenting && !muted && !classroom() && !identity?.hidden && !doc.hidden && doc.visibilityState !== 'hidden';

  function adjust(fadeMs = 0) {
    if (fade !== null) { root.cancelAnimationFrame(fade); fade = null; }
    const target = volume / 100 * (duck ? 0.25 : 1);
    if (!fadeMs || !active() || !root.requestAnimationFrame || !root.cancelAnimationFrame) {
      audio.volume = target;
      return;
    }
    const from = audio.volume, start = root.performance.now();
    function frame(now) {
      const t = Math.max(0, Math.min(1, (now - start) / fadeMs));
      audio.volume = from + (target - from) * t;
      fade = t < 1 ? root.requestAnimationFrame(frame) : null;
    }
    fade = root.requestAnimationFrame(frame);
  }

  function display() {
    const student = classroom();
    const message = student ? '課堂配樂由教師大螢幕播放' : muted ? '遊戲聲音已關閉'
      : state === 'blocked' ? '請點按重試' : state === 'error' ? '配樂載入失敗' : '';
    for (const { group, toggle, slider, value, status } of controls) {
      group.setAttribute('data-state', state);
      group.hidden = false;
      toggle.disabled = slider.disabled = student || muted || !!identity?.hidden;
      toggle.setAttribute('aria-pressed', String(active()));
      toggle.textContent = identity?.hidden ? '登入後播放配樂' : student ? '課堂配樂' : muted ? '配樂靜音'
        : state === 'error' || state === 'blocked' ? '重試配樂' : active() ? '暫停配樂' : '播放配樂';
      slider.value = String(volume);
      slider.setAttribute('aria-valuetext', volume + '%');
      value.textContent = volume + '%';
      slider.hidden = value.hidden = student || muted;
      status.hidden = !message;
      status.textContent = message;
    }
  }
  function pause(next = 'idle') {
    generation++;
    root.clearTimeout(timer);
    audio.onplaying = audio.onerror = null;
    state = next;
    audio.pause();
    adjust();
    display();
  }
  function play() {
    if (!allowed() || active()) return;
    const retry = state === 'error';
    const token = ++generation;
    state = 'loading'; adjust(); display();
    const fail = error => {
      if (token === generation) pause(error?.name === 'NotAllowedError' ? 'blocked' : 'error');
    };
    const playing = () => {
      if (token !== generation) {
        if (!active()) audio.pause();
        return;
      }
      if (!allowed()) { pause(); return; }
      root.clearTimeout(timer);
      state = 'playing'; display();
    };
    try {
      if (!audio.src || retry) audio.src = trackSrc;
      audio.onplaying = playing;
      audio.onerror = fail;
      timer = root.setTimeout(() => { if (state === 'loading') fail(); }, 15000);
      const promise = audio.play();
      if (promise?.then) promise.then(playing, fail);
    } catch (error) { fail(error); }
  }

  function mount(host) {
    if (!host) return;
    const group = doc.createElement('div'), toggle = doc.createElement('button');
    const slider = doc.createElement('input'), value = doc.createElement('span'), status = doc.createElement('span');
    group.className = 'naMusic';
    group.setAttribute('role', 'group');
    group.setAttribute('aria-label', teacher ? '教師大螢幕美式鄉村配樂' : '下課美式鄉村配樂');
    toggle.type = 'button';
    toggle.addEventListener('click', event => {
      if (!event.isTrusted || !allowed()) return;
      enabled = !active();
      save();
      if (enabled) play(); else pause();
    });
    slider.type = 'range'; slider.min = '0'; slider.max = '100'; slider.step = '1';
    slider.setAttribute('aria-label', '配樂音量');
    slider.addEventListener('input', () => {
      volume = Math.round(Number(slider.value));
      adjust(); display(); save();
    });
    status.setAttribute('role', 'status');
    group.append(toggle, slider, value, status);
    host.append(group);
    controls.push({ group, toggle, slider, value, status });
  }
  function refresh() {
    if (!allowed() && active()) pause();
    else display();
  }
  if (teacher) mount(doc.getElementById('teacherMusicControls'));
  else {
    mount(doc.getElementById('gameFeedbackActions'));
    mount(doc.querySelector('#regCard .regHeader'));
    doc.addEventListener('click', event => {
      if (!event.isTrusted || !enabled || !['idle', 'blocked'].includes(state) || !allowed()) return;
      // Capture runs before the classroom switch mutates the mode. Entering
      // flash from classroom is already silent here because allowed() is false.
      if (event.target.closest('.naMusic,#modeClass,#regTeacher,#gameTeacher,#teacher,#characterVoiceMute,#naSoundToggle,a')) return;
      play();
    }, true);
  }
  // Observe mode/auth changes only. Do not resume playback from an observer.
  if (root.MutationObserver && (!teacher || identity)) {
    const observer = new root.MutationObserver(refresh);
    observer.observe(identity || doc.body, { attributes: true, attributeFilter: [teacher ? 'hidden' : 'class'] });
  }
  root.NASound?.subscribe?.(event => { muted = event.muted; refresh(); });
  function updateDuck() {
    const next = voiceDuck || applauseDuck;
    if (duck === next) return;
    duck = next;
    adjust(duck ? 90 : 210);
  }
  root.NACharacterVoice?.subscribe?.(event => {
    voiceDuck = event.state === 'playing' || event.state === 'loading';
    updateDuck();
  });
  root.NASound?.subscribePlayback?.(event => {
    // Classroom students never play music. The teacher's manually controlled
    // track does not duck for individual pupils' remote transaction sounds.
    applauseDuck = !teacher && !!event.activeKinds?.includes('completionApplause');
    updateDuck();
  });
  doc.addEventListener('visibilitychange', refresh);
  root.addEventListener('pagehide', () => pause());
  root.NABackgroundMusic = Object.freeze({ refresh,
    awards(on) {
      if (!teacher || presenting === on) return;
      presenting = on;
      if (on) { resumeAfter = active(); if (resumeAfter) pause(); }
      else if (resumeAfter) { resumeAfter = false; play(); }
    },
    state: () => ({ state, enabled, volume, duck }) });
  adjust(); display();
})(window);
