'use strict';
// xvfb-run -a -s "-screen 0 1280x800x24 -extension MIT-SHM" node test/control-e2e.js WORKDIR SHOTS
// A phone working this PC: real touches on an emulated phone, and a window on the PC's screen that notes what arrives.
// On Linux the last step is xdotool; the Windows helper has its own test (input/test).
const { _electron, chromium, devices } = require('playwright');
const fs = require('fs');
const path = require('path');
const [dir, shots] = process.argv.slice(2);
const PORT = '8795';
let bad = 0, app;
const check = (name, ok, info = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, info); if (!ok) bad++; };
const near = (a, b, d = 3) => Math.abs(a - b) <= d;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
(async () => {
  app = await _electron.launch({ executablePath: process.env.MADO_EXE || require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox', '--lang=ja'], env: { ...process.env, MADO_USERDATA: fs.mkdtempSync(path.join(dir, 'ud-')), MADO_PORT: PORT } });
  const ui = await app.firstWindow();
  ui.setDefaultTimeout(8000);
  ui.on('pageerror', (e) => check('画面のエラー', false, e.message));
  await ui.waitForFunction(() => /^\d{6}$/.test(document.querySelector('#pin').textContent));
  const pin = await ui.textContent('#pin');

  await ui.click('#share');
  for (let i = 0; i < 10; i++) { // the virtual display sometimes refuses a capture
    await ui.waitForSelector('#screens img, #again', { timeout: 15000 });
    if (!await ui.isDisabled('#go')) break;
    if (await ui.locator('#again').count()) await ui.click('#again');
    await wait(300);
  }
  check('最初は操作を許可していない', !await ui.isChecked('#withControl'));
  await ui.uncheck('#withAudio');
  await ui.click('#go');
  await ui.waitForSelector('#stopShare:not([hidden])');
  // what the PC is showing: a page over the whole screen that notes every event
  const desk = await chromium.launch({ headless: false, args: ['--window-position=0,0', '--window-size=1280,800'] });
  const target = await (await desk.newContext({ viewport: null })).newPage();
  await target.setContent('<body style="margin:0;height:3000px;background:linear-gradient(#246,#a63)"><textarea style="position:fixed;left:100px;top:300px;width:500px;height:120px"></textarea></body>');
  await target.evaluate(() => {
    window.log = [];
    for (const t of ['mousedown', 'mouseup', 'mousemove', 'contextmenu', 'dblclick', 'wheel', 'keydown']) addEventListener(t, (e) => { if (t === 'contextmenu') e.preventDefault(); log.push({ t, x: e.screenX, y: e.screenY, b: e.button, k: e.key, d: e.deltaY, held: e.buttons }); }, { capture: true });
  });
  const got = async (ms = 500) => { await wait(ms); return target.evaluate(() => log.splice(0)); };

  await target.bringToFront();

  const b = await chromium.launch();
  const ctx = await b.newContext({ ...devices['iPhone 15 landscape'] });
  const phone = await ctx.newPage();
  phone.setDefaultTimeout(8000);
  phone.on('pageerror', (e) => check('スマホ側のエラー', false, e.message));
  await phone.goto(`http://127.0.0.1:${PORT}/#${pin}`);
  await phone.click('#sources button');
  await phone.waitForFunction(() => document.querySelector('#video').videoWidth > 0);
  await phone.waitForSelector('#askGo');
  check('許可がないと、スマホに案内が出る', /許可が必要/.test(await phone.textContent('#askText')));
  await phone.screenshot({ path: `${shots}/c5-ask.png` });

  const cdp = await ctx.newCDPSession(phone);
  const touch = (type, ...pts) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: pts.map(([x, y], id) => ({ x, y, id })) });
  const tap = async (x, y) => { await touch('touchStart', [x, y]); await wait(30); await touch('touchEnd'); };
  const slide = async (from, to, steps = 8) => { await touch('touchStart', ...from); await wait(90); for (let i = 1; i <= steps; i++) { await touch('touchMove', ...from.map((p, k) => [p[0] + (to[k][0] - p[0]) * i / steps, p[1] + (to[k][1] - p[1]) * i / steps])); await wait(20); } await touch('touchEnd'); };
  const { width: W, height: H } = phone.viewportSize();
  // where a point of the PC's 1280x800 screen is on the phone
  const on = (x, y) => phone.evaluate(([px, py]) => { const v = document.querySelector('#video'), r = v.getBoundingClientRect(), k = Math.min(r.width / v.videoWidth, r.height / v.videoHeight); return [r.left + (r.width - v.videoWidth * k) / 2 + px / 1280 * v.videoWidth * k, r.top + (r.height - v.videoHeight * k) / 2 + py / 800 * v.videoHeight * k]; }, [x, y]);

  await got(0);
  await tap(...await on(400, 500));
  check('許可する前は、触っても操作できない', !(await got()).some((e) => e.t === 'mousedown'));

  // the question on the PC is native; answer it from here
  await app.evaluate(({ dialog }) => { global.asked = []; global.answer = { response: 1, checkboxChecked: false }; dialog.showMessageBox = async (w, o) => { global.asked.push(o.message); return global.answer; }; });
  await phone.tap('#askGo');
  await phone.waitForFunction(() => /許可されませんでした/.test(document.querySelector('#askText').textContent));
  await got(0);
  await tap(...await on(400, 300));
  check('断ると操作できないまま', !(await got()).some((x) => x.t === 'mousedown'));
  await wait(5000); // a phone cannot ask again at once
  await app.evaluate(() => { global.answer = { response: 0, checkboxChecked: false }; });
  await phone.tap('#askGo');
  await phone.waitForFunction(() => /操作できます/.test(document.querySelector('#controlState').textContent));
  check('スマホから求めて、パソコンで許可できる', (await app.evaluate(() => global.asked)).length === 2 && !await phone.isVisible('#ask'), (await app.evaluate(() => global.asked))[1]);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].hide()); // the question had brought it in front of the target
  await wait(300);
  await ui.screenshot({ path: `${shots}/c0-pc.png` });
  await phone.screenshot({ path: `${shots}/c1-phone.png` });

  await got(0);
  await tap(...await on(400, 500));
  let e = await got();
  let downs = e.filter((x) => x.t === 'mousedown');
  check('タップ → 左クリック', downs.length === 1 && downs[0].b === 0 && near(downs[0].x, 400) && near(downs[0].y, 500), JSON.stringify(downs));

  const p = await on(700, 600);
  await tap(...p); await wait(80); await tap(...p);
  e = await got();
  downs = e.filter((x) => x.t === 'mousedown');
  check('ダブルタップ → 右クリックだけ', downs.length === 1 && downs[0].b === 2 && near(downs[0].x, 700) && e.some((x) => x.t === 'contextmenu'), JSON.stringify(downs));

  await slide([await on(300, 550)], [await on(800, 650)]);
  e = await got();
  const d = e.find((x) => x.t === 'mousedown'), u = e.find((x) => x.t === 'mouseup');
  check('1本指でなぞる → ドラッグ', d && u && d.b === 0 && near(d.x, 300) && near(d.y, 550) && near(u.x, 800, 4) && near(u.y, 650, 4) && e.filter((x) => x.t === 'mousemove' && x.held === 1).length >= 3, JSON.stringify([d, u]));

  const tf = () => phone.evaluate(() => { const v = remoteView(); return v; });
  await phone.evaluate(() => { window.remoteView = () => { const m = /translate\((.*?)px, ?(.*?)px\) scale\((.*?)\)/.exec(document.querySelector('#video').style.transform); return m ? { x: +m[1], y: +m[2], s: +m[3] } : { x: 0, y: 0, s: 1 }; }; });
  await slide([[W / 2 - 40, H / 2], [W / 2 + 40, H / 2]], [[W / 2 - 120, H / 2], [W / 2 + 120, H / 2]]);
  const z = await tf();
  check('2本指で広げる → 拡大', near(z.s, 3, 0.1), JSON.stringify(z));
  await slide([[W / 2 - 40, H / 2], [W / 2 + 40, H / 2]], [[W / 2 - 100, H / 2 + 50], [W / 2 - 20, H / 2 + 50]]);
  const z2 = await tf();
  check('2本指でなぞる → 映像の位置が動く', near(z2.x - z.x, -60) && near(z2.y - z.y, 50) && near(z2.s, z.s, 0.01), JSON.stringify(z2));
  check('2本指の操作ではパソコンに何も送らない', !(await got()).some((x) => x.t === 'mousedown'));
  await tap(...await on(640, 420));
  downs = (await got()).filter((x) => x.t === 'mousedown');
  check('拡大したままでも、触った場所に当たる', downs.length === 1 && near(downs[0].x, 640) && near(downs[0].y, 420), JSON.stringify(downs));
  await slide([[W / 2 - 120, H / 2], [W / 2 + 120, H / 2]], [[W / 2 - 40, H / 2], [W / 2 + 40, H / 2]]);
  check('つまむ → 縮小', near((await tf()).s, 1, 0.1));

  await phone.tap('#menuButton'); await wait(400);
  await phone.screenshot({ path: `${shots}/c2-menu.png` });
  check('ハンバーガーメニューが右側から開く', await phone.evaluate(() => { const r = document.querySelector('#menuPanel').getBoundingClientRect(); return Math.round(r.right) === innerWidth && r.width > 200; }));
  check('ボタンは右上', await phone.evaluate(() => { const r = document.querySelector('#menuButton').getBoundingClientRect(); return r.top < 20 && innerWidth - r.right < 80; }));
  await phone.tap('#miReset'); await wait(300);
  check('拡大と位置を元に戻せる', (await tf()).s === 1);

  await got(0);
  await phone.tap('#menuButton'); await wait(300); await phone.tap('#miDouble'); await wait(300);
  await tap(...await on(400, 500));
  e = await got();
  check('メニューからダブルクリック', e.some((x) => x.t === 'dblclick'), JSON.stringify(e.filter((x) => x.t !== 'mousemove')));

  await tap(...await on(300, 430)); await wait(500);
  await phone.tap('#menuButton'); await wait(300); await phone.tap('#miKeys'); await wait(200);
  await phone.fill('#typed', '日本語 abc😀'); await phone.tap('#typeForm button[type=submit]'); await wait(700);
  await phone.tap('[data-key=backspace]'); await wait(300);
  await phone.screenshot({ path: `${shots}/c3-keys.png` });
  const typed = await target.inputValue('textarea');
  check('文字とキーを送れる', typed === '日本語 abc', JSON.stringify(typed));
  await phone.tap('#keysClose');

  await phone.tap('#menuButton'); await wait(300); await phone.tap('#swScroll'); await wait(300);
  await got(0);
  await slide([await on(900, 700)], [await on(900, 300)]);
  e = await got();
  check('スクロールに切り替えられる', e.some((x) => x.t === 'wheel' && x.d > 0) && !e.some((x) => x.t === 'mousedown'));
  await phone.tap('#menuButton'); await wait(300); await phone.tap('#swScroll'); await wait(300);

  await phone.tap('#menuButton'); await wait(300); await phone.locator('#swHide').scrollIntoViewIfNeeded(); await phone.tap('#swHide'); await wait(300);
  check('トグルスイッチでメニューが消える', !await phone.isVisible('#menuButton'));
  await phone.screenshot({ path: `${shots}/c4-hidden.png` });
  await got(0);
  await tap(...await on(400, 500));
  check('左側のタップでは出てこず、クリックになる', !await phone.isVisible('#menuButton') && (await got()).some((x) => x.t === 'mousedown'));
  await tap(W * 2 / 3 + 20, H / 2);
  check('右側3分の1のタップでまた出て、クリックはしない', await phone.isVisible('#menuButton') && !(await got()).some((x) => x.t === 'mousedown') && !await phone.isChecked('#swHide'));

  // the PC takes permission back in the middle of a drag
  await touch('touchStart', await on(300, 550)); await wait(90); await touch('touchMove', await on(400, 560)); await wait(150);
  await ui.evaluate(() => document.querySelector('#control').click());
  await wait(200);
  e = await got();
  check('ドラッグ中に許可を切っても、押したままにならない', e.some((x) => x.t === 'mousedown') && e.some((x) => x.t === 'mouseup'));
  await touch('touchMove', await on(500, 600)); await touch('touchEnd');
  await tap(...await on(400, 500));
  check('許可を切ると操作できない', (await got()).length === 0);

  // and a phone that disappears in the middle of a drag
  await ui.evaluate(() => document.querySelector('#control').click());
  await phone.waitForFunction(() => /操作できます/.test(document.querySelector('#controlState').textContent));
  await got(0);
  await touch('touchStart', await on(300, 550)); await wait(90); await touch('touchMove', await on(400, 560)); await wait(150);
  await b.close();
  e = await got(1500);
  check('スマホが切れても、押したままにならない', e.some((x) => x.t === 'mousedown') && e.some((x) => x.t === 'mouseup'));

  await desk.close(); await app.close();
  console.log(bad ? `${bad}件失敗` : '全部通りました');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL', e.stack.slice(0, 1200)); if (app) app.process().kill('SIGKILL'); process.exit(1); });
