// node --test music-to-chords/test/piano.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const { KEY_MAP, HINTS, keyForCode, identifyChord, voiceChord, eventsOf, noteEventsOf, createSynth } = require('../piano.js');
const { chordName, analyze, notate } = require('../chords.js');
const { SONGS, render } = require('./songs.cjs');

test('A-row maps consecutive white keys and Q-row maps aligned black keys', () => {
  const whiteSemis = [0, 2, 4, 5, 7, 9, 11, 12, 14, 16, 17];
  const aRowCodes = ['KeyA', 'KeyS', 'KeyD', 'KeyF', 'KeyG', 'KeyH', 'KeyJ', 'KeyK', 'KeyL', 'Semicolon', 'Quote'];
  assert.deepStrictEqual(aRowCodes.map((c) => keyForCode(c).semi), whiteSemis);
  assert.ok(aRowCodes.every((c) => keyForCode(c).black === false));

  const blackSemis = [1, 3, 6, 8, 10, 13, 15, 18];
  const qRowCodes = ['KeyW', 'KeyE', 'KeyT', 'KeyY', 'KeyU', 'KeyO', 'KeyP', 'BracketRight'];
  assert.deepStrictEqual(qRowCodes.map((c) => keyForCode(c).semi), blackSemis);
  assert.ok(qRowCodes.every((c) => keyForCode(c).black === true));

  // Piano gaps between E-F and B-C (and Q to the left of C) do not trigger false black notes.
  for (const gap of ['KeyQ', 'KeyR', 'KeyI', 'BracketLeft']) assert.strictEqual(keyForCode(gap), null);
  assert.strictEqual(HINTS[0], 'A');
  assert.strictEqual(HINTS[1], 'W');
  assert.strictEqual(HINTS[6], 'T');
  assert.strictEqual(Object.keys(KEY_MAP).length, aRowCodes.length + qRowCodes.length);
});

test('identifyChord recognises triads, 7ths, suspensions, octave doublings and inversions', () => {
  const cases = [
    [[60, 64, 67], 'C'],
    [[60, 64, 67, 72], 'C'],
    [[60, 63, 67], 'Cm'],
    [[64, 67, 72], 'C/E'],
    [[60, 64, 67, 71], 'Cmaj7'],
    [[62, 65, 69, 72], 'Dm7'],
    [[67, 71, 74, 77], 'G7'],
    [[60, 64, 70], 'C7'], // 5th omitted
    [[60, 65, 67], 'Csus4'],
    [[60, 62, 67], 'Csus2'],
    [[59, 62, 65], 'Bdim'],
    [[60, 64, 68], 'Caug'],
    [[59, 62, 65, 69], 'Bm7♭5'],
  ];
  for (const [midis, expected] of cases) {
    const seg = identifyChord(midis);
    assert.ok(seg, `Expected chord for ${midis}`);
    assert.strictEqual(chordName(seg, null), expected);
  }
  assert.strictEqual(identifyChord([60]), null);
  assert.strictEqual(identifyChord([60, 67]), null);
});

test('voiceChord anchors bass and voices tones from middle C up', () => {
  const cMaj = { root: 0, quality: '', bass: 0, tones: [0, 4, 7] };
  assert.deepStrictEqual(voiceChord(cMaj, 60), { bass: 48, upper: [60, 64, 67], all: [48, 60, 64, 67] });

  const cOverE = { root: 0, quality: '', bass: 4, tones: [0, 4, 7] };
  assert.deepStrictEqual(voiceChord(cOverE, 60), { bass: 52, upper: [64, 67, 72], all: [52, 64, 67, 72] });
});

test('eventsOf builds playback timeline from chord list and merges tied bars in sheet score', () => {
  const { audio, sr } = render(SONGS[0]);
  const res = analyze(audio, sr);
  const shown = res.segments.filter((s) => s.root >= 0);
  const listEvents = eventsOf(shown, null, false);
  assert.strictEqual(listEvents.length, shown.length);
  assert.ok(listEvents.every((e) => e.end > e.start && e.seg.root >= 0));

  // Synthetic score with a chord tied across two bars and a rest.
  const segC = { root: 0, quality: '', bass: 0, tones: [0, 4, 7] };
  const segG = { root: 7, quality: '', bass: 7, tones: [7, 11, 2] };
  const mockScore = {
    meter: 4,
    bpm: 120,
    bars: [
      { start: 0, end: 2, parts: [{ beats: 4, seg: segC, tied: false, start: 0, end: 2 }] },
      { start: 2, end: 4, parts: [{ beats: 2, seg: segC, tied: true, start: 2, end: 3 }, { beats: 2, seg: null, tied: false, start: 3, end: 4 }] },
      { start: 4, end: 6, parts: [{ beats: 4, seg: segG, tied: false, start: 4, end: 6 }] },
    ],
  };
  const sheetEvents = eventsOf(shown, mockScore, true);
  assert.strictEqual(sheetEvents.length, 2);
  assert.deepStrictEqual({ start: sheetEvents[0].start, end: sheetEvents[0].end, root: sheetEvents[0].seg.root }, { start: 0, end: 3, root: 0 });
  assert.deepStrictEqual({ start: sheetEvents[1].start, end: sheetEvents[1].end, root: sheetEvents[1].seg.root }, { start: 4, end: 6, root: 7 });

  // Also check real notate() output produces non-empty monotonic events.
  const realScore = notate(res, res.segments);
  const realEvents = eventsOf(res.segments, realScore, true);
  assert.ok(realEvents.length > 0);
  for (let i = 1; i < realEvents.length; i += 1) assert.ok(realEvents[i].start >= realEvents[i - 1].start);

  const noteEvents = noteEventsOf(res.notes, realScore, true);
  assert.ok(noteEvents.length > 0);
  for (let i = 1; i < noteEvents.length; i += 1) assert.ok(noteEvents[i].start >= noteEvents[i - 1].start);
});

test('createSynth schedules and stops notes and chords cleanly', () => {
  const started = [], stopped = [];
  class MockParam {
    constructor() { this.value = 0; this.ops = []; }
    setValueAtTime(v, t) { this.ops.push(['set', v, t]); }
    linearRampToValueAtTime(v, t) { this.ops.push(['lin', v, t]); }
    setTargetAtTime(v, t, k) { this.ops.push(['tgt', v, t, k]); }
    cancelScheduledValues(t) { this.ops.push(['cancel', t]); }
  }
  class MockCtx {
    constructor() { this.currentTime = 1.0; this.sampleRate = 44100; this.state = 'running'; this.destination = {}; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    decodeAudioData() {
      return Promise.resolve({ sampleRate: 48000, numberOfChannels: 1, length: 4800, getChannelData: () => new Float32Array(4800) });
    }
    createGain() { return { gain: new MockParam(), connect() {}, disconnect() {} }; }
    createBiquadFilter() { return { type: 'lowpass', frequency: new MockParam(), Q: { value: 0 }, connect() {}, disconnect() {} }; }
    createDynamicsCompressor() {
      return { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {} };
    }
    createPeriodicWave() { return {}; }
    createOscillator() {
      return {
        frequency: new MockParam(), detune: { value: 0 }, setPeriodicWave() {}, connect() {}, disconnect() {},
        start(t) { started.push(t); },
        stop(t) { stopped.push(t); if (this.onended) this.onended(); },
      };
    }
  }
  const synth = createSynth(MockCtx);
  const n = synth.noteOn(60);
  assert.strictEqual(started.length, 2); // unison stereo/detuned pair
  n.stop();
  assert.strictEqual(stopped.length, 2);

  const c = synth.playChord({ root: 0, quality: '', bass: 0, tones: [0, 4, 7] }, { duration: 0.5 });
  assert.strictEqual(started.length, 2 + 8); // 1 bass + 3 upper tones = 4 notes * 2 oscillators
  c.stop(undefined, true);
  synth.stopAll(true);
});

test('app.js wires keyboard A/Q rows and Play chords controls end-to-end', () => {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const ChordDetector = require('../chords.js');
  const Piano = require('../piano.js');

  function makeClassList(el) {
    const set = new Set();
    return {
      add: (...cs) => cs.forEach((c) => set.add(c)),
      remove: (...cs) => cs.forEach((c) => set.delete(c)),
      toggle: (c, force) => {
        const on = force === undefined ? !set.has(c) : !!force;
        if (on) set.add(c); else set.delete(c);
        return on;
      },
      contains: (c) => set.has(c),
      get value() { return [...set].join(' '); },
      setFrom(str) { set.clear(); str.split(/\s+/).filter(Boolean).forEach((c) => set.add(c)); },
    };
  }
  function makeEl(tag, id = '') {
    const listeners = {};
    const children = [];
    let text = '';
    const cl = makeClassList();
    const el = {
      tagName: tag.toUpperCase(),
      id,
      hidden: false,
      disabled: false,
      checked: false,
      value: '',
      src: '',
      currentTime: 0,
      paused: true,
      parentNode: null,
      dataset: {},
      style: { setProperty(k, v) { this[k] = v; } },
      classList: cl,
      get className() { return cl.value; },
      set className(v) { cl.setFrom(String(v || '')); },
      get children() { return children; },
      get firstChild() { return children[0] || null; },
      get lastChild() { return children[children.length - 1] || null; },
      get textContent() {
        return text + children.map((c) => (typeof c === 'string' ? c : c.textContent)).join('');
      },
      set textContent(v) { text = String(v); children.length = 0; },
      append(...nodes) {
        for (const n of nodes) {
          if (typeof n === 'string') text += n;
          else { n.parentNode = el; n. remove = () => { const idx = children.indexOf(n); if (idx >= 0) children.splice(idx, 1); }; children.push(n); }
        }
      },
      replaceChildren(...nodes) { text = ''; children.length = 0; el.append(...nodes); },
      setAttribute(k, v) { el[k] = v; },
      removeAttribute(k) { delete el[k]; if (k === 'src') el.src = ''; },
      addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); },
      dispatch(type, extra = {}) {
        const ev = { type, target: extra.target || el, currentTarget: el, preventDefault() { this.defaultPrevented = true; }, ...extra };
        (listeners[type] || []).forEach((fn) => fn(ev));
        return ev;
      },
      closest(sel) {
        if (sel === 'button' && el.tagName === 'BUTTON') return el;
        if (sel === '#keys > i' && el.parentNode && el.parentNode.id === 'keys') return el;
        return el.parentNode && el.parentNode.closest ? el.parentNode.closest(sel) : null;
      },
      getBoundingClientRect: () => ({ top: 100, bottom: 140 }),
      scrollIntoView() {},
      focus() {},
      load() {},
      play() { el.paused = false; el.dispatch('play'); return Promise.resolve(); },
      pause() { if (!el.paused) { el.paused = true; el.dispatch('pause'); } },
    };
    return el;
  }

  const byId = {};
  for (const [id, tag] of [
    ['stage', 'section'], ['status', 'span'], ['clock', 'span'], ['now', 'h1'], ['keys', 'div'],
    ['bar', 'div'], ['key', 'span'], ['views', 'span'], ['showSheet', 'button'], ['showList', 'button'], ['showNotes', 'button'],
    ['timing', 'span'], ['speed', 'select'], ['meterSelect', 'select'], ['shift', 'select'],
    ['melodyWrap', 'label'], ['showMelody', 'input'], ['simple', 'input'], ['copy', 'button'], ['print', 'button'], ['note', 'p'],
    ['dropzone', 'label'], ['cleared', 'div'], ['undo', 'button'], ['chords', 'ol'], ['notes', 'ol'], ['sheet', 'div'],
    ['listen', 'button'], ['listenText', 'span'], ['meter', 'span'], ['play', 'button'],
    ['playChords', 'button'], ['tab', 'button'], ['open', 'label'], ['openText', 'span'],
    ['file', 'input'], ['clear', 'button'], ['paper', 'div'], ['audio', 'audio'],
  ]) byId[id] = makeEl(tag, id);
  byId.meter.append(makeEl('b'));
  byId.simple.type = 'checkbox';
  byId.showMelody.type = 'checkbox';
  byId.showMelody.checked = true;
  byId.file.type = 'file';
  const controlsEl = makeEl('div');

  const winListeners = {}, docListeners = {};
  let workerInstance = null;
  const noteLog = [];
  class MockParam {
    constructor() { this.value = 0; }
    setValueAtTime() {}
    linearRampToValueAtTime() {}
    setTargetAtTime() {}
    cancelScheduledValues() {}
  }
  class MockAudioContext {
    constructor() { this.currentTime = 0; this.sampleRate = 44100; this.state = 'running'; this.destination = {}; }
    resume() { return Promise.resolve(); }
    close() { return Promise.resolve(); }
    decodeAudioData() {
      return Promise.resolve({ sampleRate: 48000, numberOfChannels: 1, length: 4800, getChannelData: () => new Float32Array(4800) });
    }
    createGain() { return { gain: new MockParam(), connect() {}, disconnect() {} }; }
    createBiquadFilter() { return { type: 'lowpass', frequency: new MockParam(), Q: { value: 0 }, connect() {}, disconnect() {} }; }
    createDynamicsCompressor() {
      return { threshold: { value: 0 }, knee: { value: 0 }, ratio: { value: 0 }, attack: { value: 0 }, release: { value: 0 }, connect() {} };
    }
    createPeriodicWave() { return {}; }
    createOscillator() {
      const freq = { value: 0, setValueAtTime(v) { this.value = v; } };
      return {
        frequency: freq, detune: { value: 0 }, setPeriodicWave() {}, connect() {}, disconnect() {},
        start() { noteLog.push(Math.round(69 + 12 * Math.log2(freq.value / 440))); },
        stop() { if (this.onended) this.onended(); },
      };
    }
  }

  const workerMsgs = [];
  const sandbox = {
    ChordDetector,
    Piano,
    Sheet: { load: () => new Promise(() => {}), draw: () => [] },
    AudioContext: MockAudioContext,
    Worker: class { constructor() { workerInstance = this; } postMessage(msg) { workerMsgs.push(msg); } },
    Option: function (t, v) { const o = makeEl('option'); o.textContent = t; o.value = v; return o; },
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    navigator: { mediaDevices: {}, userAgent: '' },
    matchMedia: () => ({ matches: true }),
    innerWidth: 1024,
    requestAnimationFrame: () => 1,
    setTimeout, clearTimeout, setInterval, clearInterval,
    addEventListener(type, fn) { (winListeners[type] = winListeners[type] || []).push(fn); },
    scrollTo() {},
    document: {
      hidden: false,
      title: 'Music to chords',
      body: makeEl('body'),
      getElementById: (id) => byId[id],
      createElement: (tag) => makeEl(tag),
      createElementNS: (_, tag) => makeEl(tag),
      querySelector: (sel) => (sel === '.controls' ? controlsEl : null),
      elementFromPoint: () => null,
      addEventListener(type, fn) { (docListeners[type] = docListeners[type] || []).push(fn); },
    },
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;

  const appCode = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
  globalThis.AudioContext = MockAudioContext;
  vm.runInNewContext(appCode, sandbox);

  const fireKey = (type, code, extra = {}) => {
    const ev = { type, code, target: sandbox.document.body, preventDefault() { this.defaultPrevented = true; }, ...extra };
    (winListeners[type] || []).forEach((fn) => fn(ev));
    return ev;
  };

  // 1. Initial idle state: no visible title text, subtle placeholder + octave range + piano hints
  assert.strictEqual(byId.now.textContent, '—');
  assert.ok(byId.now.classList.contains('empty'));
  assert.strictEqual(byId.status.textContent, 'C4–B5');
  assert.strictEqual(byId.keys.children.length, 24);
  assert.strictEqual(byId.keys.children[0].textContent, 'A');
  assert.strictEqual(byId.keys.children[1].textContent, 'W');
  assert.strictEqual(byId.keys.children[6].textContent, 'T');

  // 2. Press A + E + G -> C minor (C4=60, Eb4=63, G4=67)
  fireKey('keydown', 'KeyA');
  fireKey('keydown', 'KeyE');
  fireKey('keydown', 'KeyG');
  assert.ok(byId.keys.children[0].classList.contains('held'));
  assert.ok(byId.keys.children[3].classList.contains('held'));
  assert.ok(byId.keys.children[7].classList.contains('held'));
  assert.strictEqual(byId.keys.children[3].textContent, 'E♭');
  assert.strictEqual(byId.now.textContent, 'Cm');
  assert.ok(byId.stage.classList.contains('minor'));

  // Release keys -> held class clears immediately
  fireKey('keyup', 'KeyA');
  fireKey('keyup', 'KeyE');
  fireKey('keyup', 'KeyG');
  assert.ok(!byId.keys.children[0].classList.contains('held'));
  assert.ok(!byId.keys.children[3].classList.contains('held'));
  assert.ok(!byId.keys.children[7].classList.contains('held'));

  // 3. Simulate uploading a 48kHz audio file (e.g. iPhone M4A) and verify dropzone + sample rate + Play controls
  assert.strictEqual(byId.dropzone.hidden, false);
  byId.file.dispatch('change', { target: { files: [] } }); // no-op on empty
  return (async () => {
    byId.file.dispatch('change', { target: { files: [{ name: 'memo.m4a', arrayBuffer: () => Promise.resolve(new ArrayBuffer(8)) }] } });
    await new Promise((r) => setTimeout(r, 10));
    assert.ok(workerInstance, 'Worker should be created');
    assert.strictEqual(byId.dropzone.hidden, true);
    const fileMsg = workerMsgs.find((m) => m.type === 'file');
    assert.ok(fileMsg, 'Worker should receive file message');
    assert.strictEqual(fileMsg.sampleRate, 48000, 'Should preserve decoded 48kHz sample rate');
    workerInstance.onmessage({
      data: {
        job: 1,
        type: 'done',
        result: {
          duration: 4,
          solo: false,
          key: { root: 0, mode: 'major' },
          beats: [0, .5, 1, 1.5, 2, 2.5, 3, 3.5, 4],
          period: .5,
          segments: [
            { start: 0, end: 2, root: 0, quality: '', bass: 0, tones: [0, 4, 7] },
            { start: 2, end: 4, root: 7, quality: '', bass: 7, tones: [7, 11, 2] },
          ],
          notes: [
            { start: 0, end: 1, midi: 76, name: 'E', octave: 5, label: 'E5' },
            { start: 1, end: 2, midi: 79, name: 'G', octave: 5, label: 'G5' },
            { start: 2, end: 4, midi: 74, name: 'D', octave: 5, label: 'D5' },
          ],
        },
      },
    });
    assert.strictEqual(byId.playChords.hidden, false);
    assert.strictEqual(byId.playChords.textContent, 'Play score');
    assert.strictEqual(byId.notes.children.length, 2); // grouped under C and G

    const beforeNotes = noteLog.length;
    byId.playChords.dispatch('click');
    assert.strictEqual(byId.playChords.textContent, 'Pause');
    assert.ok(noteLog.length > beforeNotes, 'Play score should trigger synthesized notes and chords');

    // Pause playback, switch to Chords tab -> Play chords, switch to Notes tab -> Play notes
    byId.playChords.dispatch('click');
    assert.strictEqual(byId.playChords.textContent, 'Play score');
    byId.showList.dispatch('click');
    assert.strictEqual(byId.playChords.textContent, 'Play chords');
    byId.showNotes.dispatch('click');
    assert.strictEqual(byId.playChords.textContent, 'Play notes');

    // Clear cancels idle/playback timers cleanly
    byId.clear.dispatch('click');
    delete globalThis.AudioContext;
  })();
});
