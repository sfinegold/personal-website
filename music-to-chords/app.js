(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const { chordName, noteNames, spell, simplify, notate, mergeNeural } = ChordDetector;
  const { HINTS, keyForCode, identifyChord, eventsOf, noteEventsOf, createSynth } = Piano;
  const synth = createSynth();
  const MAX_MINUTES = 15;
  const audio = $('audio');
  let worker, job = 0, mode = 'idle'; // idle | asking | listening | working | ready
  let result = null, shown = [], live = null, at = -1, noteAt = -1, drawn = '', pendingAudio = null;
  let chordOn = new Map(), activeMelodyNote = null, shownChord = null, manualChord = null, lastIdleChord = null;
  let octaveShift = 0, idleResetTimer = null, releaseHoldTimer = null, statusTimer = null;
  let chordPlay = null, playPos = 0, preferChords = false;
  let noteButtons = [];
  const heldKeys = new Map(), downPointers = new Set();

  // ---- Colours, names and the keyboard ----
  const isMinor = (s) => ['m', 'm7', 'dim', 'm7b5'].includes(s.quality);
  function paint(el, s) {
    el.classList.toggle('major', !!s && s.root >= 0 && !isMinor(s)); el.classList.toggle('minor', !!s && s.root >= 0 && isMinor(s));
    // A minor chord sits with its relative major, three semitones up.
    if (s && s.root >= 0) el.style.setProperty('--h', ((s.root + (isMinor(s) ? 3 : 0)) * 7 % 12) * 30 + 75);
  }
  const keys = [];
  (function drawKeys() {
    const white = [0, 2, 4, 5, 7, 9, 11];
    for (let n = 0; n < 24; n += 1) {
      const i = document.createElement('i'), octave = Math.floor(n / 12), w = white.indexOf(n % 12);
      i.className = w >= 0 ? 'w' : 'b';
      if (w < 0) i.style.left = `${(octave * 7 + white.filter((x) => x < n % 12).length) / 14 * 100 - 2.15}%`;
      keys.push(i); $('keys').append(i);
    }
  })();
  function melodyKeyIndex(note) {
    if (!note || typeof note.midi !== 'number') return -1;
    if (note.midi >= 60 && note.midi < 84) return note.midi - 60;
    const pc = ((note.midi % 12) + 12) % 12;
    return note.midi < 60 ? pc : 12 + pc;
  }
  function paintKeys() {
    const counts = new Map();
    for (const h of heldKeys.values()) if (h.semi >= 0 && h.semi < 24) counts.set(h.semi, (counts.get(h.semi) || 0) + 1);
    const key = result && result.key, names = noteNames(key), manualSpell = new Map();
    if (manualChord && manualChord.root >= 0) {
      const sp = spell(manualChord, key);
      manualChord.tones.forEach((t, idx) => manualSpell.set(t, sp[idx]));
    }
    const melIdx = melodyKeyIndex(activeMelodyNote);
    keys.forEach((k, n) => {
      const isOn = chordOn.has(n), isHeld = counts.has(n), isMel = n === melIdx;
      k.classList.toggle('on', isOn);
      k.classList.toggle('melody', isMel);
      k.classList.toggle('held', isHeld);
      k.classList.toggle('hint', !isOn && !isHeld && !isMel && !!HINTS[n]);
      k.textContent = chordOn.get(n)
        || (isHeld ? (manualSpell.get(n % 12) || names[n % 12]) : '')
        || (isMel ? activeMelodyNote.name : '')
        || HINTS[n] || '';
    });
  }
  function setActiveMelodyNote(note) {
    if (activeMelodyNote === note) return;
    activeMelodyNote = note || null;
    if (mode === 'ready') $('status').textContent = activeMelodyNote ? `♪ ${activeMelodyNote.label}` : '';
    paintKeys();
  }
  function lightKeys(s, manual = false) {
    chordOn = new Map();
    const key = result && result.key;
    if (!manual && s && s.root >= 0) {
      const low = s.bass >= 0 ? s.bass : s.root, names = spell(s, key);
      s.tones.forEach((t, i) => chordOn.set(low + (t - low + 12) % 12, names[i]));
    }
    paintKeys();
  }
  const idleLabel = () => `C${4 + octaveShift}–B${5 + octaveShift}`;
  function showChord(s, words = '', manual = false) {
    const now = $('now'), key = result && result.key, hasChord = !!(s && s.root >= 0);
    const id = hasChord ? chordName(s, key) : `:${words}`;
    shownChord = hasChord ? s : null;
    if (!manual) manualChord = null;
    if (id === drawn) { lightKeys(s, manual); return; }
    drawn = id;
    paint($('stage'), s); lightKeys(s, manual);
    const isEmpty = !hasChord && !words;
    const isWords = !hasChord && !isEmpty && words.length > 2;
    now.classList.toggle('empty', isEmpty);
    now.classList.toggle('words', isWords);
    now.classList.toggle('long', hasChord && id.length > 5);
    now.textContent = '';
    if (isEmpty) { now.textContent = '—'; return; }
    if (!hasChord) { now.textContent = words; return; }
    const [head, bass] = id.split('/'), root = head.match(/^[A-G][♯♭]?/)[0], minor = head[root.length] === 'm' && !head.startsWith('maj', root.length);
    now.append(root + (minor ? 'm' : ''));
    const rest = head.slice(root.length + (minor ? 1 : 0));
    if (rest) { const e = document.createElement('sup'); e.textContent = rest; now.append(e); }
    if (bass) { const e = document.createElement('sub'); e.textContent = `/${bass}`; now.append(e); }
  }
  $('now').addEventListener('click', () => {
    if (shownChord && shownChord.root >= 0 && audio.paused && !chordPlay) synth.playChord(shownChord, { duration: 1.1 });
  });

  // ---- Interactive piano (computer keyboard A/Q rows + mouse/touch) ----
  function clearIdleTimers() {
    if (idleResetTimer) { clearTimeout(idleResetTimer); idleResetTimer = null; }
    if (releaseHoldTimer) { clearTimeout(releaseHoldTimer); releaseHoldTimer = null; }
  }
  function renderHeldNotes() {
    const midis = [...heldKeys.values()].map((h) => h.midi);
    if (!midis.length) {
      manualChord = null; paintKeys();
      idleResetTimer = setTimeout(() => {
        if (mode === 'idle' && !heldKeys.size) { lastIdleChord = null; showChord(null, ''); }
      }, 800);
      return;
    }
    const names = noteNames(null), pcs = [...new Set([...midis].sort((a, b) => a - b).map((m) => ((m % 12) + 12) % 12))];
    manualChord = null; lastIdleChord = null;
    showChord(null, pcs.map((p) => names[p]).join(' · '), true);
  }
  function updateManualStage() {
    paintKeys();
    if (mode !== 'idle') return;
    clearIdleTimers();
    const midis = [...heldKeys.values()].map((h) => h.midi);
    if (!midis.length) { renderHeldNotes(); return; }
    const chord = identifyChord(midis);
    if (chord) {
      manualChord = chord; lastIdleChord = chord;
      showChord(chord, '', true);
      return;
    }
    if (lastIdleChord && midis.every((m) => lastIdleChord.tones.includes(((m % 12) + 12) % 12))) {
      releaseHoldTimer = setTimeout(() => { if (mode === 'idle') renderHeldNotes(); }, 130);
      return;
    }
    renderHeldNotes();
  }
  function pressTrigger(id, semi) {
    if (heldKeys.has(id)) {
      const prev = heldKeys.get(id);
      if (prev.semi === semi) return;
      prev.voice.stop(); heldKeys.delete(id);
    }
    const midi = 60 + octaveShift * 12 + semi;
    const voice = synth.noteOn(midi);
    heldKeys.set(id, { semi, midi, voice });
    if ($('cleared') && !$('cleared').hidden && mode === 'idle') forget();
    updateManualStage();
  }
  function releaseTrigger(id) {
    const h = heldKeys.get(id);
    if (!h) return;
    heldKeys.delete(id);
    h.voice.stop();
    updateManualStage();
  }
  function releaseAllHeld() {
    if (!heldKeys.size) return;
    for (const h of heldKeys.values()) h.voice.stop();
    heldKeys.clear(); downPointers.clear();
    updateManualStage();
  }
  function isTextInput(el) {
    if (!el) return false;
    if (el.isContentEditable || el.tagName === 'TEXTAREA') return true;
    return el.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'file', 'range'].includes(el.type);
  }
  addEventListener('keydown', (e) => {
    if (e.metaKey || e.ctrlKey || e.altKey || isTextInput(e.target)) return;
    const mapped = keyForCode(e.code);
    if (mapped) {
      e.preventDefault();
      if (e.repeat) return;
      pressTrigger(`k:${e.code}`, mapped.semi);
      return;
    }
    if (!e.repeat && (e.code === 'KeyZ' || e.code === 'KeyX')) {
      const next = Math.max(-2, Math.min(2, octaveShift + (e.code === 'KeyX' ? 1 : -1)));
      if (next !== octaveShift) {
        octaveShift = next;
        if (mode === 'idle') {
          $('status').textContent = idleLabel();
        } else if (mode !== 'listening') {
          $('status').textContent = idleLabel();
          if (statusTimer) clearTimeout(statusTimer);
          statusTimer = setTimeout(() => { if (mode !== 'listening' && mode !== 'idle') $('status').textContent = activeMelodyNote ? `♪ ${activeMelodyNote.label}` : ''; }, 1200);
        }
      }
    }
  });
  addEventListener('keyup', (e) => { releaseTrigger(`k:${e.code}`); });
  addEventListener('blur', releaseAllHeld);
  document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAllHeld(); });

  function semiAtPoint(x, y) {
    const el = document.elementFromPoint(x, y), k = el && el.closest('#keys > i');
    return k ? keys.indexOf(k) : -1;
  }
  $('keys').addEventListener('pointerdown', (e) => {
    const k = e.target.closest('#keys > i'), semi = k ? keys.indexOf(k) : -1;
    if (semi < 0) return;
    e.preventDefault();
    try { $('keys').setPointerCapture(e.pointerId); } catch (_) {}
    downPointers.add(e.pointerId);
    pressTrigger(`p:${e.pointerId}`, semi);
  });
  $('keys').addEventListener('pointermove', (e) => {
    if (!downPointers.has(e.pointerId)) return;
    const semi = semiAtPoint(e.clientX, e.clientY);
    if (semi >= 0) pressTrigger(`p:${e.pointerId}`, semi);
    else releaseTrigger(`p:${e.pointerId}`);
  });
  const endPointer = (e) => { downPointers.delete(e.pointerId); releaseTrigger(`p:${e.pointerId}`); };
  $('keys').addEventListener('pointerup', endPointer);
  $('keys').addEventListener('pointercancel', endPointer);
  $('keys').addEventListener('lostpointercapture', endPointer);

  // ---- Chord list & Notes list ----
  const time = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
  function groupNotesByChord() {
    const notes = result && result.notes ? result.notes : [];
    const groups = [];
    let si = 0;
    for (let idx = 0; idx < notes.length; idx += 1) {
      const n = notes[idx], mid = (n.start + n.end) * .5;
      while (si + 1 < shown.length && shown[si].end <= mid) si += 1;
      const seg = shown[si] && shown[si].root >= 0 && mid >= shown[si].start - .2 ? shown[si] : null;
      const last = groups[groups.length - 1];
      if (!last || last.seg !== seg) groups.push({ seg, items: [{ note: n, idx }] });
      else last.items.push({ note: n, idx });
    }
    return groups;
  }
  function drawNotes() {
    const host = $('notes');
    if (!host) return;
    noteButtons = [];
    noteAt = -1;
    const ready = mode === 'ready', key = result && result.key;
    const groups = groupNotesByChord();
    host.textContent = '';
    groups.forEach((g) => {
      const li = document.createElement('li');
      li.className = 'note-group';
      const cb = document.createElement('button');
      cb.className = 'note-chord';
      const cname = g.seg ? chordName(g.seg, key) : '—';
      cb.textContent = cname;
      cb.disabled = !ready || !g.seg;
      if (g.seg) {
        cb.dataset.start = String(g.seg.start);
        paint(cb, g.seg);
      }
      const pills = document.createElement('div');
      pills.className = 'note-pills';
      g.items.forEach(({ note, idx }) => {
        const nb = document.createElement('button');
        nb.className = 'note-pill';
        nb.textContent = note.label;
        nb.disabled = !ready;
        nb.dataset.noteIdx = String(idx);
        nb.setAttribute('aria-label', `${note.label}, ${time(note.start)}`);
        pills.append(nb);
        noteButtons[idx] = nb;
      });
      li.append(cb, pills);
      host.append(li);
    });
  }
  function drawList() {
    const all = result ? result.segments : [];
    shown = $('simple').checked ? simplify(all) : all;
    while (shown.length && shown[0].root < 0) shown = shown.slice(1);
    while (mode !== 'listening' && shown.length && shown[shown.length - 1].root < 0) shown = shown.slice(0, -1);
    const list = $('chords'), ready = mode === 'ready';
    shown.forEach((s, i) => {
      let li = list.children[i];
      if (!li) { li = document.createElement('li'); li.append(document.createElement('button')); list.append(li); }
      const b = li.firstChild, name = chordName(s, result.key);
      li.className = s.root < 0 ? 'gap' : ''; b.textContent = name; b.disabled = !ready || s.root < 0; b.hidden = s.root < 0;
      b.setAttribute('aria-label', `${name}, ${time(s.start)}`); li.style.width = `${Math.round(Math.min(s.end - s.start, 12) * 34)}px`;
      paint(b, s);
    });
    while (list.children.length > shown.length) list.lastChild.remove();
    drawNotes();
    const hasData = shown.length > 0 || !!(result && result.notes && result.notes.length);
    $('bar').hidden = !hasData;
    if (result && result.key) $('key').textContent = `${noteNames(result.key)[result.key.root]} ${result.key.mode}`;
    syncPlayButtons();
    at = -1; drawSheet();
  }

  // ---- Sheet music & views ----
  let view = 'sheet', score = null, parts = [], timing = {}, title = '';
  function drawSheet() {
    const hasNotes = !!(result && result.notes && result.notes.length);
    const ready = mode === 'ready' && (shown.length > 0 || hasNotes);
    const reading = ready && view === 'sheet';
    const listingNotes = ready && view === 'notes';
    $('views').hidden = !ready;
    if ($('showNotes')) $('showNotes').hidden = !hasNotes;
    if ($('melodyWrap')) $('melodyWrap').hidden = !reading || !hasNotes;
    $('sheet').hidden = $('timing').hidden = $('print').hidden = !reading;
    $('chords').hidden = reading || listingNotes;
    if ($('notes')) $('notes').hidden = !listingNotes;
    $('copy').hidden = !ready;
    document.body.classList.toggle('reading', ready);
    $('showSheet').setAttribute('aria-pressed', view === 'sheet');
    $('showList').setAttribute('aria-pressed', view === 'list');
    if ($('showNotes')) $('showNotes').setAttribute('aria-pressed', view === 'notes');
    syncPlayButtons();
    parts = [];
    if (!reading) { if (chordPlay) startChords(currentTime()); return; }
    const mine = job, showMel = !$('showMelody') || $('showMelody').checked;
    Sheet.load().then(() => {
      if (mine !== job || mode !== 'ready' || view !== 'sheet') return;
      score = notate(result, shown, timing); if (!score) return;
      $('speed').replaceChildren(...[.5, 2 / 3, 1, 1.5, 2].map((v) => new Option(`${Math.round(score.bpm * v / (timing.speed || 1))} bpm`, v, false, v === (timing.speed || 1))));
      $('meterSelect').value = score.meter;
      $('shift').replaceChildren(...Array.from({ length: score.meter }, (_, i) => new Option(i ? `Bars: +${i}` : 'Bars: auto', i, false, i === (timing.shift || 0))));
      parts = Sheet.draw($('sheet'), score, result.key, undefined, showMel); at = -1;
      if (chordPlay) startChords(currentTime()); else follow();
    }).catch(() => { view = 'list'; $('note').textContent = 'The sheet music did not load. Check the connection and try again.'; $('note').hidden = false; drawList(); });
  }
  const setView = (v) => { view = v; drawList(); drawn = ''; follow(); };
  $('showSheet').addEventListener('click', () => setView('sheet'));
  $('showList').addEventListener('click', () => setView('list'));
  if ($('showNotes')) $('showNotes').addEventListener('click', () => setView('notes'));
  if ($('showMelody')) $('showMelody').addEventListener('change', () => { drawSheet(); });
  $('speed').addEventListener('change', (e) => { timing = { ...timing, speed: Number(e.target.value), meter: score.meter, shift: 0 }; drawSheet(); });
  $('meterSelect').addEventListener('change', (e) => { timing = { ...timing, meter: Number(e.target.value), shift: 0 }; drawSheet(); });
  $('shift').addEventListener('change', (e) => { timing = { ...timing, meter: score.meter, shift: Number(e.target.value) }; drawSheet(); });
  function jumpTo(start) {
    const t = Math.max(0, start) + .02;
    if (chordPlay || preferChords || !audio.src) { preferChords = true; startChords(t); }
    else { audio.currentTime = t; playPos = t; audio.play(); follow(); }
  }
  $('sheet').addEventListener('click', (e) => {
    const p = parts.find((x) => x.box === e.target); if (!p) return;
    jumpTo(p.start);
  });
  $('print').addEventListener('click', () => {
    if (!score) return; const paper = $('paper'), h = document.createElement('h2'), p = document.createElement('p'), music = document.createElement('div');
    const showMel = !$('showMelody') || $('showMelody').checked;
    h.textContent = title; p.textContent = `${$('key').textContent}, ${score.bpm} bpm`; paper.replaceChildren(h, p, music);
    Sheet.draw(music, score, result.key, 760, showMel); const was = document.title; document.title = title; window.print(); document.title = was;
  });
  let width = innerWidth; addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; drawSheet(); } });

  $('chords').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || mode !== 'ready') return;
    jumpTo(shown[[...$('chords').children].indexOf(b.parentNode)].start);
  });
  if ($('notes')) $('notes').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || mode !== 'ready') return;
    if (b.dataset && b.dataset.noteIdx !== undefined) {
      const n = result.notes[Number(b.dataset.noteIdx)];
      if (n) jumpTo(n.start);
    } else if (b.dataset && b.dataset.start !== undefined) {
      jumpTo(Number(b.dataset.start));
    }
  });

  function scrollVisible(el) {
    if (!el || (mode === 'ready' && audio.paused && !chordPlay)) return;
    const box = el.getBoundingClientRect(), top = $('stage').getBoundingClientRect().bottom, bottom = document.querySelector('.controls').getBoundingClientRect().top;
    if (box.bottom > bottom - 8 || box.top < Math.max(0, top)) el.scrollIntoView({ block: 'center' });
  }
  function mark(i) {
    if (i === at) return; const items = parts.length ? parts.map((p) => p.box) : $('chords').children;
    if (items[at]) items[at].classList.remove('at');
    at = i; const li = items[i]; if (!li) return;
    li.classList.add('at');
    if (view !== 'notes') scrollVisible(li);
  }
  function markNote(i) {
    if (i === noteAt) return;
    if (noteButtons[noteAt]) noteButtons[noteAt].classList.remove('at');
    noteAt = i;
    const btn = noteButtons[i];
    if (!btn) return;
    btn.classList.add('at');
    if (view === 'notes') scrollVisible(btn);
  }

  // ---- Playback (recording and synthesized notes / chords) ----
  function synthPlaybackKind() {
    const hasNotes = !!(result && result.notes && result.notes.length);
    const hasChords = shown.length > 0;
    if (view === 'notes' && hasNotes) return 'notes';
    const wantMelody = !$('showMelody') || $('showMelody').checked;
    if (view === 'sheet' && wantMelody && hasNotes && hasChords) return 'both';
    if (hasChords) return 'chords';
    return hasNotes ? 'notes' : 'chords';
  }
  function synthButtonLabel() {
    if (chordPlay) return 'Pause';
    const kind = synthPlaybackKind();
    return kind === 'notes' ? 'Play notes' : kind === 'both' ? 'Play score' : 'Play chords';
  }
  function currentTime() {
    if (!audio.paused) return audio.currentTime;
    if (chordPlay) return Math.min(result ? result.duration : chordPlay.endAt, Math.max(0, synth.currentTime() - chordPlay.t0));
    return playPos;
  }
  function syncPlayButtons() {
    const hasNotes = !!(result && result.notes && result.notes.length);
    const ready = mode === 'ready', hasAudio = ready && !!audio.src, hasSynth = ready && (shown.length > 0 || hasNotes);
    $('play').hidden = !hasAudio;
    $('playChords').hidden = !hasSynth;
    $('play').textContent = !audio.paused ? 'Pause' : 'Play';
    $('playChords').textContent = synthButtonLabel();
    const chordsPrimary = hasSynth && (!!chordPlay || (audio.paused && (preferChords || !hasAudio)));
    $('play').classList.toggle('primary', hasAudio && !chordsPrimary);
    $('playChords').classList.toggle('primary', chordsPrimary);
    $('listen').classList.toggle('primary', !hasAudio && !hasSynth);
  }
  function stopChords(atEnd = false) {
    if (!chordPlay) return;
    const cp = chordPlay; chordPlay = null;
    if (cp.timer) clearInterval(cp.timer);
    const pos = atEnd ? 0 : Math.min(cp.endAt, Math.max(0, synth.currentTime() - cp.t0));
    playPos = pos;
    if (!atEnd) cp.handles.forEach((h) => h.stop(undefined, true));
    if (audio.src) { try { audio.currentTime = pos; } catch (_) {} }
    syncPlayButtons();
    if (atEnd && mode === 'ready') { drawn = ''; follow(); }
  }
  function tickChords() {
    if (!chordPlay) return;
    const cp = chordPlay, now = synth.currentTime(), pos = now - cp.t0;
    while (cp.nextIdx < cp.events.length) {
      const ev = cp.events[cp.nextIdx];
      if (ev.start > pos + .14) break;
      const when = Math.max(now, cp.t0 + ev.start);
      const dur = Math.max(.08, cp.t0 + ev.end - when);
      cp.handles.push(synth.playChord(ev.seg, { when, duration: dur, velocity: cp.chordVel }));
      cp.nextIdx += 1;
    }
    while (cp.nextNoteIdx < cp.noteEvents.length) {
      const nev = cp.noteEvents[cp.nextNoteIdx];
      if (nev.start > pos + .14) break;
      const when = Math.max(now, cp.t0 + nev.start);
      const dur = Math.max(.06, cp.t0 + nev.end - when);
      const vel = nev.note.velocity ? Math.min(.95, Math.max(.35, nev.note.velocity)) : .9;
      cp.handles.push(synth.playNote(nev.note.midi, { when, duration: dur, velocity: vel }));
      cp.nextNoteIdx += 1;
    }
    const lastC = cp.events[cp.events.length - 1], lastN = cp.noteEvents[cp.noteEvents.length - 1];
    const doneC = cp.nextIdx >= cp.events.length && (!lastC || pos >= lastC.end);
    const doneN = cp.nextNoteIdx >= cp.noteEvents.length && (!lastN || pos >= lastN.end);
    if (pos >= cp.endAt || (doneC && doneN)) stopChords(true);
  }
  function startChords(fromArg) {
    if (mode !== 'ready') return;
    const kind = synthPlaybackKind();
    const useSheet = view === 'sheet';
    const events = kind === 'notes' ? [] : eventsOf(shown, score, useSheet);
    const polySrc = kind === 'notes' && result && result.polyNotes && result.polyNotes.length ? result.polyNotes : (result && result.notes);
    const noteEvents = kind === 'chords' ? [] : noteEventsOf(polySrc, score, useSheet && kind !== 'notes');
    if (!events.length && !noteEvents.length) return;
    let from = fromArg !== undefined ? Math.max(0, fromArg) : !audio.paused ? audio.currentTime : playPos;
    const maxEventEnd = Math.max(
      events.length ? events[events.length - 1].end : 0,
      noteEvents.length ? noteEvents[noteEvents.length - 1].end : 0,
    );
    const endAt = Math.max(result ? result.duration : 0, maxEventEnd);
    const firstStart = Math.min(
      events.length ? events[0].start : Infinity,
      noteEvents.length ? noteEvents[0].start : Infinity,
    );
    if (!audio.paused) audio.pause();
    if (chordPlay) {
      if (chordPlay.timer) clearInterval(chordPlay.timer);
      chordPlay.handles.forEach((h) => h.stop(undefined, true));
      chordPlay = null;
    }
    if (from >= endAt - .06 || from >= maxEventEnd - .04) from = 0;
    if (from === 0 && firstStart > .2 && firstStart < Infinity) from = firstStart;
    let nextIdx = events.findIndex((ev) => ev.end > from + .02);
    if (nextIdx < 0) nextIdx = events.length;
    let nextNoteIdx = noteEvents.findIndex((nev) => nev.end > from + .02);
    if (nextNoteIdx < 0) nextNoteIdx = noteEvents.length;
    if (nextIdx >= events.length && nextNoteIdx >= noteEvents.length) {
      from = firstStart < Infinity ? firstStart : 0;
      nextIdx = 0; nextNoteIdx = 0;
    }
    const ctx = synth.ensure();
    if (!ctx) return;
    const chordVel = events.length && noteEvents.length ? .54 : .78;
    chordPlay = { t0: ctx.currentTime - from, endAt, events, noteEvents, nextIdx, nextNoteIdx, chordVel, handles: [], timer: null };
    tickChords();
    if (chordPlay) chordPlay.timer = setInterval(tickChords, 40);
    syncPlayButtons();
    follow();
  }

  function follow() {
    if (mode !== 'ready') return;
    const notes = result && result.notes ? result.notes : [];
    if (!shown.length && !notes.length) return;
    const t = currentTime();
    let seg = null;
    if (shown.length) {
      const i = shown.findIndex((s) => t < s.end), k = i < 0 ? shown.length - 1 : i;
      seg = shown[k];
      if (parts.length) {
        const n = parts.findIndex((p) => t < p.end), idx = n < 0 ? parts.length - 1 : n;
        mark(idx);
        if (parts[idx] && parts[idx].seg && parts[idx].seg.root >= 0) seg = parts[idx].seg;
      } else mark(k);
    }
    const ni = notes.findIndex((n) => t >= n.start - .02 && t < n.end + .02);
    const nearIdx = ni >= 0 ? ni : notes.findIndex((n) => t < n.end);
    markNote(ni >= 0 ? ni : (t === 0 && nearIdx >= 0 ? 0 : -1));
    setActiveMelodyNote(ni >= 0 ? notes[ni] : null);
    if (seg && seg.root >= 0) showChord(seg);
    else if (ni >= 0) showChord(null, notes[ni].label);
    $('clock').textContent = `${time(t)} / ${time(result.duration)}`;
    if (!audio.paused || chordPlay) requestAnimationFrame(follow);
  }
  $('play').addEventListener('click', () => {
    preferChords = false;
    if (chordPlay) { const t = currentTime(); stopChords(false); audio.currentTime = t; audio.play(); return; }
    if (audio.paused) audio.play(); else audio.pause();
    syncPlayButtons();
  });
  $('playChords').addEventListener('click', () => {
    preferChords = true;
    if (chordPlay) stopChords(false); else startChords();
  });
  audio.addEventListener('play', () => { if (chordPlay) stopChords(false); syncPlayButtons(); follow(); });
  audio.addEventListener('pause', () => { playPos = audio.currentTime; syncPlayButtons(); });
  audio.addEventListener('ended', () => { playPos = 0; syncPlayButtons(); });
  audio.addEventListener('seeked', () => { if (!chordPlay) playPos = audio.currentTime; follow(); });

  // ---- Screen state ----
  function setMode(next) {
    mode = next; const busy = next === 'listening' || next === 'asking' || next === 'working';
    clearIdleTimers();
    if (next !== 'ready') { stopChords(false); activeMelodyNote = null; }
    $('open').hidden = busy; $('tab').hidden = busy || !canShareTab;
    $('listen').hidden = next === 'working'; $('meter').hidden = next !== 'listening';
    $('listenText').textContent = next === 'listening' ? 'Stop' : 'Listen';
    $('clear').hidden = next !== 'ready' && next !== 'listening'; $('openText').textContent = next === 'ready' ? 'Upload' : 'Upload file';
    if ($('dropzone')) $('dropzone').hidden = next !== 'idle';
    if (next === 'idle') $('status').textContent = idleLabel();
    else if (next !== 'listening') $('status').textContent = '';
    syncPlayButtons();
  }
  function fail(message) { stopChords(false); activeMelodyNote = null; result = null; drawList(); $('clock').textContent = ''; showChord(null, ''); $('note').textContent = message; $('note').hidden = false; setMode('idle'); }
  // ---- Clear ----
  let kept = null; // what the last Clear removed, until something new starts
  function forget() { if (kept && kept.src) URL.revokeObjectURL(kept.src); kept = null; $('cleared').hidden = true; }
  $('clear').addEventListener('click', () => {
    if (mode === 'listening' && live) {
      // Start again from now; the microphone stays on.
      live.chunks = []; live.count = 0; live.peak = 0; begin(live.context.sampleRate); showChord(null, 'Listening'); return;
    }
    if (mode !== 'ready') return;
    const atTime = currentTime(), wasChords = preferChords;
    stopChords(false); audio.pause();
    kept = { result, timing, title, src: audio.src, at: atTime, preferChords: wasChords };
    job += 1; audio.removeAttribute('src'); audio.load(); result = null; timing = {}; score = null; playPos = 0; preferChords = false; activeMelodyNote = null;
    setMode('idle'); drawList();
    $('clock').textContent = ''; $('note').hidden = true; $('cleared').hidden = false; showChord(null, ''); window.scrollTo(0, 0); $('undo').focus({ preventScroll: true });
  });
  $('undo').addEventListener('click', () => {
    if (!kept || mode !== 'idle') return;
    const k = kept; kept = null; $('cleared').hidden = true; ({ result, timing, title } = k);
    playPos = k.at || 0; preferChords = !!k.preferChords;
    if (k.src) { audio.src = k.src; audio.currentTime = playPos; }
    setMode('ready'); drawList(); $('note').textContent = SUGGESTED; $('note').hidden = !result.solo; follow();
  });

  const SUGGESTED = 'Melody transcribed — accompanying chords are harmonised suggestions.';
  function begin(sampleRate) {
    forget(); stopChords(false); activeMelodyNote = null; pendingAudio = null;
    job += 1; result = null; timing = {}; score = null; playPos = 0; preferChords = false;
    title = `Recording, ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}`;
    audio.pause(); if (audio.src) { URL.revokeObjectURL(audio.src); audio.removeAttribute('src'); }
    drawList(); $('note').hidden = true; $('clock').textContent = '';
    if (!worker) { worker = new Worker('/music-to-chords/worker.js'); worker.onmessage = onResult; worker.onerror = () => { worker = null; stopInput(); fail('Something went wrong. Reload the page and try again.'); }; }
    worker.postMessage({ type: 'start', job, sampleRate });
  }
  function finishResult(finalResult) {
    result = finalResult; playPos = 0; preferChords = !audio.src; setMode('ready'); drawList();
    if (!shown.length && !(result.notes && result.notes.length)) {
      fail('No notes or chords found. Try louder music, or move closer to the speaker.');
      return;
    }
    $('note').textContent = SUGGESTED; $('note').hidden = !result.solo;
    if (shown[0]) showChord(shown[0]);
    else if (result.notes && result.notes[0]) showChord(null, result.notes[0].label);
    if (view !== 'sheet') mark(0);
    $('clock').textContent = `0:00 / ${time(result.duration)}`; window.scrollTo(0, 0);
  }
  function onResult({ data }) {
    if (data.job !== job) return;
    if (data.type === 'progress') { showChord(null, `${Math.round(data.part * 45)}%`); return; }
    if (data.type === 'live') {
      if (mode !== 'listening') return; result = data.result; drawList();
      const last = result.segments[result.segments.length - 1];
      const liveNotes = result.notes || [], lastNote = liveNotes[liveNotes.length - 1];
      activeMelodyNote = lastNote && result.duration - lastNote.end < .35 ? lastNote : null;
      if (activeMelodyNote) $('status').textContent = `♪ ${activeMelodyNote.label}`;
      if (last && last.root >= 0) showChord($('simple').checked ? shown[shown.length - 1] : last);
      else if (activeMelodyNote) showChord(null, activeMelodyNote.label);
      else showChord(null, 'Listening');
      mark(shown.length - 1); return;
    }
    const dspResult = data.result;
    if (typeof Transcriber !== 'undefined' && pendingAudio && pendingAudio.mono && pendingAudio.mono.length) {
      const pa = pendingAudio, mine = job;
      pendingAudio = null;
      showChord(null, 'Transcribing');
      Transcriber.run(pa.mono, pa.sampleRate, (p) => {
        if (mine === job && mode === 'working') showChord(null, `${Math.round(45 + p * 55)}%`);
      }).then((neural) => {
        if (mine !== job) return;
        finishResult(neural ? mergeNeural(dspResult, neural) : dspResult);
      });
      return;
    }
    pendingAudio = null;
    finishResult(dspResult);
  }
  $('simple').addEventListener('change', () => { drawList(); drawn = ''; if (mode === 'ready') follow(); });
  $('copy').addEventListener('click', async () => {
    const keyLine = $('key').textContent;
    const hasNotes = !!(result && result.notes && result.notes.length);
    const includeNotes = hasNotes && (view === 'notes' || (view === 'sheet' && (!$('showMelody') || $('showMelody').checked)));
    let body = '';
    if (includeNotes) {
      body = groupNotesByChord().map((g) => {
        const cname = g.seg ? chordName(g.seg, result.key) : '—';
        return `[${cname}] ${g.items.map((x) => x.note.label).join(' ')}`;
      }).join('\n');
    } else {
      const names = shown.filter((s) => s.root >= 0).map((s) => chordName(s, result.key)), lines = [];
      for (let i = 0; i < names.length; i += 4) lines.push(names.slice(i, i + 4).join('  '));
      body = lines.join('\n');
    }
    try { await navigator.clipboard.writeText(`${keyLine}\n${body}`); $('copy').textContent = 'Copied'; } catch (_) { $('copy').textContent = 'Copy failed'; }
    setTimeout(() => { $('copy').textContent = 'Copy'; }, 1500);
  });

  // ---- Microphone and browser tab ----
  const canShareTab = !!(navigator.mediaDevices && navigator.mediaDevices.getDisplayMedia) && matchMedia('(pointer:fine)').matches && /Chrome\//.test(navigator.userAgent);
  function stopInput() {
    if (!live) return null; const l = live; live = null;
    l.stream.getTracks().forEach((t) => t.stop()); l.context.close(); if (l.lock) l.lock.release().catch(() => {});
    return l;
  }
  async function listen(source) {
    if (mode === 'asking') return;
    stopChords(false);
    // Made inside the tap, because iPhone starts sound only then.
    const context = new (window.AudioContext || window.webkitAudioContext)(); let stream;
    audio.pause(); setMode('asking');
    try {
      const plain = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
      if (source === 'tab') {
        stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: { ...plain, suppressLocalAudioPlayback: false } });
        if (!stream.getAudioTracks().length) throw new Error('no-tab-audio');
      } else stream = await navigator.mediaDevices.getUserMedia({ audio: plain });
      await context.resume(); await context.audioWorklet.addModule('/music-to-chords/capture.js');
    } catch (e) {
      if (stream) stream.getTracks().forEach((t) => t.stop()); context.close();
      const why = e.message === 'no-tab-audio' ? 'That tab shared no sound. Choose a tab and turn on “Share tab audio”.'
        : source === 'tab' ? 'No tab was shared.'
        : e.name === 'NotAllowedError' ? 'The microphone is blocked. Allow it for this site in the browser settings, then tap Listen.'
        : e.name === 'NotFoundError' ? 'No microphone was found. Open a song instead.' : 'The microphone did not start. Close other apps that use it and try again.';
      fail(why); return;
    }
    begin(context.sampleRate); setMode('listening'); showChord(null, 'Listening');
    if (typeof Transcriber !== 'undefined') Transcriber.preload();
    const node = new AudioWorkletNode(context, 'capture', { numberOfOutputs: 0 });
    live = { stream, context, chunks: [], count: 0, node, peak: 0 }; const mine = live;
    context.createMediaStreamSource(new MediaStream(stream.getAudioTracks())).connect(node);
    node.port.onmessage = ({ data }) => {
      if (live !== mine) return;
      let top = 0; const pcm = new Int16Array(data.length);
      for (let i = 0; i < data.length; i += 1) { const v = Math.max(-1, Math.min(1, data[i])); top = Math.max(top, Math.abs(v)); pcm[i] = v * 32767; }
      live.chunks.push(pcm); live.count += pcm.length; live.peak = Math.max(live.peak, top);
      const seconds = live.count / context.sampleRate;
      $('clock').textContent = time(seconds); $('meter').firstChild.style.transform = `scaleX(${Math.min(1, Math.max(0, 1 + Math.log10(top + 1e-6) / 2.5))})`;
      if (!activeMelodyNote) $('status').textContent = seconds > 3 && live.peak < .002 ? 'No sound yet' : '';
      worker.postMessage({ type: 'live', job, audio: data }, [data.buffer]);
      if (seconds > MAX_MINUTES * 60) finish();
    };
    stream.getAudioTracks()[0].addEventListener('ended', () => { if (live === mine) finish(); });
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then((lock) => { if (live === mine) live.lock = lock; else lock.release(); }).catch(() => {});
  }
  function wav(chunks, count, rate) {
    const h = new DataView(new ArrayBuffer(44)), text = (o, s) => [...s].forEach((c, i) => h.setUint8(o + i, c.charCodeAt(0)));
    text(0, 'RIFF'); h.setUint32(4, 36 + count * 2, true); text(8, 'WAVEfmt '); h.setUint32(16, 16, true); h.setUint16(20, 1, true); h.setUint16(22, 1, true);
    h.setUint32(24, rate, true); h.setUint32(28, rate * 2, true); h.setUint16(32, 2, true); h.setUint16(34, 16, true); text(36, 'data'); h.setUint32(40, count * 2, true);
    return new Blob([h, ...chunks], { type: 'audio/wav' });
  }
  function finish() {
    const l = stopInput(); if (!l) return;
    if (l.count) {
      audio.src = URL.createObjectURL(wav(l.chunks, l.count, l.context.sampleRate));
      const mono = new Float32Array(l.count);
      let off = 0;
      for (const ch of l.chunks) { for (let i = 0; i < ch.length; i += 1) mono[off + i] = ch[i] / 32768; off += ch.length; }
      pendingAudio = { mono, sampleRate: l.context.sampleRate };
    }
    setMode('working'); worker.postMessage({ type: 'stop', job });
  }
  $('listen').addEventListener('click', () => { if (mode === 'listening') finish(); else listen('mic'); });
  $('tab').addEventListener('click', () => listen('tab'));

  // ---- Files ----
  async function decodeAudioFile(file) {
    const buf = await file.arrayBuffer();
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (Ctx) {
      const ctx = new Ctx();
      try { return await ctx.decodeAudioData(buf.slice(0)); } finally { ctx.close().catch(() => {}); }
    }
    const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
    return new Offline(1, 44100, 44100).decodeAudioData(buf);
  }
  async function openFile(file) {
    if (!file || mode === 'working' || mode === 'asking') return;
    if (mode === 'listening') stopInput();
    job += 1;
    const mine = job;
    forget(); stopChords(false); activeMelodyNote = null; pendingAudio = null;
    result = null; timing = {}; score = null; playPos = 0; preferChords = false;
    title = file.name.replace(/\.[^.]+$/, '');
    audio.pause(); if (audio.src) { URL.revokeObjectURL(audio.src); audio.removeAttribute('src'); }
    drawList(); $('note').hidden = true; $('clock').textContent = '';
    setMode('working'); showChord(null, 'Opening');
    if (typeof Transcriber !== 'undefined') Transcriber.preload();
    try {
      const sound = await decodeAudioFile(file);
      if (mine !== job) return;
      const sr = sound.sampleRate || 44100;
      const maxSamples = Math.min(sound.length, Math.floor(MAX_MINUTES * 60 * sr));
      const mono = new Float32Array(maxSamples);
      for (let c = 0; c < sound.numberOfChannels; c += 1) {
        const x = sound.getChannelData(c);
        for (let i = 0; i < maxSamples; i += 1) mono[i] += x[i] / sound.numberOfChannels;
      }
      if (!worker) {
        worker = new Worker('/music-to-chords/worker.js');
        worker.onmessage = onResult;
        worker.onerror = () => { worker = null; stopInput(); fail('Something went wrong. Reload the page and try again.'); };
      }
      worker.postMessage({ type: 'start', job: mine, sampleRate: sr });
      pendingAudio = { mono: mono.slice(), sampleRate: sr };
      audio.src = URL.createObjectURL(file);
      worker.postMessage({ type: 'file', job: mine, audio: mono, sampleRate: sr }, [mono.buffer]);
    } catch (_) { fail('This file could not be opened. Try an MP3, M4A or WAV file.'); }
  }
  $('file').addEventListener('change', (e) => { openFile(e.target.files[0]); e.target.value = ''; });
  let dragDepth = 0;
  const setDrag = (on) => { if ($('dropzone')) $('dropzone').classList.toggle('dragging', on); };
  addEventListener('dragenter', (e) => { e.preventDefault(); dragDepth += 1; setDrag(true); });
  addEventListener('dragover', (e) => { e.preventDefault(); });
  addEventListener('dragleave', () => { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) setDrag(false); });
  addEventListener('drop', (e) => { e.preventDefault(); dragDepth = 0; setDrag(false); openFile(e.dataTransfer && e.dataTransfer.files[0]); });

  paintKeys();
  showChord(null, '');
  setMode('idle');
})();
