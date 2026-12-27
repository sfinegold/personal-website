// Test tunes with known chords, and a small synthesizer that renders them.
// One chord token per bar; "A|B" splits a bar in half. Melody: "note:beats", "r" is a rest.
const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const IV = { '': [0, 4, 7], m: [0, 3, 7], dim: [0, 3, 6], aug: [0, 4, 8], 7: [0, 4, 7, 10], maj7: [0, 4, 7, 11], m7: [0, 3, 7, 10], m7b5: [0, 3, 6, 10], sus2: [0, 2, 7], sus4: [0, 5, 7] };

// set: 'tune' = used while the detector was adjusted, 'check' = only scored.
const SONGS = [
  { id: 'pop-c', set: 'tune', bpm: 100, comp: 'block', inst: 'piano', bass: 1, lead: 'flute',
    chords: 'C G Am F C G F C',
    melody: 'E5:1 G5:1 E5:1 D5:.5 C5:.5 D5:1.5 B4:.5 G4:2 C5:1 E5:1 A5:1 G5:.5 E5:.5 F5:2 A4:1 C5:1 E5:1.5 D5:.5 C5:1 G5:1 B4:1 D5:1 G5:2 A5:1 G5:.5 F5:.5 C5:1 D5:1 C5:4' },
  { id: 'folk-g', set: 'tune', bpm: 92, comp: 'arp', inst: 'guitar', lead: 'violin',
    chords: 'G D Em C G D C G',
    melody: 'B4:1 D5:2 B4:1 A4:3 F#4:1 G4:1 B4:1 E5:2 E5:1 D5:1 C5:2 D5:2 B4:1 G4:1 A4:2 D5:2 C5:1 B4:1 G4:1 E4:1 G4:4' },
  { id: 'jazz-c', set: 'tune', bpm: 126, comp: 'block', inst: 'piano', bass: 1, drums: 1, lead: 'violin',
    chords: 'Dm7 G7 Cmaj7 Am7 Dm7 G7 Cmaj7 Cmaj7',
    melody: 'F5:1 A5:.5 G5:.5 F5:1 D5:1 B4:1 D5:.5 F5:.5 E5:1 D5:1 E5:2 G5:1 B4:1 C5:3 E5:1 A5:1 F5:1 D5:1 C5:1 B4:1 G4:1 F5:1 D5:1 E5:4 r:4' },
  { id: 'house-am', set: 'tune', bpm: 122, comp: 'pad', inst: 'organ', bass: 1, drums: 1, lead: 'piano',
    chords: 'Am F C G Am F Em Am',
    melody: 'A4:1 C5:.5 E5:1.5 C5:1 A4:1 C5:.5 F5:1.5 E5:1 G4:1 C5:.5 E5:1.5 G5:1 D5:2 B4:2 E5:2 C5:2 A4:2 F4:2 G4:1 B4:1 E5:1 D5:1 A4:4' },
  { id: 'minor-dm', set: 'tune', bpm: 84, comp: 'arp', inst: 'piano', bass: 1,
    chords: 'Dm Gm A7 Dm Bb C F A7 Dm Dm',
    melody: 'D5:2 F5:1 E5:1 D5:1.5 Bb4:.5 G4:2 C#5:1 E5:1 G5:1 E5:1 F5:3 D5:1 D5:1 F5:1 Bb5:2 G5:1 E5:1 C5:2 A4:1 C5:1 F5:2 E5:1 C#5:1 A4:2 D5:4 r:4', lead: 'piano' },
  { id: 'melody-c', set: 'tune', bpm: 104, solo: 1, lead: 'piano',
    chords: 'C F G C Am Dm G C',
    melody: 'C5:1 E5:1 G5:1 E5:1 F5:1 A5:1 G5:.5 F5:.5 C5:1 D5:1 B4:1 G4:1 D5:1 E5:2 C5:2 A4:1 C5:1 E5:1 C5:1 D5:1 F5:1 A5:1 F5:1 G5:1 F5:.5 D5:.5 B4:1 D5:1 C5:4' },
  { id: 'melody-am', set: 'tune', bpm: 88, solo: 1, lead: 'flute',
    chords: 'Am Dm G C F Dm E Am',
    melody: 'A4:1 C5:1 E5:1.5 C5:.5 D5:1 F5:1 A5:1 F5:1 G5:1.5 D5:.5 B4:1 D5:1 E5:1 G5:1 C5:2 F5:1 A5:1 C5:1 F5:1 D5:1 A4:1 F5:2 E5:1 B4:1 G#4:1 B4:1 A4:4' },
  { id: 'melody-d', set: 'tune', bpm: 116, solo: 1, lead: 'violin',
    chords: 'D A Bm G D G A D',
    melody: 'F#5:1 D5:1 A4:1 D5:1 E5:1 C#5:1 A4:1 E5:1 F#5:1 D5:1 B4:1 D5:1 G5:1.5 D5:.5 B4:1 G4:1 A4:1 D5:1 F#5:1 A5:1 G5:1 B5:1 G5:1 D5:1 E5:1 A5:1 C#5:1 E5:1 D5:4' },

  { id: 'ballad-eb', set: 'check', bpm: 72, comp: 'block', inst: 'piano', bass: 1, lead: 'violin',
    chords: 'Eb Bb/D Cm Ab Eb/G Fm Bb Eb',
    melody: 'G4:1 Bb4:1 Eb5:1.5 D5:.5 D5:1 F5:1 Bb4:2 Eb5:1 D5:.5 C5:.5 G4:2 C5:1 Eb5:1 Ab4:2 Bb4:1 Eb5:1 G5:2 Ab5:1 F5:1 C5:2 D5:1 Bb4:1 F5:1 D5:1 Eb5:4' },
  { id: 'rock-em', set: 'check', bpm: 138, comp: 'strum', inst: 'guitar', bass: 1, drums: 1, lead: 'organ',
    chords: 'Em C G D Em C D Em',
    melody: 'E5:1 G5:.5 E5:1.5 D5:1 E5:1 C5:.5 G4:2.5 B4:1 D5:1 G5:1 D5:1 F#5:2 A5:1 D5:1 G5:1 B5:.5 G5:1.5 E5:1 E5:1 G5:1 C5:2 A4:1 D5:1 F#5:1 D5:1 E5:4' },
  { id: 'waltz-bm', set: 'check', bpm: 132, meter: 3, comp: 'waltz', inst: 'piano', lead: 'flute',
    chords: 'Bm Bm F#7 Bm G A D F#7 Bm Bm',
    melody: 'F#5:2 D5:1 B4:3 E5:1 C#5:1 A#4:1 B4:3 D5:1 G5:1 B5:1 A5:1 E5:1 C#5:1 D5:2 F#5:1 E5:1 C#5:1 F#4:1 B4:3 r:3' },
  { id: 'deep-f#m', set: 'check', bpm: 124, comp: 'stab', inst: 'organ', bass: 1, drums: 1,
    chords: 'F#m7 F#m7 Bm7 Bm7 Dmaj7 E C#m7 F#m7' },
  { id: 'fast-f', set: 'check', bpm: 96, comp: 'block', inst: 'guitar', bass: 1, lead: 'flute',
    chords: 'F|C Dm|Bb Gm|C F|C Dm|Am Bb|F Gm|C F',
    melody: 'A5:1 F5:1 G5:1 E5:1 F5:1 D5:1 D5:1 F5:1 G5:1 Bb5:1 G5:1 E5:1 F5:2 E5:2 D5:1 A5:1 C5:2 D5:1 F5:1 A5:1 C5:1 Bb4:1 D5:1 E5:1 G5:1 F5:4' },
  { id: 'melody-g', set: 'check', bpm: 96, solo: 1, lead: 'violin',
    chords: 'G Em C D G C D G',
    melody: 'G4:1 B4:1 D5:1.5 B4:.5 E5:1 G5:1 E5:1 B4:1 C5:1 E5:1 G5:1 E5:1 D5:1 F#5:1 A5:1 F#5:1 G5:2 D5:1 B4:1 C5:1 D5:.5 E5:.5 G5:2 F#5:1 D5:1 A4:1 C5:1 G4:4' },
  { id: 'melody-dm', set: 'check', bpm: 80, solo: 1, lead: 'flute',
    chords: 'Dm Bb F C Dm Gm A Dm',
    melody: 'D5:1 F5:1 A5:1.5 F5:.5 D5:1 F5:1 Bb5:2 A5:1 F5:1 C5:2 G5:1 E5:1 C5:1 E5:1 F5:1 A5:1 F5:1 D5:1 Bb5:1 G5:1 D5:1 G5:1 E5:1 C#5:1 A5:1 E5:1 D5:4' },
];

const pc = (n) => (PC[n[0]] + (n[1] === '#' ? 1 : n[1] === 'b' ? -1 : 0) + 12) % 12;
const midi = (n) => { const m = n.match(/^([A-G][#b]?)(\d)$/); const p = PC[n[0]] + (n[1] === '#' ? 1 : n[1] === 'b' ? -1 : 0); return p + 12 * (Number(m[2]) + 1); };
function parse(symbol) {
  const m = symbol.match(/^([A-G][#b]?)(m7b5|maj7|m7|dim|aug|sus2|sus4|m|7)?(?:\/([A-G][#b]?))?$/);
  const root = pc(m[1]); const quality = m[2] || '';
  return { root, quality, bass: m[3] ? pc(m[3]) : root, tones: IV[quality].map((i) => (root + i) % 12) };
}

// Every note of a song: { inst, midi, t, d, gain } in seconds, plus the true chords.
function score(song) {
  const beat = 60 / song.bpm; const meter = song.meter || 4; const notes = []; const truth = []; const hits = [];
  song.chords.split(/\s+/).forEach((bar, b) => {
    const parts = bar.split('|'); const len = meter / parts.length;
    parts.forEach((symbol, p) => {
      const c = parse(symbol); const start = b * meter + p * len;
      truth.push({ start: start * beat, end: (start + len) * beat, symbol, ...c });
      if (song.solo) return;
      const low = 48 + ((c.bass + 5) % 12) - 5;
      const voiced = c.tones.map((t) => 55 + ((t - 7 + 12) % 12)).sort((x, y) => x - y);
      const put = (m, at, d, gain) => notes.push({ inst: song.inst, midi: m, t: at * beat, d: d * beat, gain });
      if (song.bass) for (let q = 0; q < len; q += 1) notes.push({ inst: 'bass', midi: low - 12, t: (start + q) * beat, d: .9 * beat, gain: .55 });
      if (song.comp === 'block') for (let q = 0; q < len; q += 1) voiced.forEach((m) => put(m, start + q, .95, .3));
      if (song.comp === 'pad') voiced.forEach((m) => put(m, start, len, .22));
      if (song.comp === 'stab') for (let q = 0; q < len; q += 1) voiced.forEach((m) => put(m, start + q + .5, .3, .3));
      if (song.comp === 'arp') { const seq = [low, voiced[0], voiced[1], voiced[2], voiced[voiced.length - 1], voiced[1]]; for (let q = 0; q < len * 2; q += 1) put(seq[q % seq.length], start + q / 2, 1.2, .4); }
      if (song.comp === 'waltz') { put(low, start, 1, .45); [1, 2].forEach((q) => voiced.forEach((m) => put(m, start + q, .8, .28))); }
      if (song.comp === 'strum') for (let q = 0; q < len * 2; q += 1) [low, ...voiced, voiced[0] + 12].forEach((m, i) => put(m, start + q / 2 + i * .025, .5, q % 2 ? .18 : .28));
    });
    if (song.drums) for (let q = 0; q < meter; q += 1) { hits.push(['kick', (b * meter + q) * beat]); if (q % 2) hits.push(['snare', (b * meter + q) * beat]); hits.push(['hat', (b * meter + q + .5) * beat]); }
  });
  let at = 0;
  if (song.melody) song.melody.split(/\s+/).forEach((token) => { const [n, d] = token.split(':'); if (n !== 'r') notes.push({ inst: song.lead, midi: midi(n), t: at * beat, d: d * beat * .95, gain: song.solo ? .6 : .38 }); at += Number(d); });
  const beats = song.chords.split(/\s+/).length * meter;
  if (song.melody && Math.abs(at - beats) > 1e-6) throw new Error(`${song.id}: melody has ${at} beats, chords have ${beats}`);
  return { notes, truth, hits, length: beats * beat + 1.5 };
}

function random(seed) { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2147483648 - 1; }; }
const TONE = { piano: [[1, .5, .35, .2, .12, .08, .05], 1.6], guitar: [[1, .8, .5, .35, .25, .12, .1], 2.2], organ: [[1, .7, .5, .35, .1, .2], 0], flute: [[1, .35, .12, .05], 0], violin: [[1, .7, .55, .4, .3, .2, .15, .1], 0], bass: [[1, .6, .3, .15], 1.2] };
function tone(inst, m, d, sr) {
  const [partials, decay] = TONE[inst]; const n = Math.floor((d + .25) * sr); const out = new Float32Array(n); const f = 440 * 2 ** ((m - 69) / 12);
  partials.forEach((a, i) => { const k = i + 1; const w = 2 * Math.PI * f * k * Math.sqrt(1 + (decay ? .0003 : 0) * k * k) / sr; if (w > 3) return; for (let j = 0; j < n; j += 1) out[j] += a * Math.sin(w * j + k) * Math.exp(-decay * (1 + .4 * i) * j / sr); });
  for (let j = 0; j < n; j += 1) { const t = j / sr; out[j] *= .4 * Math.min(1, t / .008) * (t > d ? Math.exp(-(t - d) / .06) : 1); }
  return out;
}

// phone: small-speaker, room and hiss, as a phone microphone would hear it.
function render(song, { sr = 44100, sample = tone, phone = false, cents = 0 } = {}) {
  const s = score(song); let x = new Float32Array(Math.ceil(s.length * sr)); const rnd = random(7);
  const add = (y, t, g) => { const o = Math.round(t * sr); for (let i = 0; i < y.length && o + i < x.length; i += 1) x[o + i] += y[i] * g; };
  s.notes.forEach((n) => add(sample(n.inst, n.midi + cents / 100, n.d, sr), n.t, n.gain));
  s.hits.forEach(([kind, t]) => {
    const n = Math.floor(sr * (kind === 'kick' ? .3 : kind === 'snare' ? .18 : .05)); const y = new Float32Array(n); let last = 0;
    for (let i = 0; i < n; i += 1) { const u = i / sr; if (kind === 'kick') y[i] = Math.sin(2 * Math.PI * (48 * u + 4 * (1 - Math.exp(-u * 28)))) * Math.exp(-u * 10); else { const r = rnd(); y[i] = (r - last * (kind === 'hat' ? 1 : .3)) * Math.exp(-u * (kind === 'hat' ? 60 : 22)) * .4; last = r; } }
    add(y, t, kind === 'hat' ? .25 : .7);
  });
  if (phone) {
    const y = new Float32Array(x.length); const a = 1 - Math.exp(-2 * Math.PI * 220 / sr); let lp = 0; let lp2 = 0;
    for (let i = 0; i < x.length; i += 1) { lp += a * (x[i] - lp); const h = x[i] - lp; lp2 += a * (h - lp2); y[i] = h - lp2; }
    [[.013, .5], [.029, .42], [.047, .36], [.083, .3], [.131, .22], [.21, .15]].forEach(([d, g]) => { const o = Math.round(d * sr); for (let i = y.length - 1; i >= o; i -= 1) y[i] += y[i - o] * g * .6; });
    let e = 0; for (const v of y) e += v * v; const hiss = Math.sqrt(e / y.length) * .18;
    for (let i = 0; i < y.length; i += 1) y[i] += rnd() * hiss; x = y;
  }
  let peak = 0; for (const v of x) peak = Math.max(peak, Math.abs(v)); for (let i = 0; i < x.length; i += 1) x[i] *= .8 / peak;
  return { audio: x, sr, truth: s.truth };
}

// Share of the time with the right root + major/minor family, and with the exact chord.
const FAMILY = { '': 'M', 7: 'M', maj7: 'M', aug: 'M', m: 'm', m7: 'm', dim: 'm', m7b5: 'm', sus2: 's', sus4: 's' };
function grade(truth, found) {
  let total = 0; let family = 0; let exact = 0; let root = 0; let bass = 0;
  for (let t = truth[0].start + .025; t < truth[truth.length - 1].end; t += .05) {
    const a = truth.find((c) => t >= c.start && t < c.end); const b = found.find((c) => t >= c.start && t < c.end);
    if (!a) continue; total += 1; if (!b || b.root == null || b.root < 0 || a.root !== b.root) continue; root += 1;
    if (FAMILY[a.quality] === FAMILY[b.quality]) family += 1; if (a.quality === b.quality) exact += 1; if (a.bass === b.bass) bass += 1;
  }
  return { root: root / total, family: family / total, exact: exact / total, bass: bass / total };
}
module.exports = { SONGS, render, grade, parse, score, IV };
