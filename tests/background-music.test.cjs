const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');
const source = fs.readFileSync(path.join(__dirname, '../public/game/background-music.js'), 'utf8');

class Element {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.attrs = {};
    this.hidden = false;
    this.listeners = {};
  }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  append(...children) { this.children.push(...children); }
  addEventListener(name, listener) { this.listeners[name] = listener; }
  fire(name, props = {}) { this.listeners[name]?.({ target: this, isTrusted: true, ...props }); }
  closest() { return null; }
}
function setup({ teacher = false, storage = new Map(), classroom = false, muted = false,
  pageUrl, withEffects = false, scriptUrl = 'https://game.example/game/background-music.js?v=0.13.6' } = {}) {
  let observed, onMute, onVoice, onPlayback, clock = 0, id = 0;
  const timers = new Map(), frames = new Map(), attempts = [];
  const document = new Element('document'), page = new Element('window');
  document.currentScript = scriptUrl ? { src: scriptUrl } : null;
  const nodes = { gameFeedbackActions: new Element(), teacherMusicControls: new Element(), identity: new Element() };
  nodes.identity.hidden = true;
  const header = new Element();
  document.body = new Element('body');
  document.body.classList = { contains: name => name === 'classroom' && classroom };
  document.getElementById = name => nodes[name];
  document.querySelector = name => name === '#regCard .regHeader' ? header : null;
  document.createElement = name => {
    const el = new Element(name);
    if (name === 'audio') {
      el.play = () => {
        el.paused = false;
        return new Promise((resolve, reject) => attempts.push({ resolve, reject }));
      };
      el.pause = () => { el.paused = true; };
    }
    return el;
  };
  Object.assign(page, {
    document, URL, location: new URL(pageUrl || (teacher ? 'https://game.example/teacher/index.html' : 'https://game.example/game/')),
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value)
    },
    performance: { now: () => clock },
    requestAnimationFrame: fn => { frames.set(++id, fn); return id; },
    cancelAnimationFrame: handle => frames.delete(handle),
    setTimeout: fn => { timers.set(++id, fn); return id; },
    clearTimeout: handle => timers.delete(handle),
    MutationObserver: class {
      constructor(callback) { observed = callback; }
      observe(target, options) {
        assert.equal(target, teacher ? nodes.identity : document.body);
        assert.equal(options.attributeFilter[0], teacher ? 'hidden' : 'class');
      }
    }
  });
  if (!teacher || withEffects) {
    page.NASound = { isMuted: () => muted, subscribe: fn => { onMute = fn; fn({ muted }); },
      subscribePlayback: fn => { onPlayback = fn; fn({ active: false, activeKinds: [] }); } };
  }
  if (!teacher) {
    page.NACharacterVoice = { subscribe: fn => { onVoice = fn; fn({ state: 'idle' }); } };
  }
  vm.runInNewContext(source, { window: page });
  const group = (teacher ? nodes.teacherMusicControls : header).children[0];
  const [button, slider, value, status] = group.children;
  return {
    page, document, group, button, slider, value, status, attempts, timers,
    top: nodes.gameFeedbackActions.children[0], audio: document.body.children[0],
    state: page.NABackgroundMusic.state,
    login: ok => { nodes.identity.hidden = !ok; observed(); },
    mode: isClass => { classroom = isClass; observed(); },
    voice: state => onVoice({ state }), mute: muted => onMute({ muted }),
    playback: activeKinds => onPlayback?.({ active: activeKinds.length > 0, activeKinds }),
    visible: value => { document.hidden = !value; document.fire('visibilitychange'); },
    advance: ms => {
      clock += ms;
      const pending = [...frames.values()]; frames.clear();
      for (const callback of pending) callback(clock);
    }
  };
}
const tick = () => new Promise(resolve => setImmediate(resolve));

test('recess starts only on a trusted gesture and uses one looping MP3 for both controls', async () => {
  const storage = new Map();
  const g = setup({ storage });
  assert.equal(g.document.body.children.length, 1);
  assert.equal(g.audio.tag, 'audio');
  assert.equal(g.audio.preload, 'none');
  assert.equal(g.audio.src, undefined);
  assert.equal(g.audio.hidden, true);
  assert.equal(g.audio.loop, true);
  g.document.fire('click', { isTrusted: false });
  g.button.fire('click', { isTrusted: false });
  assert.equal(g.attempts.length, 0);
  g.document.fire('click');
  g.document.fire('click');
  assert.equal(g.attempts.length, 1);
  assert.equal(g.audio.volume, .25);
  assert.equal(g.audio.src, 'https://game.example/game/assets/audio/country-adventure.mp3');
  g.attempts[0].resolve(); await tick();
  assert.equal(g.state().state, 'playing');
  assert.equal(g.top.children[0].attrs['aria-pressed'], 'true');
  g.slider.value = '37'; g.slider.fire('input');
  assert.equal(g.audio.volume, .37);
  assert.equal(g.top.children[1].value, '37');
  assert.equal(g.top.children[2].textContent, '37%');
  g.top.children[0].fire('click');
  assert.equal(g.button.attrs['aria-pressed'], 'false');
  assert.equal(g.audio.paused, true);
  g.document.fire('click');
  assert.equal(g.attempts.length, 1);
  const again = setup({ storage });
  again.document.fire('click');
  assert.equal(again.attempts.length, 0);
  assert.equal(again.slider.value, '37');
  again.button.fire('click');
  assert.equal(again.attempts.length, 1);
});

test('music resolves beside its script on the teacher page, nested hosting and extracted file previews', () => {
  const cases = [
    {
      teacher: true,
      pageUrl: 'https://knowledge.example/teacher/index.html',
      scriptUrl: 'https://knowledge.example/game/background-music.js?v=release',
      expected: 'https://knowledge.example/game/assets/audio/country-adventure.mp3'
    },
    {
      pageUrl: 'https://knowledge.example/exhibit/game/index.html',
      scriptUrl: 'https://knowledge.example/exhibit/game/background-music.js?v=release',
      expected: 'https://knowledge.example/exhibit/game/assets/audio/country-adventure.mp3'
    },
    {
      pageUrl: 'file:///Users/demo/Book%20Fair/game/index.html',
      scriptUrl: 'file:///Users/demo/Book%20Fair/game/background-music.js?v=release',
      expected: 'file:///Users/demo/Book%20Fair/game/assets/audio/country-adventure.mp3'
    }
  ];
  for (const entry of cases) {
    const g = setup(entry);
    if (entry.teacher) { g.login(true); g.button.fire('click'); }
    else g.document.fire('click');
    assert.equal(g.attempts.length, 1);
    assert.equal(g.audio.src, entry.expected);
  }
});

test('student classroom stays silent, including a first click on the classroom switch', () => {
  const g = setup();
  g.document.fire('click', { target: { closest: selector => selector.includes('#modeClass') } });
  assert.equal(g.attempts.length, 0);
  g.document.fire('click');
  g.mode(true);
  assert.equal(g.audio.paused, true);
  assert.equal(g.button.disabled, true);
  assert.equal(g.top.children[1].disabled, true);
  assert.equal(g.status.textContent, '課堂配樂由教師大螢幕播放');
  g.button.fire('click'); g.document.fire('click');
  assert.equal(g.attempts.length, 1);
  g.mode(false);
  assert.equal(g.attempts.length, 1);
  g.document.fire('click');
  assert.equal(g.attempts.length, 2);
  const student = setup({ classroom: true });
  student.document.fire('click');
  assert.equal(student.audio.src, undefined);
});

test('teacher big screen requires login and an explicit play click, even on reload', () => {
  const storage = new Map();
  const g = setup({ teacher: true, storage });
  assert.equal(g.group.hidden, false); assert.equal(g.button.disabled, true);
  g.button.fire('click'); g.login(true);
  assert.equal(g.group.hidden, false);
  g.document.fire('click');
  assert.equal(g.attempts.length, 0);
  g.button.fire('click');
  assert.equal(g.attempts.length, 1);
  g.visible(false); g.visible(true); g.document.fire('click');
  assert.equal(g.audio.paused, true);
  assert.equal(g.attempts.length, 1);
  g.button.fire('click');
  g.login(false);
  assert.equal(g.audio.paused, true);
  assert.equal(g.group.hidden, false); assert.equal(g.button.disabled, true);
  const again = setup({ teacher: true, storage });
  again.login(true); again.document.fire('click');
  assert.equal(again.attempts.length, 0);
});

test('speech ducks to a quarter during loading and playback, then fades up at the new volume', () => {
  const g = setup();
  g.document.fire('click'); g.audio.onplaying();
  for (const end of ['ended', 'error', 'blocked', 'stopped']) {
    g.voice('loading'); g.advance(45);
    assert.ok(g.audio.volume < .25 && g.audio.volume > .0625);
    g.voice('playing'); g.advance(45);
    assert.equal(g.audio.volume, .0625);
    g.voice(end); g.advance(210);
    assert.equal(g.audio.volume, .25);
  }
  g.voice('loading'); g.advance(45);
  g.slider.value = '60'; g.slider.fire('input');
  assert.equal(g.audio.volume, .15);
  g.voice('ended'); g.advance(210);
  assert.equal(g.audio.volume, .6);
});

test('mute, hidden tab and pagehide stop pending playback without replaying it', async () => {
  const g = setup({ muted: true });
  g.document.fire('click');
  assert.equal(g.attempts.length, 0);
  g.mute(false); g.document.fire('click');
  g.mute(true);
  assert.equal(g.audio.paused, true);
  g.mute(false);
  assert.equal(g.attempts.length, 1);
  g.document.fire('click');
  g.visible(false); g.visible(true);
  g.attempts[1].resolve(); await tick();
  assert.equal(g.state().state, 'idle');
  assert.equal(g.audio.paused, true);
  assert.equal(g.attempts.length, 2);
  g.document.fire('click');
  g.page.fire('pagehide');
  assert.equal(g.audio.paused, true);
  assert.equal(g.timers.size, 0);
  g.page.fire('pageshow');
  assert.equal(g.attempts.length, 3);
});

test('a blocked recess track retries on the next trusted gesture; media errors remain manual', async () => {
  const g = setup();
  g.document.fire('click');
  g.attempts[0].reject({ name: 'NotAllowedError' }); await tick();
  assert.equal(g.state().state, 'blocked');
  assert.equal(g.group.attrs['data-state'], 'blocked');
  assert.equal(g.top.attrs['data-state'], 'blocked');
  assert.equal(g.button.textContent, '重試配樂');
  g.document.fire('click', { isTrusted: false });
  assert.equal(g.attempts.length, 1);
  g.document.fire('click');
  assert.equal(g.attempts.length, 2);
  assert.equal(g.group.attrs['data-state'], 'loading');
  g.audio.onerror();
  assert.equal(g.state().state, 'error');
  assert.equal(g.group.attrs['data-state'], 'error');
  g.document.fire('click');
  assert.equal(g.attempts.length, 2);
  g.button.fire('click'); [...g.timers.values()][0]();
  assert.equal(g.state().state, 'error');
  g.button.fire('click');
  g.attempts[3].resolve(); await tick();
  g.attempts[1].reject(new Error('late')); g.attempts[2].resolve(); await tick();
  assert.equal(g.state().state, 'playing');
  assert.equal(g.group.attrs['data-state'], 'playing');
  assert.equal(g.audio.paused, false);
  assert.equal(g.timers.size, 0);
});

test('blocked recovery preserves mute, classroom silence and explicit teacher playback', async () => {
  for (const guard of ['mute', 'classroom']) {
    const g = setup();
    g.document.fire('click');
    g.attempts[0].reject({ name: 'NotAllowedError' }); await tick();
    if (guard === 'mute') g.mute(true); else g.mode(true);
    g.document.fire('click');
    assert.equal(g.attempts.length, 1, guard + ' must prevent automatic retry');
    if (guard === 'mute') g.mute(false); else g.mode(false);
    assert.equal(g.attempts.length, 1, 'restoring a mode alone is not a gesture');
    g.document.fire('click');
    assert.equal(g.attempts.length, 2);
  }
  const teacher = setup({ teacher: true });
  teacher.login(true); teacher.button.fire('click');
  teacher.attempts[0].reject({ name: 'NotAllowedError' }); await tick();
  teacher.document.fire('click');
  assert.equal(teacher.attempts.length, 1);
  teacher.button.fire('click');
  assert.equal(teacher.attempts.length, 2);
});

test('disabled local storage does not block playback or the volume slider', () => {
  const g = setup({ storage: null });
  g.button.fire('click');
  g.slider.value = '0'; g.slider.fire('input');
  assert.equal(g.audio.volume, 0);
  assert.equal(g.attempts.length, 1);
});

test('recess applause ducks alongside character speech and either one ending cannot unmute the other', () => {
  const g = setup();
  g.document.fire('click'); g.audio.onplaying();
  g.playback(['completionApplause']); g.advance(90);
  assert.equal(g.audio.volume, .0625);
  assert.equal(g.state().duck, true);
  g.voice('playing');
  g.playback([]); g.advance(210);
  assert.equal(g.audio.volume, .0625, 'ongoing speech keeps the track ducked after applause');
  g.playback(['completionApplause']);
  g.voice('ended'); g.advance(210);
  assert.equal(g.audio.volume, .0625, 'ongoing applause keeps the track ducked after speech');
  g.playback([]); g.advance(210);
  assert.equal(g.audio.volume, .25);
  assert.equal(g.state().duck, false);
});

test('transaction reactions do not start music and individual effects never duck the teacher track', () => {
  const student = setup({ classroom: true });
  student.playback(['toll']);
  student.document.fire('click');
  assert.equal(student.attempts.length, 0);
  assert.equal(student.state().duck, false);
  const teacher = setup({ teacher: true, withEffects: true });
  teacher.login(true); teacher.button.fire('click'); teacher.audio.onplaying();
  teacher.playback(['completionApplause', 'toll']); teacher.advance(210);
  assert.equal(teacher.audio.volume, .25);
  assert.equal(teacher.state().duck, false);
  assert.equal(teacher.attempts.length, 1);
  const recess = setup();
  recess.playback(['completionApplause']);
  assert.equal(recess.attempts.length, 0, 'sound notifications cannot grant autoplay permission');
});
