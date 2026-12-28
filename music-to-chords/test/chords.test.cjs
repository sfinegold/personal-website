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
  const { spell, spellNote } = require('../chords.js');
  assert.deepStrictEqual(spell({ root: 9, tones: [9, 1, 4, 7] }, { root: 2, mode: 'minor' }), ['A', 'C♯', 'E', 'G']);
  assert.deepStrictEqual(spell({ root: 3, tones: [3, 6, 10] }, { root: 7, mode: 'minor' }), ['E♭', 'G♭', 'B♭']);
  assert.strictEqual(spellNote(68, { root: 4, quality: '', tones: [4, 8, 11] }, { root: 9, mode: 'minor' }).label, 'G♯4');
  assert.strictEqual(spellNote(70, { root: 10, quality: '', tones: [10, 2, 5] }, { root: 2, mode: 'minor' }).label, 'B♭4');
});
test('transcribes melody notes alongside chords and quantises bars cleanly', () => {
  const { notate } = require('../chords.js');
  const { score: songScore } = require('./songs.cjs');
  const VALID_UNITS = new Set([1, 2, 3, 4, 6, 8]);
  for (const id of ['melody-c', 'melody-am', 'pop-c', 'folk-g', 'waltz-bm']) {
    const song = SONGS.find((s) => s.id === id);
    const { audio, sr } = render(song);
    const r = analyze(audio, sr);
    assert.ok(r.notes.length > 15, `${id}: expected transcribed notes, got ${r.notes.length}`);
    const sc = songScore(song);
    const melCount = song.melody.trim().split(/\s+/).filter((t) => !t.startsWith('r:')).length;
    const mel = sc.notes.slice(-melCount);
    let hit = 0, total = 0;
    for (const gt of mel) {
      for (let t = gt.t + gt.d * .25; t < gt.t + gt.d * .8; t += .05) {
        const found = r.notes.find((fn) => t >= fn.start && t < fn.end);
        total += 1;
        if (found && found.midi === gt.midi) hit += 1;
      }
    }
    const minAcc = song.solo ? .95 : .9;
    assert.ok(hit / total >= minAcc, `${id}: note accuracy ${Math.round(hit / total * 100)}%`);
    const n = notate(r, r.segments);
    assert.ok(n.hasNotes);
    for (const bar of n.bars) {
      assert.strictEqual(bar.notes.reduce((sum, x) => sum + x.units, 0), n.meter * 2);
      assert.ok(bar.notes.every((x) => VALID_UNITS.has(x.units)));
    }
  }
});
test('mergeNeural decodes chords and lead melody from Basic Pitch frames and polyphonic notes', () => {
  const { cleanPolyNotes, selectLeadNotes, mergeNeural } = require('../chords.js');
  // 1. cleanPolyNotes drops glitches and quiet octave overtone ghosts
  const cleaned = cleanPolyNotes([
    { startTimeSeconds: 0, durationSeconds: .03, pitchMidi: 60, amplitude: .8 }, // too short
    { startTimeSeconds: 0, durationSeconds: .5, pitchMidi: 60, amplitude: .08 }, // too quiet
    { startTimeSeconds: 0, durationSeconds: 1.0, pitchMidi: 60, amplitude: .85 }, // C4 fundamental
    { startTimeSeconds: .01, durationSeconds: .9, pitchMidi: 72, amplitude: .25 }, // quiet C5 overtone ghost
    { startTimeSeconds: 0, durationSeconds: 1.0, pitchMidi: 64, amplitude: .75 }, // E4 real chord tone
  ]);
  assert.deepStrictEqual(cleaned.map((n) => n.midi), [60, 64]);

  // 2. selectLeadNotes picks upper melody over bass + chord accompaniment
  const poly = [
    { start: 0, end: 2, midi: 48, velocity: .8 }, // C3 bass
    { start: 0, end: 2, midi: 60, velocity: .6 }, // C4 chord
    { start: 0, end: 1, midi: 76, velocity: .85 }, // E5 melody
    { start: 1, end: 2, midi: 79, velocity: .85 }, // G5 melody
  ];
  const lead = selectLeadNotes(poly, [{ start: 0, end: 2, root: 0, quality: '', tones: [0, 4, 7], bass: 0 }], { root: 0, mode: 'major' });
  assert.deepStrictEqual(lead.map((n) => n.label), ['E5', 'G5']);

  // 3. mergeNeural decodes C -> Am -> F -> G from 88-key Basic Pitch neural frames
  const fps = 22050 / 256; // ~86.13 Hz
  const prog = [
    [48, 60, 64, 67, 76], // C
    [45, 57, 60, 64, 72], // Am
    [41, 53, 57, 60, 69], // F
    [43, 55, 59, 62, 71], // G
  ];
  const frames = [];
  const polyNotes = [];
  prog.forEach((midis, bar) => {
    const startSec = bar * 2;
    midis.forEach((m) => polyNotes.push({ startTimeSeconds: startSec, durationSeconds: 1.9, pitchMidi: m, amplitude: .8 }));
    for (let f = 0; f < Math.round(2 * fps); f += 1) {
      const row = new Float32Array(88);
      midis.forEach((m) => { row[m - 21] = .85; });
      frames.push(row);
    }
  });
  const dspStub = {
    duration: 8, solo: false, beats: [0, .5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 4.5, 5, 5.5, 6, 6.5, 7, 7.5],
    period: .5, key: { root: 0, mode: 'major' }, segments: [], notes: [],
  };
  const merged = mergeNeural(dspStub, { frames, onsets: [], polyNotes });
  assert.strictEqual(merged.engine, 'basic-pitch');
  assert.deepStrictEqual(merged.segments.filter((s) => s.root >= 0).map((s) => chordName(s, merged.key)), ['C', 'Am', 'F', 'G']);
  assert.deepStrictEqual(merged.notes.map((n) => n.label), ['E5', 'C5', 'A4', 'B4']);
  assert.strictEqual(merged.polyNotes.length, 20);
});
