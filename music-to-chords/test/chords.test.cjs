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
