'use strict';
// Splits the byte stream from airplay-helper into frames: u32le length | type | u64le µs | payload.
const MAX_FRAME = 32 * 1024 * 1024;

class FrameParser {
  constructor(onFrame) { this.onFrame = onFrame; this.chunks = []; this.size = 0; }

  push(chunk) {
    this.chunks.push(chunk);
    this.size += chunk.length;
    while (this.size >= 4) {
      if (this.chunks[0].length < 4) this.chunks = [Buffer.concat(this.chunks)];
      const len = this.chunks[0].readUInt32LE(0);
      if (len < 9 || len > MAX_FRAME) throw new Error(`bad frame length ${len}`);
      if (this.size < 4 + len) return;
      const all = this.chunks.length > 1 ? Buffer.concat(this.chunks) : this.chunks[0];
      const f = all.subarray(4, 4 + len);
      const rest = all.subarray(4 + len);
      this.chunks = rest.length ? [rest] : [];
      this.size = rest.length;
      this.onFrame(String.fromCharCode(f[0]), Number(f.readBigUInt64LE(1)), f.subarray(9));
    }
  }
}

module.exports = { FrameParser };
