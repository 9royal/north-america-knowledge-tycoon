(function (root) {
  'use strict';

  if (root.NASound) return;

  const doc = root.document;
  const STORAGE_KEY = 'NA_Knowledge_2026_sound_muted_v1';
  const MAX_VOICES = 40;
  const MAX_KEYS = 256;
  const QUIET = 0.0001;
  const voices = new Set();
  const seen = new Set();
  const lastPlayed = new Map();
  const listeners = new Set();
  const playbackListeners = new Set();
  const CHARACTER_IDS = Object.freeze(['tom', 'huck', 'zorro', 'dorothy', 'anne', 'jo']);
  const EVENT_KINDS = new Set(['roll', 'step', 'vehicle', 'correct', 'wrong', 'completionApplause',
    'landPurchase', 'houseBuild', 'houseUpgrade', 'vehiclePurchase', 'vehicleSwitch', 'toll', 'negativeCard', 'confirm']);
  const clips = new Map();
  const clipAttempts = new Map();
  let schedulingKind = null;
  let context = null;
  let master = null;
  let noise = null;
  let cheer = null;
  let cheerAttempt = null;
  let resuming = null;
  let muted = false;
  let toggle = null;
  let toggleLabel = null;

  try { muted = root.localStorage.getItem(STORAGE_KEY) === '1'; } catch (_) {}

  function visible() {
    return !doc || (!doc.hidden && doc.visibilityState !== 'hidden');
  }

  function supported() {
    return typeof (root.AudioContext || root.webkitAudioContext) === 'function';
  }

  function updateToggle() {
    if (!toggle) return;
    const available = supported();
    toggle.disabled = !available;
    toggle.setAttribute('aria-pressed', String(!muted));
    toggle.setAttribute('aria-label', available ? (muted ? '開啟聲音' : '關閉聲音') : '此瀏覽器不支援音效');
    toggle.setAttribute('title', available ? (muted ? '開啟遊戲聲音' : '關閉遊戲聲音') : '此瀏覽器不支援音效');
    toggle.classList.toggle('is-muted', muted || !available);
    toggleLabel.textContent = available ? (muted ? '聲音關閉' : '聲音開啟') : '音效未支援';
  }

  function prepareCheer(target) {
    if (!target || cheerAttempt?.context === target) return;
    const data = root.NACorrectCheerData;
    if (!data?.base64 || typeof root.atob !== 'function' || typeof target.decodeAudioData !== 'function') return;
    const attempt = { context: target };
    cheerAttempt = attempt;
    try {
      // Embedded bytes also work in an extracted file:// preview. Decoding
      // never delays unlock or a turn, and never queues an old success sound.
      const binary = root.atob(data.base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      Promise.resolve(target.decodeAudioData(bytes.buffer)).then(function (buffer) {
        if (target === context && target.state !== 'closed' && cheerAttempt === attempt &&
            Number.isFinite(buffer?.duration) && buffer.duration > 0) cheer = { context: target, buffer };
      }).catch(function () { /* The existing three-note success cue remains available. */ });
    } catch (_) { /* Invalid bytes or unsupported decoding keep the original cue. */ }
  }

  function prepareEventClips(target) {
    if (!target || typeof root.atob !== 'function' || typeof target.decodeAudioData !== 'function') return;
    const assets = root.NAGameAudioAssets;
    const entries = [['completionApplause', assets?.completionApplause],
      ...CHARACTER_IDS.map(id => ['toll:' + id, assets?.toll?.[id]]),
      ...CHARACTER_IDS.map(id => ['negativeCard:' + id, root.NACardVoiceData?.[id]])];
    for (const [id, data] of entries) {
      if (!data?.base64 || clipAttempts.get(id)?.context === target) continue;
      const attempt = { context: target };
      clipAttempts.set(id, attempt);
      try {
        const binary = root.atob(data.base64);
        const bytes = new Uint8Array(binary.length);
        for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
        // Decoding is preparation, never an event queue. A completed decode may
        // serve a later transaction, but must not replay one already missed.
        Promise.resolve(target.decodeAudioData(bytes.buffer)).then(function (buffer) {
          if (target === context && target.state !== 'closed' && clipAttempts.get(id) === attempt &&
              Number.isFinite(buffer?.duration) && buffer.duration > 0) clips.set(id, { context: target, buffer });
        }).catch(function () { /* Short synthesized feedback remains available. */ });
      } catch (_) { /* Invalid/unsupported media cannot block a transaction. */ }
    }
  }

  function prepareClips(target) { prepareCheer(target); prepareEventClips(target); }

  // No pending sound queue: a hidden, muted or locked tab simply drops the event.
  // unlock() is called by a trusted input listener, never by play().
  function unlock() {
    if (muted || !visible() || !supported()) return Promise.resolve(false);
    let creating = null;
    try {
      if (!context || context.state === 'closed') {
        if (context) stopAll();
        const AudioContext = root.AudioContext || root.webkitAudioContext;
        creating = new AudioContext({ latencyHint: 'interactive' });
        const gain = creating.createGain();
        gain.gain.value = 0.28;
        gain.connect(creating.destination);
        context = creating;
        master = gain;
        creating = null;
        noise = null;
        cheer = null;
        cheerAttempt = null;
        clips.clear();
        clipAttempts.clear();
        resuming = null;
      }
      if (context.state === 'running') { prepareClips(context); return Promise.resolve(true); }
      if (resuming) return resuming;
      const target = context;
      const pending = Promise.resolve(target.resume()).then(function () {
        return target === context && target.state === 'running' && !muted && visible();
      }).catch(function () { return false; });
      resuming = pending;
      // resume() above must run in the gesture before any decoding work.
      prepareClips(target);
      pending.then(function () { if (resuming === pending) resuming = null; });
      return pending;
    } catch (_) {
      if (creating && typeof creating.close === 'function') {
        try { Promise.resolve(creating.close()).catch(function () {}); } catch (_) {}
      }
      return Promise.resolve(false);
    }
  }

  function dispose(voice, stop) {
    if (!voice || voice.disposed) return;
    voice.disposed = true;
    voices.delete(voice);
    voice.source.onended = null;
    if (stop) {
      try { voice.source.stop(); } catch (_) {}
    }
    voice.nodes.forEach(function (node) {
      try { node.disconnect(); } catch (_) {}
    });
    if (voice.announcement) notifyPlayback();
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') return function () {};
    listeners.add(listener);
    try { listener({ muted, stopped: false }); } catch (_) {}
    return function () { listeners.delete(listener); };
  }

  function notify(stopped, preserveCharacterVoice = false) {
    for (const listener of listeners) {
      try { listener({ muted, stopped, ...(preserveCharacterVoice && { preserveCharacterVoice }) }); } catch (_) {}
    }
  }

  function playbackSnapshot() {
    const activeKinds = Array.from(new Set(Array.from(voices, voice => voice.announcement).filter(Boolean)));
    if (cardSpeech) activeKinds.push('negativeCard');
    return { active: activeKinds.length > 0, activeKinds };
  }

  function notifyPlayback() {
    const state = playbackSnapshot();
    for (const listener of playbackListeners) {
      try { listener(state); } catch (_) {}
    }
  }

  function subscribePlayback(listener) {
    if (typeof listener !== 'function') return function () {};
    playbackListeners.add(listener);
    try { listener(playbackSnapshot()); } catch (_) {}
    return function () { playbackListeners.delete(listener); };
  }

  let cardSpeech = null;
  function stopCardSpeech() {
    if (!cardSpeech) return;
    cardSpeech = null;
    try { root.speechSynthesis.cancel(); } catch (_) {}
    notifyPlayback();
  }

  function speakCard(id) {
    const synth = root.speechSynthesis;
    if (!synth || !root.SpeechSynthesisUtterance) return false;
    const line = new root.SpeechSynthesisUtterance('Oh my God!');
    line.lang = 'en-US';
    const index = CHARACTER_IDS.indexOf(id);
    const english = synth.getVoices().filter(v => v.localService && /^en[-_]/i.test(v.lang));
    if (english.length) line.voice = english[index % english.length];
    line.pitch = [1.2, 1.12, .88, 1.28, 1.18, 1.03][index];
    line.rate = [1, 1.08, .94, .98, 1.06, .95][index];
    line.onend = line.onerror = () => {
      if (cardSpeech === line) { cardSpeech = null; notifyPlayback(); }
    };
    cardSpeech = line;
    notifyPlayback();
    synth.speak(line);
    // Some devices never report an error when no English voice is available.
    root.setTimeout?.(() => { if (cardSpeech === line) stopCardSpeech(); }, 4000);
    return true;
  }

  function stopAll({ preserveCharacterVoice = false } = {}) {
    stopCardSpeech();
    Array.from(voices).forEach(function (voice) { dispose(voice, true); });
    lastPlayed.clear();
    notify(true, preserveCharacterVoice);
  }

  function stopVehicle(key) {
    for (const voice of voices) {
      if (voice.vehicle && (key === undefined || voice.vehicle.key === key)) dispose(voice, true);
    }
  }

  function stopKinds(kinds) {
    for (const voice of Array.from(voices)) if (kinds.includes(voice.kind)) dispose(voice, true);
  }

  function setMuted(value, persist) {
    muted = Boolean(value);
    if (muted) stopAll();
    else notify(false);
    if (persist !== false) {
      try { root.localStorage.setItem(STORAGE_KEY, muted ? '1' : '0'); } catch (_) {}
    }
    updateToggle();
    return muted;
  }

  function envelope(source, when, duration, peak, filter, vehicle, recordedClip, announcement) {
    if (voices.size >= MAX_VOICES) dispose(voices.values().next().value, true);
    const nodes = filter ? [source, filter] : [source];
    const voice = { source: source, nodes: nodes, disposed: false, vehicle, kind: schedulingKind };
    voices.add(voice);
    try {
      const gain = context.createGain();
      nodes.push(gain);
      source.connect(filter || gain);
      if (filter) filter.connect(gain);
      gain.connect(master);
      gain.gain.setValueAtTime(QUIET, when);
      if (vehicle) {
        // Follow the vehicle's acceleration, steady cruise and coasting stop.
        const ramp = Math.min(0.17, duration * 0.3);
        gain.gain.linearRampToValueAtTime(peak, when + ramp);
        gain.gain.linearRampToValueAtTime(peak * 0.85, when + duration - ramp);
      } else {
        gain.gain.linearRampToValueAtTime(peak, when + Math.min(0.009, duration / 5));
        // Keep the natural applause envelope, then soften its closing edge.
        if (recordedClip) gain.gain.setValueAtTime(peak, when + Math.max(duration * 0.5, duration - 0.08));
      }
      gain.gain.exponentialRampToValueAtTime(QUIET, when + duration);
      source.onended = function () { dispose(voice, false); };
      source.start(when);
      source.stop(when + duration + 0.006);
      if (announcement) { voice.announcement = announcement; notifyPlayback(); }
      return true;
    } catch (error) {
      dispose(voice, true);
      throw error;
    }
  }

  function tone(frequency, when, duration, peak, endFrequency, type) {
    const source = context.createOscillator();
    try {
      source.type = type || 'sine';
      source.frequency.setValueAtTime(frequency, when);
      if (endFrequency) source.frequency.exponentialRampToValueAtTime(endFrequency, when + duration);
      return envelope(source, when, duration, peak);
    } catch (error) {
      try { source.disconnect(); } catch (_) {}
      throw error;
    }
  }

  function playCheer(when) {
    if (!cheer || cheer.context !== context) return false;
    let source = null;
    try {
      source = context.createBufferSource();
      source.buffer = cheer.buffer;
      return envelope(source, when, Math.min(1.6, cheer.buffer.duration), 0.8, null, null, true);
    } catch (_) {
      if (source) { try { source.disconnect(); } catch (_) {} }
      return false;
    }
  }

  function playEventClip(id, when, duration, peak, announcement) {
    const clip = clips.get(id);
    if (!clip || clip.context !== context) return false;
    let source = null;
    try {
      source = context.createBufferSource();
      source.buffer = clip.buffer;
      return envelope(source, when, Math.min(duration, clip.buffer.duration), peak, null, null, true, announcement);
    } catch (_) {
      if (source) { try { source.disconnect(); } catch (_) {} }
      return false;
    }
  }

  function tap(when, peak, frequency, vehicle, announcement) {
    if (!noise) {
      const length = Math.ceil(context.sampleRate * 0.37);
      noise = context.createBuffer(1, length, context.sampleRate);
      const data = noise.getChannelData(0);
      for (let i = 0; i < data.length; i += 1) data[i] = Math.random() * 2 - 1;
    }
    const source = context.createBufferSource();
    let filter = null;
    try {
      source.buffer = noise;
      source.loop = Boolean(vehicle);
      filter = context.createBiquadFilter();
      filter.type = 'bandpass';
      filter.frequency.value = frequency;
      filter.Q.value = 0.85;
      if (vehicle) {
        glidePitch(filter.frequency, frequency, when, vehicle.duration);
        return envelope(source, when, vehicle.duration, peak, filter, vehicle);
      }
      return envelope(source, when, 0.048, peak, filter, null, false, announcement);
    } catch (error) {
      try { source.disconnect(); } catch (_) {}
      if (filter) { try { filter.disconnect(); } catch (_) {} }
      throw error;
    }
  }

  function glidePitch(param, frequency, when, duration) {
    const ramp = Math.min(0.19, duration * 0.32);
    param.setValueAtTime(frequency * 0.6, when);
    param.exponentialRampToValueAtTime(frequency, when + ramp);
    param.linearRampToValueAtTime(frequency * 0.94, when + duration - ramp);
    param.exponentialRampToValueAtTime(frequency * 0.5, when + duration);
  }

  function vehicleSound(options, when) {
    stopVehicle();
    const ride = { key: options.key, duration: bounded(options.durationMs, 800, 120, 4000) / 1000 };
    function engine(hz, peak, type) {
      const source = context.createOscillator();
      source.type = type;
      glidePitch(source.frequency, hz, when, ride.duration);
      envelope(source, when, ride.duration, peak, null, ride);
    }
    if (options.vehicle === 'snowmobile') {
      // Snow hiss above the quick whir of a high-revving track.
      tap(when, 0.18, 2450, ride);
      engine(192, 0.082, 'triangle');
      engine(388, 0.025, 'sine');
    } else if (options.vehicle === 'jeep') {
      // A lower engine note, with its second harmonic audible on small speakers.
      tap(when, 0.19, 530, ride);
      engine(94, 0.14, 'triangle');
      engine(188, 0.05, 'triangle');
    } else {
      // Small hard wheels rolling on pavement, no engine.
      tap(when, 0.21, 1050, ride);
      tap(when, 0.06, 3150, ride);
    }
  }

  function coinSound(when, outflow) {
    const frequencies = outflow ? [1850, 1470, 1175] : [1175, 1570, 2093];
    frequencies.forEach(function (frequency, index) {
      tone(frequency, when + index * 0.055, 0.12, outflow ? 0.055 : 0.1, frequency * 0.96);
    });
  }

  function woodKnock(when, frequency, peak) {
    tap(when, peak * 0.5, frequency * 2.1);
    tone(frequency, when, 0.085, peak, frequency * 0.58, 'triangle');
  }

  function completionApplause(when) {
    // The final result celebration replaces any still-playing answer cue.
    stopKinds(['correct', 'wrong', 'completionApplause']);
    stopVehicle();
    // These files are normalized to -18 LUFS. Compensate for the shared 0.28
    // effects master so recordings remain comparable to selection speech.
    // Effective clip gain is 0.70; synthesized effects retain their old gain.
    if (playEventClip('completionApplause', when, 2.6, 2.5, 'completionApplause')) return;
    // A brief, irregular series of soft claps works even if MP3 decoding fails.
    // There is no later replay when the recorded applause becomes ready.
    for (let index = 0; index < 18; index += 1) {
      const time = when + index * 0.097 + (index % 3) * 0.013;
      const strength = 0.12 * (index < 14 ? 1 : (18 - index) / 4);
      tap(time, strength, 1050 + (index % 5) * 135, null,
        index === 17 ? 'completionApplause' : null);
    }
  }

  function characterId(value) {
    return Number.isInteger(value) ? CHARACTER_IDS[value] : CHARACTER_IDS.includes(value) ? value : null;
  }

  function remember(kind, options) {
    if (options.key === undefined || options.key === null) return true;
    const key = kind + ':' + String(options.key);
    if (seen.has(key)) return false;
    seen.add(key);
    if (seen.size > MAX_KEYS) seen.delete(seen.values().next().value);
    return true;
  }

  function bounded(value, fallback, min, max) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(min, Math.min(max, number)) : fallback;
  }

  function play(kind, options) {
    if (!EVENT_KINDS.has(kind)) return false;
    const opts = options && typeof options === 'object' ? options : {};
    if (['vehicle', 'vehiclePurchase', 'vehicleSwitch'].includes(kind) && !['scooter', 'snowmobile', 'jeep'].includes(opts.vehicle)) return false;
    if (kind === 'negativeCard' && !characterId(opts.character)) return false;
    if (kind === 'toll' && (!characterId(opts.character) ||
        (opts.paid !== undefined && (!Number.isFinite(opts.paid) || opts.paid <= 0)))) return false;
    try {
      // Remember dropped keyed events too, so polling cannot replay them later.
      if (!remember(kind, opts) || muted || !visible() || !context || context.state !== 'running') return false;
      const now = context.currentTime;
      const gap = kind === 'step' ? 0.035 : 0.2;
      if (lastPlayed.has(kind) && now - lastPlayed.get(kind) < gap) return false;
      lastPlayed.set(kind, now);
      schedulingKind = kind;

      if (kind === 'vehicle') {
        vehicleSound(opts, now);
      } else if (kind === 'completionApplause') {
        completionApplause(now);
      } else if (kind === 'landPurchase') {
        coinSound(now);
        tap(now + 0.24, 0.15, 430);
        tone(150, now + 0.24, 0.12, 0.13, 75, 'triangle');
      } else if (kind === 'houseBuild' || kind === 'houseUpgrade') {
        woodKnock(now, 510, 0.16);
        woodKnock(now + 0.14, 620, 0.14);
        if (kind === 'houseUpgrade') {
          woodKnock(now + 0.26, 710, 0.12);
          tone(880, now + 0.34, 0.12, 0.11);
          tone(1174.66, now + 0.44, 0.2, 0.12);
        }
      } else if (kind === 'vehiclePurchase' || kind === 'vehicleSwitch') {
        if (kind === 'vehiclePurchase') coinSound(now);
        else woodKnock(now, 840, 0.09);
        // Startup sources share the vehicle stop handle. Beginning a ride
        // cancels its startup instead of layering two engines on one another.
        vehicleSound({ vehicle: opts.vehicle, key: opts.key,
          durationMs: opts.vehicle === 'scooter' ? 380 : 560 }, now + (kind === 'vehiclePurchase' ? 0.22 : 0.09));
      } else if (kind === 'negativeCard') {
        stopKinds(['negativeCard']);
        stopCardSpeech();
        const id = characterId(opts.character);
        const gain = root.NACardVoiceData?.[id]?.gain || 1;
        return playEventClip('negativeCard:' + id, now, 3.2, 3.0 * gain, 'negativeCard') || speakCard(id);
      } else if (kind === 'toll') {
        stopKinds(['toll']);
        stopVehicle();
        // 3.0 × master 0.28 = 0.84, close to selection speech's Audio.volume
        // 0.9; the normalized media and quiet coins retain output headroom.
        playEventClip('toll:' + characterId(opts.character), now, 2.6, 3.0, 'toll');
        coinSound(now + 0.12, true);
      } else if (kind === 'confirm') {
        tone(830, now, 0.08, 0.08, 1100);
      } else if (kind === 'roll') {
        const duration = bounded(opts.durationMs, 900, 280, 1600) / 1000;
        const dice = Math.round(bounded(opts.diceCount, 1, 1, 3));
        const count = 8 + dice;
        // A single rattle for the whole throw; extra dice only add a few taps.
        for (let i = 0; i < count; i += 1) {
          const fraction = i / (count - 1);
          const when = now + fraction * (duration - 0.1);
          const strength = 0.17 * (1 - fraction * 0.42);
          tap(when, strength, 1050 + (i % 3) * 170);
          tone(310 + (i % 3) * 65, when, 0.055, strength * 0.65, 125, 'triangle');
        }
      } else if (kind === 'step') {
        tone(245, now, 0.075, 0.19, 100, 'triangle');
        tap(now, 0.07, 1550);
      } else if (kind === 'correct') {
        if (!playCheer(now)) {
          [523.25, 659.25, 783.99].forEach(function (frequency, index) {
            tone(frequency, now + index * 0.105, index === 2 ? 0.22 : 0.15, 0.18);
          });
        }
      } else if (kind === 'wrong') {
        tone(329.63, now, 0.14, 0.16, 293.66, 'triangle');
        tone(246.94, now + 0.125, 0.18, 0.14, 220, 'triangle');
      }
      return true;
    } catch (_) {
      // Sound is an optional enhancement; audio failures cannot block a turn.
      stopAll();
      return false;
    } finally {
      schedulingKind = null;
    }
  }

  function mountToggle(host) {
    if (!doc) return null;
    try {
      const target = typeof host === 'string' ? doc.querySelector(host) : host;
      if (!target || typeof target.appendChild !== 'function') return null;
      if (!toggle) {
        toggle = doc.createElement('button');
        toggle.id = 'naSoundToggle';
        toggle.type = 'button';
        toggle.className = 'na-sound-toggle';
        const icon = doc.createElement('span');
        icon.className = 'na-sound-icon';
        icon.setAttribute('aria-hidden', 'true');
        icon.innerHTML = '<svg viewBox="0 0 24 24" focusable="false"><path d="M4 9h4l5-4v14l-5-4H4z"/><g class="na-sound-waves"><path d="M16 8c2 2 2 6 0 8"/><path d="M19 5c4 4 4 10 0 14"/></g><path class="na-sound-off-mark" d="m16 9 6 6m0-6-6 6"/></svg>';
        toggleLabel = doc.createElement('span');
        toggleLabel.className = 'na-sound-label';
        toggle.appendChild(icon);
        toggle.appendChild(toggleLabel);
        toggle.addEventListener('click', function (event) {
          const turningOn = muted;
          setMuted(!muted);
          if (turningOn && event.isTrusted) void unlock();
        });
      }
      if (toggle.parentNode !== target) target.appendChild(toggle);
      updateToggle();
      return toggle;
    } catch (_) {
      return null;
    }
  }

  root.NASound = Object.freeze({
    unlock: unlock,
    play: play,
    stopAll: stopAll,
    stopVehicle: stopVehicle,
    subscribe: subscribe,
    subscribePlayback: subscribePlayback,
    setMuted: setMuted,
    isMuted: function () { return muted; },
    mountToggle: mountToggle
  });

  if (doc && typeof doc.addEventListener === 'function') {
    doc.addEventListener('pointerdown', function (event) {
      if (event.isTrusted) void unlock();
    }, true);
    doc.addEventListener('keydown', function (event) {
      if (event.isTrusted && !event.repeat && !event.ctrlKey && !event.metaKey && !event.altKey &&
          !['Tab', 'Escape', 'Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) void unlock();
    }, true);
    doc.addEventListener('visibilitychange', function () { if (!visible()) stopAll(); });
  }
  if (typeof root.addEventListener === 'function') {
    root.addEventListener('pagehide', stopAll);
    root.addEventListener('storage', function (event) {
      if (event.key === STORAGE_KEY) setMuted(event.newValue === '1', false);
    });
  }
})(typeof window !== 'undefined' ? window : globalThis);
