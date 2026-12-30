'use strict';
// Linux, needs PulseAudio with two sinks "a" (playing 440 Hz) and "b" (880 Hz), a being the default: linux-sound.sh sets that up.
// The PC's real sound reaches a browser, and goes on after the output is switched.
const { _electron, chromium } = require('playwright');
const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const PORT = '8798';
let bad = 0, app;
const check = (n, ok, i = '') => { console.log(ok ? 'ok  ' : 'FAIL', n, i); if (!ok) bad++; };
(async () => {
  app = await _electron.launch({ executablePath: process.env.MADO_EXE || require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox'], env: { ...process.env, MADO_USERDATA: fs.mkdtempSync(path.join(process.argv[2], 'ud-')), MADO_PORT: PORT } });
  const ui = await app.firstWindow();
  ui.setDefaultTimeout(9000);
  await ui.waitForFunction(() => /^\d{6}$/.test(document.querySelector('#pin').textContent));
  const pin = await ui.textContent('#pin');
  await ui.click('#share');
  for (let i = 0; i < 10; i++) { await ui.waitForSelector('#screens img, #again', { timeout: 15000 }); if (!await ui.isDisabled('#go')) break; if (await ui.locator('#again').count()) await ui.click('#again'); await ui.waitForTimeout(300); }
  await ui.check('#withAudio'); await ui.click('#go');
  await ui.waitForSelector('#stopShare:not([hidden])');
  const b = await chromium.launch({ args: ['--autoplay-policy=no-user-gesture-required', '--mute-audio'] });
  const p = await b.newPage();
  await p.goto(`http://127.0.0.1:${PORT}/#${pin}`);
  await p.waitForFunction(() => document.querySelector('#video').videoWidth > 0);
  const tone = () => p.evaluate(async () => {
    const c = new AudioContext(), n = c.createAnalyser(); n.fftSize = 8192; c.createMediaStreamSource(document.querySelector('#video').srcObject).connect(n);
    await new Promise((r) => setTimeout(r, 900)); const d = new Float32Array(4096); n.getFloatFrequencyData(d); let k = 1; for (let i = 1; i < 4096; i++) if (d[i] > d[k]) k = i;
    const hz = Math.round(k * c.sampleRate / 8192); await c.close(); return d[k] > -70 ? hz : 0;
  });
  const until = async (hz) => { let t = 0; for (let i = 0; i < 12; i++) { t = await tone(); if (Math.abs(t - hz) < 12) break; } return t; };
  const near = (a, hz) => Math.abs(a - hz) < 12;
  let t = await until(440); check('パソコンの音がブラウザに届く', near(t, 440), `${t}Hz`);
  execSync('pactl set-default-sink b');
  const s = Date.now(); t = await until(880); check('出力先を切り替えても音が続く', near(t, 880), `${t}Hz ${Math.round((Date.now() - s) / 1000)}秒`);
  await b.close(); await app.close();
  console.log(bad ? `${bad}件失敗` : '全部通りました'); process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL', e.message.slice(0, 500)); if (app) app.process().kill('SIGKILL'); process.exit(1); });
