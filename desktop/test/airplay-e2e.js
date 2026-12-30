'use strict';
// node test/airplay-e2e.js HELPER WORKDIR [prefix command]: runs the helper against the fake iPhone.
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { FrameParser } = require('../src/frames');
const [helper, dir, ...prefix] = process.argv.slice(2);
const cmd = [...prefix, helper, '--name', 'リビングのPC', '--key', path.join(dir, 'k.pem')];
const p = spawn(cmd[0], cmd.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] });
const video = []; const audio = []; const events = [];
const parser = new FrameParser((t, us, d) => {
  if (t === 'V') video.push([us, Buffer.from(d)]);
  if (t === 'A') audio.push([us, Buffer.from(d)]);
  if (t === 'J') { const e = JSON.parse(d); events.push(e); if (e.event === 'ready') phone(e.port); }
});
p.stdout.on('data', (d) => parser.push(d));
function phone(port) {
  const c = spawn('python3', [path.join(__dirname, '../../airplay/test/fake_iphone.py'), '127.0.0.1', port, `${dir}/t.h264`, `${dir}/t.eld`, `${dir}/playfair.so`, '4'], { stdio: 'inherit' });
  c.on('exit', (code) => setTimeout(() => { p.stdin.end(); finish(code); }, 700));
}
function finish(code) {
  fs.writeFileSync(`${dir}/out.h264`, Buffer.concat(video.map((v) => v[1])));
  fs.writeFileSync(`${dir}/out.pcm`, Buffer.concat(audio.map((v) => v[1])));
  const got = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=width,height,nb_read_frames', '-of', 'csv=p=0', `${dir}/out.h264`]).toString().trim();
  const pcm = fs.readFileSync(`${dir}/out.pcm`);
  let cross = 0;
  for (let i = 44100 * 4 + 4; i < Math.min(44100 * 8, pcm.length); i += 4) if (pcm.readInt16LE(i - 4) < 0 && pcm.readInt16LE(i) >= 0) cross++;
  console.log({ code, events, videoFrames: video.length, decoded: got, audioFrames: audio.length, toneHz: cross });
  const ok = code === 0 && video.length > 100 && got === `720,1280,${video.length}` && Math.abs(cross - 440) < 5;
  console.log(ok ? 'PASS' : 'FAIL');
  p.on('exit', (c) => { console.log('helper exit', c); process.exit(ok ? 0 : 1); });
}
