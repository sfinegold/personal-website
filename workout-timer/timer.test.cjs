const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function timer() {
  const elements = new Map();
  const blobs = new Map();
  const storage = new Map([['workout_music_mode', 'off']]);
  const audio = {
    paused: true, currentTime: 0, ended: false,
    pause() { this.paused = true; },
    play() { this.paused = false; return Promise.resolve(); },
    load() {}, removeAttribute() {}, addEventListener() {}
  };
  const element = id => {
    if (!elements.has(id)) elements.set(id, {
      value: id === 'round-rest' ? '7' : '', style: {}, textContent: '', innerHTML: '',
      classList: { add() {}, remove() {}, toggle() {} }, showModal() { this.open = true; }, close() { this.open = false; }
    });
    return elements.get(id);
  };
  const context = vm.createContext({
    Blob, DataView, ArrayBuffer, Uint8Array, Map, Set, console,
    URL: {
      createObjectURL(blob) { const id = 'blob:' + blobs.size; blobs.set(id, blob); return id; },
      revokeObjectURL(id) { blobs.delete(id); }
    },
    document: {
      getElementById: id => id === 'workout-audio' ? audio : element(id),
      querySelectorAll: () => [], addEventListener() {}
    },
    navigator: { mediaSession: { setActionHandler() {} } },
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, String(value)),
      removeItem: key => storage.delete(key)
    },
    window: { addEventListener() {} },
    // Rendering audio must not depend on ANY JavaScript timer.
    setTimeout() { throw new Error('Audio cue depends on a JavaScript timer'); },
    setInterval() { throw new Error('Audio cue depends on a JavaScript timer'); }
  });
  const html = readFileSync(path.join(__dirname, 'index.html'), 'utf8');
  const script = html.match(/<script>([\s\S]*?)<\/script>/)[1]
    .replace(/^    initRehab\(\);$/m, '')
    .replace(/^    loadStartingWorkout\(\);[\s\S]*$/m, '');
  vm.runInContext(script, context);
  const run = source => vm.runInContext(source, context);
  run(`exercises = [
    { id: 1, name: 'First', work: 5, sets: 2 },
    { id: 2, name: 'Rest', kind: 'rest', work: 3 },
    { id: 3, name: 'Second', work: 6, sets: 1 },
    { id: 4, name: 'Rest', kind: 'rest', work: 4 }
  ]; nextExerciseId = 5;`);
  return { run, audio, blobs, element };
}

test('workouts saved with rest modes become rest rows that play the same', () => {
  const { run } = timer();
  for (const [mode, expected, rows] of [
    ['exercise', ['First:5', 'Rest:3', 'Second:6', 'Rest:4', 'First:5'], ['First', 'Rest', 'Second', 'Rest']],
    ['round', ['First:5', 'Second:6', 'Rest:7', 'First:5'], ['First', 'Second']],
    ['none', ['First:5', 'Second:6', 'First:5'], ['First', 'Second']]
  ]) {
    run(`loadWorkout({ name: 'Old', restMode: '${mode}', roundRest: 7, exercises: [
      { name: 'First', work: 5, rest: 3, sets: 2 }, { name: 'Second', work: 6, rest: 4, sets: 1 }] }, false); buildQueue();`);
    assert.deepEqual(JSON.parse(run('JSON.stringify(queue.map(p => p.name + ":" + p.duration))')), expected);
    assert.deepEqual(JSON.parse(run('JSON.stringify(exercises.map(e => e.name))')), rows);
    // Saving and loading again must not change it.
    run(`loadWorkout({ name: 'Old', restMode: 'round', roundRest, exercises: getCurrentWorkoutSnapshot() }, false); buildQueue();`);
    assert.deepEqual(JSON.parse(run('JSON.stringify(queue.map(p => p.name + ":" + p.duration))')), expected);
  }
  run(`loadWorkout({ name: 'Even', restMode: 'exercise', exercises: [
    { name: 'A', work: 20, rest: 5, sets: 2 }, { name: 'B', work: 20, rest: 9, sets: 2 }] }, false); buildQueue();`);
  assert.equal(run('roundRest'), 9, 'the last rest of each round is the break between rounds');
  assert.deepEqual(JSON.parse(run('JSON.stringify(queue.map(p => p.duration))')), [20, 5, 20, 9, 20, 5, 20]);
});

test('one WAV contains countdown, work, rest and completion sounds without JS callbacks', async () => {
  const { run, blobs } = timer();
  run(`buildQueue(); prepareWorkoutAudio();`);
  assert.equal(blobs.size, 1);
  const data = Buffer.from(await [...blobs.values()][0].arrayBuffer());
  assert.equal(data.toString('ascii', 0, 4), 'RIFF');
  assert.equal(data.toString('ascii', 8, 12), 'WAVE');
  assert.equal(data.readUInt32LE(24), 8000);
  assert.equal(data.readUInt16LE(22), 1);
  assert.equal(data.readUInt16LE(34), 16);
  assert.equal(data.readUInt32LE(40), data.length - 44);
  assert.equal(data.readUInt32LE(4), data.length - 8);
  assert.equal((data.length - 44) / 16000, 29.5); // 5 ready + 23 circuit + 1.5 melody.
  function energy(at, seconds = .1) {
    let total = 0;
    for (let i = Math.round(at * 8000); i < Math.round((at + seconds) * 8000); i++) {
      total += Math.abs(data.readInt16LE(44 + i * 2));
    }
    return total;
  }
  for (const at of [2, 3, 4, 5, 10, 13, 19, 23, 28]) {
    assert.ok(energy(at) > 100000, `Missing audible cue at ${at}s`);
  }
  assert.equal(energy(0), 0);
  assert.equal(energy(5.5), 0);
  assert.equal(energy(29.4), 0);
});

test('display catches up from media position across multiple background phases', () => {
  const { run, audio, element } = timer();
  run("buildQueue(); prepareWorkoutAudio(); workoutActive = true;");
  audio.currentTime = 14.25;
  run('syncAudioDisplay()');
  assert.equal(element('phase').textContent, 'work');
  assert.equal(element('current-name').textContent, 'Second');
  assert.equal(element('countdown').textContent, 5);
  audio.currentTime = 20;
  run('syncAudioDisplay()');
  assert.equal(element('phase').textContent, 'rest');
  assert.equal(element('countdown').textContent, 3);
});

test('restart exercise from rest seeks to preceding work; stop releases its track', () => {
  const { run, audio, blobs } = timer();
  run("buildQueue(); prepareWorkoutAudio(); workoutActive = true; queueIndex = 1;");
  audio.currentTime = 11;
  run('restartExercise()');
  assert.equal(audio.currentTime, 5);
  assert.equal(audio.paused, false);
  run('releaseWorkoutAudio()');
  assert.equal(audio.paused, true);
  assert.equal(blobs.size, 0);
  assert.equal(run('timeline.length'), 0);
});

test('next exercise skips rests, follows the media position, and preserves pause', () => {
  const { run, audio, element } = timer();
  run("buildQueue(); prepareWorkoutAudio(); workoutActive = true;");
  audio.currentTime = 7;
  audio.paused = false;
  run('skipToNextExercise()');
  assert.equal(audio.currentTime, 13);
  assert.equal(element('current-name').textContent, 'Second');
  assert.equal(element('countdown').textContent, 6);
  assert.equal(audio.paused, false);
  // A backgrounded display may still have a stale queueIndex. Use media time.
  audio.currentTime = 11;
  audio.paused = true;
  run('queueIndex = 4; skipToNextExercise()');
  assert.equal(audio.currentTime, 13);
  assert.equal(audio.paused, true);
  run('skipToNextExercise()');
  assert.equal(audio.currentTime, 23);
  assert.equal(element('set-info').textContent, 'Round 2 of 2');
  assert.equal(element('next-exercise-btn').disabled, true);
  run('skipToNextExercise()');
  assert.equal(audio.currentTime, 23);
  audio.currentTime = 28;
  run('syncAudioDisplay()');
  assert.equal(element('exercise-nav').style.display, 'none');
});

test('set adjustment clamps each exercise independently to at least one', () => {
  const { run } = timer();
  run('adjustAllSets(-1)');
  assert.equal(run('exercises[0].sets'), 1);
  assert.equal(run('exercises[1].sets'), 1);
  run('adjustAllSets(-1)');
  assert.equal(run('exercises[1].sets'), 1);
  assert.equal(run("boundedNumber('', 1, 99, 4)"), 4);
  assert.equal(run('boundedNumber(Infinity, 1, 99, 4)'), 4);
});

test('full-body workout is available alongside saved workouts with three timed rounds', () => {
  const { run, element } = timer();
  run(`localStorage.setItem(SAVED_WORKOUTS_KEY, JSON.stringify([
    { name: 'My saved workout', exercises: [{ name: 'Custom', work: 30, rest: 10, sets: 2 }] }
  ])); renderSavedWorkoutList();`);
  assert.match(element('saved-workout-list').innerHTML, /Full-body kettlebell circuit/);
  assert.match(element('saved-workout-list').innerHTML, /My saved workout/);
  run('loadWorkout(BUILT_IN_WORKOUTS[0], false); buildQueue();');
  const phases = JSON.parse(run('JSON.stringify(queue)'));
  const names = ['Rows', 'Cleans', 'Swings', 'Goblet squats', 'Bicep curls',
    'Tricep extensions', 'Pullovers', 'Alternating halos', 'Pushups'];
  assert.equal(phases.filter(p => p.type === 'work').length, 27);
  assert.equal(phases.reduce((total, p) => total + p.duration, 0), 660);
  for (let round = 1; round <= 3; round++) {
    const roundPhases = phases.filter(p => p.set === round);
    assert.deepEqual(roundPhases.slice(0, 9).map(p => p.name), names);
    assert.ok(roundPhases.slice(0, 9).every(p => p.type === 'work' && p.duration === 20));
    assert.equal(roundPhases.length, round === 3 ? 9 : 10);
    if (round < 3) assert.equal(roundPhases[9].duration, 60);
  }
  assert.equal(run('getSavedWorkouts().length'), 1);
  assert.equal(run('getDefaultWorkoutName()'), '');
});

test('saved workout rest settings restore while older workouts use the old settings', () => {
  const { run, element } = timer();
  run(`loadWorkout({ name: 'Saved circuit', restMode: 'round', roundRest: 45,
    exercises: [{ name: 'Squats', work: 20, rest: 0, sets: 3 }] }, false);`);
  assert.equal(run('roundRest'), 45);
  assert.equal(element('round-rest-text').textContent, '45 s');
  run(`localStorage.setItem('sam_rest_mode', 'round'); localStorage.setItem('sam_round_rest', '35');
    loadWorkout({ name: 'Older workout',
    exercises: [{ name: 'Press', work: 30, rest: 15, sets: 4 }] }, false);`);
  assert.equal(run('roundRest'), 35);
});

test('quick insertion places exercises and timed rests at the requested position', () => {
  const { run } = timer();
  run(`exercises = exercises.filter(e => e.kind !== 'rest'); insertEntry(0, 'above'); insertEntry(2, 'below', 'rest');`);
  assert.deepEqual(JSON.parse(run('JSON.stringify(exercises.map(e => e.name))')),
    ['', 'First', 'Second', 'Rest']);
  assert.equal(run('new Set(exercises.map(e => e.id)).size'), 4);
  assert.equal(run('exercises[0].work'), 5);
  assert.equal(run('exercises[0].sets'), 2);
  assert.equal(run('exercises[3].sets'), 1);
  run(`insertEntry(1, 'below', 'rest'); buildQueue();`);
  const phases = JSON.parse(run('JSON.stringify(queue)'));
  assert.equal(phases[2].type, 'rest');
  assert.equal(phases[2].duration, 15);
  assert.equal(phases.filter(p => p.type === 'rest').length, 2, 'a rest at the very end is left out');
  run(`const snapshot = getCurrentWorkoutSnapshot();
    loadWorkout({name: 'Rest circuit', exercises: snapshot}, false); buildQueue();`);
  assert.equal(run('queue.filter(p => p.type === "rest").length'), 2);
});

test('recent pills show completed unique routines newest first and keep rest settings', () => {
  const { run, element } = timer();
  run(`const entry = (date, name, completed = true) => ({ date, name, completed,
    exercises: [{name, work: 20, rest: 0, sets: 3}], restMode: 'round', roundRest: 60 });
    localStorage.setItem(DB_KEY, JSON.stringify([
      entry('2026-11-10', 'Rows'), entry('2026-11-12', 'Cleans'),
      entry('2026-11-15', 'Rows'), entry('2026-11-16', 'Stopped', false)
    ])); renderRecentWorkouts();`);
  assert.equal(element('recent-workouts').hidden, false);
  assert.deepEqual(JSON.parse(run('JSON.stringify(getRecentWorkouts().map(e => e.name))')), ['Rows', 'Cleans']);
  assert.match(element('recent-pills').innerHTML, /Load recent workout: Rows/);
  run('loadWorkout(getRecentWorkouts()[0], false); buildQueue();');
  assert.equal(run('exercises[0].name'), 'Rows');
  assert.equal(run('roundRest'), 60);
  run('localStorage.setItem(DB_KEY, "[]"); renderRecentWorkouts();');
  assert.equal(element('recent-workouts').hidden, true);
});

test('update appears after editing and replaces the loaded saved workout in place', () => {
  const { run, element } = timer();
  run(`showToast = () => {};
    loadWorkout(BUILT_IN_WORKOUTS[0], false);
    localStorage.setItem(SAVED_WORKOUTS_KEY, JSON.stringify([
      {name: 'Other routine', exercises: [{name: 'Press', work: 30, rest: 10, sets: 2}]}
    ]));`);
  assert.equal(element('workout-update').hidden, true);
  run('exercises[0].work = 40; updateTotalTime();');
  assert.equal(element('workout-update').hidden, false);
  run('updateLoadedWorkout()');
  assert.equal(element('workout-update').hidden, true);
  assert.equal(run('getSavedWorkouts().length'), 2);
  run('exercises[0].work = 50; updateTotalTime(); updateLoadedWorkout(); loadWorkoutOption(0);');
  assert.equal(run('getSavedWorkouts().length'), 2);
  assert.equal(run('exercises[0].work'), 50);
  assert.equal(run('getSavedWorkouts()[0].name'), 'Other routine');
});

test('changing the round break replaces the old 60s round setting in the timer and audio', () => {
  const { run, element } = timer();
  run(`loadWorkout({ name: 'Full-body kettlebell circuit', restMode: 'round', roundRest: 60,
    exercises: [
      {name:'Rows',work:25,rest:0,sets:4}, {name:'Cleans',work:20,rest:0,sets:4},
      {name:'Swings',work:25,rest:0,sets:4}, {name:'Goblet squats',work:20,rest:30,sets:4},
      {name:'Rest',kind:'rest',work:30,rest:0,sets:4}, {name:'Bicep curls',work:20,rest:0,sets:4},
      {name:'Tricep extensions',work:20,rest:0,sets:4}, {name:'Pullovers',work:20,rest:0,sets:4},
      {name:'Alternating halos',work:20,rest:0,sets:4}, {name:'Pushups',work:20,rest:30,sets:4}
    ]}, false); setRoundRest(30); buildQueue(); prepareWorkoutAudio();`);
  const phases = JSON.parse(run('JSON.stringify(queue)'));
  const boundaries = phases.map((phase,i) => phase.name === 'Pushups' ? phases[i+1] : null).filter(Boolean);
  assert.equal(boundaries.length, 3);
  assert.ok(boundaries.every(p => p.type === 'rest' && p.duration === 30));
  assert.equal(phases.at(-1).name, 'Pushups');
  assert.equal(phases.reduce((sum,p) => sum + p.duration,0), 970);
  assert.match(element('total-time').innerHTML, /16:10/);
  assert.equal(run('timeline.at(-1).end'), 975); // Includes the 5-second lead-in.
  assert.equal(run('roundRest'), 30);
});

test('a rest row at the end of a round replaces the round break instead of adding to it', () => {
  const { run, element } = timer();
  run(`loadWorkout({ name: 'Circuit', restMode: 'round', roundRest: 30, exercises: [
    { name: 'Rows', work: 20, sets: 3 }, { name: 'Pushups', work: 20, sets: 3 },
    { name: 'Rest', kind: 'rest', work: 30, sets: 3 }] }, false); buildQueue();`);
  const durations = () => JSON.parse(run('buildQueue(); JSON.stringify(queue.map(p => p.duration))'));
  assert.deepEqual(durations(), [20, 20, 30, 20, 20, 30, 20, 20]);
  assert.equal(element('round-rest-row').hidden, true);
  // Without the row, the setting is back.
  run('removeExercise(exercises.at(-1).id)');
  assert.deepEqual(durations(), [20, 20, 30, 20, 20, 30, 20, 20]);
  assert.equal(element('round-rest-row').hidden, false);
  // A rest row that stops after round 1 leaves the break to the setting in round 2.
  run(`loadWorkout({ name: 'Mixed', restMode: 'round', roundRest: 40, exercises: [
    { name: 'Rows', work: 20, sets: 3 }, { name: 'Pushups', work: 10, sets: 1 },
    { name: 'Rest', kind: 'rest', work: 15, sets: 1 }] }, false);`);
  assert.deepEqual(durations(), [20, 10, 15, 20, 40, 20]);
  assert.equal(element('round-rest-row').hidden, false);
});

test('the row editor changes values, moves rows, and rests follow the exercise above', () => {
  const { run, element } = timer();
  run(`loadWorkout(BUILT_IN_WORKOUTS[0], false); insertEntry(0, 'below', 'rest');`);
  assert.equal(run('exercises[editingIndex()].kind'), 'rest');
  assert.equal(element('row-sets-field').hidden, true);
  run(`editRow('work', '25'); openRow(exercises[0].id); editRow('sets', '2');`);
  assert.equal(run('exercises[1].work'), 25);
  assert.equal(run('exercises[1].sets'), 2);
  run('moveExercise(0, 1)');
  assert.equal(run('exercises[1].name'), 'Rows');
  assert.equal(run('editingIndex()'), 1);
  run(`setRoundRest('0'); buildQueue(); showToast = () => {}; updateLoadedWorkout();
    loadWorkout(getSavedWorkouts()[0], false); buildQueue();`);
  assert.equal(run('roundRest'), 0);
  assert.equal(run('exercises[0].work'), 25);
});

test('new visitors start on the kettlebell circuit whatever the old rest setting was', () => {
  const { run, element } = timer();
  run("WorkoutStore.setItem(OLD_REST_MODE_KEY, 'exercise'); loadStartingWorkout(); buildQueue();");
  assert.equal(run('loadedWorkoutName'), 'Full-body kettlebell circuit');
  const work = JSON.parse(run('JSON.stringify(exercises.map(e => e.name))'));
  assert.ok(work.includes('Cleans') && work.includes('Goblet squats'));
  assert.equal(run('queue.reduce((total, phase) => total + phase.duration, 0)'), 660);
});

test('exercise names come from all workouts, without capital-letter doubles', () => {
  const { run } = timer();
  run(`const w = (...names) => names.map(name => ({ name, work: 20, rest: 0, sets: 3 }));
    exercises = [...w('Bicep Curls', ''), { name: 'Rest', kind: 'rest', work: 5 }];
    WorkoutStore.setItem(SAVED_WORKOUTS_KEY, JSON.stringify([{ name: 'A', exercises: w('KB Goblet Squat Hold', 'bicep curls') }]));
    WorkoutStore.setItem(DB_KEY, JSON.stringify([{ id: 1, exercises: w('Dead Bugs', 'Exercise') }]));
    WorkoutStore.setItem('sam_saved_exercises', JSON.stringify(w('Only in the old list')));`);
  const names = JSON.parse(run('JSON.stringify(exerciseNames())'));
  assert.deepEqual(names.filter(name => /curls/i.test(name)), ['Bicep Curls']);
  assert.ok(names.includes('Dead Bugs') && names.includes('KB Goblet Squat Hold') && names.includes('Swings'));
  for (const name of ['Rest', 'Exercise', 'Only in the old list']) assert.ok(!names.includes(name), name);
  assert.deepEqual(JSON.parse(run(`JSON.stringify(matchingNames(' GOB '))`)), ['Goblet squats', 'KB Goblet Squat Hold']);
  assert.deepEqual(JSON.parse(run(`JSON.stringify(matchingNames('zzz'))`)), []);
});

test('a default the person picked still wins', () => {
  const { run } = timer();
  run(`WorkoutStore.setItem(SAVED_WORKOUTS_KEY, JSON.stringify([{ name: 'Mine', exercises: [{ name: 'Press', work: 30, rest: 15, sets: 4 }] }]));
    WorkoutStore.setItem(DEFAULT_WORKOUT_KEY, 'Mine'); loadStartingWorkout();`);
  assert.equal(run('loadedWorkoutName'), 'Mine');
});

test('deleting all but the full-body circuit keeps history and its saved copy, and can be undone', () => {
  const { run } = timer();
  const names = () => JSON.parse(run('JSON.stringify(getSavedWorkouts().map(w => w.name))'));
  run(`showToast = () => {}; globalThis.asked = ''; confirm = text => { asked = text; return false; };
    const saved = name => ({ name, exercises: [{ name: 'Press', work: 30, rest: 15, sets: 4 }] });
    WorkoutStore.setItem(DB_KEY, '[{"id":1}]');
    WorkoutStore.setItem(SAVED_WORKOUTS_KEY, JSON.stringify(['Legs', 'Full-body kettlebell circuit', 'Tennis workout'].map(saved)));
    WorkoutStore.setItem(DEFAULT_WORKOUT_KEY, 'Legs'); deleteOtherWorkouts();`);
  assert.equal(names().length, 3, 'nothing goes without a yes');
  assert.match(run('asked'), /Legs\nTennis workout/);
  run('confirm = () => true; deleteOtherWorkouts();');
  assert.deepEqual(names(), ['Full-body kettlebell circuit']);
  assert.equal(run('getDefaultWorkoutName()'), '');
  assert.equal(run('loadedWorkoutName'), 'Full-body kettlebell circuit');
  assert.equal(run('getWorkoutLog().length'), 1);
  run('undoDeleteOthers()');
  assert.deepEqual(names().sort(), ['Full-body kettlebell circuit', 'Legs', 'Tennis workout']);
  assert.equal(run('getDefaultWorkoutName()'), 'Legs');
});

test('music mode beeps over other audio, follows the wall clock and never uses a media track', () => {
  const { run, audio, blobs, element } = timer();
  run(`
    globalThis.now = 1000; globalThis.beeps = []; globalThis.stopped = 0; globalThis.ticks = [];
    Date.now = () => now; setInterval = fn => { ticks.push(fn); return 1; }; clearInterval = () => {};
    window.AudioContext = class {
      constructor() { this.state = 'running'; this.destination = {}; }
      get currentTime() { return now / 1000; }
      createOscillator() { return { frequency: {}, connect() {}, start: at => beeps.push(at - now / 1000 + musicPlayer.currentTime), stop: at => { if (at === undefined) stopped++; } }; }
      createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} }; }
    };
    navigator.audioSession = { type: 'auto' };
    localStorage.setItem(MUSIC_MODE_KEY, 'on');
    workoutActive = true; buildQueue(); prepareWorkoutAudio(); playWorkoutAudio();
    globalThis.advance = seconds => { for (let i = 0; i < seconds * 10; i++) { now += 100; ticks.at(-1)(); } };
  `);
  assert.equal(run('navigator.audioSession.type'), 'ambient');
  assert.equal(blobs.size, 0);
  assert.equal(audio.paused, true);
  run('advance(5.5)');
  assert.equal(element('phase').textContent, 'work');
  assert.deepEqual(JSON.parse(run('JSON.stringify(beeps.slice(0, 4).map(t => +t.toFixed(2)))')), [2, 3, 4, 5]);
  // Pause holds the clock and Resume carries on from the same place.
  run('togglePause(); now += 60000;');
  assert.equal(run('paused'), true);
  assert.equal(run('Math.round(musicPlayer.currentTime * 10)'), 55);
  run('togglePause(); beeps.length = 0; skipToNextExercise(); advance(0.2)');
  assert.equal(element('current-name').textContent, 'Second');
  assert.equal(run('beeps.length'), 1);
  // Returning after the page was hidden catches up without a burst of old beeps.
  run('beeps.length = 0; now += 8000; ticks.at(-1)();');
  assert.ok(run('beeps.length') <= 2);
  assert.equal(element('phase').textContent, 'rest');
  run('globalThis.finished = 0; finishWorkout = () => { finished++; workoutActive = false; releaseWorkoutAudio(); }; now += 600000; ticks.at(-1)();');
  assert.equal(run('finished'), 1);
  assert.equal(run('musicPlayer.paused'), true);
});

test('music mode warns when the phone stops the sound, and a tap brings the beeps back', () => {
  const { run } = timer();
  run(`
    globalThis.now = 1000; globalThis.made = 0; globalThis.beeps = 0; globalThis.ticks = []; globalThis.toasts = [];
    Date.now = () => now; setInterval = fn => { ticks.push(fn); return 1; }; clearInterval = () => {};
    document.visibilityState = 'visible'; showToast = text => toasts.push(text);
    window.AudioContext = class {
      constructor() { made++; this.state = 'running'; this.destination = {}; this.frozen = null; }
      get currentTime() { return this.frozen ?? now / 1000; }
      close() {} resume() {}
      createOscillator() { return { frequency: {}, connect() {}, start() { beeps++; }, stop() {} }; }
      createGain() { return { gain: { setValueAtTime() {}, linearRampToValueAtTime() {} }, connect() {} }; }
    };
    localStorage.setItem(MUSIC_MODE_KEY, 'on');
    workoutActive = true; buildQueue(); prepareWorkoutAudio(); playWorkoutAudio();
    globalThis.advance = seconds => { for (let i = 0; i < seconds * 10; i++) { now += 100; ticks.at(-1)(); } };
    advance(1); musicPlayer.context.frozen = 1; beeps = 0; advance(1);
  `);
  assert.equal(run('toasts.length'), 0);
  run('advance(2)');
  assert.equal(run('toasts.length'), 1, 'one warning although the state still says running');
  assert.equal(run('beeps'), 0);
  run('musicPlayer.unlock(); advance(3)');
  assert.equal(run('made'), 2);
  assert.ok(run('beeps') > 0);
  assert.equal(run('toasts.length'), 1);
});
