'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../public/game/game-audio.js'), 'utf8');
const STORAGE_KEY = 'NA_Knowledge_2026_sound_muted_v1';

class Events {
  constructor() { this.listeners = new Map(); }
  addEventListener(type, handler, options) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push({ handler, options });
  }
  emit(type, properties = {}) {
    const event = { isTrusted: false, type, target: this, ...properties };
    for (const listener of this.listeners.get(type) || []) listener.handler(event);
  }
}

class Element extends Events {
  constructor(tag) {
    super();
    this.tagName = tag.toUpperCase();
    this.children = [];
    this.parentNode = null;
    this.attributes = new Map();
    this.className = '';
    this.textContent = '';
    this.classList = {
      toggle: (name, on) => {
        const names = new Set(this.className.split(/\s+/).filter(Boolean));
        if (on) names.add(name); else names.delete(name);
        this.className = [...names].join(' ');
      }
    };
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name); }
  appendChild(child) {
    if (child.parentNode) child.parentNode.children = child.parentNode.children.filter(item => item !== child);
    this.children.push(child);
    child.parentNode = this;
    return child;
  }
}

function parameter(value = 0) {
  return {
    value,
    events: [],
    setValueAtTime(value, time) { this.events.push({ method: 'set', value, time }); },
    linearRampToValueAtTime(value, time) { this.events.push({ method: 'linear', value, time }); },
    exponentialRampToValueAtTime(value, time) { this.events.push({ method: 'exponential', value, time }); }
  };
}

function setup(options = {}) {
  const document = new Events();
  document.hidden = false;
  document.visibilityState = 'visible';
  document.createElement = tag => new Element(tag);
  document.querySelector = () => null;
  const host = new Events();
  const contexts = [];
  const storage = new Map(Object.entries(options.storage || {}));
  const writes = [];

  class AudioContext {
    constructor() {
      if (options.constructorThrows) throw new Error('Audio unavailable');
      this.state = 'suspended';
      this.currentTime = 10;
      this.sampleRate = 8000;
      this.nodes = [];
      this.resumeCalls = 0;
      this.decodeCalls = 0;
      this.decodeRequests = [];
      this.destination = { kind: 'destination' };
      this.failGain = false;
      this.failStart = false;
      contexts.push(this);
    }
    node(kind) {
      const node = {
        kind,
        connectedTo: [],
        disconnects: 0,
        connect(target) { this.connectedTo.push(target); },
        disconnect() { this.disconnects += 1; }
      };
      this.nodes.push(node);
      return node;
    }
    source(kind) {
      const node = this.node(kind);
      node.starts = [];
      node.stops = [];
      node.start = time => {
        if (this.failStart) throw new Error('Source start failed');
        node.starts.push(time);
      };
      node.stop = time => { node.stops.push(time); };
      return node;
    }
    createGain() {
      if (this.failGain) throw new Error('Gain creation failed');
      const node = this.node('gain');
      node.gain = parameter(1);
      return node;
    }
    createOscillator() {
      const node = this.source('oscillator');
      node.frequency = parameter(440);
      return node;
    }
    createBufferSource() { return this.source('buffer'); }
    createBiquadFilter() {
      const node = this.node('filter');
      node.frequency = parameter(350);
      node.Q = parameter(1);
      return node;
    }
    createBuffer(channels, length, sampleRate) {
      const data = new Float32Array(length);
      return { channels, length, sampleRate, getChannelData: () => data };
    }
    decodeAudioData(bytes) {
      this.decodeCalls += 1;
      assert.ok(this.resumeCalls > 0, 'resume must precede decoding in the gesture');
      assert.ok(bytes.byteLength > 0);
      if (options.throwDecode) throw new Error('Invalid audio bytes');
      if (options.rejectDecode) return Promise.reject(new Error('Unsupported media'));
      if (options.deferDecode) {
        return new Promise(resolve => {
          this.finishDecode = resolve;
          this.decodeRequests.push({ bytes, resolve });
        });
      }
      const clip = Buffer.from(bytes).toString('utf8');
      if (clip === 'completionApplause') return Promise.resolve({ duration: 2.1, clip });
      if (clip.startsWith('toll:') || clip === 'tom-omg') return Promise.resolve({ duration: 1.3, clip });
      return Promise.resolve({ duration: 1.6, clip: 'cheer' });
    }
    resume() {
      this.resumeCalls += 1;
      if (options.rejectResume) return Promise.reject(new Error('Gesture required'));
      if (options.deferResume) {
        return new Promise(resolve => {
          this.finishResume = () => { this.state = 'running'; resolve(); };
        });
      }
      this.state = 'running';
      return Promise.resolve();
    }
    close() { this.state = 'closed'; return Promise.resolve(); }
  }

  host.document = document;
  if (options.cheer) {
    host.NACorrectCheerData = Object.freeze({ mime: 'audio/mpeg', base64: 'SUQzBA==' });
    host.atob = atob;
  }
  if (options.eventAssets) {
    const asset = name => ({ mime: 'audio/mpeg', base64: Buffer.from(name).toString('base64') });
    host.NAGameAudioAssets = { completionApplause: asset('completionApplause'),
      toll: Object.fromEntries(['tom', 'huck', 'zorro', 'dorothy', 'anne', 'jo'].map(id => [id, asset('toll:' + id)])) };
    host.atob = atob;
  }
  host.localStorage = {
    getItem(key) {
      if (options.throwRead) throw new Error('Storage disabled');
      return storage.has(key) ? storage.get(key) : null;
    },
    setItem(key, value) {
      if (options.throwWrite) throw new Error('Storage full');
      writes.push({ key, value });
      storage.set(key, value);
    }
  };
  if (!options.unsupported) host.AudioContext = AudioContext;
  const sandbox = vm.createContext({ window: host });
  vm.runInContext(source, sandbox, { filename: 'game-audio.js' });
  return {
    sound: host.NASound,
    host, document, contexts, storage, writes, options,
    runAgain: () => vm.runInContext(source, sandbox),
    sources: () => contexts.flatMap(ctx => ctx.nodes.filter(node => node.starts)),
    hide() {
      document.hidden = true;
      document.visibilityState = 'hidden';
      document.emit('visibilitychange');
    },
    show() {
      document.hidden = false;
      document.visibilityState = 'visible';
      document.emit('visibilitychange');
    }
  };
}

test('loading and synthetic events stay silent; trusted pointer input unlocks once', async () => {
  const h = setup();
  assert.equal(h.sound.isMuted(), false);
  assert.equal(h.sound.play('roll'), false);
  h.document.emit('pointerdown');
  h.document.emit('keydown', { key: 'Enter' });
  assert.equal(h.contexts.length, 0);
  h.document.emit('pointerdown', { isTrusted: true });
  await Promise.resolve();
  h.document.emit('pointerdown', { isTrusted: true });
  assert.equal(h.contexts.length, 1);
  assert.equal(h.contexts[0].resumeCalls, 1);
  assert.equal(h.document.listeners.get('pointerdown')[0].options, true);
  assert.equal(h.sound.play('roll', { key: 'first-throw' }), true);
  assert.ok(h.sources().length > 0);
});

test('keyboard unlock supports activation keys without repeat or modifier churn', async () => {
  const h = setup();
  for (const properties of [
    { key: 'Tab' }, { key: 'Escape' }, { key: 'Enter', repeat: true },
    { key: 'Enter', ctrlKey: true }, { key: 'Enter', metaKey: true }
  ]) h.document.emit('keydown', { isTrusted: true, ...properties });
  assert.equal(h.contexts.length, 0);
  h.document.emit('keydown', { key: 'Enter', isTrusted: true });
  await Promise.resolve();
  assert.equal(h.contexts.length, 1);
  assert.equal(h.sound.play('step'), true);
});

test('pending or rejected resume never queues a sound and can recover on a new gesture', async () => {
  const h = setup({ deferResume: true });
  const first = h.sound.unlock();
  const second = h.sound.unlock();
  assert.equal(h.contexts[0].resumeCalls, 1);
  assert.equal(h.sound.play('roll', { key: 'too-early' }), false);
  h.contexts[0].finishResume();
  assert.equal(await first, true);
  assert.equal(await second, true);
  assert.equal(h.sources().length, 0, 'unlock must not replay the dropped throw');
  assert.equal(h.sound.play('roll', { key: 'too-early' }), false);
  assert.equal(h.sound.play('roll', { key: 'new-throw' }), true);

  const denied = setup({ rejectResume: true });
  assert.equal(await denied.sound.unlock(), false);
  assert.equal(denied.sound.play('step'), false);
  assert.equal(denied.sources().length, 0);
  denied.options.rejectResume = false;
  assert.equal(await denied.sound.unlock(), true);
  assert.equal(denied.sound.play('step'), true);
});

test('cheer decoding is nonblocking, cached and never replays an earlier or repeated answer', async () => {
  const h = setup({ cheer: true, deferDecode: true });
  let unlocked;
  h.sound.unlock().then(value => { unlocked = value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(unlocked, true, 'a pending decoder must not delay audio unlock');
  const ctx = h.contexts[0];
  assert.equal(ctx.decodeCalls, 1);
  assert.equal(h.sound.play('correct', { key: 'before-ready' }), true);
  assert.equal(h.sources().length, 3, 'use the existing cue until decoding is ready');
  const decoded = { duration: 2.1, clip: 'ready-cheer' };
  ctx.finishDecode(decoded);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sources().length, 3, 'decoding must not trigger a late cheer');
  await h.sound.unlock();
  assert.equal(ctx.decodeCalls, 1, 'subsequent gestures reuse the decoded buffer');
  ctx.currentTime += 1;
  assert.equal(h.sound.play('correct', { key: 'before-ready' }), false);
  assert.equal(h.sound.play('correct', { key: 'next-answer' }), true);
  const clip = h.sources().at(-1);
  assert.equal(h.sources().length, 4);
  assert.equal(clip.kind, 'buffer');
  assert.equal(clip.buffer, decoded);
  assert.ok(clip.stops[0] - clip.starts[0] <= 1.61, 'cheer stays short');
  assert.equal(clip.connectedTo[0].connectedTo[0], ctx.nodes[0], 'cheer uses the same master gain');
  ctx.currentTime += 1;
  assert.equal(h.sound.play('correct', { key: 'next-answer' }), false);
  assert.equal(h.sources().length, 4);
});

test('a failed or throwing cheer decoder leaves the original success cue available without repeated decoding', async () => {
  for (const failure of ['rejectDecode', 'throwDecode']) {
    const h = setup({ cheer: true, [failure]: true });
    assert.equal(await h.sound.unlock(), true);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.sound.play('correct', { key: failure }), true);
    assert.equal(h.sources().length, 3);
    assert.ok(h.sources().every(node => node.kind === 'oscillator'));
    assert.deepEqual(h.sources().map(node => node.frequency.events[0].value), [523.25, 659.25, 783.99]);
    await h.sound.unlock();
    assert.equal(h.contexts[0].decodeCalls, 1);
  }
});

test('mute, hidden pages and pagehide stop a recorded cheer and never queue its replacement', async () => {
  for (const action of ['mute', 'hide', 'pagehide']) {
    const h = setup({ cheer: true });
    await h.sound.unlock();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(h.sound.play('correct', { key: 'heard' }), true);
    const clip = h.sources()[0];
    assert.equal(clip.kind, 'buffer');
    if (action === 'mute') h.sound.setMuted(true);
    else if (action === 'hide') h.hide();
    else h.host.emit('pagehide');
    assert.ok(clip.disconnects > 0);
    assert.equal(clip.stops.length, 2, action + ' must cancel the scheduled clip');
    if (action !== 'pagehide') {
      assert.equal(h.sound.play('correct', { key: 'silent-answer' }), false);
      if (action === 'mute') h.sound.setMuted(false); else h.show();
      assert.equal(h.sound.play('correct', { key: 'silent-answer' }), false);
    }
    assert.equal(h.sources().length, 1);
  }
});

test('a rebuilt audio context ignores an obsolete decode and resumes independently of an old pending resume', async () => {
  const h = setup({ cheer: true, deferDecode: true, deferResume: true });
  const oldUnlock = h.sound.unlock();
  const old = h.contexts[0];
  old.close();
  const newUnlock = h.sound.unlock();
  const current = h.contexts[1];
  assert.equal(current.resumeCalls, 1);
  assert.equal(current.decodeCalls, 1);
  current.finishResume();
  assert.equal(await newUnlock, true);
  const freshBuffer = { duration: 1.6, clip: 'new-context' };
  current.finishDecode(freshBuffer);
  old.finishDecode({ duration: 1.6, clip: 'obsolete-context' });
  old.finishResume();
  assert.equal(await oldUnlock, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sound.play('correct', { key: 'fresh-answer' }), true);
  assert.equal(h.sources().length, 1);
  assert.equal(h.sources()[0].buffer, freshBuffer);
});

for (const kind of ['roll', 'step', 'correct', 'wrong']) {
  test(`${kind} creates scheduled sound sources routed through a gentle attack/decay envelope`, async () => {
    const h = setup();
    assert.equal(await h.sound.unlock(), true);
    const ctx = h.contexts[0];
    assert.equal(h.sound.play(kind, { key: 'event-1' }), true);
    const sources = h.sources();
    const gains = ctx.nodes.filter(node => node.kind === 'gain');
    const master = gains[0];
    assert.ok(sources.length > 0);
    assert.equal(gains.length, sources.length + 1);
    assert.ok(master.gain.value > 0 && master.gain.value < 0.5);
    assert.equal(master.connectedTo[0], ctx.destination);
    for (const audioSource of sources) {
      assert.equal(audioSource.starts.length, 1);
      assert.equal(audioSource.stops.length, 1);
      assert.ok(audioSource.starts[0] >= ctx.currentTime);
      assert.ok(audioSource.stops[0] > audioSource.starts[0]);
      assert.ok(audioSource.stops[0] < ctx.currentTime + 2);
      assert.ok(audioSource.connectedTo.length > 0);
    }
    for (const gain of gains.slice(1)) {
      assert.equal(gain.connectedTo[0], master);
      const [start, attack, decay] = gain.gain.events;
      assert.equal(start.method, 'set');
      assert.equal(attack.method, 'linear');
      assert.equal(decay.method, 'exponential');
      assert.ok(start.value > 0 && start.value < attack.value);
      assert.ok(attack.value <= 0.25);
      assert.ok(decay.value > 0 && decay.value < attack.value);
      assert.ok(start.time < attack.time && attack.time < decay.time);
    }
    if (kind === 'roll' || kind === 'step') {
      const buffers = sources.filter(node => node.kind === 'buffer');
      assert.ok(buffers.length > 0);
      assert.ok(buffers[0].buffer.getChannelData(0).some(value => value !== 0));
      assert.ok(ctx.nodes.some(node => node.kind === 'filter' && node.type === 'bandpass'));
    }
    if (kind === 'correct') {
      const notes = sources.map(node => node.frequency.events[0].value);
      assert.ok(notes.every((note, index) => index === 0 || note > notes[index - 1]));
    }
    if (kind === 'wrong') {
      assert.ok(sources.every(node => node.frequency.events[0].value < 400));
      assert.ok(sources[1].frequency.events[0].value < sources[0].frequency.events[0].value);
    }
  });
}

test('multiple dice form one bounded rattle, and repeated event keys do not multiply it', async () => {
  const single = setup();
  const triple = setup();
  await single.sound.unlock();
  await triple.sound.unlock();
  assert.equal(single.sound.play('roll', { diceCount: 1, key: 'throw-1' }), true);
  assert.equal(triple.sound.play('roll', { diceCount: 3, durationMs: 100000, key: 'throw-1' }), true);
  const count = triple.sources().length;
  assert.ok(count < single.sources().length * 2, 'three dice must not create three independent rattles');
  assert.ok(triple.sources().every(node => node.stops[0] <= triple.contexts[0].currentTime + 1.6));
  triple.contexts[0].currentTime += 3;
  assert.equal(triple.sound.play('roll', { diceCount: 3, key: 'throw-1' }), false);
  assert.equal(triple.sources().length, count);
});

test('dedupe includes event kind, guards polling, and keeps an unkeyed rapid-tap limit', async () => {
  const h = setup();
  await h.sound.unlock();
  assert.equal(h.sound.play('step', { key: 'turn-1' }), true);
  const original = h.sources().length;
  h.contexts[0].currentTime += 1;
  assert.equal(h.sound.play('step', { key: 'turn-1' }), false);
  assert.equal(h.sources().length, original);
  assert.equal(h.sound.play('correct', { key: 'turn-1' }), true);
  assert.equal(h.sound.play('correct'), false);
  assert.equal(h.sound.play('not-an-effect'), false);
});

test('mute preference persists separately, stops active sources and drops muted events permanently', async () => {
  const h = setup();
  await h.sound.unlock();
  h.sound.play('correct', { key: 'answer-1' });
  assert.equal(h.sound.setMuted(true), true);
  assert.equal(h.sound.isMuted(), true);
  assert.equal(h.storage.get(STORAGE_KEY), '1');
  assert.ok(h.sources().every(node => node.disconnects > 0 && node.stops.length >= 2));
  assert.equal(h.sound.play('wrong', { key: 'muted-answer' }), false);
  h.sound.setMuted(false);
  assert.equal(h.storage.get(STORAGE_KEY), '0');
  assert.equal(h.sound.play('wrong', { key: 'muted-answer' }), false);
  assert.equal(h.sound.play('wrong', { key: 'new-answer' }), true);
  assert.ok(h.writes.every(write => write.key === STORAGE_KEY));

  const muted = setup({ storage: { [STORAGE_KEY]: '1' } });
  assert.equal(muted.sound.isMuted(), true);
  assert.equal(await muted.sound.unlock(), false);
  assert.equal(muted.contexts.length, 0);
});

test('unavailable or full local storage never blocks audio or muting', async () => {
  const h = setup({ throwRead: true, throwWrite: true });
  assert.equal(h.sound.isMuted(), false);
  assert.equal(await h.sound.unlock(), true);
  assert.equal(h.sound.play('step'), true);
  assert.doesNotThrow(() => h.sound.setMuted(true));
  assert.equal(h.sound.isMuted(), true);
  assert.doesNotThrow(() => h.sound.setMuted(false));
  assert.equal(h.sound.play('correct'), true);
});

test('hidden pages stop active audio and do not play or replay when visible again', async () => {
  const h = setup();
  await h.sound.unlock();
  h.sound.play('roll', { key: 'visible-throw' });
  const count = h.sources().length;
  h.hide();
  assert.ok(h.sources().every(node => node.disconnects > 0));
  assert.equal(h.sound.play('step', { key: 'hidden-step' }), false);
  assert.equal(await h.sound.unlock(), false);
  h.show();
  assert.equal(h.sources().length, count);
  assert.equal(h.sound.play('step', { key: 'hidden-step' }), false);
  assert.equal(h.sound.play('step', { key: 'next-visible-step' }), true);
});

test('ended voices disconnect; stopAll and pagehide cancel even future scheduled notes safely', async () => {
  const h = setup();
  await h.sound.unlock();
  h.sound.play('correct');
  const first = h.sources()[0];
  first.onended();
  assert.ok(first.disconnects > 0);
  const firstStops = first.stops.length;
  h.sound.stopAll();
  assert.equal(first.stops.length, firstStops, 'already ended source needs no second stop');
  assert.ok(h.sources().every(node => node.disconnects > 0));
  const master = h.contexts[0].nodes[0];
  assert.equal(master.disconnects, 0, 'master stays reusable without another gesture');
  assert.ok(h.contexts[0].nodes.slice(1).every(node => node.disconnects > 0));
  assert.doesNotThrow(() => h.sound.stopAll());
  h.sound.play('wrong');
  h.host.emit('pagehide');
  assert.ok(h.sources().every(node => node.disconnects > 0));
});

test('rapid independent requests keep the live graph bounded and release old voices', async () => {
  const h = setup();
  await h.sound.unlock();
  const ctx = h.contexts[0];
  for (let i = 0; i < 50; i += 1) {
    ctx.currentTime += 0.21;
    assert.equal(h.sound.play('roll', { key: `rapid-${i}` }), true);
    const connectedSources = h.sources().filter(node => node.disconnects === 0);
    assert.ok(connectedSources.length <= 40);
  }
  assert.ok(h.sources()[0].disconnects > 0);
  h.sound.stopAll();
  assert.ok(h.sources().every(node => node.disconnects > 0));
});

test('source or graph failures return false and clean up without affecting callers', async () => {
  const h = setup();
  await h.sound.unlock();
  h.contexts[0].failStart = true;
  assert.equal(h.sound.play('correct'), false);
  assert.ok(h.sources().every(node => node.disconnects > 0));
  h.contexts[0].failStart = false;
  h.contexts[0].failGain = true;
  assert.equal(h.sound.play('step'), false);
  assert.ok(h.sources().every(node => node.disconnects > 0));
  h.contexts[0].failGain = false;
  assert.equal(h.sound.play('correct'), true);

  const unavailable = setup({ constructorThrows: true });
  assert.equal(await unavailable.sound.unlock(), false);
  assert.equal(unavailable.sound.play('roll'), false);
});

test('one visible native toggle can be remounted and reports its persistent state accessibly', async () => {
  const h = setup();
  const header = new Element('header');
  const other = new Element('div');
  const button = h.sound.mountToggle(header);
  assert.equal(button.tagName, 'BUTTON');
  assert.equal(button.type, 'button');
  assert.equal(button.getAttribute('aria-pressed'), 'true');
  assert.equal(button.getAttribute('aria-label'), '關閉聲音');
  assert.equal(button.children[1].textContent, '聲音開啟');
  assert.equal(h.sound.mountToggle(header), button);
  assert.equal(header.children.length, 1);
  button.emit('click', { isTrusted: true });
  assert.equal(h.sound.isMuted(), true);
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.equal(button.children[1].textContent, '聲音關閉');
  assert.equal(h.sound.mountToggle(other), button);
  assert.equal(header.children.length, 0);
  assert.equal(other.children.length, 1);
  button.emit('click', { isTrusted: true });
  await Promise.resolve();
  assert.equal(h.sound.isMuted(), false);
  assert.equal(h.contexts.length, 1);
  assert.equal(h.sound.play('step'), true);
  assert.equal(h.sound.mountToggle(null), null);
});

test('cross-tab mute preference updates stop sound without writing a feedback loop', async () => {
  const h = setup();
  await h.sound.unlock();
  h.sound.play('roll');
  h.host.emit('storage', { key: STORAGE_KEY, newValue: '1' });
  assert.equal(h.sound.isMuted(), true);
  assert.equal(h.writes.length, 0);
  assert.ok(h.sources().every(node => node.disconnects > 0));
  h.host.emit('storage', { key: 'NA_classroom_active_v10', newValue: null });
  assert.equal(h.sound.isMuted(), true);
  h.host.emit('storage', { key: STORAGE_KEY, newValue: '0' });
  assert.equal(h.sound.isMuted(), false);
});

test('unsupported audio has a clear disabled toggle and duplicate script loading is harmless', async () => {
  const h = setup({ unsupported: true });
  const button = h.sound.mountToggle(new Element('header'));
  assert.equal(button.disabled, true);
  assert.equal(button.children[1].textContent, '音效未支援');
  assert.equal(await h.sound.unlock(), false);
  assert.equal(h.sound.play('roll'), false);
  const api = h.sound;
  h.runAgain();
  assert.equal(h.host.NASound, api);
  assert.equal(h.document.listeners.get('pointerdown').length, 1);
});

test('three vehicle sound profiles sustain one continuous ride with acceleration and deceleration', async () => {
  for (const [vehicle, tones, hz] of [['scooter', [], 1050], ['snowmobile', [192, 388], 2450], ['jeep', [94, 188], 530]]) {
    const h = setup();
    await h.sound.unlock();
    const ctx = h.contexts[0];
    const options = { vehicle, key: 'trip', durationMs: 1850 };
    assert.ok(h.sound.play('vehicle', options));
    const sounds = h.sources();
    const pitches = sounds.filter(s => s.kind === 'oscillator').map(s => s.frequency.events[1].value);
    assert.deepEqual(pitches, tones);
    const filter = ctx.nodes.find(s => s.kind === 'filter');
    assert.equal(filter.frequency.events[1].value, hz);
    assert.ok(sounds.some(s => s.kind === 'buffer' && s.loop));
    for (const source of sounds) {
      assert.deepEqual(source.starts, [ctx.currentTime]);
      assert.ok(Math.abs(source.stops[0] - ctx.currentTime - 1.85) < .01);
    }
    ctx.currentTime += 3;
    assert.equal(h.sound.play('vehicle', options), false);
    assert.equal(h.sound.play('vehicle', { vehicle: 'invalid' }), false);
  }
});

test('cancelling one trip leaves other effects alone and mute clears all', async () => {
  const h = setup();
  await h.sound.unlock();
  h.sound.play('correct');
  const effects = h.sources();
  h.sound.play('vehicle', { vehicle: 'jeep', key: 'new', durationMs: 700 });
  const ride = h.sources().slice(effects.length);
  h.sound.stopVehicle('old');
  assert.ok(ride.every(s => !s.disconnects));
  h.sound.stopVehicle('new');
  assert.ok(ride.every(s => s.disconnects));
  assert.ok(effects.every(s => !s.disconnects));
  h.sound.setMuted(true);
  assert.ok(effects.every(s => s.disconnects));
  assert.equal(h.sound.play('vehicle', { vehicle: 'scooter' }), false);
});

test('speech subscribers get the initial mute state, explicit stops, tab hiding and storage updates', async () => {
  const h = setup();
  const received = [];
  const unsubscribe = h.sound.subscribe(({ muted, stopped }) => received.push([muted, stopped]));
  h.sound.subscribe(() => { throw Error('A listener cannot block sound control'); });
  await h.sound.unlock();
  h.sound.stopAll();
  h.sound.setMuted(true);
  h.host.emit('storage', { key: STORAGE_KEY, newValue: '0' });
  h.hide(); unsubscribe();
  h.sound.setMuted(true);
  assert.deepEqual(received, [[false, false], [false, true], [true, true], [false, false], [false, true]]);
});

test('toll reactions preload once and keep all six character voices correctly paired', async () => {
  const h = setup({ eventAssets: true });
  await h.sound.unlock();
  await new Promise(resolve => setImmediate(resolve));
  const ctx = h.contexts[0];
  assert.equal(ctx.decodeCalls, 7);
  await h.sound.unlock();
  assert.equal(ctx.decodeCalls, 7, 'further gestures do not re-decode the same files');
  for (const [index, id] of ['tom', 'huck', 'zorro', 'dorothy', 'anne', 'jo'].entries()) {
    ctx.currentTime += 3;
    assert.equal(h.sound.play('toll', { key: id, character: index, paid: 4 }), true);
    const clip = h.sources().filter(node => node.buffer?.clip?.startsWith('toll:')).at(-1);
    assert.equal(clip.buffer.clip, 'toll:' + id);
    assert.ok(clip.stops[0] - clip.starts[0] < 1.4, 'short reactions preserve their natural ending');
    assert.equal(clip.connectedTo[0].connectedTo[0], ctx.nodes[0]);
    assert.equal(clip.connectedTo[0].gain.events[1].value, 3);
    const effectiveGain = clip.connectedTo[0].gain.events[1].value * ctx.nodes[0].gain.value;
    assert.ok(Math.abs(effectiveGain - .84) < 1e-12, 'recorded speech is not attenuated like a synthetic oscillator');
    assert.ok(effectiveGain + 3 * .055 * ctx.nodes[0].gain.value < 1, 'speech plus all three coin peaks retains headroom for unit-amplitude sources');
    ctx.currentTime += 3;
    assert.equal(h.sound.play('toll', { key: id, character: id, paid: 4 }), false, 'repeated receipt stays silent');
  }
  ctx.currentTime += 3;
  assert.equal(h.sound.play('toll', { key: 'no-charge', character: 'tom', paid: 0 }), false);
  assert.equal(h.sound.play('toll', { key: 'negative', character: 'tom', paid: -1 }), false);
  assert.equal(h.sound.play('toll', { key: 'unknown', character: 'missing', paid: 4 }), false);
  assert.equal(h.sound.play('toll', { key: 'string-id', character: 'dorothy', paid: 4 }), true);
  assert.equal(h.sources().filter(node => node.buffer?.clip?.startsWith('toll:')).at(-1).buffer.clip, 'toll:dorothy');
});

test('completion applause replaces the last answer cue and announces exactly its own playback lifetime', async () => {
  for (const answer of ['correct', 'wrong']) {
    const h = setup({ eventAssets: true, cheer: true });
    const statuses = [], controls = [];
    h.sound.subscribePlayback(value => statuses.push(Array.from(value.activeKinds)));
    h.sound.subscribe(value => controls.push([value.muted, value.stopped]));
    await h.sound.unlock(); await new Promise(resolve => setImmediate(resolve));
    h.sound.play(answer, { key: 'last-answer' });
    const answerSources = h.sources().slice();
    assert.equal(h.sound.play('completionApplause', { key: 'finished-round' }), true);
    assert.ok(answerSources.every(node => node.disconnects > 0));
    const applause = h.sources().at(-1);
    assert.equal(applause.buffer.clip, 'completionApplause');
    assert.ok(applause.stops[0] - applause.starts[0] <= 2.11);
    assert.equal(applause.connectedTo[0].gain.events[1].value, 2.5);
    assert.ok(Math.abs(applause.connectedTo[0].gain.events[1].value * h.contexts[0].nodes[0].gain.value - .7) < 1e-12);
    assert.deepEqual(statuses, [[], ['completionApplause']]);
    assert.deepEqual(controls, [[false, false]], 'playback notices never masquerade as mute or stop controls');
    h.contexts[0].currentTime += 4;
    assert.equal(h.sound.play('completionApplause', { key: 'finished-round' }), false);
    applause.onended();
    assert.deepEqual(statuses.at(-1), []);
    assert.ok(applause.disconnects > 0);
    assert.ok(h.sources().every(node => node.disconnects > 0));
  }
});

test('pending event decoders do not block play, queue stale applause or replay a toll after loading', async () => {
  const h = setup({ eventAssets: true, deferDecode: true });
  assert.equal(await h.sound.unlock(), true);
  const ctx = h.contexts[0];
  assert.equal(ctx.decodeRequests.length, 7);
  assert.equal(h.sound.play('completionApplause', { key: 'early-end' }), true);
  assert.ok(h.sources().length > 3 && h.sources().every(node => node.kind === 'buffer'), 'fallback is clapping noise, not a three-note melody');
  ctx.currentTime += 3;
  assert.equal(h.sound.play('toll', { key: 'early-toll', character: 0, paid: 4 }), true);
  const count = h.sources().length;
  for (const request of ctx.decodeRequests) {
    request.resolve({ duration: 1.5, clip: Buffer.from(request.bytes).toString('utf8') });
  }
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sources().length, count, 'late decode cannot create any audio sources');
  assert.equal(h.sound.play('completionApplause', { key: 'early-end' }), false);
  assert.equal(h.sound.play('toll', { key: 'early-toll', character: 0, paid: 4 }), false);
  ctx.currentTime += 3;
  assert.equal(h.sound.play('toll', { key: 'later-toll', character: 4, paid: 4 }), true);
  assert.equal(h.sources().find(node => node.buffer?.clip === 'toll:anne')?.buffer.clip, 'toll:anne');
});

test('failed event decoding falls back safely and replacement contexts ignore every stale clip', async () => {
  const failed = setup({ eventAssets: true, rejectDecode: true });
  await failed.sound.unlock(); await new Promise(resolve => setImmediate(resolve));
  assert.equal(failed.sound.play('completionApplause', { key: 'decode-failed' }), true);
  assert.ok(failed.sources().every(node => node.kind === 'buffer' && !node.buffer.clip));
  await failed.sound.unlock();
  assert.equal(failed.contexts[0].decodeCalls, 7);

  const h = setup({ eventAssets: true, deferDecode: true, deferResume: true });
  const oldUnlock = h.sound.unlock(), old = h.contexts[0];
  old.close();
  const newUnlock = h.sound.unlock(), current = h.contexts[1];
  current.finishResume(); assert.equal(await newUnlock, true);
  for (const request of current.decodeRequests) request.resolve({ duration: 1.2, clip: 'fresh:' + Buffer.from(request.bytes).toString('utf8') });
  for (const request of old.decodeRequests) request.resolve({ duration: 1.2, clip: 'stale:' + Buffer.from(request.bytes).toString('utf8') });
  old.finishResume(); assert.equal(await oldUnlock, false);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(h.sound.play('completionApplause', { key: 'fresh-round' }), true);
  assert.equal(h.sources().at(-1).buffer.clip, 'fresh:completionApplause');
  assert.equal(h.sound.play('toll', { key: 'fresh-payment', character: 5, paid: 4 }), true);
  assert.equal(h.sources().find(node => node.buffer?.clip?.endsWith('toll:jo')).buffer.clip, 'fresh:toll:jo');
});

test('new transaction sounds only schedule once and mute or hidden events cannot become later receipts', async () => {
  for (const kind of ['landPurchase', 'houseBuild', 'houseUpgrade', 'vehiclePurchase', 'vehicleSwitch', 'confirm']) {
    const h = setup(); await h.sound.unlock();
    const options = { key: 'receipt-1', vehicle: 'snowmobile' };
    assert.equal(h.sound.play(kind, options), true, kind);
    const count = h.sources().length;
    assert.ok(count > 0);
    assert.ok(h.sources().every(node => node.stops[0] < h.contexts[0].currentTime + 1));
    h.contexts[0].currentTime += 2;
    assert.equal(h.sound.play(kind, options), false);
    h.sound.setMuted(true);
    assert.ok(h.sources().every(node => node.disconnects > 0));
    assert.equal(h.sound.play(kind, { ...options, key: 'muted-receipt' }), false);
    h.sound.setMuted(false);
    assert.equal(h.sound.play(kind, { ...options, key: 'muted-receipt' }), false);
    h.hide();
    assert.equal(h.sound.play(kind, { ...options, key: 'hidden-receipt' }), false);
    h.show();
    assert.equal(h.sound.play(kind, { ...options, key: 'hidden-receipt' }), false);
    assert.equal(h.sources().length, count);
  }
});

test('buying and switching each vehicle have distinct startup profiles and a new ride replaces that startup', async () => {
  for (const vehicle of ['scooter', 'snowmobile', 'jeep']) {
    for (const kind of ['vehiclePurchase', 'vehicleSwitch']) {
      const h = setup(); await h.sound.unlock();
      assert.equal(h.sound.play(kind, { vehicle, key: 'new-vehicle' }), true);
      const startup = h.sources().filter(node => node.loop || node.frequency?.events?.some(e => e.method === 'linear'));
      assert.ok(startup.length >= 2);
      const startFrequencies = startup.filter(node => node.frequency).map(node => node.frequency.events[1].value);
      assert.deepEqual(startFrequencies, vehicle === 'scooter' ? [] : vehicle === 'snowmobile' ? [192, 388] : [94, 188]);
      assert.ok(startup.every(node => node.starts[0] > h.contexts[0].currentTime));
      assert.equal(h.sound.play('vehicle', { vehicle, key: 'trip', durationMs: 1800 }), true);
      assert.ok(startup.every(node => node.disconnects > 0), 'a moving vehicle must not layer with its startup');
      assert.equal(h.sound.play(kind, { vehicle: 'not-a-vehicle', key: 'invalid' }), false);
    }
  }
});

test('applause and voice lifetimes release on mute, pagehide and failure without stuck ducking', async () => {
  for (const action of ['mute', 'hide', 'pagehide']) {
    const h = setup({ eventAssets: true });
    let status;
    h.sound.subscribePlayback(value => { status = value; });
    await h.sound.unlock(); await new Promise(resolve => setImmediate(resolve));
    h.sound.play('completionApplause', { key: action });
    assert.equal(status.active, true);
    if (action === 'mute') h.sound.setMuted(true);
    else if (action === 'hide') h.hide();
    else h.host.emit('pagehide');
    assert.equal(status.active, false);
    assert.ok(h.sources().every(node => node.disconnects > 0));
  }
  const h = setup({ eventAssets: true });
  const statuses = [];
  h.sound.subscribePlayback(value => statuses.push(value.active));
  await h.sound.unlock(); await new Promise(resolve => setImmediate(resolve));
  h.contexts[0].failStart = true;
  assert.equal(h.sound.play('completionApplause', { key: 'broken-speaker' }), false);
  assert.equal(statuses.at(-1), false);
  assert.ok(h.sources().every(node => node.disconnects > 0));
});

test('negative card voice uses the victim, suppresses repeats, stops on mute and never reuses the toll line', async () => {
  const h = setup({ eventAssets: true });
  h.host.NACardVoiceData = { tom: { base64: Buffer.from('tom-omg').toString('base64') } };
  const lines = [];
  let cancelled = 0;
  h.host.SpeechSynthesisUtterance = class { constructor(text) { this.text = text; } };
  h.host.speechSynthesis = { getVoices: () => [], speak: line => lines.push(line), cancel: () => cancelled++ };
  await h.sound.unlock();
  await new Promise(resolve => setImmediate(resolve));
  const ctx = h.contexts[0];
  assert.equal(h.sound.play('negativeCard', { key: 'self', character: 0 }), true);
  assert.equal(h.sources().at(-1).buffer.clip, 'tom-omg');
  for (let i = 1; i <= 5; i++) {
    ctx.currentTime += 3;
    const opts = { key: 'card:' + i, character: i };
    assert.equal(h.sound.play('negativeCard', opts), true);
    assert.equal(lines.at(-1).text, 'Oh my God!');
    ctx.currentTime += 1;
    assert.equal(h.sound.play('negativeCard', opts), false);
    if (i !== 5) lines.at(-1).onend();
  }
  assert.equal(lines.length, 5);
  h.sound.setMuted(true);
  assert.equal(cancelled, 1);
  assert.equal(h.sound.play('negativeCard', { key: 'muted', character: 0 }), false);
  h.sound.setMuted(false);
  h.hide();
  assert.equal(h.sound.play('negativeCard', { key: 'hidden', character: 3 }), false);
  assert.equal(lines.length, 5);
});

test('the six production negative-card recordings are distinct and routed to their own characters', async () => {
  const h = setup({eventAssets:true, deferDecode:true});
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../public/game/card-voice-data.js'),'utf8'),h.host);
  const cast = ['tom','huck','zorro','dorothy','anne','jo'];
  const recordings = new Map(cast.map(id=>[h.host.NACardVoiceData[id].base64,id]));
  assert.equal(recordings.size,6);
  await h.sound.unlock();
  const ctx = h.contexts[0];
  for (const req of ctx.decodeRequests) {
    const id = recordings.get(Buffer.from(req.bytes).toString('base64'));
    req.resolve({duration:1.8,clip:id});
  }
  await new Promise(resolve=>setImmediate(resolve));
  for (const [index,id] of cast.entries()) {
    ctx.currentTime += 3;
    assert.ok(h.sound.play('negativeCard',{key:'hit:'+id,character:index}));
    assert.equal(h.sources().at(-1).buffer.clip,id);
  }
});
