// Real-time 3-channel interrupting PCM mixer running inside Web Audio's
// dedicated audio render thread (zero main-thread graph locks or node allocations).

class FlappySfxProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sounds = [null, null, null, null, null];
    this.soundIdx = new Int32Array([-1, -1, -1]);
    this.pos = new Int32Array(3);
    this.gain = new Float32Array([1, 1, 1]);

    this.port.onmessage = e => {
      const msg = e.data;
      if (typeof msg === 'number') {
        const idx = msg - 9;
        if (idx < 0 || idx > 4) return;
        const ch = (msg === 9 || msg === 12) ? 0 : msg === 10 ? 1 : 2;
        this.soundIdx[ch] = idx;
        this.pos[ch] = 0;
        this.gain[ch] = msg === 9 ? 0.2 : 1.0;
        return;
      }
      if (msg && msg.type === 'buffers') {
        const list = msg.buffers;
        for (let i = 0; i < 5; i++) {
          if (list[i]) this.sounds[i] = list[i];
        }
        return;
      }
      if (msg === 'stop') {
        this.soundIdx[0] = -1;
        this.soundIdx[1] = -1;
        this.soundIdx[2] = -1;
      }
    };
  }

  process(inputs, outputs) {
    const out = outputs[0];
    if (!out || out.length === 0) return true;
    const outL = out[0];
    const outR = out.length > 1 ? out[1] : null;
    const blockLen = outL.length;

    outL.fill(0);
    if (outR) outR.fill(0);

    for (let ch = 0; ch < 3; ch++) {
      const si = this.soundIdx[ch];
      if (si < 0) continue;
      const snd = this.sounds[si];
      if (!snd) {
        this.soundIdx[ch] = -1;
        continue;
      }
      const p0 = this.pos[ch];
      const rem = snd.len - p0;
      if (rem <= 0) {
        this.soundIdx[ch] = -1;
        continue;
      }
      const n = rem < blockLen ? rem : blockLen;
      const g = this.gain[ch];
      const srcL = snd.l;
      const srcR = snd.r;
      for (let i = 0; i < n; i++) {
        const idx = p0 + i;
        outL[i] += srcL[idx] * g;
        if (outR) outR[i] += srcR[idx] * g;
      }
      this.pos[ch] = p0 + n;
      if (this.pos[ch] >= snd.len) this.soundIdx[ch] = -1;
    }
    return true;
  }
}

registerProcessor('flappy-sfx', FlappySfxProcessor);
