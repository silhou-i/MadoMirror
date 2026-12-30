'use strict';
// xvfb-run -a -s "-screen 0 1280x800x24 -extension MIT-SHM" node test/many-e2e.js WORKDIR SHOTS
// An iPhone, an iPad and an Android phone on this PC at once, then this PC's screen on three devices at once.
const { _electron, chromium, devices } = require('playwright');
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const [dir, shots] = process.argv.slice(2);
const PORT = '8797', root = path.join(__dirname, '..');
let bad = 0, app;
const check = (name, ok, info = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, info); if (!ok) bad++; };
(async () => {
  app = await _electron.launch({ executablePath: process.env.MADO_EXE || require('electron'), args: [root, '--no-sandbox', '--lang=ja'], env: { ...process.env, MADO_USERDATA: fs.mkdtempSync(path.join(dir, 'ud-')), MADO_PORT: PORT } });
  const ui = await app.firstWindow();
  ui.setDefaultTimeout(9000);
  ui.on('pageerror', (e) => check('画面のエラー', false, e.message));
  await ui.waitForFunction(() => document.querySelector('#airState').textContent === '受け取れます');
  const pin = await ui.textContent('#pin');
  const air = await ui.evaluate(async () => (await mado.state()).airplay);
  check('受け取り口が2つ、別の名前と番号で開く', air.names.length === 2 && air.ports.length === 2 && air.ports[0] !== air.ports[1] && air.ports.every(Boolean), JSON.stringify([air.names, air.ports]));

  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const android = await (await b.newContext()).newPage();
  await android.goto(`http://127.0.0.1:${PORT}/`);
  await android.evaluate((p) => {
    const c = document.createElement('canvas'); c.width = 720; c.height = 1280; const g = c.getContext('2d'); let n = 0;
    setInterval(() => { g.fillStyle = `hsl(${n++ % 360} 60% 40%)`; g.fillRect(0, 0, 720, 1280); }, 33);
    window.s = new Mado.Sender({ url: `ws://${location.host}/ws`, pin: p, name: 'Pixel', kind: 'android', stream: c.captureStream(30) });
  }, pin);
  const phone = (i, name, sec) => { const p = spawn('python3', [path.join(root, '../airplay/test/fake_iphone.py'), '127.0.0.1', air.ports[i], `${dir}/t.h264`, `${dir}/t.eld`, `${dir}/playfair.so`, String(sec)], { stdio: ['ignore', 'ignore', 'inherit'], env: { ...process.env, PHONE_NAME: name } }); return new Promise((r) => p.on('exit', r)); };
  const a = phone(0, '私の iPhone', 9), c = phone(1, '私の iPad', 16);
  await ui.waitForFunction(() => { const v = [...document.querySelectorAll('.tile video')]; return v.length === 3 && v.every((x) => x.videoWidth > 0); });
  const fps = () => ui.evaluate(async () => { const t = [...document.querySelectorAll('.tile')], n = () => t.map((x) => x.querySelector('video').getVideoPlaybackQuality().totalVideoFrames), a0 = n(); await new Promise((r) => setTimeout(r, 2000)); const b0 = n(); return Object.fromEntries(t.map((x, i) => [x.querySelector('.name').textContent, Math.round((b0[i] - a0[i]) / 2)])); });
  const f = await fps();
  check('iPhone・iPad・Androidを同時に映す', Object.keys(f).sort().join() === ['Pixel', '私の iPad', '私の iPhone'].join() && Object.values(f).every((x) => x >= 20), JSON.stringify(f));
  await ui.screenshot({ path: `${shots}/m1.png` });
  check('どちらの音も届く', await ui.evaluate(async () => {
    const loud = async (v) => { const x = new AudioContext(), n = x.createAnalyser(); x.createMediaStreamSource(v.srcObject).connect(n); const d = new Float32Array(n.fftSize); let m = 0; for (let i = 0; i < 20; i++) { await new Promise((r) => setTimeout(r, 40)); n.getFloatTimeDomainData(d); m = Math.max(m, ...d); } return m > 0.02; };
    return (await Promise.all([0, 1].map((i) => loud(tiles.get(`airplay-${i}`).video)))).every(Boolean);
  }));
  const tv = await (await b.newContext()).newPage();
  await tv.goto(`http://127.0.0.1:${PORT}/#${pin}`);
  await tv.waitForFunction(() => document.querySelectorAll('#sources button').length === 3);
  check('ほかの端末からも3つとも選べる', true);
  await tv.click('#sources button:has-text("Pixel")');
  await tv.waitForFunction(() => document.querySelector('#video').videoWidth > 0);
  const tv2 = await (await b.newContext()).newPage();
  await tv2.goto(`http://127.0.0.1:${PORT}/#${pin}`); await tv2.click('#sources button:has-text("Pixel")');
  await tv2.waitForFunction(() => document.querySelector('#video').videoWidth > 0);
  check('PCと2台で見ても、スマホが圧縮するのは1回だけ', await android.evaluate(() => Object.keys(s.peers).length) === 1);
  await tv2.close();
  await a;
  await ui.waitForFunction(() => document.querySelectorAll('.tile').length === 2);
  const g = await fps();
  check('iPhoneを止めても、iPadとAndroidは続く', Object.keys(g).length === 2 && !g['私の iPhone'] && Object.values(g).every((x) => x >= 20), JSON.stringify(g));
  await c;
  await android.close(); await tv.close();
  await ui.waitForFunction(() => !document.querySelector('.tile'));

  await ui.click('#share');
  for (let i = 0; i < 10; i++) { await ui.waitForSelector('#screens img, #again', { timeout: 15000 }); if (!await ui.isDisabled('#go')) break; if (await ui.locator('#again').count()) await ui.click('#again'); await ui.waitForTimeout(300); }
  await ui.uncheck('#withAudio'); await ui.click('#go');
  await ui.waitForSelector('#stopShare:not([hidden])');
  const got = await Promise.all(['iPhone 15', 'iPad Pro 11', 'Pixel 7'].map(async (d) => {
    const p = await (await b.newContext({ ...devices[d] })).newPage();
    await p.goto(`http://127.0.0.1:${PORT}/#${pin}`); await p.click('#sources button');
    await p.waitForFunction(() => document.querySelector('#video').videoWidth > 0);
    return p;
  }));
  const views = await Promise.all(got.map((p) => p.evaluate(async () => { const v = document.querySelector('#video'), n = () => v.getVideoPlaybackQuality().totalVideoFrames, x = n(); await new Promise((r) => setTimeout(r, 2000)); return Math.round((n() - x) / 2); })));
  check('PCの画面を3台で同時に見る', views.every((x) => x > 10) && /3台/.test(await ui.textContent('#shareState')), `${views.join(' / ')}コマ/秒 ${await ui.textContent('#shareState')}`);

  const out = () => ui.evaluate(() => Object.values(sharing.sender.peers).map((p) => { const e = p.video.getParameters().encodings[0]; return `${e.maxFramerate}/${e.scaleResolutionDownBy}`; }));
  await got[0].click('#menuButton'); await got[0].click('label:has(#swLight)');
  await got[0].waitForFunction((w) => document.querySelector('#video').videoWidth < w * 0.8, await got[1].evaluate(() => document.querySelector('#video').videoWidth), { timeout: 9000 });
  const o = await out();
  check('「軽くする」を入れた端末だけ軽くなる', o.filter((x) => x === '30/1.5').length === 1, o.join(' '));
  await ui.evaluate(() => { const p = Object.values(sharing.sender.peers).find((p) => !p.light); p.pace.set(0, false); window.keep = setInterval(() => { p.far = true; }, 300); });
  await ui.waitForFunction(() => Object.values(sharing.sender.peers).find((p) => !p.light).video.getParameters().encodings[0].maxFramerate === 30, null, { timeout: 9000 });
  check('追いつけない端末は自動で軽くなる', true, (await out()).join(' '));

  await ui.selectOption('#airCount', '1');
  await ui.waitForFunction(async () => (await mado.state()).airplay.names.length === 1 && document.querySelector('#airState').textContent === '受け取れます');
  check('台数を変えられる', (await ui.evaluate(async () => (await mado.state()).airplay.ports)).length === 1);
  await b.close(); await app.close();
  console.log(bad ? `${bad}件失敗` : '全部通りました');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL', e.stack.slice(0, 1000)); if (app) app.process().kill('SIGKILL'); process.exit(1); });
