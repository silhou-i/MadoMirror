'use strict';
// xvfb-run -a -s "-screen 0 1280x800x24" node test/popout-e2e.js WORKDIR SHOTS
// A picture in its own window: opening it from the menu, frame on and off, the buttons, moving, reconnecting.
// With no window manager on the display, minimise and maximise are checked as calls, not as pictures.
const { _electron, chromium } = require('playwright');
const fs = require('fs');
const path = require('path');
const [dir, shots] = process.argv.slice(2);
const PORT = '8794';
let bad = 0, app;
const check = (name, ok, info = '') => { console.log(ok ? 'ok  ' : 'FAIL', name, info); if (!ok) bad++; };
(async () => {
  app = await _electron.launch({ executablePath: process.env.MADO_EXE || require('electron'), args: [path.join(__dirname, '..'), '--no-sandbox', '--lang=ja'], env: { ...process.env, MADO_USERDATA: fs.mkdtempSync(path.join(dir, 'ud-')), MADO_PORT: PORT } });
  const ui = await app.firstWindow();
  ui.setDefaultTimeout(8000);
  ui.on('pageerror', (e) => check('画面のエラー', false, e.message));
  ui.on('console', (m) => { if (m.type() === 'error') check('コンソールのエラー', false, m.text()); });
  await ui.waitForFunction(() => /^\d{6}$/.test(document.querySelector('#pin').textContent));
  const pin = await ui.textContent('#pin');
  // the menu is native; choose from it by name
  await app.evaluate(({ Menu }) => {
    const build = Menu.buildFromTemplate;
    Menu.buildFromTemplate = (t) => { const m = build(t); global.labels = t.map((i) => i.label); m.popup = ({ callback }) => { const i = t.find((x) => x.label === global.want); if (i) i.click(); callback(); }; return m; };
  });
  const choose = async (page, sel, label) => { await app.evaluate((_, l) => { global.want = l; }, label); await page.click(sel, { button: 'right', position: { x: 60, y: 200 } }); };
  const next = async (fn) => { const w = app.waitForEvent('window', { timeout: 8000 }); await fn(); const p = await w; p.setDefaultTimeout(8000); return p; };
  const native = (p, fn, arg) => app.browserWindow(p).then((w) => w.evaluate(fn, arg));
  const plays = async (p) => { await p.waitForFunction(() => document.querySelector('video')?.videoWidth > 0); const n = () => p.evaluate(() => document.querySelector('video').getVideoPlaybackQuality().totalVideoFrames); const a = await n(); await p.waitForTimeout(1000); return await n() - a; };

  const browser = await chromium.launch();
  const send = async (w, h) => {
    const dev = await (await browser.newContext()).newPage();
    await dev.goto(`http://127.0.0.1:${PORT}/`);
    await dev.evaluate(([p, W, H]) => {
      const c = document.createElement('canvas'); c.width = W; c.height = H; window.c = c; const g = c.getContext('2d'); let n = 0;
      setInterval(() => { g.fillStyle = `hsl(${n++ % 360} 50% 35%)`; g.fillRect(0, 0, c.width, c.height); g.fillStyle = '#fff'; g.font = '90px sans-serif'; g.fillText(String(n), 60, 400); }, 33);
      window.s = new Mado.Sender({ url: `ws://${location.host}/ws`, pin: p, name: 'Pixel', kind: 'android', stream: c.captureStream(30) });
    }, [pin, w, h]);
    return dev;
  };
  let dev = await send(720, 1280);
  await ui.waitForFunction(() => document.querySelector('.tile video')?.videoWidth > 0);

  let pop = await next(() => choose(ui, '.tile video', '別ウィンドウで開く'));
  const fps = await plays(pop);
  check('右クリックから別ウィンドウで開く', fps > 15, `${fps}コマ/秒 「${await pop.title()}」`);
  check('音は二重に鳴らない', await pop.evaluate(() => document.querySelector('video').muted));
  const b1 = await native(pop, (w) => w.getContentBounds());
  check('縦長の画面に合う形', Math.abs(b1.width / b1.height - 720 / 1280) < 0.03, JSON.stringify(b1));
  check('通常のときは枠なし用のボタンを出さない', !await pop.isVisible('#controls'));
  await pop.screenshot({ path: `${shots}/p1-normal.png` });

  const old = pop;
  pop = await next(() => choose(old, 'video', 'ボーダーレス（枠なし）で表示'));
  if (!old.isClosed()) await old.waitForEvent('close', { timeout: 5000 });
  check('ボーダーレスに切り替えても映る', await plays(pop) > 15);
  const b2 = await native(pop, (w) => ({ outer: w.getBounds(), inner: w.getContentBounds() }));
  check('枠がなく、同じ場所と大きさ', JSON.stringify(b2.outer) === JSON.stringify(b2.inner) && Math.abs(b2.inner.x - b1.x) < 3 && Math.abs(b2.inner.width - b1.width) < 3, JSON.stringify(b2.inner));

  const look = () => pop.evaluate(() => { const c = document.querySelector('#controls'); return { o: +getComputedStyle(c).opacity, y: Math.round(c.getBoundingClientRect().top) }; });
  await pop.mouse.move(40, 400); await pop.waitForTimeout(700);
  const hidden = await look();
  await pop.mouse.move(b1.width - 40, 20); await pop.waitForTimeout(90);
  const middle = await look();
  await pop.screenshot({ path: `${shots}/p2-moving.png`, animations: 'allow' });
  await pop.waitForTimeout(500);
  const shown = await look();
  await pop.screenshot({ path: `${shots}/p3-shown.png` });
  check('右上に合わせるとボタンが動いて出る', hidden.o === 0 && middle.o > 0 && middle.y < shown.y && shown.o === 1 && shown.y === 8, JSON.stringify([hidden, middle, shown]));
  await pop.mouse.move(40, 400); await pop.waitForTimeout(800);
  check('離れるとボタンが消える', (await look()).o === 0);

  await app.evaluate(({ BrowserWindow }) => { global.calls = []; for (const k of ['minimize', 'maximize']) { const f = BrowserWindow.prototype[k]; BrowserWindow.prototype[k] = function () { global.calls.push(k); if (k !== 'minimize') f.call(this); }; } });
  await pop.mouse.move(b1.width - 40, 20); await pop.waitForTimeout(500);
  await pop.click('#controls .top');
  check('常に手前', await native(pop, (w) => w.isAlwaysOnTop()));
  await pop.waitForFunction(() => document.querySelector('#controls .top').getAttribute('aria-pressed') === 'true');
  await pop.click('#controls .minimize');
  await pop.click('#controls .maximize');
  await pop.waitForTimeout(300);
  const calls = await app.evaluate(() => global.calls);
  check('最小化と最大化のボタン', calls.join() === 'minimize,maximize', calls.join());
  if (await native(pop, (w) => w.isMaximized())) { check('最大化中は「元に戻す」になる', await pop.getAttribute('#controls .maximize', 'title') === '元の大きさに戻す'); await pop.click('#controls .maximize'); await pop.waitForTimeout(300); }

  // dragging the picture moves the window; the pointer's place on the screen comes from the system, so play it
  const at = await native(pop, (w) => w.getBounds());
  await app.evaluate(({ screen }) => { global.cur = { x: 500, y: 400 }; screen.getCursorScreenPoint = () => global.cur; });
  await pop.mouse.move(100, 300); await pop.mouse.down();
  await pop.waitForTimeout(100);
  await app.evaluate(() => { global.cur = { x: 440, y: 430 }; });
  await pop.mouse.move(110, 310); await pop.waitForTimeout(200); await pop.mouse.up();
  const to = await native(pop, (w) => w.getBounds());
  check('つかんで動かせる', to.x - at.x === -60 && to.y - at.y === 30 && to.width === at.width, JSON.stringify([at, to]));

  await dev.evaluate(() => window.s.stop()); await dev.close();
  await pop.waitForFunction(() => /止まりました/.test(document.querySelector('#wait').textContent) && !document.querySelector('#wait').hidden);
  dev = await send(1280, 720);
  check('送り直すと、同じウィンドウにまた映る', await plays(pop) > 15);
  await pop.waitForTimeout(300);
  const b3 = await native(pop, (w) => w.getContentBounds());
  check('端末の向きに合わせて形が変わる', Math.abs(b3.width / b3.height - 1280 / 720) < 0.05, JSON.stringify(b3));

  const bl = pop;
  await bl.mouse.move(b3.width - 40, 20); await bl.waitForTimeout(500);
  pop = await next(() => bl.click('#controls .frame'));
  check('通常のウィンドウに戻せる', await plays(pop) > 15 && !await pop.isVisible('#controls'));
  check('常に手前は引き継ぐ', await native(pop, (w) => w.isAlwaysOnTop()));
  await Promise.all([pop.waitForEvent('close'), choose(pop, 'video', 'ウィンドウを閉じる')]);
  check('閉じても元のプレビューは残る', await ui.locator('.tile').count() === 1 && await ui.evaluate(() => popouts.size) === 0 && app.windows().length === 1, `${app.windows().length}`);
  await browser.close();
  await app.close();
  console.log(bad ? `${bad}件失敗` : '全部通りました');
  process.exit(bad ? 1 : 0);
})().catch((e) => { console.log('FAIL', e.stack.slice(0, 1200)); if (app) app.process().kill('SIGKILL'); process.exit(1); });
