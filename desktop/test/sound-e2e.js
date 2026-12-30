'use strict';
// xvfb-run -a -s "-screen 0 1280x800x24 -extension MIT-SHM" node test/sound-e2e.js WORKDIR
// The PC's speakers are switched while a phone is listening. Linux cannot capture the system's sound, so a tone stands in
// for each output: 440 Hz before, silence once it is switched away, 880 Hz from the new one.
const { _electron, chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');
const PORT = '8796';
let bad = 0, app;
const check = (name, ok, info = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, info); if (!ok) bad++; };
(async () => {
  app = await _electron.launch({ executablePath: process.env.MADO_EXE || require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox', '--lang=ja'], env: { ...process.env, MADO_USERDATA: fs.mkdtempSync(path.join(process.argv[2], 'ud-')), MADO_PORT: PORT } });
  const ui = await app.firstWindow();
  ui.setDefaultTimeout(8000);
  ui.on('pageerror', (e) => check('画面のエラー', false, e.message));
  await ui.waitForFunction(() => /^\d{6}$/.test(document.querySelector('#pin').textContent));
  await ui.evaluate(() => {
    const md = navigator.mediaDevices, real = md.getDisplayMedia.bind(md);
    window.out = 'スピーカー'; window.takes = []; window.failNext = 0;
    md.enumerateDevices = async () => [{ kind: 'audiooutput', deviceId: 'default', groupId: 'g', label: `既定 - ${window.out}` }];
    md.getDisplayMedia = async (c) => {
      const s = await real({ video: c.video }); // the real capture must be allowed too, without a click
      if (window.failNext-- > 0) { s.getTracks().forEach((t) => t.stop()); window.takes.push('失敗'); throw new Error('no device'); }
      const a = new AudioContext(), o = a.createOscillator(), g = a.createGain(), d = a.createMediaStreamDestination(), mine = window.out;
      o.frequency.value = mine === 'スピーカー' ? 440 : 880; o.connect(g).connect(d); o.start();
      setInterval(() => { g.gain.value = window.out === mine ? 0.5 : 0; }, 50);
      s.addTrack(d.stream.getAudioTracks()[0]); window.takes.push(mine);
      return s;
    };
  });
  await ui.evaluate(() => { setInterval(async () => { const s = sharing; if (!s || s.speakers === undefined) return; const now = await pageSpeakers(); if (s.page === undefined) s.page = now; if (now !== s.page) { s.page = now; renewSound(s); } }, 500); }); // how Windows is asked
  await ui.click('#share');
  for (let i = 0; i < 10; i++) { await ui.waitForSelector('#screens img, #again', { timeout: 15000 }); if (!await ui.isDisabled('#go')) break; if (await ui.locator('#again').count()) await ui.click('#again'); await ui.waitForTimeout(300); }
  await ui.check('#withControl'); await ui.click('#go');
  await ui.waitForSelector('#stopShare:not([hidden])');
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required'] });
  const listen = async () => { const p = await (await b.newContext({ ...devices['iPhone 15'] })).newPage(); await p.goto(`http://127.0.0.1:${PORT}/#${await ui.textContent('#pin')}`); await p.click('#sources button'); await p.waitForFunction(() => document.querySelector('#video').videoWidth > 0); return p; };
  const pitch = (p) => p.evaluate(async () => {
    window.ac = window.ac || new AudioContext();
    const a = ac.createAnalyser(); a.fftSize = 8192; ac.createMediaStreamSource(document.querySelector('#video').srcObject).connect(a);
    await new Promise((r) => setTimeout(r, 700));
    const f = new Float32Array(a.frequencyBinCount); a.getFloatFrequencyData(f);
    let m = 0; f.forEach((v, i) => { if (v > f[m]) m = i; });
    return f[m] < -70 ? 0 : Math.round(m * ac.sampleRate / a.fftSize);
  });
  const near = (a, x) => Math.abs(a - x) < 15;
  const phone = await listen();
  const f1 = await pitch(phone);
  check('最初の出力の音が届く', near(f1, 440), `${f1}Hz`);
  await phone.evaluate(() => { window.n0 = document.querySelector('#video').getVideoPlaybackQuality().totalVideoFrames; });
  await ui.evaluate(() => { window.failNext = 1; window.out = 'イヤホン'; });
  await ui.waitForFunction(() => window.takes.includes('イヤホン'), null, { timeout: 9000 });
  await phone.waitForTimeout(500);
  const f2 = await pitch(phone);
  check('出力を切り替えても、新しい出力の音が続く（1回失敗してもやり直す）', near(f2, 880), `${f2}Hz ${await ui.evaluate(() => window.takes.join())}`);
  check('映像と操作の許可はそのまま', await phone.evaluate(() => /操作できます/.test(document.querySelector('#controlState').textContent) && !!document.querySelector('#video').srcObject.getVideoTracks()[0]) && await ui.isVisible('#stopShare') && await app.evaluate(() => true));
  const f3 = await pitch(await listen());
  check('あとから見た端末にも、新しい出力の音が届く', near(f3, 880), `${f3}Hz`);
  await ui.evaluate(() => { window.out = 'スピーカー'; });
  await ui.waitForFunction(() => window.takes.filter((x) => x === 'スピーカー').length === 2, null, { timeout: 9000 });
  await phone.waitForTimeout(500);
  const f4 = await pitch(phone);
  check('元の出力に戻しても続く', near(f4, 440), `${f4}Hz`);
  await b.close(); await app.close();
  console.log(bad ? `${bad}件失敗` : '全部通りました');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL', e.stack.slice(0, 1000)); if (app) app.process().kill('SIGKILL'); process.exit(1); });
