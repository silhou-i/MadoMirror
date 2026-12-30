'use strict';
const { app, BrowserWindow, ipcMain, session, desktopCapturer, shell, systemPreferences, powerSaveBlocker, Menu, dialog, screen, clipboard } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const { execFile } = require('child_process');
const QRCode = require('qrcode');
const { Bonjour } = require('bonjour-service');
const { Hub } = require('./hub');
const { Receivers, MAX_RECEIVERS } = require('./airplay');
const { Popouts } = require('./popouts');
const { Input } = require('./input');
const { lanAddresses, localHost } = require('./net');

const PORTS = [8765, 8766, 8767, 8768, 0];
const SERVICE = 'madomirror';
const isMac = process.platform === 'darwin', isLinux = process.platform === 'linux';
// Wayland lets no program place its own windows, nor move the pointer for another.
const isWayland = isLinux && (process.env.XDG_SESSION_TYPE === 'wayland' || !!process.env.WAYLAND_DISPLAY);

// Real addresses instead of random .local names, so older TVs can connect too.
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
// Windows may hand a video straight to the graphics driver as an overlay. With the same picture in two windows
// of different sizes some drivers scale it wrongly, so let the browser engine draw it like everything else.
app.commandLine.appendSwitch('disable_direct_composition_video_overlays');
if (process.env.MADO_USERDATA) app.setPath('userData', process.env.MADO_USERDATA);

// Under Wayland run through XWayland, so the borderless window can be moved. This has to be known before the start,
// and the menu entry says so already; from a terminal it takes a second start.
if (isWayland && process.env.DISPLAY && !process.argv.some((a) => a.startsWith('--ozone-platform'))) { // Electron adds the switch itself, so look at what was typed
  app.relaunch({ execPath: process.env.APPIMAGE || process.execPath, args: [...process.argv.slice(1), '--ozone-platform=x11'] });
  app.exit(0);
} else if (!app.requestSingleInstanceLock()) app.quit();
else app.whenReady().then(start).catch((e) => { require('electron').dialog.showErrorBox('起動できませんでした', String(e && e.message || e)); app.quit(); });

let input, shared = null; // the screen being shared: { displayId }
const displayOf = new Map(); // capture source id -> display id
let win, popouts, hub, airplay, settings, bonjour, browser, pickedSource = null, blocker = null;
const peers = new Map(); // other PCs running this app: id -> { id, name, address, port }
const recordings = new Map(); // id -> { stream, file }

const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
const newPin = () => String(crypto.randomInt(0, 1000000)).padStart(6, '0');

function loadSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch { /* first start */ }
  const mac = [2, ...crypto.randomBytes(5)].map((b) => b.toString(16).padStart(2, '0')).join(':');
  settings = { id: crypto.randomUUID(), name: os.hostname().replace(/\.local$/, '') || 'パソコン', pin: newPin(), mac, airplay: true, airplayPin: false, airplayCount: 2, ...s };
  saveSettings();
}
function saveSettings() {
  fs.mkdirSync(app.getPath('userData'), { recursive: true });
  fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2));
}

const res = (...p) => (app.isPackaged ? path.join(process.resourcesPath, ...p) : path.join(__dirname, '..', 'build', 'res', ...p));

async function start() {
  loadSettings();
  hub = new Hub({ id: settings.id, name: settings.name, pin: settings.pin, webDir: path.join(__dirname, '..', 'web'), apkPath: res('madomirror.apk'), host: localHost(os.hostname()) });
  await hub.listen(process.env.MADO_PORT ? [Number(process.env.MADO_PORT)] : PORTS);
  hub.on('change', pushState);
  startDiscovery();

  airplay = new Receivers({ exe: res('airplay', process.platform === 'win32' ? 'airplay-helper.exe' : 'airplay-helper'), keyFile: path.join(app.getPath('userData'), 'airplay.pem'), mac: settings.mac });
  airplay.on('event', (i, e) => toUi('airplay-event', i, e));
  airplay.on('media', (i, type, us, data) => toUi('airplay-media', i, type, us, data));
  airplay.on('state', pushState);

  input = new Input({ exe: res('input', 'input-helper.exe'), getRect: sharedRect, paste: pasteText, onfail: (why) => toUi('control-lost', why), onstate: (s) => toUi('control-state', s) });
  session.defaultSession.setPermissionRequestHandler((wc, permission, cb) => cb(wc === win?.webContents && ['media', 'display-capture', 'fullscreen'].includes(permission)));
  session.defaultSession.setDisplayMediaRequestHandler((req, cb) => {
    const want = pickedSource;
    pickedSource = null;
    if (!want) { try { cb({}); } catch { /* Electron throws, and the page gets its refusal */ } return; }
    if (!want.soundOnly) { // the same picture goes on, only its sound is taken again
      input.stop(); // permission to work the PC never carries over to another picture
      shared = displayOf.has(want.id) ? { displayId: displayOf.get(want.id) } : null;
    }
    const video = { id: want.id, name: want.name };
    cb(want.audio ? { video, audio: 'loopback' } : { video });
  });

  if (!isMac) Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1180, height: 760, minWidth: 720, minHeight: 520, backgroundColor: '#101418', title: 'MadoMirror', show: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, backgroundThrottling: false },
  });
  win.once('ready-to-show', () => win.show());
  popouts = new Popouts(win); // and refuses every other new window
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('closed', () => { win = null; app.quit(); });
  await win.loadFile(path.join(__dirname, '..', 'ui', 'index.html'));
}

function startDiscovery() {
  bonjour = new Bonjour(undefined, () => {}); // discovery is a convenience; an address can always be typed
  bonjour.publish({ name: `${settings.name}-${settings.id.slice(0, 4)}`, type: SERVICE, port: hub.port, txt: { id: settings.id, name: settings.name } });
  browser = bonjour.find({ type: SERVICE });
  browser.on('up', (s) => {
    const id = s.txt && s.txt.id;
    const address = (s.addresses || []).find((a) => /^\d+\.\d+\.\d+\.\d+$/.test(a) && !a.startsWith('169.254.')) || (s.referer && s.referer.address);
    if (!id || id === settings.id || !address) return;
    peers.set(id, { id, name: s.txt.name || s.name, address, port: s.port });
    pushState();
  });
  browser.on('down', (s) => { if (s.txt && peers.delete(s.txt.id)) pushState(); });
}

function toUi(channel, ...args) { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); }

function state() {
  return {
    name: settings.name, pin: settings.pin, port: hub.port, token: hub.token, platform: process.platform, wayland: isWayland, addresses: lanAddresses(),
    peers: [...peers.values()], viewers: hub.viewers(), apk: hub.hasApk(),
    airplay: { enabled: settings.airplay, pin: settings.airplayPin, state: airplay.state, detail: airplay.detail, names: Receivers.names(settings.name, receivers()), max: MAX_RECEIVERS, ports: airplay.ports },
  };
}
let pending = null;
function pushState() { if (!pending) pending = setTimeout(() => { pending = null; toUi('state', state()); }, 50); }

const receivers = () => Math.max(1, Math.min(MAX_RECEIVERS, Math.floor(Number(settings.airplayCount)) || 1));
const airplayFits = () => fs.existsSync(airplay.exe); // Macs use their own receiver
function applyAirplay() {
  hub.airNames = settings.airplay && airplayFits() ? Receivers.names(settings.name, receivers()) : [];
  if (settings.airplay || !airplayFits()) airplay.start({ name: settings.name, pin: settings.airplayPin, count: receivers() });
  else { airplay.stop(); pushState(); }
}

function handle(channel, fn) {
  ipcMain.handle(channel, (e, ...args) => {
    if (!win || e.sender !== win.webContents) throw new Error('forbidden');
    return fn(...args);
  });
}

handle('ready', () => { applyAirplay(); return state(); });
handle('state', () => state());
handle('qr', (url) => QRCode.toDataURL(String(url), { margin: 1, width: 360 }));
handle('new-pin', () => { settings.pin = newPin(); saveSettings(); hub.setPin(settings.pin); pushState(); });
handle('set-airplay', (o) => {
  settings.airplay = !!o.enabled;
  settings.airplayPin = !!o.pin;
  settings.airplayCount = Number(o.count);
  settings.airplayCount = receivers();
  saveSettings();
  applyAirplay();
});
handle('screens', async () => {
  if (isMac && systemPreferences.getMediaAccessStatus('screen') === 'denied') {
    shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
    return { denied: true, list: [] };
  }
  const list = await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 200 } });
  for (const s of list) if (s.id.startsWith('screen')) displayOf.set(s.id, s.display_id);
  return { denied: false, list: list.filter((s) => s.name !== 'MadoMirror').map((s) => ({ id: s.id, name: s.name, screen: s.id.startsWith('screen'), image: s.thumbnail.toDataURL() })) };
});
// The shared screen in the units the input helper uses: real pixels on Windows and Linux, points on a Mac.
function sharedRect() {
  if (!shared) return null;
  const all = screen.getAllDisplays();
  const d = all.find((x) => String(x.id) === shared.displayId) || (all.length === 1 ? all[0] : null);
  if (!d) return null;
  if (isLinux) return { ...screen.dipToScreenPoint({ x: d.bounds.x, y: d.bounds.y }), width: Math.round(d.bounds.width * d.scaleFactor), height: Math.round(d.bounds.height * d.scaleFactor) };
  return process.platform === 'win32' ? screen.dipToScreenRect(null, d.bounds) : d.bounds;
}
// a Mac types text by pasting it; what was on the clipboard comes back afterwards
let clipBack = null;
function pasteText(text, paste) {
  if (clipBack) clearTimeout(clipBack.timer);
  const old = clipBack ? clipBack.old : clipboard.readText();
  clipboard.writeText(text);
  paste();
  clipBack = { old, timer: setTimeout(() => { clipBack = null; clipboard.writeText(old); }, 700) };
}
// answers with a reason when it cannot be turned on
handle('control', (on) => {
  if (!on) { input.stop(); return ''; }
  if (isWayland) return 'この Linux は Wayland で動いているため、端末からは操作できません。ログイン画面で「Xorg」を選ぶと操作できます。';
  if (!sharedRect()) return 'この画面は操作できません。画面全体を選んで送り直してください。';
  if (isMac && !systemPreferences.isTrustedAccessibilityClient(true)) return '「システム設定 → プライバシーとセキュリティ → アクセシビリティ」で MadoMirror を許可してから、もう一度押してください。';
  input.start();
  return '';
});
// A phone asks to work this PC; only someone at the PC can agree.
let asking = false;
handle('ask-control', async (name) => {
  if (asking) return { allowed: false, busy: true };
  asking = true;
  try {
    const away = win.isMinimized();
    if (away) win.restore();
    win.show();
    app.focus({ steal: true });
    win.flashFrame(true);
    const r = await dialog.showMessageBox(win, {
      type: 'question', title: 'MadoMirror', noLink: true, buttons: ['許可する', '許可しない'], defaultId: 1, cancelId: 1,
      message: `「${String(name).slice(0, 60)}」が、このパソコンの操作を求めています。`,
      detail: '許可すると、この画面を見ている端末から、マウスとキーボードを操作できるようになります。心当たりがなければ「許可しない」を押してください。',
      checkboxLabel: '次からは確認せずに許可する', checkboxChecked: false,
    });
    if (away && win) win.minimize(); // back out of the way of the work
    return { allowed: r.response === 0, always: r.response === 0 && r.checkboxChecked };
  } finally { asking = false; if (win) win.flashFrame(false); }
});
ipcMain.on('input', (e, m) => { if (win && e.sender === win.webContents) input.send(m); });
handle('pick', (id, name, audio) => { pickedSource = { id: String(id), name: String(name), audio: !!audio }; });
// Capturing normally needs a click just before it; this one follows a change of speakers instead.
handle('sound-again', (id, name) => {
  pickedSource = { id: String(id), name: String(name), audio: true, soundOnly: true };
  return win.webContents.executeJavaScript('takeSoundAgain()', true);
});
// Linux: the page is not told which output is in use, so ask the sound server (PulseAudio or PipeWire)
handle('sound-output', () => new Promise((resolve) => {
  const ask = ([cmd, ...args], next) => execFile(cmd, args, { timeout: 1500 }, (e, out) => (e ? next() : resolve(String(out).split('\n').filter((l) => !/volume/i.test(l)).join('\n').trim())));
  ask(['pactl', 'get-default-sink'], () => ask(['wpctl', 'inspect', '@DEFAULT_AUDIO_SINK@'], () => resolve('')));
}));
handle('keep-awake', (on) => {
  if (on && blocker === null) blocker = powerSaveBlocker.start('prevent-display-sleep');
  else if (!on && blocker !== null) { powerSaveBlocker.stop(blocker); blocker = null; }
});
handle('fullscreen', (on) => win.setFullScreen(!!on));
handle('menu', (items, id) => popouts.menu(items, id));
handle('pop-do', (id, action, a, b) => popouts.do(id, action, a, b));
handle('on-top', (on) => win.setAlwaysOnTop(!!on));

const recordDir = () => path.join(app.getPath('videos'), 'MadoMirror');
handle('rec-start', async (name, ext) => {
  const dir = recordDir();
  fs.mkdirSync(dir, { recursive: true });
  const d = new Date();
  const p2 = (n) => String(n).padStart(2, '0');
  const stamp = `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())}_${p2(d.getHours())}-${p2(d.getMinutes())}-${p2(d.getSeconds())}`;
  const safe = String(name).replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 40).replace(/[. ]+$/, '') || '画面';
  const suffix = ext === 'mp4' ? 'mp4' : 'webm';
  let file = path.join(dir, `${stamp}_${safe}.${suffix}`);
  for (let i = 2; fs.existsSync(file); i++) file = path.join(dir, `${stamp}_${safe}_${i}.${suffix}`);
  const id = crypto.randomUUID();
  recordings.set(id, { file, handle: await fs.promises.open(file, 'wx') });
  return id;
});
handle('rec-data', (id, data) => new Promise((resolve, reject) => {
  const r = recordings.get(id);
  if (!r) { reject(new Error('no such recording')); return; }
  const buf = Buffer.from(data);
  r.last = (r.last || Promise.resolve()).then(() => r.handle.appendFile(buf));
  r.last.then(resolve, reject);
}));
handle('rec-stop', async (id) => {
  const r = recordings.get(id);
  if (!r) return '';
  recordings.delete(id);
  await Promise.resolve(r.last).catch(() => {}); // rec-data already reported a failed write
  await r.handle.close();
  return r.file;
});
handle('open-recordings', () => { fs.mkdirSync(recordDir(), { recursive: true }); return shell.openPath(recordDir()); });

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
app.on('will-quit', () => {
  airplay?.stop();
  input?.stop();
  try { bonjour?.unpublishAll(() => {}); } catch { /* network already gone */ }
  hub?.close();
});
