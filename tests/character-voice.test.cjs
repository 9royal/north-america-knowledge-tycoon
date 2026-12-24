'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createHash } = require('node:crypto');

const game = path.join(__dirname, '../public/game');
const names = ['湯姆', '哈克', '蘇洛', '桃樂絲', '安妮', '喬'];
const ids = ['tom', 'huck', 'zorro', 'dorothy', 'anne', 'jo'];
const settle = () => new Promise(resolve => setImmediate(resolve));

// Use the production sound preference and stop signals. The media boundary lets
// a test settle play promises and fire browser events in any order.
function setup(options = {}) {
  const host = new EventTarget();
  const document = Object.assign(new EventTarget(), { hidden: false, visibilityState: 'visible' });
  const clips = [], starts = [], timers = new Map(), preferences = new Map();
  class Audio {
    constructor(src) { this.src = src; this.pauses = 0; clips.push(this); }
    pause() { this.pauses++; }
    remove() { this.removed = true; }
    play() {
      if (options.throwPlay) throw Error('media unavailable');
      const call = Promise.withResolvers();
      starts.push({ ...call, clip: this, playing: this.onplaying, ended: this.onended, error: this.onerror });
      return call.promise;
    }
  }
  const context = vm.createContext({
    document, addEventListener: host.addEventListener.bind(host),
    Audio: options.unsupported ? undefined : Audio,
    localStorage: {
      getItem: key => preferences.get(key) ?? null,
      setItem: (key, value) => preferences.set(key, value)
    },
    setTimeout(fn, ms) { timers.set(fn, ms); return fn; },
    clearTimeout(fn) { timers.delete(fn); }
  });
  context.window = context;
  for (const filename of ['game-audio.js', 'character-voice-data.js', 'character-voice.js']) {
    vm.runInContext(fs.readFileSync(path.join(game, filename), 'utf8'), context, { filename });
  }
  return {
    voice: context.NACharacterVoice, sound: context.NASound, lines: context.NACharacterVoiceData,
    clips, starts, timers, host,
    hidden(value) {
      document.hidden = value;
      document.visibilityState = value ? 'hidden' : 'visible';
      document.dispatchEvent(new Event('visibilitychange'));
    }
  };
}

test('initialization and invalid selections neither create audio nor attempt playback', () => {
  const { voice, clips, starts, timers } = setup();
  assert.equal(voice.state().state, 'idle');
  assert.equal(voice.state().line, null);
  assert.equal(voice.replay(true), false);
  for (const invalid of [-1, 6, 1.5, 'missing', null]) assert.equal(voice.select(invalid), false);
  assert.equal(clips.length, 0);
  assert.equal(starts.length, 0);
  assert.equal(timers.size, 0);
});

test('six English lines and Chinese subtitles map to six distinct local MP3 payloads in character order', { skip: !fs.existsSync(path.join(game, 'assets/voices/tom.mp3')) && 'Recorded media excluded from public source release' }, () => {
  const { lines, voice, starts } = setup();
  assert.equal(lines.length, ids.length);
  const payloads = new Set();
  for (const [i, id] of ids.entries()) {
    const line = lines[i];
    assert.equal(line.id, id);
    assert.equal(line.index, i);
    assert.equal(line.name, names[i]);
    assert.match(line.spoken, /[a-zA-Z]/);
    assert.doesNotMatch(line.spoken, /\p{Script=Han}/u);
    assert.match(line.text, /\p{Script=Han}/u);
    const file = line.file.split('?')[0];
    assert.equal(file, 'assets/voices/' + id + '.mp3');
    const bytes = fs.readFileSync(path.join(game, file));
    // Skip ID3 metadata before checking the MPEG frame sync and hashing audio.
    const offset = bytes.toString('ascii', 0, 3) === 'ID3'
      ? 10 + bytes.subarray(6, 10).reduce((n, b) => n * 128 + b, 0) : 0;
    assert.ok(bytes.length - offset > 1024, 'empty or truncated ' + id);
    assert.equal(bytes.readUInt16BE(offset) & 0xffe6, 0xffe2, 'missing Layer III frame for ' + id);
    payloads.add(createHash('sha256').update(bytes.subarray(offset)).digest('hex'));
    assert.equal(voice.select(i), true);
    assert.equal(starts.length, i + 1, 'play must run synchronously in the selection handler');
    assert.equal(starts[i].clip.src, line.file);
    assert.equal(starts[i].clip.loop, false);
    assert.equal(voice.state().line.id, id);
  }
  assert.equal(payloads.size, 6);
});

test('rapid switching stops and rewinds old media, ignoring stale rejections, successes and media callbacks', async () => {
  const { voice, starts, timers } = setup();
  voice.select('tom');
  const [first] = starts;
  first.clip.currentTime = 1.2;
  const [staleTimeout] = timers.keys();
  voice.select('huck');
  assert.ok(first.clip.pauses > 0);
  assert.equal(first.clip.currentTime, 0);
  voice.select('anne');
  assert.ok(starts[1].clip.pauses > 0);
  first.reject({ name: 'NotAllowedError' });
  starts[1].resolve();
  first.playing();
  first.ended();
  starts[1].error();
  staleTimeout();
  await settle();
  assert.equal(voice.state().line.id, 'anne');
  assert.equal(voice.state().state, 'loading');
  assert.equal(timers.size, 1);
  starts[2].resolve();
  await settle();
  assert.equal(voice.state().state, 'playing');
  assert.equal(timers.size, 0);
  starts[2].ended();
  assert.equal(voice.state().state, 'ended');
});

test('mute cancels playback and never queues the next selection; explicit replay enables sound', async () => {
  const { voice, sound, starts, timers } = setup();
  voice.select(0);
  sound.setMuted(true);
  assert.ok(starts[0].clip.pauses > 0);
  assert.equal(voice.select('jo'), false);
  assert.equal(voice.state().state, 'muted');
  assert.equal(voice.replay(false), false);
  starts[0].resolve();
  sound.setMuted(false);
  await settle();
  assert.equal(starts.length, 1);
  assert.equal(timers.size, 0);
  sound.setMuted(true);
  assert.equal(voice.replay(true), true);
  assert.equal(sound.isMuted(), false);
  assert.equal(starts.length, 2);
  assert.equal(voice.state().line.id, 'jo');
  assert.match(starts[1].clip.src, /jo\.mp3/);
});

test('joining a classroom can stop the game effects while the selected voice finishes', () => {
  const { voice, sound, starts } = setup();
  voice.select('huck');
  starts[0].playing();
  sound.stopAll({ preserveCharacterVoice: true });
  assert.equal(starts[0].clip.pauses, 0);
  assert.equal(voice.state().state, 'playing');
  starts[0].ended();
  assert.equal(voice.state().state, 'ended');

  voice.select('tom');
  starts[1].playing();
  sound.setMuted(true);
  assert.equal(starts[1].clip.pauses, 1);
  assert.equal(voice.state().state, 'muted');
});

for (const action of ['hide', 'pagehide', 'stopAll']) {
  test(action + ' cancels current speech, and delayed events cannot start it again', async () => {
    const h = setup();
    h.voice.select('zorro');
    const [call] = h.starts;
    call.playing();
    if (action === 'hide') h.hidden(true);
    if (action === 'pagehide') h.host.dispatchEvent(new Event('pagehide'));
    if (action === 'stopAll') h.sound.stopAll();
    assert.ok(call.clip.pauses > 0);
    assert.equal(h.timers.size, 0);
    if (action === 'hide') {
      assert.equal(h.voice.select('tom'), false);
      h.hidden(false);
    }
    call.resolve();
    call.playing();
    call.ended();
    await settle();
    assert.equal(h.voice.state().state, 'stopped');
    assert.equal(h.starts.length, 1);
  });
}

test('browser-blocked playback displays an actionable message and replay succeeds', async () => {
  const { voice, starts, timers } = setup();
  voice.select('dorothy');
  starts[0].reject({ name: 'NotAllowedError' });
  await settle();
  assert.equal(voice.state().state, 'blocked');
  assert.match(voice.state().message, /重播台詞/);
  assert.equal(timers.size, 0);
  assert.equal(voice.replay(true), true);
  assert.equal(starts[1].clip.src, starts[0].clip.src);
  starts[1].resolve();
  await settle();
  assert.equal(voice.state().state, 'playing');
  assert.doesNotMatch(voice.state().message, /重播台詞/);
});

test('load timeout and media failure both release playback and permit a fresh retry', async () => {
  const { voice, starts, timers } = setup();
  voice.select('huck');
  const [[fire, ms]] = timers;
  assert.ok(ms > 0 && ms <= 30000);
  fire();
  assert.equal(voice.state().state, 'error');
  assert.match(voice.state().message, /重播/);
  assert.ok(starts[0].clip.pauses > 0);
  assert.equal(timers.size, 0);
  voice.replay(true);
  starts[0].resolve();
  await settle();
  assert.equal(voice.state().state, 'loading');
  starts[1].error();
  assert.equal(voice.state().state, 'error');
  assert.equal(starts[1].clip.removed, true);
  voice.replay(true);
  assert.notEqual(starts[1].clip, starts[2].clip);
  starts[2].playing();
  assert.equal(voice.state().state, 'playing');
  assert.equal(timers.size, 0);
});

test('unsupported audio and synchronous playback errors leave selected dialogue readable', () => {
  for (const options of [{ unsupported: true }, { throwPlay: true }]) {
    const { voice, timers } = setup(options);
    assert.equal(voice.select(0), false);
    assert.equal(voice.state().state, options.unsupported ? 'unsupported' : 'error');
    assert.ok(voice.state().message);
    assert.equal(voice.state().line.id, 'tom');
    assert.equal(timers.size, 0);
    assert.equal(voice.select(1), false);
    assert.equal(voice.state().line.id, 'huck');
  }
});

test('listener errors cannot interrupt lifecycle notifications; unsubscribe and clear work', () => {
  const { voice, starts } = setup();
  const states = [];
  voice.subscribe(() => { throw Error('subscriber error'); });
  const off = voice.subscribe(event => states.push(event.state));
  voice.select('anne');
  starts[0].playing();
  starts[0].ended();
  assert.deepEqual(states.filter(x => ['loading', 'playing', 'ended'].includes(x)), ['loading', 'playing', 'ended']);
  off();
  const before = states.length;
  voice.clear();
  assert.equal(states.length, before);
  assert.equal(voice.state().state, 'idle');
  assert.equal(voice.state().selected, -1);
  assert.equal(voice.replay(true), false);
});
