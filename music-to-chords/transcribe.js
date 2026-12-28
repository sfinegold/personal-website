/* Neural polyphonic audio-to-MIDI transcription powered by Spotify Basic Pitch
 * (@spotify/basic-pitch, Apache 2.0). Loaded lazily in the browser with no build step;
 * falls back cleanly to chords.js DSP when offline or unavailable.
 */
const Transcriber = (function () {
  'use strict';
  const MODULE_URLS = [
    'https://cdn.jsdelivr.net/npm/@spotify/basic-pitch@1.0.1/+esm',
    'https://esm.sh/@spotify/basic-pitch@1.0.1',
  ];
  const MODEL_URLS = [
    'https://cdn.jsdelivr.net/npm/@spotify/basic-pitch@1.0.1/model/model.json',
    'https://unpkg.com/@spotify/basic-pitch@1.0.1/model/model.json',
  ];
  const BP_RATE = 22050;
  let loaded = null;

  async function loadModule() {
    for (const url of MODULE_URLS) {
      try {
        const mod = await import(url);
        if (mod && mod.BasicPitch && mod.outputToNotesPoly && mod.noteFramesToTime) return mod;
      } catch (_) {}
    }
    throw new Error('basic-pitch-load');
  }

  async function ensure() {
    if (!loaded) {
      loaded = (async () => {
        const mod = await loadModule();
        let lastErr = null;
        for (const modelUrl of MODEL_URLS) {
          try {
            const bp = new mod.BasicPitch(modelUrl);
            if (bp.model) await bp.model;
            return { mod, bp };
          } catch (e) { lastErr = e; }
        }
        throw lastErr || new Error('basic-pitch-model');
      })().catch((err) => {
        loaded = null;
        throw err;
      });
    }
    return loaded;
  }

  /** Resamples mono Float32Array to an exact 22,050 Hz mono AudioBuffer with gentle gain normalisation. */
  async function to22kBuffer(mono, sampleRate) {
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    const len = Math.max(1, Math.round(mono.length * BP_RATE / sampleRate));
    const offline = new Offline(1, len, BP_RATE);
    const srcBuf = offline.createBuffer(1, mono.length, sampleRate);
    const ch = srcBuf.getChannelData(0);
    let peak = 0;
    for (let i = 0; i < mono.length; i += 1) {
      const a = Math.abs(mono[i]);
      if (a > peak) peak = a;
    }
    const gain = peak > .002 && peak < .35 ? Math.min(8, .7 / peak) : 1;
    for (let i = 0; i < mono.length; i += 1) ch[i] = Math.max(-1, Math.min(1, mono[i] * gain));
    if (sampleRate === BP_RATE) return srcBuf;
    const src = offline.createBufferSource();
    src.buffer = srcBuf;
    src.connect(offline.destination);
    src.start(0);
    return offline.startRendering();
  }

  /** Runs Spotify Basic Pitch on mono audio and returns { frames, onsets, polyNotes }, or null on failure. */
  async function run(mono, sampleRate, onProgress) {
    if (!mono || !mono.length) return null;
    try {
      const [{ mod, bp }, audioBuffer] = await Promise.all([ensure(), to22kBuffer(mono, sampleRate)]);
      const frames = [], onsets = [], contours = [];
      await bp.evaluateModel(
        audioBuffer,
        (f, o, c) => {
          frames.push(...f);
          onsets.push(...o);
          contours.push(...c);
        },
        (p) => { if (onProgress) onProgress(Math.max(0, Math.min(1, p))); },
      );
      if (!frames.length) return null;
      const decode = (onsetT, frameT) => {
        const fCopy = frames.map((r) => r.slice());
        const oCopy = onsets.map((r) => r.slice());
        const raw = mod.outputToNotesPoly(fCopy, oCopy, onsetT, frameT, 5);
        const bent = mod.addPitchBendsToNoteEvents ? mod.addPitchBendsToNoteEvents(contours, raw) : raw;
        return mod.noteFramesToTime(bent);
      };
      let polyNotes = decode(.5, .3);
      if (polyNotes.length < 3 && frames.length > 86) {
        const softer = decode(.35, .22);
        if (softer.length > polyNotes.length) polyNotes = softer;
      }
      return { frames, onsets, polyNotes };
    } catch (_) {
      return null;
    }
  }

  return { run, preload: () => ensure().catch(() => null) };
})();
