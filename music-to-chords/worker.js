/* Keeps the detector off the page's own thread. */
importScripts('/music-to-chords/chords.js?v=5');
let analyzer = null, due = 0, job = 0;

function send(type) { postMessage({ type, job, result: analyzer.result() }); }

onmessage = ({ data }) => {
  if (data.type === 'start') { job = data.job; analyzer = new ChordDetector.Analyzer(data.sampleRate); due = 0; return; }
  if (data.job !== job || !analyzer) return;
  if (data.type === 'live') {
    analyzer.push(data.audio);
    const now = Date.now();
    if (now >= due) { send('live'); const took = Date.now() - now; due = now + Math.max(300, took * 4); }
  } else if (data.type === 'file') {
    const step = data.sampleRate * 10;
    for (let i = 0; i < data.audio.length; i += step) {
      analyzer.push(data.audio.subarray(i, i + step)); analyzer.notes();
      postMessage({ type: 'progress', job, part: Math.min(1, (i + step) / data.audio.length) });
    }
    analyzer.end(); send('done');
  } else if (data.type === 'stop') { analyzer.end(); send('done'); }
};
