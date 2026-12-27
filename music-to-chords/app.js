(function () {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const { chordName, noteNames, spell, simplify, notate } = ChordDetector;
  const MAX_MINUTES = 15;
  const audio = $('audio');
  let worker, job = 0, mode = 'idle'; // idle | asking | listening | working | ready
  let result = null, shown = [], live = null, at = -1, drawn = '';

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
  function lightKeys(s) {
    const on = new Map();
    if (s && s.root >= 0) { const low = s.bass >= 0 ? s.bass : s.root; const names = spell(s, result.key); s.tones.forEach((t, i) => on.set(low + (t - low + 12) % 12, names[i])); }
    keys.forEach((k, n) => { k.classList.toggle('on', on.has(n)); k.textContent = on.get(n) || ''; });
  }
  function showChord(s, words) {
    const now = $('now'), id = s && s.root >= 0 ? chordName(s, result.key) : `:${words}`;
    if (id === drawn) return; drawn = id;
    paint($('stage'), s); lightKeys(s); now.classList.toggle('words', id[0] === ':'); now.textContent = ''; now.classList.toggle('long', id.length > 5);
    if (id[0] === ':') { now.textContent = words; return; }
    const [head, bass] = id.split('/'), root = head.match(/^[A-G][♯♭]?/)[0], minor = head[root.length] === 'm' && !head.startsWith('maj', root.length);
    now.append(root + (minor ? 'm' : ''));
    const rest = head.slice(root.length + (minor ? 1 : 0));
    if (rest) { const e = document.createElement('sup'); e.textContent = rest; now.append(e); }
    if (bass) { const e = document.createElement('sub'); e.textContent = `/${bass}`; now.append(e); }
  }

  // ---- The chord list ----
  const time = (s) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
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
    $('bar').hidden = !shown.length;
    if (result && result.key) $('key').textContent = `${noteNames(result.key)[result.key.root]} ${result.key.mode}`;
    at = -1; drawSheet();
  }

  // ---- Sheet music ----
  let view = 'sheet', score = null, parts = [], timing = {}, title = '';
  function drawSheet() {
    const ready = mode === 'ready' && shown.length > 0, reading = ready && view === 'sheet';
    $('views').hidden = !ready; $('sheet').hidden = $('timing').hidden = $('print').hidden = !reading;
    $('chords').hidden = reading; $('copy').hidden = ready && reading; document.body.classList.toggle('reading', ready);
    $('showSheet').setAttribute('aria-pressed', view === 'sheet'); $('showList').setAttribute('aria-pressed', view !== 'sheet');
    parts = []; if (!reading) return;
    const mine = job;
    Sheet.load().then(() => {
      if (mine !== job || mode !== 'ready' || view !== 'sheet') return;
      score = notate(result, shown, timing); if (!score) return;
      $('speed').replaceChildren(...[.5, 2 / 3, 1, 1.5, 2].map((v) => new Option(`${Math.round(score.bpm * v / (timing.speed || 1))} bpm`, v, false, v === (timing.speed || 1))));
      $('meterSelect').value = score.meter;
      $('shift').replaceChildren(...Array.from({ length: score.meter }, (_, i) => new Option(i ? `Bars: +${i}` : 'Bars: auto', i, false, i === (timing.shift || 0))));
      parts = Sheet.draw($('sheet'), score, result.key); at = -1; follow();
    }).catch(() => { view = 'list'; $('note').textContent = 'The sheet music did not load. Check the connection and try again.'; $('note').hidden = false; drawList(); });
  }
  const setView = (v) => { view = v; drawList(); drawn = ''; follow(); };
  $('showSheet').addEventListener('click', () => setView('sheet')); $('showList').addEventListener('click', () => setView('list'));
  $('speed').addEventListener('change', (e) => { timing = { ...timing, speed: Number(e.target.value), meter: score.meter, shift: 0 }; drawSheet(); });
  $('meterSelect').addEventListener('change', (e) => { timing = { ...timing, meter: Number(e.target.value), shift: 0 }; drawSheet(); });
  $('shift').addEventListener('change', (e) => { timing = { ...timing, meter: score.meter, shift: Number(e.target.value) }; drawSheet(); });
  $('sheet').addEventListener('click', (e) => {
    const p = parts.find((x) => x.box === e.target); if (!p) return;
    audio.currentTime = Math.max(0, p.start) + .02; audio.play(); follow();
  });
  $('print').addEventListener('click', () => {
    if (!score) return; const paper = $('paper'), h = document.createElement('h2'), p = document.createElement('p'), music = document.createElement('div');
    h.textContent = title; p.textContent = `${$('key').textContent}, ${score.bpm} bpm`; paper.replaceChildren(h, p, music);
    Sheet.draw(music, score, result.key, 760); const was = document.title; document.title = title; window.print(); document.title = was;
  });
  let width = innerWidth; addEventListener('resize', () => { if (innerWidth !== width) { width = innerWidth; drawSheet(); } });

  $('chords').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b || mode !== 'ready') return;
    audio.currentTime = shown[[...$('chords').children].indexOf(b.parentNode)].start + .02; audio.play(); follow();
  });
  function mark(i) {
    if (i === at) return; const items = parts.length ? parts.map((p) => p.box) : $('chords').children;
    if (items[at]) items[at].classList.remove('at');
    at = i; const li = items[i]; if (!li) return;
    li.classList.add('at');
    const box = li.getBoundingClientRect(), top = $('stage').getBoundingClientRect().bottom, bottom = document.querySelector('.controls').getBoundingClientRect().top;
    if (mode === 'ready' && audio.paused) return;
    if (box.bottom > bottom - 8 || box.top < Math.max(0, top)) li.scrollIntoView({ block: 'center' });
  }

  // ---- Playback ----
  function follow() {
    if (mode !== 'ready' || !shown.length) return;
    const t = audio.currentTime, i = shown.findIndex((s) => t < s.end), k = i < 0 ? shown.length - 1 : i;
    if (parts.length) { const n = parts.findIndex((p) => t < p.end); mark(n < 0 ? parts.length - 1 : n); } else mark(k);
    if (shown[k].root >= 0) showChord(shown[k]); $('clock').textContent = `${time(t)} / ${time(result.duration)}`;
    if (!audio.paused) requestAnimationFrame(follow);
  }
  $('play').addEventListener('click', () => { if (audio.paused) audio.play(); else audio.pause(); });
  audio.addEventListener('play', () => { $('play').textContent = 'Pause'; follow(); });
  audio.addEventListener('pause', () => { $('play').textContent = 'Play'; });
  audio.addEventListener('seeked', follow);

  // ---- Screen state ----
  function setMode(next) {
    mode = next; const busy = next === 'listening' || next === 'asking' || next === 'working';
    $('open').hidden = busy; $('tab').hidden = busy || !canShareTab; $('play').hidden = next !== 'ready' || !audio.src;
    $('listen').hidden = next === 'working'; $('meter').hidden = next !== 'listening';
    $('listenText').textContent = next === 'listening' ? 'Stop' : 'Listen'; $('listen').classList.toggle('primary', next !== 'ready' || !audio.src); $('play').classList.toggle('primary', true);
    $('play').textContent = audio.paused ? 'Play' : 'Pause';
    $('clear').hidden = next !== 'ready' && next !== 'listening'; $('openText').textContent = next === 'ready' ? 'Open' : 'Open song';
    if (next !== 'listening') $('status').textContent = '';
  }
  function fail(message) { result = null; drawList(); $('clock').textContent = ''; showChord(null, 'Music to chords'); $('note').textContent = message; $('note').hidden = false; setMode('idle'); }
  // ---- Clear ----
  let kept = null; // what the last Clear removed, until something new starts
  function forget() { if (kept && kept.src) URL.revokeObjectURL(kept.src); kept = null; $('cleared').hidden = true; }
  $('clear').addEventListener('click', () => {
    if (mode === 'listening' && live) {
      // Start again from now; the microphone stays on.
      live.chunks = []; live.count = 0; live.peak = 0; begin(live.context.sampleRate); showChord(null, 'Listening'); return;
    }
    if (mode !== 'ready') return;
    audio.pause(); kept = { result, timing, title, src: audio.src, at: audio.currentTime };
    job += 1; audio.removeAttribute('src'); audio.load(); result = null; timing = {}; score = null; setMode('idle'); drawList();
    $('clock').textContent = ''; $('note').hidden = true; $('cleared').hidden = false; showChord(null, 'Music to chords'); window.scrollTo(0, 0); $('undo').focus({ preventScroll: true });
  });
  $('undo').addEventListener('click', () => {
    if (!kept || mode !== 'idle') return;
    const k = kept; kept = null; $('cleared').hidden = true; ({ result, timing, title } = k);
    if (k.src) { audio.src = k.src; audio.currentTime = k.at; }
    setMode('ready'); drawList(); $('note').textContent = SUGGESTED; $('note').hidden = !result.solo; follow();
  });

  const SUGGESTED = 'Only a melody was found, so these chords are suggestions.';
  function begin(sampleRate) {
    forget();
    job += 1; result = null; timing = {}; score = null; title = `Recording, ${new Date().toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' })}`; audio.pause(); if (audio.src) { URL.revokeObjectURL(audio.src); audio.removeAttribute('src'); }
    drawList(); $('note').hidden = true; $('clock').textContent = '';
    if (!worker) { worker = new Worker('/music-to-chords/worker.js'); worker.onmessage = onResult; worker.onerror = () => { worker = null; stopInput(); fail('Something went wrong. Reload the page and try again.'); }; }
    worker.postMessage({ type: 'start', job, sampleRate });
  }
  function onResult({ data }) {
    if (data.job !== job) return;
    if (data.type === 'progress') { showChord(null, `${Math.round(data.part * 100)}%`); return; }
    if (data.type === 'live') {
      if (mode !== 'listening') return; result = data.result; drawList();
      const last = result.segments[result.segments.length - 1];
      if (last && last.root >= 0) showChord($('simple').checked ? shown[shown.length - 1] : last); else showChord(null, 'Listening');
      mark(shown.length - 1); return;
    }
    result = data.result; setMode('ready'); drawList();
    if (!shown.length) { fail('No chords found. Try louder music, or move closer to the speaker.'); return; }
    $('note').textContent = SUGGESTED; $('note').hidden = !result.solo;
    showChord(shown[0]); if (view !== 'sheet') mark(0); $('clock').textContent = `0:00 / ${time(result.duration)}`; window.scrollTo(0, 0);
  }
  $('simple').addEventListener('change', () => { drawList(); drawn = ''; if (mode === 'ready') follow(); });
  $('copy').addEventListener('click', async () => {
    const names = shown.filter((s) => s.root >= 0).map((s) => chordName(s, result.key)), lines = [];
    for (let i = 0; i < names.length; i += 4) lines.push(names.slice(i, i + 4).join('  '));
    try { await navigator.clipboard.writeText(`${$('key').textContent}\n${lines.join('\n')}`); $('copy').textContent = 'Copied'; } catch (_) { $('copy').textContent = 'Copy failed'; }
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
      $('status').textContent = seconds > 3 && live.peak < .002 ? 'No sound yet' : '';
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
    if (l.count) audio.src = URL.createObjectURL(wav(l.chunks, l.count, l.context.sampleRate));
    setMode('working'); worker.postMessage({ type: 'stop', job });
  }
  $('listen').addEventListener('click', () => { if (mode === 'listening') finish(); else listen('mic'); });
  $('tab').addEventListener('click', () => listen('tab'));

  // ---- Files ----
  async function openFile(file) {
    if (!file || mode === 'listening' || mode === 'working' || mode === 'asking') return;
    const rate = 44100; begin(rate); title = file.name.replace(/\.[^.]+$/, ''); setMode('working'); showChord(null, 'Opening');
    const mine = job;
    try {
      const Offline = window.OfflineAudioContext || window.webkitOfflineAudioContext;
      const sound = await new Offline(1, 1, rate).decodeAudioData(await file.arrayBuffer());
      if (mine !== job) return;
      const mono = new Float32Array(sound.length);
      for (let c = 0; c < sound.numberOfChannels; c += 1) { const x = sound.getChannelData(c); for (let i = 0; i < mono.length; i += 1) mono[i] += x[i] / sound.numberOfChannels; }
      audio.src = URL.createObjectURL(file);
      worker.postMessage({ type: 'file', job, audio: mono, sampleRate: rate }, [mono.buffer]);
    } catch (_) { fail('This file could not be opened. Try an MP3, M4A or WAV file.'); }
  }
  $('file').addEventListener('change', (e) => { openFile(e.target.files[0]); e.target.value = ''; });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => { e.preventDefault(); openFile(e.dataTransfer.files[0]); });

  setMode('idle');
})();
