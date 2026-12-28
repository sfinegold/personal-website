// node --test music-to-chords/test/chords.test.cjs
const test = require('node:test');
const assert = require('node:assert');
const { analyze, chordName } = require('../chords.js');
const { SONGS, render, grade } = require('./songs.cjs');

for (const song of SONGS) test(`${song.id}: ${song.chords}`, () => {
  const { audio, sr, truth } = render(song); const r = analyze(audio, sr); const g = grade(truth, r.segments);
  const least = song.solo ? .6 : .9; // A melody alone fits more than one chord.
  assert.ok(g.family >= least, `${Math.round(g.family * 100)}%: ${r.segments.map((s) => chordName(s, r.key) || '-').join(' ')}`);
});
test('silence and hiss give no chords', () => {
  let s = 1; const rnd = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 2147483648 - 1; };
  assert.deepStrictEqual(analyze(new Float32Array(44100 * 5), 44100).segments, []);
  assert.ok(analyze(Float32Array.from({ length: 44100 * 8 }, () => rnd() * .1), 44100).segments.every((c) => c.root < 0));
});
test('sound sent in small blocks gives the same chords', () => {
  const { Analyzer } = require('../chords.js'); const { audio, sr } = render(SONGS[0]); const a = new Analyzer(sr);
  for (let i = 0; i < audio.length; i += 4096) { a.push(audio.subarray(i, i + 4096)); if (i % (4096 * 20) === 0) a.result(); }
  a.end(); const names = (r) => r.segments.map((c) => chordName(c, r.key)).join(' ');
  assert.strictEqual(names(a.result()), names(analyze(audio, sr)));
});
test('sheet music has the right tempo, time and bars', () => {
  const { notate } = require('../chords.js');
  for (const id of ['rock-em', 'waltz-bm', 'ballad-eb']) {
    const song = SONGS.find((s) => s.id === id); const { audio, sr } = render(song); const n = notate(analyze(audio, sr), analyze(audio, sr).segments);
    assert.strictEqual(n.meter, song.meter || 4); assert.ok(Math.abs(n.bpm - song.bpm) <= 2, `${id}: ${n.bpm}`);
    assert.strictEqual(n.bars.length, song.chords.split(' ').length);
    assert.ok(n.bars.every((b) => b.parts.reduce((s, p) => s + p.beats, 0) === n.meter));
  }
});
test('notes are spelled for their chord', () => {
  const { spell } = require('../chords.js');
  assert.deepStrictEqual(spell({ root: 9, tones: [9, 1, 4, 7] }, { root: 2, mode: 'minor' }), ['A', 'C♯', 'E', 'G']);
  assert.deepStrictEqual(spell({ root: 3, tones: [3, 6, 10] }, { root: 7, mode: 'minor' }), ['E♭', 'G♭', 'B♭']);
});
test('detects chord octave from the recording and defaults ambiguous meter to 4/4', () => {
  const { notate } = require('../chords.js');
  const { voiceChord } = require('../piano.js');
  const sr = 22050;
  const makeTriad = (lowMidi) => {
    const x = new Float32Array(sr * 3);
    for (const m of [lowMidi, lowMidi + 4, lowMidi + 7]) {
      const f = 440 * 2 ** ((m - 69) / 12);
      for (let i = 0; i < x.length; i += 1) {
        x[i] += (.25 * Math.sin(2 * Math.PI * f * i / sr) + .12 * Math.sin(4 * Math.PI * f * i / sr)) * Math.exp(-i / (sr * 3));
      }
    }
    return x;
  };
  for (const expectedLow of [48, 60, 72]) {
    const r = analyze(makeTriad(expectedLow), sr);
    const seg = r.segments.find((s) => s.root >= 0);
    assert.ok(seg, `Expected chord for MIDI ${expectedLow}`);
    assert.strictEqual(seg.low, expectedLow);
    assert.strictEqual(voiceChord(seg).upper[0], expectedLow);
  }
  // Irregular/short 4/4 changes should default to 4/4, not 3/4.
  const ambig = {
    beats: Array.from({ length: 16 }, (_, i) => i * .5),
    period: .5,
  };
  const segs = [
    { start: 0, end: 1.5, root: 9, quality: 'm7', bass: 9, tones: [9, 0, 4, 7] },
    { start: 1.5, end: 3.5, root: 4, quality: 'm', bass: 4, tones: [4, 7, 11] },
    { start: 3.5, end: 5.5, root: 9, quality: 'm', bass: 9, tones: [9, 0, 4] },
  ];
  assert.strictEqual(notate(ambig, segs).meter, 4);
});
