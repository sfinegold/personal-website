/* Draws the transcribed notes and chords as sheet music with VexFlow (vendor/, MIT licence). */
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
  const UNIT_LENGTH = { 1: ['8', 0], 2: ['q', 0], 3: ['q', 1], 4: ['h', 0], 6: ['h', 1], 8: ['w', 0] };

  // Chord voicing keys: lowest note first, from middle C up.
  function keysOf(seg, key) {
    const low = 60 + (seg.bass >= 0 ? seg.bass : seg.root), names = ChordDetector.spell(seg, key);
    return seg.tones.map((t, i) => ({ midi: low + (t - low + 120) % 12, name: plain(names[i]) })).sort((a, b) => a.midi - b.midi)
      .map(({ midi, name }) => {
        const shift = name.slice(1).split('').reduce((n, c) => n + (c === '#' ? 1 : -1), 0);
        return `${name.toLowerCase()}/${Math.floor((midi - shift) / 12) - 1}`;
      });
  }

  function noteKey(note) {
    return `${plain(note.name).toLowerCase()}/${note.octave}`;
  }

  function pickClef(score) {
    const midis = [];
    for (const b of score.bars) for (const n of b.notes || []) if (n.note) midis.push(n.note.midi);
    if (!midis.length) return 'treble';
    midis.sort((a, b) => a - b);
    return midis[midis.length >> 1] < 55 ? 'bass' : 'treble';
  }

  /** Returns one { box, start, end, seg, note } for each note/chord or rest, in order. */
  function draw(host, score, key, width = host.clientWidth, showNotes = true) {
    const V = Vex.Flow;
    const useNotes = !!(showNotes && score.hasNotes && score.bars.some((b) => b.notes && b.notes.some((n) => n.note)));
    const clef = useNotes ? pickClef(score) : 'treble';
    const restKey = clef === 'bass' ? 'd/3' : 'b/4';
    const perLine = width < 560 ? 2 : useNotes ? 4 : width < 860 ? 4 : 5;
    const side = 14, H = useNotes ? 186 : 168, TOP = useNotes ? 58 : 44;
    const keyName = plain(ChordDetector.noteNames(key)[key.root]) + (key.mode === 'minor' ? 'm' : '');
    host.textContent = '';
    const out = [];
    let before = null;

    for (let i = 0; i < score.bars.length; i += perLine) {
      const line = document.createElement('div'); host.append(line);
      const renderer = new V.Renderer(line, V.Renderer.Backends.SVG); renderer.resize(width, H);
      const ctx = renderer.getContext(), svg = line.querySelector('svg'); svg.setAttribute('viewBox', `0 0 ${width} ${H}`);
      const bars = score.bars.slice(i, i + perLine), first = new V.Stave(side, TOP, 100);
      first.addClef(clef).addKeySignature(keyName); if (!i) first.addTimeSignature(`${score.meter}/4`);
      first.setNoteStartX(first.getNoteStartX() + 8);

      const weight = (bar) => useNotes
        ? 1 + .22 * Math.max(0, (bar.notes ? bar.notes.length : 1) - 2) + .25 * Math.max(0, bar.parts.length - 1)
        : 1 + .5 * (bar.parts.length - 1);
      const missing = perLine - bars.length;
      const head = first.getNoteStartX() - side;
      const each = (width - 2 * side - head) / (bars.reduce((n, bar) => n + weight(bar), 0) + missing);
      let x = side, edge = 0, raised = false;

      bars.forEach((bar, b) => {
        const w = each * weight(bar) + (b ? 0 : head), stave = b ? new V.Stave(x, TOP, w) : first.setWidth(w);
        if (i + b === score.bars.length - 1) stave.setEndBarType(V.Barline.type.END);
        stave.setContext(ctx).draw();

        if (useNotes) {
          const items = bar.notes;
          const notes = items.map((it) => {
            const [duration, dots] = UNIT_LENGTH[it.units] || ['q', 0];
            const n = new V.StaveNote(it.note
              ? { clef, keys: [noteKey(it.note)], duration, dots, auto_stem: true }
              : { clef, keys: [restKey], duration: `${duration}r`, dots });
            if (dots) V.Dot.buildAndAttach([n], { all: true });
            return n;
          });
          const voice = new V.Voice({ num_beats: score.meter, beat_value: 4 }).addTickables(notes);
          V.Accidental.applyAccidentals([voice], keyName);
          const beams = V.Beam.generateBeams(notes);
          new V.Formatter().joinVoices([voice]).format([voice], Math.max(40, w - (b ? 0 : head) - 32));
          voice.draw(ctx, stave);
          beams.forEach((bm) => bm.setContext(ctx).draw());

          // Chord symbols above the bar, aligned to matching notehead or proportional beat offset.
          const noteAreaStart = notes.length ? notes[0].getAbsoluteX() - 2 : (b ? x + 12 : first.getNoteStartX());
          const noteAreaEnd = x + w - 14;
          const barDur = Math.max(.01, bar.end - bar.start);
          bar.parts.forEach((p) => {
            if (p.tied || !p.seg || p.seg.root < 0) return;
            const matchIdx = items.findIndex((it) => Math.abs(it.start - p.start) < .03);
            const cx = matchIdx >= 0
              ? notes[matchIdx].getAbsoluteX() - 2
              : noteAreaStart + ((p.start - bar.start) / barDur) * Math.max(0, noteAreaEnd - noteAreaStart);
            const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
            t.setAttribute('x', cx);
            t.setAttribute('style', 'font:700 16.5px Archivo,Arial,sans-serif;font-stretch:85%;fill:#17162b;stroke:none');
            t.textContent = ChordDetector.chordName(p.seg, key);
            svg.append(t);
            raised = cx < edge + 4 && !raised;
            t.setAttribute('y', raised ? 14 : 30);
            edge = cx + (t.getComputedTextLength ? t.getComputedTextLength() : t.textContent.length * 9);
          });

          const starts = notes.map((n, k) => (k ? n.getAbsoluteX() - 8 : b ? x : first.getNoteStartX() - 6));
          items.forEach((it, k) => {
            if (it.tied && it.note) {
              const same = before && before.line === i;
              if (!same && before) new V.StaveTie({ first_note: before.note, last_note: null, first_indices: [0], last_indices: [0] }).setContext(before.ctx).draw();
              new V.StaveTie({ first_note: same ? before.note : null, last_note: notes[k], first_indices: [0], last_indices: [0] }).setContext(ctx).draw();
            }
            before = it.note ? { note: notes[k], ctx, line: i } : null;
            const mid = (it.start + it.end) * .5;
            const part = bar.parts.find((p) => mid >= p.start && mid < p.end) || bar.parts[bar.parts.length - 1];
            const box = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            const right = k + 1 < starts.length ? starts[k + 1] : x + w;
            for (const [a, v] of [['x', starts[k]], ['y', 4], ['width', Math.max(4, right - starts[k])], ['height', H - 10], ['rx', 4], ['stroke', 'none'], ['class', 'part']]) box.setAttribute(a, v);
            svg.append(box);
            out.push({ box, start: it.start, end: it.end, seg: part ? part.seg : null, note: it.note });
          });
        } else {
          const notes = bar.parts.map((p) => {
            const [duration, dots] = LENGTH[p.beats];
            const n = new V.StaveNote(p.seg ? { keys: keysOf(p.seg, key), duration, dots, auto_stem: true } : { keys: ['b/4'], duration: `${duration}r`, dots });
            if (dots) V.Dot.buildAndAttach([n], { all: true });
            return n;
          });
          const voice = new V.Voice({ num_beats: score.meter, beat_value: 4 }).addTickables(notes);
          V.Accidental.applyAccidentals([voice], keyName);
          new V.Formatter().joinVoices([voice]).format([voice], w - (b ? 0 : head) - 34);
          voice.draw(ctx, stave);
          const starts = notes.map((n, k) => (k ? n.getAbsoluteX() - 10 : b ? x : first.getNoteStartX() - 6));
          bar.parts.forEach((p, k) => {
            const all = p.seg ? p.seg.tones.map((_, z) => z) : [];
            if (p.tied) {
              const same = before && before.line === i;
              if (!same && before) new V.StaveTie({ first_note: before.note, last_note: null, first_indices: all, last_indices: all }).setContext(before.ctx).draw();
              new V.StaveTie({ first_note: same ? before.note : null, last_note: notes[k], first_indices: all, last_indices: all }).setContext(ctx).draw();
            } else if (p.seg) {
              const t = document.createElementNS('http://www.w3.org/2000/svg', 'text');
              t.setAttribute('x', notes[k].getAbsoluteX() - 2);
              t.setAttribute('style', 'font:700 17px Archivo,Arial,sans-serif;font-stretch:85%;fill:#17162b;stroke:none');
              t.textContent = ChordDetector.chordName(p.seg, key);
              svg.append(t);
              const from = notes[k].getAbsoluteX() - 2;
              raised = from < edge + 4 && !raised;
              t.setAttribute('y', raised ? 15 : 33);
              edge = from + (t.getComputedTextLength ? t.getComputedTextLength() : t.textContent.length * 9);
            }
            before = p.seg ? { note: notes[k], ctx, line: i } : null;
            const box = document.createElementNS('http://www.w3.org/2000/svg', 'rect');
            const right = k + 1 < starts.length ? starts[k + 1] : x + w;
            for (const [a, v] of [['x', starts[k]], ['y', 4], ['width', Math.max(4, right - starts[k])], ['height', H - 10], ['rx', 4], ['stroke', 'none'], ['class', 'part']]) box.setAttribute(a, v);
            svg.append(box);
            out.push({ box, start: p.start, end: p.end, seg: p.seg, note: null });
          });
        }
        x += w;
      });
    }
    return out;
  }
  return { load, draw };
})();
