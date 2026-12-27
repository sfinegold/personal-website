/* Collects microphone samples and passes them on in blocks of 4096. */
class Capture extends AudioWorkletProcessor {
  constructor() { super(); this.block = new Float32Array(4096); this.at = 0; }
  process([channels]) {
    if (!channels.length) return true;
    for (let i = 0; i < channels[0].length; i += 1) {
      let s = 0; for (const c of channels) s += c[i];
      this.block[this.at] = s / channels.length; this.at += 1;
      if (this.at === 4096) { this.port.postMessage(this.block); this.at = 0; }
    }
    return true;
  }
}
registerProcessor('capture', Capture);
