'use strict';
// xvfb-run -a -s "-screen 0 1280x800x24 -extension MIT-SHM" node test/app-e2e.js WORKDIR SHOTS [air|device|share]
// (screen capture often fails to start on a virtual display that has MIT-SHM): drives the real app plus a browser through every path.
const { _electron, chromium } = require('playwright');
const { spawn, execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const [dir, shots, only = 'air device share'] = process.argv.slice(2); // parts can run side by side
const PORT = { air: '8791', device: '8792', share: '8793' }[only] || '8799';
const root = path.join(__dirname, '..');
const ud = fs.mkdtempSync(path.join(dir, 'ud-'));
let bad = 0;
const check = (name, ok, info = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, info); if (!ok) bad++; };
const frames = (page, sel = 'video') => page.evaluate(async (s) => {
  const v = document.querySelector(s); const a = v.getVideoPlaybackQuality().totalVideoFrames; const t = performance.now();
  await new Promise((r) => setTimeout(r, 1500));
  return { w: v.videoWidth, h: v.videoHeight, fps: Math.round((v.getVideoPlaybackQuality().totalVideoFrames - a) * 1000 / (performance.now() - t)) };
}, sel);

let app;
(async () => {
  app = await _electron.launch({ executablePath: require('electron'), args: [process.env.MADO_APP || root, '--no-sandbox', '--lang=ja'], env: { ...process.env, MADO_USERDATA: ud, MADO_PORT: PORT, XDG_VIDEOS_DIR: dir } });
  app.process().stderr.on('data', (d) => { if (process.env.DEBUG_UI ? !/dbus/.test(d) : /Uncaught|TypeError|ReferenceError/.test(d)) console.log(String(d)); });
  await app.evaluate(({ app: a }, d) => a.setPath('videos', d), dir);
  const ui = await app.firstWindow();
  if (process.env.DEBUG_UI) setInterval(async () => console.log(await ui.evaluate('JSON.stringify([!!air, air&&air.codec, air&&air.frames, air&&air.decoder&&air.decoder.state, air&&air.writer.desiredSize, tiles.size, document.querySelector(".tile video")?.readyState])').catch(() => '')), 1000).unref();
  ui.on('pageerror', (e) => check('画面のエラー', false, e.message));
  ui.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()); });
  await ui.waitForFunction(() => /^\d{6}$/.test(document.querySelector('#pin').textContent));
  const pin = await ui.textContent('#pin');
  ui.setDefaultTimeout(8000);
  if (!process.env.MADO_APP) await ui.waitForFunction(() => document.querySelector('#airState').textContent === '受け取れます');
  await ui.screenshot({ path: `${shots}/1-empty.png` });

  const browser = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const page = await (await browser.newContext({ viewport: { width: 960, height: 540 } })).newPage();
  page.setDefaultTimeout(8000);
  if (process.env.DEBUG_UI) setInterval(async () => console.log(await page.evaluate(() => [document.querySelector('#status').textContent, document.querySelector('#watch').hidden, document.querySelector('#sources').textContent, document.querySelector('#error').textContent].join('|')).catch(() => '')), 1000).unref();
  page.on('pageerror', (e) => check('ブラウザのエラー', false, e.message));
  await page.goto(`http://127.0.0.1:${PORT}/`);
  await page.fill('#pin', '000000' === pin ? '111111' : '000000');
  await page.click('button[type=submit]');
  await page.waitForFunction(() => /番号が違います/.test(document.querySelector('#error').textContent));
  await page.fill('#pin', pin);
  await page.click('button[type=submit]');
  await page.waitForSelector('#home:not([hidden])');
  await page.screenshot({ path: `${shots}/2-browser-home.png` });

  if (only.includes('air')) {
  // 1. iPhone (AirPlay) -> app -> browser
  const port = findPort(app.process().pid);
  const phone = spawn('python3', [path.join(root, '../airplay/test/fake_iphone.py'), '127.0.0.1', port, `${dir}/t.h264`, `${dir}/t.eld`, `${dir}/playfair.so`, '16'], { stdio: ['ignore', 'ignore', 'inherit'] });
  await ui.waitForFunction(() => document.querySelector('.tile video')?.videoWidth > 0, null, { timeout: 8000 });
  const f1 = await frames(ui, '.tile video');
  check('iPhone → アプリ', f1.w === 720 && f1.h === 1280 && f1.fps > 20, JSON.stringify(f1));
  await page.waitForFunction(() => document.querySelector('#video').videoWidth > 0, null, { timeout: 8000 });
  const f2 = await frames(page);
  check('iPhone → アプリ → ブラウザ（テレビ役）', f2.h > f2.w && f2.fps > 15, JSON.stringify(f2));
  check('音も届く', await page.evaluate(async () => {
    const c = new AudioContext(); const a = c.createAnalyser(); c.createMediaStreamSource(document.querySelector('#video').srcObject).connect(a);
    const b = new Float32Array(a.fftSize); let max = 0;
    for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 50)); a.getFloatTimeDomainData(b); max = Math.max(max, ...b); }
    return max > 0.02;
  }));
  await ui.hover('.tile'); await ui.click('.bRec');
  await ui.waitForTimeout(3500);
  await ui.screenshot({ path: `${shots}/3-airplay.png` });
  await page.mouse.move(100, 100); await page.screenshot({ path: `${shots}/4-browser-watch.png` });
  await ui.hover('.tile'); await ui.click('.bRec');
  await ui.waitForFunction(() => /保存しました/.test(document.querySelector('#toast').textContent));
  const file = (await ui.textContent('#toast')).split(': ')[1];
  const probe = execFileSync('ffprobe', ['-v', 'error', '-count_frames', '-show_entries', 'stream=codec_name,width,height,nb_read_frames', '-of', 'csv=p=0', file]).toString().trim().split('\n');
  check('録画', probe.length === 2 && /720,1280,(\d+)/.test(probe.join()) && Number(/1280,(\d+)/.exec(probe.join())[1]) > 60, `${path.basename(file)} ${probe.join(' / ')}`);
  await new Promise((r) => phone.on('exit', r));
  await ui.waitForFunction(() => !document.querySelector('.tile'), null, { timeout: 8000 });
  check('止めると画面が片付く', true);

  }
  if (only.includes('device')) {
  // 2. a device publishing over WebRTC (what the Android app does) -> app
  const dev = await (await browser.newContext()).newPage();
  await dev.goto(`http://127.0.0.1:${PORT}/`);
  await dev.evaluate((p) => {
    const c = document.createElement('canvas'); c.width = 1080; c.height = 1920; const g = c.getContext('2d'); let n = 0;
    setInterval(() => { g.fillStyle = `hsl(${n++ % 360} 60% 40%)`; g.fillRect(0, 0, 1080, 1920); g.fillStyle = '#fff'; g.font = '200px sans-serif'; g.fillText(String(Date.now() % 100000), 100, 900); }, 33);
    window.s = new Mado.Sender({ url: `ws://${location.host}/ws`, pin: p, name: 'Pixel', kind: 'android', stream: c.captureStream(30) });
  }, pin);
  await ui.waitForFunction(() => document.querySelector('.tile video')?.videoWidth > 0, null, { timeout: 8000 });
  await ui.waitForTimeout(1500);
  const f3 = await frames(ui, '.tile video');
  check('Android役 → アプリ', f3.h > f3.w && f3.fps > 15, JSON.stringify(f3));
  await dev.evaluate(() => window.s.link.ws.close());
  await ui.waitForTimeout(300);
  await ui.waitForFunction(() => document.querySelector('.tile video')?.videoWidth > 0, null, { timeout: 8000 });
  check('切れても自動でつながる', true);

  await dev.evaluate(() => window.s.stop());
  await ui.waitForFunction(() => !document.querySelector('.tile'), null, { timeout: 8000 });
  }
  if (only.includes('share')) {
  // 3. this PC's own screen -> browser
  await ui.click('#share');
  for (let i = 0; i < 10; i++) { // the virtual display sometimes refuses a capture
    await ui.waitForSelector('#screens img, #again', { timeout: 15000 });
    if (!await ui.isDisabled('#go')) break;
    if (await ui.locator('#again').count()) await ui.click('#again');
    await ui.waitForTimeout(300);
  }
  await ui.waitForTimeout(300);
  await ui.screenshot({ path: `${shots}/5-picker.png` });
  await ui.uncheck('#withAudio');
  await ui.click('#go');
  await ui.waitForFunction(() => !document.querySelector('#stopShare').hidden, null, { timeout: 8000 });
  if (process.env.DEBUG_UI) { await ui.waitForTimeout(3000);
    console.log(await ui.evaluate(async () => { const t = sharing.stream.getVideoTracks()[0]; const v = document.createElement('video'); v.muted = true; v.srcObject = sharing.stream; v.play(); await new Promise((r) => setTimeout(r, 1000)); return JSON.stringify([t.readyState, t.muted, t.getSettings(), v.videoWidth, v.getVideoPlaybackQuality().totalVideoFrames, document.querySelector('#shareState').textContent]); }));
    console.log(await page.evaluate(() => [document.querySelector('#watch').hidden, document.querySelector('#status').textContent, document.querySelector('#video').videoWidth].join('|'))); }
  await page.waitForFunction(() => document.querySelector('#video').videoWidth > 600, null, { timeout: 8000 });
  const f4 = await frames(page);
  check('パソコンの画面 → ブラウザ', f4.w >= 1024, JSON.stringify(f4));
  check('見ている台数の表示', /1台/.test(await ui.textContent('#shareState')), await ui.textContent('#shareState'));
  await ui.screenshot({ path: `${shots}/6-share.png` });
  await ui.click('#stopShare');
  await page.waitForFunction(() => /止まりました/.test(document.querySelector('#status').textContent));
  check('送信を止めたことがブラウザに伝わる', true);
  }
  await browser.close();
  await app.close();
  console.log(bad ? `${bad}件失敗` : '全部通りました');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL', e.stack.slice(0, 1500)); if (app) app.process().kill('SIGKILL'); process.exit(1); });

function findPort(pid) {
  const kids = execFileSync('pgrep', ['-P', String(pid), '-f', 'airplay-helper']).toString().trim();
  const mine = fs.readdirSync(`/proc/${kids}/fd`).map((f) => { try { return fs.readlinkSync(`/proc/${kids}/fd/${f}`); } catch { return ''; } });
  const ports = fs.readFileSync('/proc/net/tcp', 'utf8').split('\n').map((l) => l.trim().split(/\s+/))
    .filter((c) => c[3] === '0A' && mine.includes(`socket:[${c[9]}]`)).map((c) => parseInt(c[1].split(':')[1], 16)).filter((p) => p !== Number(PORT));
  // Playwright's own debugging port is inherited by the helper too; only AirPlay answers RTSP
  return ports.find((p) => {
    try { return execFileSync('python3', ['-c', `import socket;s=socket.create_connection(("127.0.0.1",${p}),2);s.settimeout(2);s.sendall(b"GET /info RTSP/1.0\\r\\nCSeq: 1\\r\\n\\r\\n");print(s.recv(20))`]).includes('RTSP'); } catch { return false; }
  });
}
