/* Draws the chords as sheet music with VexFlow (vendor/, MIT licence). */
const Sheet = (function () {
  'use strict';
  let loading = null;
  function load() {
    if (!loading) loading = new Promise((done, failed) => {
      const s = document.createElement('script'); s.src = '/music-to-chords/vendor/vexflow-bravura.js';
      s.onload = done; s.onerror = () => { loading = null; s.remove(); failed(new Error('load')); }; document.head.append(s);
    });
    return loading;
  }
  const plain = (name) => name.replace(/♯/g, '#').replace(/♭/g, 'b');
  const LENGTH = { 1: ['q', 0], 2: ['h', 0], 3: ['h', 1], 4: ['w', 0] };

  // Chord keys in the recording's octave (falling back to middle C up).
  function keysOf(seg, key) {
    const low = typeof seg.low === 'number' ? seg.low : 60 + (seg.bass >= 0 ? seg.bass : seg.root), names = ChordDetector.spell(seg, key);
    return seg.tones.map((t, i) => ({ midi: low + (t - low + 120) % 12, name: plain(names[i]) })).sort((a, b) => a.midi - b.midi)
      .map(({ midi, name }) => {
        const shift = name.slice(1).split('').reduce((n, c) => n + (c === '#' ? 1 : -1), 0);
        return `${name.toLowerCase()}/${Math.floor((midi - shift) / 12) - 1}`;
      });
  }

  function pickClef(score) {
    const lows = [];
    for (const b of score.bars) for (const p of b.parts) if (p.seg && typeof p.seg.low === 'number') lows.push(p.seg.low);
    if (!lows.length) return 'treble';
    lows.sort((a, b) => a - b);
    return lows[lows.length >> 1] < 52 ? 'bass' : 'treble';
  }

  /** Returns one { box, start, end, seg } for each chord or rest, in order. */
  function draw(host, score, key, width = host.clientWidth) {
    const V = Vex.Flow, perLine = width < 560 ? 2 : width < 860 ? 4 : 5, side = 14, H = 168, TOP = 44;
    const clef = pickClef(score), restKey = clef === 'bass' ? 'd/3' : 'b/4';
    const keyName = plain(ChordDetector.noteNames(key)[key.root]) + (key.mode === 'minor' ? 'm' : '');
    host.textContent = ''; const out = []; let before = null;
    for (let i = 0; i < score.bars.length; i += perLine) {
      const line = document.createElement('div'); host.append(line);
      const renderer = new V.Renderer(line, V.Renderer.Backends.SVG); renderer.resize(width, H);
      const ctx = renderer.getContext(), svg = line.querySelector('svg'); svg.setAttribute('viewBox', `0 0 ${width} ${H}`);
      const bars = score.bars.slice(i, i + perLine), first = new V.Stave(side, TOP, 100);
      first.addClef(clef).addKeySignature(keyName); if (!i) first.addTimeSignature(`${score.meter}/4`);
      first.setNoteStartX(first.getNoteStartX() + 8);
      // Bars with more chords are wider.
      const weight = (bar) => 1 + .5 * (bar.parts.length - 1), missing = perLine - bars.length;
      const head = first.getNoteStartX() - side, each = (width - 2 * side - head) / (bars.reduce((n, bar) => n + weight(bar), 0) + missing); let x = side, edge = 0, raised = false;
      bars.forEach((bar, b) => {
        const w = each * weight(bar) + (b ? 0 : head), stave = b ? new V.Stave(x, TOP, w) : first.setWidth(w);
        if (i + b === score.bars.length - 1) stave.setEndBarType(V.Barline.type.END);
        stave.setContext(ctx).draw();
        const notes = bar.parts.map((p) => {
          const [duration, dots] = LENGTH[p.beats];
          const n = new V.StaveNote(p.seg ? { clef, keys: keysOf(p.seg, key), duration, dots, auto_stem: true } : { clef, keys: [restKey], duration: `${duration}r`, dots });
          if (dots) V.Dot.buildAndAttach([n], { all: true });
          return n;
        });
        const voice = new V.Voice({ num_beats: score.meter, beat_value: 4 }).addTickables(notes);
        V.Accidental.applyAccidentals([voice], keyName);
        new V.Formatter().joinVoices([voice]).format([voice], w - (b ? 0 : head) - 34); voice.draw(ctx, stave);
        const starts = notes.map((n, k) => (k ? n.getAbsoluteX() - 10 : b ? x : first.getNoteStartX() - 6));
        bar.parts.forEach((p, k) => {
          const all = p.seg ? p.seg.tones.map((_, z) => z) : [];
          if (p.tied) {
            const same = before && before.line === i;
            if (!same && before) new V.StaveTie({ first_note: before.note, last_note: null, first_indices: all, last_indices: all }).setContext(before.ctx).draw();
            new V.StaveTie({ first_note: same ? before.note : null, last_note: notes[k], first_indices: all, last_indices: all }).setContext(ctx).draw();
          } else if (p.seg) {
            const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
            t.setAttribute('x', notes[k].getAbsoluteX() - 2); t.setAttribute('style', "font:700 17px Archivo,Arial,sans-serif;font-stretch:85%;fill:#17162b;stroke:none");
            t.textContent = ChordDetector.chordName(p.seg, key); svg.append(t);
            // Two long names close together: the second goes one step higher.
            const from = notes[k].getAbsoluteX() - 2; raised = from < edge + 4 && !raised; t.setAttribute('y', raised ? 15 : 33); edge = from + t.getComputedTextLength();
          }
          before = p.seg ? { note: notes[k], ctx, line: i } : null;
          const box = document.createElementNS('http://www.w3.org/2000/svg', 'rect'), right = k + 1 < starts.length ? starts[k + 1] : x + w;
          for (const [a, v] of [['x', starts[k]], ['y', 4], ['width', right - starts[k]], ['height', H - 10], ['rx', 4], ['stroke', 'none'], ['class', 'part']]) box.setAttribute(a, v);
          svg.append(box); out.push({ box, start: p.start, end: p.end, seg: p.seg });
        });
        x += w;
      });
    }
    return out;
  }
  return { load, draw };
})();
