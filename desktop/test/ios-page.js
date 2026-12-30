'use strict';
// The page as an iPhone or iPad sees it: installing the Home Screen icon and opening from it.
// Chromium stands in for Safari, so this checks our own logic, not Safari's. Run: node test/ios-page.js [screenshot dir]
const assert = require('node:assert');
const path = require('path');
const { chromium, devices } = require('playwright');
const { Hub } = require('../src/hub');
const shots = process.argv[2];

(async () => {
  const hub = new Hub({ id: 'x', name: 'DESKTOP-TEST', pin: '123456', webDir: path.join(__dirname, '..', 'web') });
  const port = await hub.listen([0]);
  const run = async (name, resolves, device, app, fn) => {
    hub.host = resolves ? 'localhost' : 'not-found.invalid'; // localhost plays the PC's name, 127.0.0.1 its number address
    const b = await chromium.launch();
    const c = await b.newContext({ ...devices[device] });
    if (app) await c.addInitScript(() => Object.defineProperty(navigator, 'standalone', { value: true }));
    const p = await c.newPage();
    p.setDefaultTimeout(6000);
    try { await fn(p, c); if (shots) await p.screenshot({ path: path.join(shots, `${name}.png`), fullPage: true }); console.log('ok', name); } finally { await b.close(); }
  };
  const ip = `http://127.0.0.1:${port}/`, local = `http://localhost:${port}/`;
  try {
    await run('install-by-name', true, 'iPhone 15', false, async (p) => {
      await p.goto(`${ip}#123456`);
      await p.click('#installStart');
      await p.waitForURL(`${local}#123456i`);
      await p.waitForSelector('#installSteps', { state: 'visible' });
      assert.equal(p.url(), `${local}#123456i`);
    });
    await run('install-by-number', false, 'iPhone 15', false, async (p) => {
      await p.goto(`${ip}#123456`);
      await p.click('#installStart');
      await p.waitForSelector('#installSteps', { state: 'visible' });
      assert.equal(p.url(), `${ip}#123456i`);
    });
    await run('icon-ipad', true, 'iPad Pro 11', true, async (p) => {
      await p.goto(`${local}#123456i`);
      await p.waitForSelector('#home', { state: 'visible' });
      assert.equal(await p.isVisible('#install'), false);
      assert.equal(await p.isVisible('#sendApple'), true);
    });
    await run('icon-after-new-pin', true, 'iPhone 15', true, async (p) => {
      hub.setPin('222222');
      await p.goto(`${local}#123456i`);
      await p.waitForFunction(() => document.getElementById('error').textContent);
      await p.fill('#pin', '222222');
      await p.click('#pinForm button');
      await p.waitForSelector('#home', { state: 'visible' });
      await p.reload(); // the icon still carries the old number
      await p.waitForSelector('#home', { state: 'visible' });
    });
  } finally { hub.close(); }
})().catch((e) => { console.error(e); process.exit(1); });
