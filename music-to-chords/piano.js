/* Piano synthesizer, chord playback helpers, and computer keyboard mapping.
 * Runs in the page or in Node (for unit tests); no external dependencies.
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.Piano = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  // Home row (starting with "a") -> white notes from C.
  // Top letter row (starting with "q") -> black notes between the white notes.
  const KEY_MAP = {
    KeyA: { semi: 0, label: 'A', black: false },
    KeyW: { semi: 1, label: 'W', black: true },
    KeyS: { semi: 2, label: 'S', black: false },
    KeyE: { semi: 3, label: 'E', black: true },
    KeyD: { semi: 4, label: 'D', black: false },
    KeyF: { semi: 5, label: 'F', black: false },
    KeyT: { semi: 6, label: 'T', black: true },
    KeyG: { semi: 7, label: 'G', black: false },
    KeyY: { semi: 8, label: 'Y', black: true },
    KeyH: { semi: 9, label: 'H', black: false },
    KeyU: { semi: 10, label: 'U', black: true },
    KeyJ: { semi: 11, label: 'J', black: false },
    KeyK: { semi: 12, label: 'K', black: false },
    KeyO: { semi: 13, label: 'O', black: true },
    KeyL: { semi: 14, label: 'L', black: false },
    KeyP: { semi: 15, label: 'P', black: true },
    Semicolon: { semi: 16, label: ';', black: false },
    Quote: { semi: 17, label: "'", black: false },
    BracketRight: { semi: 18, label: ']', black: true },
  };

  const HINTS = Array.from({ length: 24 }, () => '');
  for (const k of Object.values(KEY_MAP)) HINTS[k.semi] = k.label;

  function keyForCode(code) {
    return Object.prototype.hasOwnProperty.call(KEY_MAP, code) ? KEY_MAP[code] : null;
  }

  const QUALITIES = [
    { name: '', tones: [0, 4, 7], cost: 0 },
    { name: 'm', tones: [0, 3, 7], cost: 0 },
    { name: '7', tones: [0, 4, 7, 10], cost: .035, opt5: true },
    { name: 'maj7', tones: [0, 4, 7, 11], cost: .035, opt5: true },
    { name: 'm7', tones: [0, 3, 7, 10], cost: .035, opt5: true },
    { name: 'dim', tones: [0, 3, 6], cost: .06 },
    { name: 'aug', tones: [0, 4, 8], cost: .08 },
    { name: 'm7b5', tones: [0, 3, 6, 10], cost: .06 },
    { name: 'sus4', tones: [0, 5, 7], cost: .05 },
    { name: 'sus2', tones: [0, 2, 7], cost: .06 },
  ];

  /** Recognises a chord from held MIDI notes, returning { root, quality, bass, tones } or null. */
  function identifyChord(midis) {
    if (!midis || !midis.length) return null;
    const sorted = [...midis].sort((a, b) => a - b);
    const bass = ((sorted[0] % 12) + 12) % 12;
    const pcs = [...new Set(sorted.map((m) => ((m % 12) + 12) % 12))];
    if (pcs.length < 3 || pcs.length > 4) return null;
    let best = null;
    for (let r = 0; r < 12; r += 1) {
      for (const q of QUALITIES) {
        const tones = q.tones.map((t) => (r + t) % 12);
        if (!pcs.every((p) => tones.includes(p))) continue;
        const need = q.opt5 && pcs.length === 3 ? [tones[0], tones[1], tones[3]] : tones;
        if (!need.every((t) => pcs.includes(t))) continue;
        const exact = pcs.length === tones.length ? 2 : 0;
        const score = exact + (r === bass ? 1 : 0) - q.cost;
        if (!best || score > best.score) best = { root: r, quality: q.name, bass, tones, score };
      }
    }
    return best ? { root: best.root, quality: best.quality, bass: best.bass, tones: best.tones } : null;
  }

  /** Voices a chord segment in the recording's detected octave (falling back to middle C up). */
  function voiceChord(seg, baseMidi = 60) {
    if (!seg || seg.root < 0 || !seg.tones || !seg.tones.length) return { bass: null, upper: [], all: [] };
    const low = typeof seg.low === 'number' ? seg.low : baseMidi + (seg.bass >= 0 ? seg.bass : seg.root);
    const upper = seg.tones.map((t) => low + (t - low + 120) % 12).sort((a, b) => a - b);
    const bass = low >= 52 ? low - 12 : null;
    return { bass, upper, all: bass !== null ? [bass, ...upper] : [...upper] };
  }

  /** Extracts timed { start, end, seg } chord events for playback, merging tied bars in sheet view. */
  function eventsOf(shown, score, useSheet) {
    if (useSheet && score && score.bars && score.bars.length) {
      const out = [];
      for (const bar of score.bars) for (const p of bar.parts) {
        if (!p.seg || p.seg.root < 0) continue;
        const last = out[out.length - 1];
        if (p.tied && last && last.seg.root === p.seg.root && last.seg.quality === p.seg.quality && last.seg.bass === p.seg.bass) {
          last.end = Math.max(last.end, p.end);
        } else {
          out.push({ start: Math.max(0, p.start), end: Math.max(p.start + .05, p.end), seg: p.seg });
        }
      }
      return out;
    }
    return (shown || []).filter((s) => s && s.root >= 0 && s.end > s.start)
      .map((s) => ({ start: Math.max(0, s.start), end: s.end, seg: s }));
  }

  /** Extracts timed { start, end, note } melody/note events for playback, merging tied notes in sheet view. */
  function noteEventsOf(notes, score, useSheet) {
    if (useSheet && score && score.bars && score.bars.length && score.hasNotes) {
      const out = [];
      for (const bar of score.bars) for (const it of bar.notes || []) {
        if (!it.note) continue;
        const last = out[out.length - 1];
        if (it.tied && last && last.note.midi === it.note.midi) {
          last.end = Math.max(last.end, it.end);
        } else {
          out.push({ start: Math.max(0, it.start), end: Math.max(it.start + .04, it.end), note: it.note });
        }
      }
      return out;
    }
    return (notes || []).filter((n) => n && n.end > n.start)
      .map((n) => ({ start: Math.max(0, n.start), end: n.end, note: n }));
  }

  /** Polyphonic Web Audio piano synthesizer. */
  function createSynth(AudioCtx) {
    let ctx = null, master = null, wave = null;
    const active = new Set();

    function ensure() {
      const Ctx = AudioCtx || (typeof globalThis !== 'undefined' && (globalThis.AudioContext || globalThis.webkitAudioContext));
      if (!Ctx) return null;
      if (!ctx) {
        ctx = new Ctx();
        const comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -12;
        comp.knee.value = 12;
        comp.ratio.value = 6;
        comp.attack.value = .003;
        comp.release.value = .15;
        comp.connect(ctx.destination);
        master = ctx.createGain();
        master.gain.value = .24;
        master.connect(comp);
        const real = new Float32Array(9);
        const imag = Float32Array.from([0, 1, .52, .28, .16, .09, .05, .025, .012]);
        wave = ctx.createPeriodicWave(real, imag);
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      return ctx;
    }

    function noteOn(midi, when, velocity = .85) {
      const c = ensure();
      if (!c) return { stop() {} };
      const t0 = Math.max(c.currentTime, when !== undefined ? when : c.currentTime);
      const f = 440 * 2 ** ((midi - 69) / 12);
      const env = c.createGain();
      const filter = c.createBiquadFilter();
      filter.type = 'lowpass';
      const maxCut = c.sampleRate ? c.sampleRate * .42 : 16000;
      filter.frequency.setValueAtTime(Math.min(maxCut, Math.max(900, f * 7.2 * (.6 + .4 * velocity))), t0);
      filter.frequency.setTargetAtTime(Math.max(420, f * 2.2), t0 + .012, .22);
      filter.Q.value = .7;

      const reg = Math.min(1.15, Math.max(.62, 1 - (midi - 60) * .008));
      const peak = .36 * velocity * reg;
      const tau = Math.max(.75, 2.4 - (midi - 48) * .03);
      env.gain.setValueAtTime(.0001, t0);
      env.gain.linearRampToValueAtTime(peak, t0 + .005);
      env.gain.setTargetAtTime(peak * .08, t0 + .016, tau);

      const osc1 = c.createOscillator(), osc2 = c.createOscillator();
      if (wave) { osc1.setPeriodicWave(wave); osc2.setPeriodicWave(wave); }
      else { osc1.type = 'triangle'; osc2.type = 'triangle'; }
      osc1.frequency.setValueAtTime(f, t0);
      osc2.frequency.setValueAtTime(f, t0);
      osc1.detune.value = -1.8;
      osc2.detune.value = 1.8;

      osc1.connect(filter); osc2.connect(filter);
      filter.connect(env); env.connect(master);
      osc1.start(t0); osc2.start(t0);

      let stopped = false;
      const handle = {
        stop(releaseAt, immediate = false) {
          if (stopped) return;
          stopped = true;
          active.delete(handle);
          const now = c.currentTime;
          if (t0 > now + .004 && (immediate || releaseAt === undefined || releaseAt <= now + .004)) {
            try {
              env.gain.cancelScheduledValues(now);
              env.gain.setValueAtTime(0, now);
              const stopAt = Math.max(t0, now) + .02;
              osc1.stop(stopAt); osc2.stop(stopAt);
            } catch (_) {}
            return;
          }
          if (immediate) {
            try {
              env.gain.cancelScheduledValues(now);
              env.gain.setTargetAtTime(.0001, now, .015);
              const stopAt = Math.max(t0, now) + .08;
              osc1.stop(stopAt); osc2.stop(stopAt);
            } catch (_) {}
            return;
          }
          const tRel = Math.max(now, t0 + .018, releaseAt !== undefined ? releaseAt : now);
          try {
            env.gain.cancelScheduledValues(tRel);
            env.gain.setTargetAtTime(.0001, tRel, .028);
            osc1.stop(tRel + .16); osc2.stop(tRel + .16);
          } catch (_) {}
        },
      };
      osc1.onended = () => {
        active.delete(handle);
        try { osc1.disconnect(); osc2.disconnect(); filter.disconnect(); env.disconnect(); } catch (_) {}
      };
      active.add(handle);
      return handle;
    }

    function playChord(seg, { when, duration = 1, velocity = .78, baseMidi = 60 } = {}) {
      const c = ensure();
      if (!c) return { stop() {} };
      const t0 = Math.max(c.currentTime, when !== undefined ? when : c.currentTime);
      const { bass, upper } = voiceChord(seg, baseMidi);
      const voices = [];
      if (bass !== null) voices.push(noteOn(bass, t0, velocity * .82));
      upper.forEach((m, i) => {
        const v = velocity * (i === upper.length - 1 ? .95 : .82);
        voices.push(noteOn(m, t0 + i * .012, v));
      });
      const releaseAt = t0 + Math.max(.1, duration - .03);
      voices.forEach((v) => { v.scheduledEnd = releaseAt; });
      // Schedule natural release at chord end while still allowing early stop/abort.
      let timer = null;
      const delayMs = Math.max(0, (releaseAt - c.currentTime - .08) * 1000);
      if (delayMs < 120) {
        voices.forEach((v) => v.stop(releaseAt));
      } else {
        timer = setTimeout(() => { voices.forEach((v) => v.stop(releaseAt)); }, delayMs);
      }
      return {
        stop(at, immediate = false) {
          if (timer) { clearTimeout(timer); timer = null; }
          voices.forEach((v) => v.stop(at, immediate));
        },
      };
    }

    function playNote(midi, { when, duration = .5, velocity = .88 } = {}) {
      const c = ensure();
      if (!c) return { stop() {} };
      const t0 = Math.max(c.currentTime, when !== undefined ? when : c.currentTime);
      const voice = noteOn(midi, t0, velocity);
      const releaseAt = t0 + Math.max(.07, duration - .02);
      let timer = null;
      const delayMs = Math.max(0, (releaseAt - c.currentTime - .08) * 1000);
      if (delayMs < 120) voice.stop(releaseAt);
      else timer = setTimeout(() => { voice.stop(releaseAt); }, delayMs);
      return {
        stop(at, immediate = false) {
          if (timer) { clearTimeout(timer); timer = null; }
          voice.stop(at, immediate);
        },
      };
    }

    function stopAll(immediate = false) {
      for (const h of [...active]) h.stop(undefined, immediate);
      active.clear();
    }

    return {
      ensure,
      noteOn,
      playNote,
      playChord,
      stopAll,
      currentTime: () => (ctx ? ctx.currentTime : 0),
    };
  }

  return { KEY_MAP, HINTS, keyForCode, identifyChord, voiceChord, eventsOf, noteEventsOf, createSynth };
});
