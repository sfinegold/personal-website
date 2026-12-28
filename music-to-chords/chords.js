/* Chord detector. No dependencies; runs in a worker, in the page, or in Node.
 *
 * sound -> spectrum on a note scale -> which notes sound (non-negative fit of
 * note templates with overtones) -> 12 pitch classes, high and low notes apart
 * -> best chord path (Viterbi), where chords prefer to change on a beat.
 */
(function (root, factory) {
  if (typeof module !== 'undefined' && module.exports) module.exports = factory();
  else root.ChordDetector = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SIZE = 8192, HOP = 2048;          // long window: separates neighbouring notes
  const NOTE_SIZE = 4096, NOTE_HOP = 1024; // medium window: tracks fast melody notes
  const FLUX_SIZE = 1024, FLUX_HOP = 512; // short window: finds beats
  const LOW = 28, HIGH = 96, NOTES = HIGH - LOW + 1;
  const PER_NOTE = 3, BINS = (HIGH - LOW + 12) * PER_NOTE;

  const QUALITIES = [
    { name: '', tones: [0, 4, 7], cost: 0 },
    { name: 'm', tones: [0, 3, 7], cost: 0 },
    { name: '7', tones: [0, 4, 7, 10], cost: .035 },
    { name: 'maj7', tones: [0, 4, 7, 11], cost: .035 },
    { name: 'm7', tones: [0, 3, 7, 10], cost: .035 },
    { name: 'dim', tones: [0, 3, 6], cost: .06 },
    { name: 'aug', tones: [0, 4, 8], cost: .08 },
    { name: 'm7b5', tones: [0, 3, 6, 10], cost: .06 },
    { name: 'sus4', tones: [0, 5, 7], cost: .05 },
    { name: 'sus2', tones: [0, 2, 7], cost: .06 },
  ];
  const STATES = [];
  for (const q of QUALITIES) for (let r = 0; r < 12; r += 1) {
    STATES.push({ root: r, quality: q.name, cost: q.cost, tones: q.tones.map((t) => (r + t) % 12), norm: 1 / Math.sqrt(q.tones.length) });
  }
  const NONE = STATES.length;

  function makeFFT(n) {
    const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2), rev = new Uint32Array(n), win = new Float64Array(n);
    const bits = Math.log2(n);
    for (let i = 0; i < n / 2; i += 1) { cos[i] = Math.cos(2 * Math.PI * i / n); sin[i] = Math.sin(2 * Math.PI * i / n); }
    for (let i = 0; i < n; i += 1) {
      let r = 0; for (let b = 0; b < bits; b += 1) r |= ((i >> b) & 1) << (bits - 1 - b);
      rev[i] = r; win[i] = .5 - .5 * Math.cos(2 * Math.PI * i / n);
    }
    const re = new Float64Array(n), im = new Float64Array(n), mag = new Float32Array(n / 2);
    return function magnitudes(x, from) {
      for (let i = 0; i < n; i += 1) { const j = rev[i]; re[i] = (x[from + j] || 0) * win[j]; im[i] = 0; }
      for (let size = 2; size <= n; size *= 2) {
        const half = size / 2, step = n / size;
        for (let i = 0; i < n; i += size) for (let j = 0, k = 0; j < half; j += 1, k += step) {
          const a = i + j, b = a + half;
          const tr = re[b] * cos[k] + im[b] * sin[k], ti = im[b] * cos[k] - re[b] * sin[k];
          re[b] = re[a] - tr; im[b] = im[a] - ti; re[a] += tr; im[a] += ti;
        }
      }
      for (let i = 0; i < n / 2; i += 1) mag[i] = Math.hypot(re[i], im[i]) * 4 / n;
      return mag;
    };
  }

  // Triangular filters that turn FFT bins into thirds of a semitone.
  function makeFilters(sr, size = SIZE) {
    const hz = sr / size, filters = [];
    for (let b = 0; b < BINS; b += 1) {
      const note = LOW - 1 + b / PER_NOTE;
      const f = 440 * 2 ** ((note - 69) / 12) / hz, width = Math.max(1, f * (2 ** (1 / 36) - 1));
      const from = Math.max(1, Math.ceil(f - width)), to = Math.min(size / 2 - 1, Math.floor(f + width)), w = [];
      for (let k = from; k <= to; k += 1) w.push(1 - Math.abs(k - f) / width);
      filters.push({ from, w });
    }
    return filters;
  }
  function applyFilters(filters, mag, out) {
    for (let b = 0; b < BINS; b += 1) {
      const { from, w } = filters[b]; let s = 0;
      for (let i = 0; i < w.length; i += 1) s += w[i] * mag[from + i];
      out[b] = s;
    }
  }

  // Take away the local average, so that hiss and boxy sound do not look like notes.
  function whiten(x, out) {
    const R = 18;
    for (let b = 0; b < BINS; b += 1) {
      const a = Math.max(0, b - R), z = Math.min(BINS - 1, b + R); let m = 0, v = 0;
      for (let i = a; i <= z; i += 1) m += x[i];
      m /= z - a + 1;
      for (let i = a; i <= z; i += 1) v += (x[i] - m) ** 2;
      const sd = Math.sqrt(v / (z - a + 1));
      out[b] = x[b] > m ? (x[b] - m) / (sd ** .6 + 1e-6) : 0;
    }
  }

  // What each note looks like after the same filters, with overtones.
  function makeTemplates(sr, filters, cents, size = SIZE) {
    const hz = sr / size, templates = [], mag = new Float32Array(size / 2), raw = new Float32Array(BINS);
    for (let n = 0; n < NOTES; n += 1) {
      mag.fill(0);
      const f0 = 440 * 2 ** ((LOW + n + cents / 100 - 69) / 12) / hz;
      for (let h = 1; h <= 10; h += 1) {
        const f = f0 * h, a = .72 ** (h - 1);
        for (let k = Math.max(1, Math.ceil(f - 2)); k <= f + 2 && k < size / 2; k += 1) {
          const d = Math.abs(k - f);
          mag[k] += a * (d < 1e-6 ? 1 : Math.abs(d - 1) < 1e-6 ? .5 : Math.abs(Math.sin(Math.PI * d) / (Math.PI * d * (1 - d * d))));
        }
      }
      applyFilters(filters, mag, raw);
      const t = new Float32Array(BINS); let e = 0;
      for (let b = 0; b < BINS; b += 1) e += raw[b] * raw[b];
      for (let b = 0; b < BINS; b += 1) t[b] = raw[b] / Math.sqrt(e);
      templates.push(t);
    }
    const gram = new Float32Array(NOTES * NOTES);
    for (let i = 0; i < NOTES; i += 1) for (let j = 0; j <= i; j += 1) {
      let s = 0; for (let b = 0; b < BINS; b += 1) s += templates[i][b] * templates[j][b];
      gram[i * NOTES + j] = gram[j * NOTES + i] = s;
    }
    return { templates, gram };
  }

  // Position of a time on the beat grid; the grid goes on at both ends.
  function beatAt(times, period, t) {
    const last = times.length - 1;
    if (t <= times[0]) return (t - times[0]) / period;
    if (t >= times[last]) return last + (t - times[last]) / period;
    let lo = 0, hi = last; while (hi - lo > 1) { const m = (lo + hi) >> 1; if (times[m] <= t) lo = m; else hi = m; }
    return lo + (t - times[lo]) / (times[hi] - times[lo]);
  }
  function timeAt(times, period, beat) {
    const last = times.length - 1;
    if (beat <= 0) return times[0] + beat * period; if (beat >= last) return times[last] + (beat - last) * period;
    const i = Math.floor(beat); return times[i] + (beat - i) * (times[i + 1] - times[i]);
  }

  function median(values) { const v = Array.from(values).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : 0; }

  class Analyzer {
    constructor(sampleRate) {
      // Halve the rate until it is near 22 kHz; chords need nothing above that.
      this.factor = 1; while (sampleRate / this.factor > 32000) this.factor *= 2;
      this.sr = sampleRate / this.factor;
      const taps = this.factor * 16 + 1; this.fir = new Float32Array(taps); let sum = 0;
      for (let i = 0; i < taps; i += 1) {
        const x = i - (taps - 1) / 2, c = .9 / this.factor;
        this.fir[i] = (x === 0 ? c : Math.sin(Math.PI * c * x) / (Math.PI * x)) * (.54 - .46 * Math.cos(2 * Math.PI * i / (taps - 1)));
        sum += this.fir[i];
      }
      for (let i = 0; i < taps; i += 1) this.fir[i] /= sum;
      this.tail = new Float32Array(0); this.audio = new Float32Array(1 << 18); this.length = 0;
      this.filters = makeFilters(this.sr); this.fft = makeFFT(SIZE); this.fluxFFT = makeFFT(FLUX_SIZE);
      this.noteFilters = makeFilters(this.sr, NOTE_SIZE); this.noteFFT = makeFFT(NOTE_SIZE);
      this.spectra = []; this.levels = []; this.flux = []; this.last = null; this.tuneRe = 0; this.tuneIm = 0;
      this.noteSpectra = []; this.noteLevels = []; this.noteSets = {}; this.noteActive = []; this.noteCents = null;
      this.sets = {}; this.active = []; this.steady = []; this.cents = null;
    }

    push(chunk) {
      let x = chunk;
      if (this.factor > 1) {
        const all = new Float32Array(this.tail.length + chunk.length); all.set(this.tail); all.set(chunk, this.tail.length);
        const F = this.factor, T = this.fir.length, n = Math.max(0, Math.floor((all.length - T) / F) + 1);
        x = new Float32Array(n);
        for (let i = 0; i < n; i += 1) { let s = 0; for (let k = 0, j = i * F; k < T; k += 1, j += 1) s += all[j] * this.fir[k]; x[i] = s; }
        this.tail = all.slice(n * F);
      }
      if (this.length + x.length > this.audio.length) {
        const bigger = new Float32Array(Math.max(this.audio.length * 2, this.length + x.length)); bigger.set(this.audio.subarray(0, this.length)); this.audio = bigger;
      }
      this.audio.set(x, this.length); this.length += x.length;
      // Frame i is centred on i * HOP.
      while (this.spectra.length * HOP + SIZE / 2 <= this.length) this.frame(this.spectra.length * HOP - SIZE / 2);
      while (this.noteSpectra.length * NOTE_HOP + NOTE_SIZE / 2 <= this.length) this.noteFrame(this.noteSpectra.length * NOTE_HOP - NOTE_SIZE / 2);
      while (this.flux.length * FLUX_HOP + FLUX_SIZE <= this.length) this.beatFrame(this.flux.length * FLUX_HOP);
    }

    // No more sound will come: also use the last half window.
    end() {
      while (this.spectra.length * HOP < this.length) this.frame(this.spectra.length * HOP - SIZE / 2);
      while (this.noteSpectra.length * NOTE_HOP < this.length) this.noteFrame(this.noteSpectra.length * NOTE_HOP - NOTE_SIZE / 2);
    }

    frame(from) {
      const mag = this.fft(this.audio, from), raw = new Float32Array(BINS);
      applyFilters(this.filters, mag, raw);
      // Loudness of the strongest partial: hiss spreads over all bins, so it stays small here.
      let top = 0; for (let b = 0; b < BINS; b += 1) top = Math.max(top, raw[b]);
      this.levels.push(top);
      const w = new Float32Array(BINS); whiten(raw, w); this.spectra.push(w);
      // Tuning: the angle of energy across the three bins of each semitone.
      for (let b = 30; b < BINS - 30; b += 1) {
        const angle = 2 * Math.PI * (b % PER_NOTE) / PER_NOTE; this.tuneRe += w[b] * Math.cos(angle); this.tuneIm += w[b] * Math.sin(angle);
      }
    }

    beatFrame(from) {
      const mag = this.fluxFFT(this.audio, from), now = new Float32Array(mag.length); let s = 0;
      for (let i = 0; i < mag.length; i += 1) { now[i] = Math.log1p(1000 * mag[i]); if (this.last) s += Math.max(0, now[i] - this.last[i]); }
      this.last = now; this.flux.push(s);
    }

    noteFrame(from) {
      const mag = this.noteFFT(this.audio, from), raw = new Float32Array(BINS);
      applyFilters(this.noteFilters, mag, raw);
      let top = 0; for (let b = 0; b < BINS; b += 1) top = Math.max(top, raw[b]);
      this.noteLevels.push(top);
      const w = new Float32Array(BINS); whiten(raw, w); this.noteSpectra.push(w);
    }

    fineNotes() {
      const cents = this.tuning();
      if (this.noteCents === null || Math.abs(cents - this.noteCents) >= 10) { this.noteCents = cents; this.noteActive = []; }
      const { templates, gram } = this.noteSets[this.noteCents] || (this.noteSets[this.noteCents] = makeTemplates(this.sr, this.noteFilters, this.noteCents, NOTE_SIZE));
      this.noteActive.length = Math.max(0, Math.min(this.noteActive.length, this.noteSpectra.length - 1));
      if (this.noteFitted !== undefined) this.noteActive.length = Math.min(this.noteActive.length, Math.max(0, this.noteFitted - 1));
      const s = new Float32Array(BINS), b = new Float32Array(NOTES), S = this.noteSpectra.length;
      for (let t = this.noteActive.length; t < S; t += 1) {
        const prev = this.noteSpectra[t > 0 ? t - 1 : 0], cur = this.noteSpectra[t], next = this.noteSpectra[t + 1 < S ? t + 1 : S - 1];
        for (let k = 0; k < BINS; k += 1) {
          const x = prev[k], y = cur[k], z = next[k];
          s[k] = x < y ? (y < z ? y : x < z ? z : x) : (x < z ? x : y < z ? z : y);
        }
        for (let n = 0; n < NOTES; n += 1) { let v = 0; const e = templates[n]; for (let k = 0; k < BINS; k += 1) v += e[k] * s[k]; b[n] = v; }
        const x = new Float32Array(NOTES); if (t) x.set(this.noteActive[t - 1]);
        for (let it = 0; it < 20; it += 1) for (let n = 0; n < NOTES; n += 1) {
          let v = b[n]; const row = n * NOTES; for (let j = 0; j < NOTES; j += 1) v -= gram[row + j] * x[j];
          x[n] = Math.max(0, x[n] + v - .02);
        }
        this.noteActive.push(x);
      }
      this.noteFitted = S;
      return this.noteActive;
    }

    transcribeNotes(segments, key, solo, onsets, beats) {
      const active = this.fineNotes(), T = active.length, dt = NOTE_HOP / this.sr, dur = this.length / this.sr;
      if (T < 2 || !key) return [];
      const sorted = Array.from(this.noteLevels).sort((a, b) => a - b), loud = sorted[Math.floor(T * .9)] || 0;
      if (loud < .0004) return [];
      const REST = NOTES, N = NOTES + 1, scale = SCALE[key.mode];
      const back = new Uint8Array(T * N);
      let score = new Float64Array(N), next = new Float64Array(N);
      score.fill(-1e6); score[REST] = 0;
      const sal = new Float32Array(NOTES), L = new Float64Array(NOTES), R = new Float64Array(NOTES);
      const argL = new Uint8Array(NOTES), argR = new Uint8Array(NOTES);
      const fluxRate = this.sr / FLUX_HOP;
      const beatFrames = new Uint8Array(T);
      if (beats && beats.times) {
        for (const bt of beats.times) {
          const i0 = Math.round(bt / dt); if (i0 >= 0 && i0 < T) beatFrames[i0] = 1;
          const iHalf = Math.round((bt + beats.period * .5) / dt); if (iHalf >= 0 && iHalf < T) beatFrames[iHalf] = 1;
        }
      }
      let segIdx = 0;
      for (let t = 0; t < T; t += 1) {
        const sec = t * dt;
        while (segIdx + 1 < segments.length && segments[segIdx].end < sec) segIdx += 1;
        const seg = segments[segIdx], hasSeg = !!(seg && seg.root >= 0);
        const a = active[t], prevA = t > 0 ? active[t - 1] : a;
        let topRaw = 0;
        for (let n = 0; n < NOTES; n += 1) if (a[n] > topRaw) topRaw = a[n];
        const fi = Math.round(sec * fluxRate);
        const onVal = onsets ? Math.max(onsets[fi - 1] || 0, onsets[fi] || 0, onsets[fi + 1] || 0) : 0;

        // Check steady ratio from neighbouring chord frames (lenient for vocal vibrato / fast melodies).
        const cf = Math.min(this.steady.length - 1, Math.max(0, Math.round(t * NOTE_HOP / HOP)));
        let stSum = 0, stN = 0;
        for (let k = Math.max(0, cf - 2); k <= Math.min(this.steady.length - 1, cf + 2); k += 1) { stSum += this.steady[k]; stN += 1; }
        const isOn = this.noteLevels[t] > loud * .05 && topRaw > .025 && (stN ? stSum / stN > .42 : true);

        let topSal = 0;
        if (isOn) {
          for (let n = 0; n < NOTES; n += 1) {
            const raw = a[n];
            if (raw < .06 * topRaw) { sal[n] = 0; continue; }
            const m = LOW + n;
            if (!solo && m > 88) { sal[n] = 0; continue; }
            let w = Math.sqrt(raw) * Math.min(1, Math.max(.15, (93 - m) / 10));
            if (!solo) {
              w *= m < 53 ? .05 : m < 65 ? .18 + .82 * ((m - 53) / 12) : 1 + .012 * Math.min(16, m - 65);
              if (raw > prevA[n] * 1.3 + .01) w *= 1.12;
              if (hasSeg && m < 67 && seg.tones.includes(m % 12)) w *= .72;
            }
            if (n >= 12 && a[n - 12] > raw * 1.3) w *= .52;
            if (n >= 19 && a[n - 19] > raw * 1.45) w *= .65;
            sal[n] = w;
            if (w > topSal) topSal = w;
          }
        } else sal.fill(0);

        const voiced = isOn && topSal > 0;
        if (voiced) {
          for (let n = 0; n < NOTES; n += 1) {
            if (sal[n] > 0) {
              const p = (LOW + n) % 12;
              sal[n] = sal[n] / topSal
                + (scale.includes((p - key.root + 12) % 12) ? .04 : 0)
                + (hasSeg && seg.tones.includes(p) ? .025 : 0);
            }
          }
        }

        const slope = solo ? .012 : .024;
        const baseChange = (solo ? (onVal > .75 ? .24 : .46) : (onVal > .85 ? .44 : .78)) * (beatFrames[t] ? .85 : 1);
        let bestNote = 0;
        for (let n = 1; n < NOTES; n += 1) if (score[n] > score[bestNote]) bestNote = n;
        L[0] = -1e9; argL[0] = 0;
        for (let n = 1; n < NOTES; n += 1) {
          if (score[n - 1] >= L[n - 1]) { L[n] = score[n - 1] - slope; argL[n] = n - 1; }
          else { L[n] = L[n - 1] - slope; argL[n] = argL[n - 1]; }
        }
        R[NOTES - 1] = -1e9; argR[NOTES - 1] = NOTES - 1;
        for (let n = NOTES - 2; n >= 0; n -= 1) {
          if (score[n + 1] >= R[n + 1]) { R[n] = score[n + 1] - slope; argR[n] = n + 1; }
          else { R[n] = R[n + 1] - slope; argR[n] = argR[n + 1]; }
        }
        const restJump = score[REST] - .26;
        const capVal = score[bestNote] - 18 * slope;

        for (let n = 0; n < NOTES; n += 1) {
          let v = score[n], src = n;
          if (t) {
            if (L[n] - baseChange > v) { v = L[n] - baseChange; src = argL[n]; }
            if (R[n] - baseChange > v) { v = R[n] - baseChange; src = argR[n]; }
            if (bestNote !== n && capVal - baseChange > v) { v = capVal - baseChange; src = bestNote; }
            if (restJump > v) { v = restJump; src = REST; }
          } else { v = 0; src = n; }
          back[t * N + n] = src;
          next[n] = v + (voiced ? sal[n] : -.45);
        }
        let vRest = score[REST], srcRest = REST;
        if (t && score[bestNote] - .28 > vRest) { vRest = score[bestNote] - .28; srcRest = bestNote; }
        back[t * N + REST] = srcRest;
        next[REST] = vRest + (voiced ? .38 : .85);
        [score, next] = [next, score];
      }

      const path = new Int16Array(T);
      let s = 0; for (let i = 1; i < N; i += 1) if (score[i] > score[s]) s = i;
      for (let t = T - 1; t >= 0; t -= 1) { path[t] = s; s = back[t * N + s]; }

      // Remove 1-frame pitch blips surrounded by another state.
      for (let t = 1; t < T - 1; t += 1) {
        if (path[t] !== path[t - 1] && path[t] !== path[t + 1] && path[t - 1] === path[t + 1]) path[t] = path[t - 1];
      }

      const rawRuns = [];
      for (let t = 0; t < T; t += 1) {
        if (!t || path[t] !== path[t - 1]) rawRuns.push({ from: t, to: t + 1, state: path[t] });
        else rawRuns[rawRuns.length - 1].to = t + 1;
      }

      // Split sustained runs when the same pitch is clearly re-attacked.
      const runs = [];
      for (const r of rawRuns) {
        if (r.state === REST) continue;
        if (r.to - r.from < 2) continue;
        let start = r.from;
        for (let t = r.from + 3; t <= r.to - 3; t += 1) {
          const fi = Math.round(t * dt * fluxRate);
          const onPeak = onsets && (onsets[fi] || 0) > 1.15 && (onsets[fi] || 0) >= (onsets[fi - 1] || 0) && (onsets[fi] || 0) >= (onsets[fi + 1] || 0);
          if (onPeak && active[Math.min(T - 1, t + 1)][r.state] > active[t - 1][r.state] * 1.32) {
            runs.push({ from: start, to: t, state: r.state });
            start = t;
            t += 2;
          }
        }
        runs.push({ from: start, to: r.to, state: r.state });
      }

      let si = 0;
      return runs.map(({ from, to, state }) => {
        const st = Math.max(0, (from - .5) * dt), en = Math.min(dur, (to - .5) * dt);
        const mid = (st + en) * .5, midi = LOW + state;
        while (si + 1 < segments.length && segments[si].end < mid) si += 1;
        const sp = spellNote(midi, segments[si], key);
        return { start: st, end: Math.max(st + .04, en), midi, name: sp.name, octave: sp.octave, label: sp.label };
      });
    }

    tuning() {
      const cents = Math.atan2(this.tuneIm, this.tuneRe) / (2 * Math.PI) * 100;
      return Math.round(cents / 10) * 10;
    }

    notes() {
      const cents = this.tuning();
      if (this.cents === null || Math.abs(cents - this.cents) >= 10) { this.cents = cents; this.active = []; }
      const { templates, gram } = this.sets[this.cents] || (this.sets[this.cents] = makeTemplates(this.sr, this.filters, this.cents));
      // The two newest frames still wait for their neighbours, so they are fitted again.
      this.active.length = Math.max(0, Math.min(this.active.length, this.spectra.length - 2));
      if (this.fitted !== undefined) this.active.length = Math.min(this.active.length, Math.max(0, this.fitted - 2));
      const s = new Float32Array(BINS), b = new Float32Array(NOTES);
      for (let t = this.active.length; t < this.spectra.length; t += 1) {
        // Median over five frames removes drum hits.
        const around = []; for (let i = Math.max(0, t - 2); i <= Math.min(this.spectra.length - 1, t + 2); i += 1) around.push(this.spectra[i]);
        for (let k = 0; k < BINS; k += 1) s[k] = median(around.map((f) => f[k]));
        // Notes stay in place from frame to frame; hiss and speech do not.
        let kept = 0, all = 0; for (let k = 0; k < BINS; k += 1) { kept += s[k]; all += this.spectra[t][k]; }
        this.steady[t] = all ? Math.min(1, kept / all) : 0;
        for (let n = 0; n < NOTES; n += 1) { let v = 0; const e = templates[n]; for (let k = 0; k < BINS; k += 1) v += e[k] * s[k]; b[n] = v; }
        const x = new Float32Array(NOTES); if (t) x.set(this.active[t - 1]);
        for (let it = 0; it < 25; it += 1) for (let n = 0; n < NOTES; n += 1) {
          let v = b[n]; const row = n * NOTES; for (let j = 0; j < NOTES; j += 1) v -= gram[row + j] * x[j];
          x[n] = Math.max(0, x[n] + v - .02);
        }
        this.active.push(x);
      }
      this.fitted = this.spectra.length;
      return this.active;
    }

    /** Onset strength over time, once per result. */
    onsets() {
      const f = this.flux, n = f.length, rate = this.sr / FLUX_HOP; if (n < rate * 4) return null;
      const on = new Float32Array(n); let run = 0; const W = Math.round(rate * .4);
      for (let i = 0; i < n + W; i += 1) { if (i < n) run += f[i]; if (i >= 2 * W) run -= f[i - 2 * W]; if (i >= W) on[i - W] = Math.max(0, f[i - W] - run / (2 * W)); }
      let sd = 0; for (const v of on) sd += v * v; sd = Math.sqrt(sd / n) || 1; for (let i = 0; i < n; i += 1) on[i] /= sd;
      return on;
    }

    /** Beat times. Chord changes, when known, decide between tempos that sound alike. */
    beats(on, changes = []) {
      if (!on) return null;
      const n = on.length, rate = this.sr / FLUX_HOP, first = Math.round(rate * 60 / 200), last = Math.round(rate * 60 / 50);
      const same = new Float32Array(last * 4 + 3);
      for (let L = first - 1; L < same.length && L < n * .7; L += 1) { let s = 0; for (let i = L; i < n; i += 1) s += on[i] * on[i - L]; same[L] = s / (n - L); }
      const near = (L) => Math.max(same[L - 1] || 0, same[L] || 0, same[L + 1] || 0), picks = [];
      for (let L = first; L <= last; L += 1) {
        // A real beat also repeats after two and four beats.
        const v = (same[L] + .7 * near(2 * L) + .7 * near(4 * L)) * Math.exp(-.5 * (Math.log2(60 * rate / L / 110) / .7) ** 2);
        picks.push({ L, v });
      }
      const peaks = picks.filter((p, i) => p.v > 0 && p.v >= (picks[i - 1] || p).v && p.v >= (picks[i + 1] || p).v).sort((a, b) => b.v - a.v).slice(0, 8);
      let best = null;
      for (const { L, v } of peaks) {
        const times = this.track(on, L); if (times.length < 4) continue;
        // The average step is finer than one hop.
        const period = (times[times.length - 1] - times[0]) / (times.length - 1); let fit = 0, bars = 0;
        if (changes.length > 1) {
          const place = changes.map((c) => beatAt(times, period, c));
          for (const x of place) fit += 1 - 4 * Math.abs(x - Math.round(x));
          fit /= place.length;
          for (const m of [3, 4]) for (let o = 0; o < m; o += 1) bars = Math.max(bars, place.filter((x) => ((Math.round(x) - o) % m + m) % m === 0).length / place.length * (m === 3 ? .9 : 1));
        }
        const score = v * (1 + fit + 1.5 * bars);
        if (!best || score > best.score) best = { times, period, score };
      }
      return best;
    }

    track(on, lag) {
      const n = on.length, score = new Float32Array(n), back = new Int32Array(n).fill(-1);
      for (let i = 0; i < n; i += 1) {
        let m = 0; for (let p = i - 2 * lag; p <= i - (lag >> 1); p += 1) if (p >= 0) { const v = score[p] - 100 * Math.log((i - p) / lag) ** 2; if (v > m) { m = v; back[i] = p; } }
        score[i] = on[i] + m;
      }
      let at = n - 1; for (let i = Math.max(0, n - lag); i < n; i += 1) if (score[i] > score[at]) at = i;
      const times = []; while (at >= 0) { times.push(at * FLUX_HOP / this.sr + FLUX_SIZE / 2 / this.sr); at = back[at]; }
      return times.reverse();
    }

    /** Chords so far: { segments: [{ start, end, root, quality, bass, tones }], key, solo }. */
    result() {
      const active = this.notes(), T = active.length, dt = HOP / this.sr;
      const empty = { segments: [], notes: [], key: null, solo: false, duration: this.length / this.sr }; if (T < 2) return empty;
      const sorted = Array.from(this.levels).sort((a, b) => a - b), loud = sorted[Math.floor(T * .9)] || 0;
      if (loud < .0004) return empty;
      const high = [], low = [], on = new Uint8Array(T), total = new Float32Array(12); let poly = 0, polyN = 0;
      for (let t = 0; t < T; t += 1) {
        const h = new Float32Array(12), l = new Float32Array(12), a = active[t]; let top = 0;
        for (let n = 0; n < NOTES; n += 1) top = Math.max(top, a[n]);
        for (let n = 0; n < NOTES; n += 1) {
          const m = LOW + n, v = Math.sqrt(a[n]); if (a[n] < .04 * top) continue;
          h[m % 12] += v * Math.min(1, Math.max(.3, (m - 40) / 12)) * Math.min(1, Math.max(.2, (92 - m) / 12));
          l[m % 12] += v * Math.min(1, Math.max(0, (58 - m) / 10));
        }
        let steady = 0, near = 0; for (let i = Math.max(0, t - 4); i <= Math.min(T - 1, t + 4); i += 1) { steady += this.steady[i]; near += 1; }
        on[t] = this.levels[t] > loud * .06 && top > 0 && steady / near > .71 ? 1 : 0;
        let e = 0, el = 0; for (let p = 0; p < 12; p += 1) { e += h[p] ** 2; el = Math.max(el, l[p]); }
        e = Math.sqrt(e) || 1; let count = 0; const hm = Math.max(...h);
        for (let p = 0; p < 12; p += 1) { if (h[p] > .5 * hm) count += 1; h[p] /= e; l[p] = el > .15 * e ? l[p] / el : 0; if (on[t]) total[p] += h[p]; }
        if (on[t]) { poly += count; polyN += 1; }
        high.push(h); low.push(l);
      }
      const thickness = polyN ? poly / polyN : 0, solo = thickness < SOLO_BELOW;
      let key = findKey(total);
      const onsets = this.onsets(), base = solo ? COST.solo : COST.change, change = new Float32Array(T);
      let beats = this.beats(onsets), path;
      for (let pass = 0; pass < 2; pass += 1) {
        // Cost to change chord at each frame: low on a beat, high between beats.
        change.fill(base * (beats ? COST.offBeat : 1));
        if (beats) for (const b of beats.times) { const i = Math.round(b / dt); if (i >= 0 && i < T) change[i] = base; }
        const bonus = STATES.map((s) => {
          const inside = s.tones.filter((p) => SCALE[key.mode].includes((p - key.root + 12) % 12)).length / s.tones.length;
          const dominant = key.mode === 'minor' && (s.root - key.root + 12) % 12 === 7 && (s.quality === '' || s.quality === '7');
          let v = -(solo ? COST.keySolo : COST.key) * (dominant ? .3 : (1 - inside) * 3) - s.cost * (solo ? 4 : 1);
          if (solo) { const d = (s.root - key.root + 12) % 12; v += d === 0 ? .06 : d === 7 || d === 5 ? .04 : 0; }
          return v;
        });
        path = this.viterbi(high, low, on, change, bonus, solo);
        const chordNotes = Float32Array.from(total, (v) => v * .5);
        path.forEach((s) => { if (s !== NONE) STATES[s].tones.forEach((p, i) => { chordNotes[p] += i ? .35 : .5; }); });
        key = findKey(chordNotes, path);
        const changes = []; for (let t = 0; t < T; t += 1) if (path[t] !== NONE && (!t || path[t] !== path[t - 1])) changes.push((t - .5) * dt);
        beats = this.beats(onsets, changes) || beats;
      }
      // A gap shorter than a second inside the music belongs to the chord before it.
      for (let t = 1, from = 0; t <= T; t += 1) if (t === T || path[t] !== path[t - 1]) {
        if (path[t - 1] === NONE && from && t < T && (t - from) * dt < 1) path.fill(path[from - 1], from, t);
        from = t;
      }
      const segments = [];
      for (let t = 0; t < T; t += 1) {
        if (!t || path[t] !== path[t - 1]) segments.push({ from: t, state: path[t] });
        segments[segments.length - 1].to = t + 1;
      }
      const out = segments.map(({ from, to, state }) => {
        const s = STATES[state], seg = { start: Math.max(0, from - .5) * dt, end: Math.min((to - .5) * dt, this.length / this.sr), root: s ? s.root : -1, quality: s ? s.quality : '', tones: s ? s.tones : [], bass: s ? s.root : -1 };
        if (s && !solo) {
          const sum = new Float32Array(12); for (let t = from; t < to; t += 1) for (let p = 0; p < 12; p += 1) sum[p] += low[t][p];
          let b = 0; for (let p = 1; p < 12; p += 1) if (sum[p] > sum[b]) b = p;
          if (s.tones.includes(b) && sum[b] > .5 * (to - from) && sum[b] > 1.3 * sum[s.root]) seg.bass = b;
        }
        return seg;
      });
      out[out.length - 1].end = this.length / this.sr;
      const detectedNotes = this.transcribeNotes(out, key, solo, onsets, beats);
      return { segments: out, notes: detectedNotes, key, solo, thickness, period: beats ? beats.period : null, beats: beats ? beats.times : [], duration: this.length / this.sr };
    }

    viterbi(high, low, on, change, bonus, solo) {
      const T = high.length, N = STATES.length + 1, back = new Uint8Array(T * N); let score = new Float64Array(N), next = new Float64Array(N);
      for (let t = 0; t < T; t += 1) {
        let best = 0; for (let s = 1; s < N; s += 1) if (score[s] > score[best]) best = s;
        const jump = score[best] - change[t];
        for (let s = 0; s < N; s += 1) {
          let v = score[s]; back[t * N + s] = s; if (t && jump > v) { v = jump; back[t * N + s] = best; }
          if (s === NONE) v += on[t] ? (solo ? .15 : COST.none) : 1.2;
          else if (on[t]) {
            const c = STATES[s]; let d = 0; for (let i = 0; i < c.tones.length; i += 1) d += high[t][c.tones[i]] * (solo && i === 0 ? 1.25 : 1);
            v += d * c.norm + bonus[s] + (solo ? 0 : COST.bass * low[t][c.root]);
          }
          next[s] = v;
        }
        [score, next] = [next, score];
      }
      const path = new Array(T); let s = 0; for (let i = 1; i < N; i += 1) if (score[i] > score[s]) s = i;
      for (let t = T - 1; t >= 0; t -= 1) { path[t] = s; s = back[t * N + s]; }
      return path;
    }
  }

  const COST = { change: 1.1, offBeat: 1.5, bass: .25, key: .04, keySolo: .08, solo: 1.8, none: .55 };
  const SOLO_BELOW = 1.45;
  const SCALE = { major: [0, 2, 4, 5, 7, 9, 11], minor: [0, 2, 3, 5, 7, 8, 10] };
  const PROFILE = {
    major: [6.35, 2.23, 3.48, 2.33, 4.38, 4.09, 2.52, 5.19, 2.39, 3.66, 2.29, 2.88],
    minor: [6.33, 2.68, 3.52, 5.38, 2.6, 3.53, 2.54, 4.75, 3.98, 2.69, 3.34, 3.17],
  };
  function findKey(chroma, path) {
    let best = null; const mean = chroma.reduce((a, b) => a + b, 0) / 12;
    const share = new Float32Array(24); let n = 0;
    if (path) path.forEach((s) => { if (s === NONE) return; n += 1; const c = STATES[s]; if (['', '7', 'maj7'].includes(c.quality)) share[c.root] += 1; else if (['m', 'm7'].includes(c.quality)) share[12 + c.root] += 1; });
    const last = path ? path.filter((s) => s !== NONE).pop() : undefined;
    for (const mode of ['major', 'minor']) {
      const p = PROFILE[mode], pm = p.reduce((a, b) => a + b, 0) / 12;
      for (let r = 0; r < 12; r += 1) {
        let xy = 0, xx = 0, yy = 0;
        for (let i = 0; i < 12; i += 1) { const x = chroma[(r + i) % 12] - mean, y = p[i] - pm; xy += x * y; xx += x * x; yy += y * y; }
        let score = xy / (Math.sqrt(xx * yy) || 1);
        if (n) { score += .5 * share[(mode === 'minor' ? 12 : 0) + r] / n; const c = STATES[last]; if (c && c.root === r && (c.quality[0] === 'm' && c.quality !== 'maj7') === (mode === 'minor')) score += .1; }
        if (!best || score > best.score) best = { root: r, mode, score };
      }
    }
    return best;
  }

  const SHARP = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B'];
  const FLAT = ['C', 'D♭', 'D', 'E♭', 'E', 'F', 'G♭', 'G', 'A♭', 'A', 'B♭', 'B'];
  const MIXED = ['C', 'C♯', 'D', 'E♭', 'E', 'F', 'F♯', 'G', 'A♭', 'A', 'B♭', 'B'];
  function noteNames(key) {
    if (!key) return MIXED;
    const major = key.mode === 'minor' ? (key.root + 3) % 12 : key.root;
    if ([7, 2, 9, 4, 11, 6].includes(major)) return SHARP;
    return [5, 10, 3, 8, 1].includes(major) ? FLAT : MIXED;
  }
  const LETTERS = 'CDEFGAB', NATURAL = [0, 2, 4, 5, 7, 9, 11];
  /** Correct note names, one for each of seg.tones: A7 has C♯, never D♭. */
  function spell(seg, key) {
    const root = noteNames(key)[seg.root], from = LETTERS.indexOf(root[0]);
    return seg.tones.map((p) => {
      const up = (p - seg.root + 12) % 12, step = up === 0 ? 0 : up === 2 ? 1 : up <= 4 ? 2 : up === 5 ? 3 : up <= 8 ? 4 : 6;
      const l = (from + step) % 7, shift = (p - NATURAL[l] + 18) % 12 - 6;
      return LETTERS[l] + (shift > 0 ? '♯'.repeat(shift) : '♭'.repeat(-shift));
    });
  }
  /** Correct note name and octave for a single MIDI pitch in context of chord and key. */
  function spellNote(midi, seg, key) {
    const pc = ((midi % 12) + 12) % 12;
    let name;
    if (seg && seg.root >= 0 && seg.tones && seg.tones.includes(pc)) {
      name = spell(seg, key)[seg.tones.indexOf(pc)];
    } else {
      name = noteNames(key)[pc];
    }
    const shift = [...name.slice(1)].reduce((n, c) => n + (c === '♯' ? 1 : c === '♭' ? -1 : 0), 0);
    const octave = Math.floor((midi - shift) / 12) - 1;
    return { name, octave, label: `${name}${octave}` };
  }
  const LABEL = { m7b5: 'm7♭5' };
  function chordName(seg, key) {
    if (seg.root < 0) return ''; const n = noteNames(key);
    return n[seg.root] + (LABEL[seg.quality] || seg.quality) + (seg.bass >= 0 && seg.bass !== seg.root ? '/' + spell(seg, key)[seg.tones.indexOf(seg.bass)] : '');
  }
  function simplify(segments) {
    const to = { 7: '', maj7: '', m7: 'm', m7b5: 'dim' }, out = [];
    for (const s of segments) {
      const quality = to[s.quality] !== undefined ? to[s.quality] : s.quality, last = out[out.length - 1];
      if (last && last.root === s.root && last.quality === quality) { last.end = s.end; continue; }
      out.push({ ...s, quality, tones: s.tones.slice(0, 3), bass: s.tones.slice(0, 3).includes(s.bass) ? s.bass : s.root });
    }
    return out;
  }
  function splitUnits(units, oddStart) {
    if (units === 5) return oddStart ? [1, 4] : [4, 1];
    if (units === 7) return oddStart ? [1, 6] : [6, 1];
    return [units];
  }
  /** Puts the chords and transcribed notes on a beat grid with bars.
   *  options: speed (.5, 1, 2), meter (3, 4), shift (beats to move the bar lines). */
  function notate(result, segments, options = {}) {
    let { beats: times, period } = result; const chords = segments.filter((s) => s.root >= 0);
    if (!chords.length) return null;
    if (!times || times.length < 4) { period = .5; times = [0, .5, 1, 1.5].map((t) => t + chords[0].start); }
    const speed = options.speed || 1;
    if (speed !== 1) {
      // A new grid over the old one, at the phase that meets most chord changes.
      let best = null; const count = Math.floor((times.length - 1) * speed);
      for (let k = 0; k < 6; k += 1) {
        const phase = k / 6; let v = 0;
        for (const c of chords) { const x = beatAt(times, period, c.start) * speed - phase; v += Math.abs(x - Math.round(x)); }
        if (!best || v < best.v - 1e-6) best = { v, phase };
      }
      const grid = []; for (let i = 0; i <= count; i += 1) grid.push(timeAt(times, period, (i + best.phase) / speed));
      times = grid; period /= speed;
    }
    const events = [];
    for (const seg of chords) {
      const from = Math.round(beatAt(times, period, seg.start)), to = Math.round(beatAt(times, period, seg.end)), last = events[events.length - 1];
      if (to <= from) continue;
      if (last && last.to > from) last.to = from;
      events.push({ from, to, seg });
    }
    if (!events.length) return null;
    // Bar lines go where chords change most, and long chords count more.
    let best = null;
    for (const meter of options.meter ? [options.meter] : [4, 3]) for (let o = 0; o < meter; o += 1) {
      let v = 0, all = 0; events.forEach((e, i) => { const w = Math.min(4, e.to - e.from) * (i ? 1 : 1.5); all += w; if (((e.from - o) % meter + meter) % meter === 0) v += w; });
      v = v / all * (meter === 3 ? .85 : 1); if (!best || v > best.v + 1e-6) best = { v, meter, o };
    }
    const { meter } = best, offset = best.o + (options.shift || 0);
    // The ring of the last chord does not need a bar of its own.
    const end = events[events.length - 1], over = ((end.to - offset) % meter + meter) % meter;
    if (over === 1 && end.to - end.from > meter / 2) end.to -= 1;

    // Quantise transcribed notes onto eighth-note (half-beat) units across the same bars.
    const noteEvents = [];
    for (const rn of result.notes || []) {
      const uFrom = Math.round(beatAt(times, period, rn.start) * 2);
      let uTo = Math.round(beatAt(times, period, rn.end) * 2);
      if (uTo <= uFrom && rn.end - rn.start >= period * .22) uTo = uFrom + 1;
      if (uTo <= uFrom) continue;
      const last = noteEvents[noteEvents.length - 1];
      if (last && last.uTo > uFrom) {
        if (uFrom > last.uFrom) last.uTo = uFrom;
        else continue;
      }
      noteEvents.push({ uFrom, uTo, note: rn });
    }

    const start = offset + Math.floor((events[0].from - offset) / meter) * meter, bars = [];
    let ne = 0;
    for (let b = start, e = 0; b < end.to; b += meter) {
      const parts = [];
      for (let at = b; at < b + meter;) {
        while (e < events.length && events[e].to <= at) e += 1;
        const now = events[e], inside = now && now.from <= at;
        const stop = Math.min(b + meter, inside ? now.to : now ? now.from : b + meter);
        parts.push({ beats: stop - at, seg: inside ? now.seg : null, tied: !!inside && now.from < at, start: timeAt(times, period, at), end: timeAt(times, period, stop) }); at = stop;
      }
      const notes = [], uStart = b * 2, uEnd = (b + meter) * 2;
      for (let u = uStart; u < uEnd;) {
        while (ne < noteEvents.length && noteEvents[ne].uTo <= u) ne += 1;
        const cur = noteEvents[ne], inside = cur && cur.uFrom <= u;
        const uStop = Math.min(uEnd, inside ? cur.uTo : cur ? cur.uFrom : uEnd);
        const pieces = splitUnits(uStop - u, ((u - uStart) & 1) === 1);
        let pos = u;
        pieces.forEach((len, idx) => {
          notes.push({
            units: len,
            beats: len / 2,
            note: inside ? cur.note : null,
            tied: !!inside && (idx > 0 || cur.uFrom < u),
            start: timeAt(times, period, pos / 2),
            end: timeAt(times, period, (pos + len) / 2),
          });
          pos += len;
        });
        u = uStop;
      }
      bars.push({ start: timeAt(times, period, b), end: timeAt(times, period, b + meter), parts, notes });
    }
    return { meter, bpm: Math.round(60 / period), hasNotes: noteEvents.length > 0, bars };
  }
  function analyze(audio, sampleRate) { const a = new Analyzer(sampleRate); a.push(audio); a.end(); return a.result(); }

  function runViterbi(high, low, on, change, bonus, solo) {
    const T = high.length, N = STATES.length + 1, back = new Uint8Array(T * N); let score = new Float64Array(N), next = new Float64Array(N);
    for (let t = 0; t < T; t += 1) {
      let best = 0; for (let s = 1; s < N; s += 1) if (score[s] > score[best]) best = s;
      const jump = score[best] - change[t];
      for (let s = 0; s < N; s += 1) {
        let v = score[s]; back[t * N + s] = s; if (t && jump > v) { v = jump; back[t * N + s] = best; }
        if (s === NONE) v += on[t] ? (solo ? .15 : COST.none) : 1.2;
        else if (on[t]) {
          const c = STATES[s]; let d = 0; for (let i = 0; i < c.tones.length; i += 1) d += high[t][c.tones[i]] * (solo && i === 0 ? 1.25 : 1);
          v += d * c.norm + bonus[s] + (solo ? 0 : COST.bass * low[t][c.root]);
        }
        next[s] = v;
      }
      [score, next] = [next, score];
    }
    const path = new Array(T); let s = 0; for (let i = 1; i < N; i += 1) if (score[i] > score[s]) s = i;
    for (let t = T - 1; t >= 0; t -= 1) { path[t] = s; s = back[t * N + s]; }
    return path;
  }

  function segmentsFromPath(path, low, dt, duration, solo) {
    const T = path.length;
    for (let t = 1, from = 0; t <= T; t += 1) if (t === T || path[t] !== path[t - 1]) {
      if (path[t - 1] === NONE && from && t < T && (t - from) * dt < 1) path.fill(path[from - 1], from, t);
      from = t;
    }
    const segments = [];
    for (let t = 0; t < T; t += 1) {
      if (!t || path[t] !== path[t - 1]) segments.push({ from: t, state: path[t] });
      segments[segments.length - 1].to = t + 1;
    }
    const out = segments.map(({ from, to, state }) => {
      const s = STATES[state], seg = { start: Math.max(0, from - .5) * dt, end: Math.min((to - .5) * dt, duration), root: s ? s.root : -1, quality: s ? s.quality : '', tones: s ? s.tones : [], bass: s ? s.root : -1 };
      if (s && !solo) {
        const sum = new Float32Array(12); for (let t = from; t < to; t += 1) for (let p = 0; p < 12; p += 1) sum[p] += low[t][p];
        let b = 0; for (let p = 1; p < 12; p += 1) if (sum[p] > sum[b]) b = p;
        if (s.tones.includes(b) && sum[b] > .5 * (to - from) && sum[b] > 1.3 * sum[s.root]) seg.bass = b;
      }
      return seg;
    });
    if (out.length) out[out.length - 1].end = duration;
    return out;
  }

  /** Clean polyphonic MIDI notes from neural transcription (Basic Pitch), removing micro-glitches and overtone ghosts. */
  function cleanPolyNotes(rawNotes) {
    const list = [];
    for (const r of rawNotes || []) {
      const start = r.startTimeSeconds !== undefined ? r.startTimeSeconds : r.start;
      const dur = r.durationSeconds !== undefined ? r.durationSeconds : (r.end - start);
      const midi = Math.round(r.pitchMidi !== undefined ? r.pitchMidi : r.midi);
      const velocity = r.amplitude !== undefined ? r.amplitude : (r.velocity !== undefined ? r.velocity : .75);
      if (!Number.isFinite(start) || !Number.isFinite(dur) || dur < .055 || velocity < .14 || midi < 21 || midi > 108) continue;
      list.push({ start: Math.max(0, start), end: Math.max(0, start) + dur, midi, velocity: Math.min(1, Math.max(.1, velocity)) });
    }
    list.sort((a, b) => a.start - b.start || b.midi - a.midi);
    // Drop quiet octave/twelfth overtone ghosts that start right alongside a stronger lower fundamental.
    const kept = [];
    for (let i = 0; i < list.length; i += 1) {
      const a = list[i];
      let ghost = false;
      for (let j = 0; j < list.length; j += 1) {
        if (i === j) continue;
        const b = list[j];
        const diff = a.midi - b.midi;
        if ((diff === 12 || diff === 19) && Math.abs(a.start - b.start) < .045 && a.velocity < b.velocity * .45 && a.end <= b.end + .1) {
          ghost = true; break;
        }
      }
      if (!ghost) kept.push(a);
    }
    // Merge micro-retriggers of the exact same pitch separated by < 35ms.
    const merged = [];
    for (const n of kept) {
      const prev = [...merged].reverse().find((m) => m.midi === n.midi);
      if (prev && n.start - prev.end < .035 && n.velocity < .38) {
        prev.end = Math.max(prev.end, n.end);
      } else {
        merged.push(n);
      }
    }
    return merged.sort((a, b) => a.start - b.start || a.midi - b.midi);
  }

  /** Extracts a clean single-voice lead melody line from polyphonic notes via skyline + continuity. */
  function selectLeadNotes(polyNotes, segments, key) {
    if (!polyNotes || !polyNotes.length) return [];
    // Count how many notes genuinely overlap another pitch.
    let overlaps = 0;
    for (let i = 0; i < polyNotes.length; i += 1) {
      const a = polyNotes[i];
      for (let j = i + 1; j < polyNotes.length && polyNotes[j].start < a.end - .04; j += 1) {
        if (polyNotes[j].midi !== a.midi && Math.min(a.end, polyNotes[j].end) - polyNotes[j].start > .06) {
          overlaps += 1; break;
        }
      }
    }
    let chosen;
    if (overlaps / polyNotes.length < .15) {
      // Already monophonic: preserve every note directly, trimming tiny micro-overlaps.
      chosen = polyNotes.map((n) => ({ ...n }));
      for (let i = 1; i < chosen.length; i += 1) {
        if (chosen[i - 1].end > chosen[i].start) chosen[i - 1].end = chosen[i].start;
      }
      chosen = chosen.filter((n) => n.end - n.start >= .05);
    } else {
      const pts = [...new Set(polyNotes.flatMap((n) => [n.start, n.end]))].sort((a, b) => a - b);
      const runs = [];
      let prevMidi = null;
      for (let k = 0; k < pts.length - 1; k += 1) {
        const t0 = pts[k], t1 = pts[k + 1];
        if (t1 - t0 < .01) continue;
        const mid = (t0 + t1) * .5;
        const pool = polyNotes.filter((n) => n.start <= mid && n.end > mid);
        if (!pool.length) { prevMidi = null; continue; }
        const hasUpper = pool.some((n) => n.midi >= 52);
        let best = null, bestScore = -1e9;
        for (const n of pool) {
          const fresh = Math.abs(n.start - t0) < .045 ? .35 : 0;
          const bassPen = hasUpper && n.midi < 52 ? -1.6 : 0;
          const cont = prevMidi !== null ? .35 - .024 * Math.min(18, Math.abs(n.midi - prevMidi)) : 0;
          const sc = (n.midi - 48) * .045 + n.velocity * 1.15 + fresh + bassPen + cont;
          if (sc > bestScore) { bestScore = sc; best = n; }
        }
        prevMidi = best.midi;
        const last = runs[runs.length - 1];
        if (last && last.src === best && Math.abs(last.end - t0) < .02) last.end = t1;
        else runs.push({ start: t0, end: t1, midi: best.midi, velocity: best.velocity, src: best });
      }
      chosen = runs.filter((r) => r.end - r.start >= .06);
    }
    let si = 0;
    return chosen.map((n) => {
      const mid = (n.start + n.end) * .5;
      while (segments && si + 1 < segments.length && segments[si].end < mid) si += 1;
      const sp = spellNote(n.midi, segments ? segments[si] : null, key);
      return { start: n.start, end: n.end, midi: n.midi, velocity: n.velocity, name: sp.name, octave: sp.octave, label: sp.label };
    });
  }

  /** Combines Spotify Basic Pitch neural frames + polyphonic notes with beat-aligned chord decoding. */
  function mergeNeural(dspResult, neural) {
    if (!dspResult) return dspResult;
    const cleaned = cleanPolyNotes(neural && neural.polyNotes);
    let segments = dspResult.segments || [], key = dspResult.key, solo = dspResult.solo;
    const frames = neural && neural.frames;
    if (frames && frames.length >= 16) {
      const G = 8, dt = G * 256 / 22050, T = Math.floor(frames.length / G);
      const high = [], low = [], on = new Uint8Array(T), total = new Float32Array(12);
      let poly = 0, polyN = 0;
      for (let t = 0; t < T; t += 1) {
        const h = new Float32Array(12), l = new Float32Array(12);
        let peak = 0;
        for (let g = 0; g < G; g += 1) {
          const fr = frames[t * G + g];
          for (let k = 0; k < fr.length; k += 1) {
            const v = fr[k];
            if (v < .08) continue;
            if (v > peak) peak = v;
            const m = 21 + k;
            const p = m % 12;
            h[p] += v * Math.min(1, Math.max(.3, (m - 40) / 12)) * Math.min(1, Math.max(.2, (92 - m) / 12)) / G;
            l[p] += v * Math.min(1, Math.max(0, (58 - m) / 10)) / G;
          }
        }
        on[t] = peak > .18 ? 1 : 0;
        let e = 0, el = 0;
        for (let p = 0; p < 12; p += 1) { e += h[p] ** 2; el = Math.max(el, l[p]); }
        e = Math.sqrt(e) || 1;
        const hm = Math.max(...h);
        let cnt = 0;
        for (let p = 0; p < 12; p += 1) {
          if (h[p] > .45 * hm && hm > 0) cnt += 1;
          h[p] /= e;
          l[p] = el > .15 * e ? l[p] / el : 0;
          if (on[t]) total[p] += h[p];
        }
        if (on[t]) { poly += cnt; polyN += 1; }
        high.push(h); low.push(l);
      }
      if (polyN > 0) {
        const nSolo = poly / polyN < SOLO_BELOW;
        let nKey = findKey(total);
        const base = nSolo ? COST.solo : COST.change, change = new Float32Array(T);
        const beatTimes = dspResult.beats || [];
        let path;
        for (let pass = 0; pass < 2; pass += 1) {
          change.fill(base * (beatTimes.length ? COST.offBeat : 1));
          for (const bt of beatTimes) { const i = Math.round(bt / dt); if (i >= 0 && i < T) change[i] = base; }
          const bonus = STATES.map((s) => {
            const inside = s.tones.filter((p) => SCALE[nKey.mode].includes((p - nKey.root + 12) % 12)).length / s.tones.length;
            const dominant = nKey.mode === 'minor' && (s.root - nKey.root + 12) % 12 === 7 && (s.quality === '' || s.quality === '7');
            let v = -(nSolo ? COST.keySolo : COST.key) * (dominant ? .3 : (1 - inside) * 3) - s.cost * (nSolo ? 4 : 1);
            if (nSolo) { const d = (s.root - nKey.root + 12) % 12; v += d === 0 ? .06 : d === 7 || d === 5 ? .04 : 0; }
            return v;
          });
          path = runViterbi(high, low, on, change, bonus, nSolo);
          const chordNotes = Float32Array.from(total, (v) => v * .5);
          path.forEach((s) => { if (s !== NONE) STATES[s].tones.forEach((p, i) => { chordNotes[p] += i ? .35 : .5; }); });
          nKey = findKey(chordNotes, path);
        }
        const nSegs = segmentsFromPath(path, low, dt, dspResult.duration, nSolo);
        if (nSegs.some((s) => s.root >= 0)) {
          segments = nSegs; key = nKey; solo = nSolo;
        }
      }
    }
    let si = 0;
    const polyNotes = cleaned.map((n) => {
      const mid = (n.start + n.end) * .5;
      while (segments && si + 1 < segments.length && segments[si].end < mid) si += 1;
      const sp = spellNote(n.midi, segments ? segments[si] : null, key);
      return { ...n, name: sp.name, octave: sp.octave, label: sp.label };
    });
    const notes = polyNotes.length ? selectLeadNotes(polyNotes, segments, key) : (dspResult.notes || []);
    return { ...dspResult, segments, key, solo, notes, polyNotes, engine: 'basic-pitch' };
  }

  return { Analyzer, analyze, chordName, noteNames, spell, spellNote, simplify, notate, cleanPolyNotes, selectLeadNotes, mergeNeural, COST };
});
