'use strict';
// Turns what airplay-helper sends (H.264 and PCM) into a MediaStream with as little delay as possible.
const WORKLET = `
registerProcessor('pcm', class extends AudioWorkletProcessor {
  constructor() {
    super();
    this.size = 44100 * 2; this.buf = [new Float32Array(this.size), new Float32Array(this.size)];
    this.r = 0; this.w = 0; this.playing = false; this.target = 2200;
    this.port.onmessage = (e) => {
      if (e.data.target) { this.target = e.data.target; return; }
      const s = new Int16Array(e.data.pcm);
      for (let i = 0; i < s.length; i += 2) {
        const k = this.w++ % this.size;
        this.buf[0][k] = s[i] / 32768; this.buf[1][k] = s[i + 1] / 32768;
      }
      // clocks drift and bursts happen: never let the sound fall far behind the picture
      if (this.w - this.r > this.target * 2 + 4410) this.r = this.w - this.target;
    };
  }
  process(_, [out]) {
    const n = out[0].length;
    if (!this.playing && this.w - this.r >= this.target) this.playing = true;
    if (this.playing && this.w - this.r < n) this.playing = false;
    if (this.playing) for (let i = 0; i < n; i++, this.r++) {
      const k = this.r % this.size;
      out[0][i] = this.buf[0][k]; if (out[1]) out[1][i] = this.buf[1][k];
    }
    return true;
  }
});`;

// "avc1.PPCCLL" from the first SPS in an Annex B access unit, or null when it has none
function codecOf(d) {
  for (let i = 0; i + 6 < d.length && i < 256; i++) {
    if (d[i] === 0 && d[i + 1] === 0 && d[i + 2] === 1 && (d[i + 3] & 31) === 7) return 'avc1.' + [d[i + 4], d[i + 5], d[i + 6]].map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return null;
}

class AirPlaySession {
  constructor() {
    this.generator = new MediaStreamTrackGenerator({ kind: 'video' });
    this.writer = this.generator.writable.getWriter();
    this.audio = new AudioContext({ sampleRate: 44100, latencyHint: 'interactive' });
    this.gain = this.audio.createGain();
    this.dest = this.audio.createMediaStreamDestination();
    this.gain.connect(this.dest);
    this.stream = new MediaStream([this.generator, ...this.dest.stream.getAudioTracks()]);
    this.lag = { V: Infinity, A: Infinity };
    this.audio.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: 'text/javascript' }))).then(() => {
      if (this.closed) return;
      this.node = new AudioWorkletNode(this.audio, 'pcm', { numberOfInputs: 0, outputChannelCount: [2] });
      this.node.connect(this.gain);
    });
  }

  volume(v) { this.gain.gain.value = v * v; } // the phone's slider is linear, hearing is not

  // How far each kind trails its own timestamps; if sound arrives early, hold it for the picture.
  note(type, us) {
    const lag = performance.now() - us / 1000;
    if (lag < this.lag[type]) this.lag[type] = lag;
    const early = this.lag.V - this.lag.A;
    const ms = 50 + (Number.isFinite(early) ? Math.min(Math.max(early, 0), 300) : 0);
    if (type === 'A' && this.node && Math.abs(ms - (this.held || 0)) > 15) { this.held = ms; this.node.port.postMessage({ target: Math.round(ms * 44.1) }); }
  }

  media(type, us, data) {
    if (this.closed) return;
    this.note(type, us);
    if (type === 'A') {
      if (!this.node) return;
      const pcm = data.slice().buffer;
      this.node.port.postMessage({ pcm }, [pcm]);
      return;
    }
    const codec = codecOf(data);
    if (codec && codec !== this.codec) this.open(codec);
    if (!this.decoder || (this.needKey && !codec)) return;
    this.needKey = false;
    this.decoder.decode(new EncodedVideoChunk({ type: codec ? 'key' : 'delta', timestamp: us, data }));
  }

  open(codec) {
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.codec = codec;
    this.needKey = true;
    this.decoder = new VideoDecoder({
      output: (f) => {
        this.frames = (this.frames || 0) + 1;
        if (this.closed || this.writer.desiredSize < 0) f.close(); // skip rather than queue up a delay
        else this.writer.write(f).catch(() => f.close());
      },
      error: () => { this.decoder = null; this.codec = null; }, // start over at the next key frame
    });
    this.decoder.configure({ codec, optimizeForLatency: true, hardwareAcceleration: 'no-preference' });
  }

  close() {
    this.closed = true;
    if (this.decoder && this.decoder.state !== 'closed') this.decoder.close();
    this.writer.close().catch(() => {});
    this.stream.getTracks().forEach((t) => t.stop());
    this.audio.close();
  }
}
