'use strict';
// The native side of the separate picture windows (ui/popout.js fills them in).
const { Menu, screen } = require('electron');

class Popouts {
  constructor(main) {
    this.main = main;
    this.wins = new Map(); // id -> BrowserWindow
    const wc = main.webContents;
    wc.setWindowOpenHandler(({ url, frameName }) => {
      const m = /^pop:(\d+):([01]):(\d+)x(\d+)$/.exec(frameName);
      if (!m || url !== 'about:blank') return { action: 'deny' };
      return { action: 'allow', overrideBrowserWindowOptions: this.options(m[1], m[2] === '1', Number(m[3]), Number(m[4])) };
    });
    wc.on('did-create-window', (w, { frameName }) => this.created(w, /^pop:(\d+):([01])/.exec(frameName)));
  }

  options(id, borderless, vw, vh) {
    const old = this.wins.get(id);
    const area = screen.getDisplayMatching((old || this.main).getBounds()).workArea;
    let b;
    if (old) {
      if (old.isFullScreen()) old.setFullScreen(false);
      b = old.isMaximized() ? old.getNormalBounds() : old.getContentBounds();
    } else {
      const s = Math.min(1, area.width * 0.6 / vw, area.height * 0.75 / vh) || 1;
      const width = Math.max(240, Math.round(vw * s)), height = Math.max(180, Math.round(vh * s));
      b = { width, height, x: Math.round(area.x + (area.width - width) / 2), y: Math.round(area.y + (area.height - height) / 2) };
    }
    return { ...b, useContentSize: true, frame: !borderless, minWidth: 160, minHeight: 120, backgroundColor: '#000000', title: 'MadoMirror',
      autoHideMenuBar: true, alwaysOnTop: !!old && old.isAlwaysOnTop(), fullscreenable: true, resizable: true, parent: undefined };
  }

  created(w, m) {
    const id = m[1], old = this.wins.get(id);
    w.borderless = m[2] === '1';
    this.wins.set(id, w);
    w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    w.webContents.on('will-navigate', (e) => e.preventDefault());
    if (old) {
      if (!w.borderless) w.setContentBounds(old.isMaximized() ? old.getNormalBounds() : old.getContentBounds());
      if (old.isMaximized()) w.maximize();
    }
    // the page must be laid out for the size the window really has; look again whenever it may have changed
    const look = (ms) => setTimeout(() => this.matchSize(w), ms);
    let settle;
    w.on('resize', () => { if (w.nudging) return; clearTimeout(settle); settle = look(400); });
    look(400); look(1500);
    const tell = () => { if (this.wins.get(id) === w && !this.main.isDestroyed()) this.main.webContents.send('pop-state', id, { maximized: w.isMaximized(), fullscreen: w.isFullScreen(), onTop: w.isAlwaysOnTop() }); };
    for (const e of ['maximize', 'unmaximize', 'enter-full-screen', 'leave-full-screen', 'always-on-top-changed']) w.on(e, tell);
    w.on('closed', () => { if (this.wins.get(id) === w) this.wins.delete(id); });
    tell();
  }

  // If the page still believes in another size, the picture is drawn into a part of the window:
  // changing the size by a pixel and back makes the system report it again.
  async matchSize(w) {
    if (w.isDestroyed() || w.nudging || w.drag || w.isMinimized() || w.isMaximized() || w.isFullScreen()) return false;
    const page = await w.webContents.executeJavaScript('[innerWidth, innerHeight]').catch(() => null);
    if (!page || w.isDestroyed()) return false;
    const b = w.getContentBounds(), zoom = w.webContents.getZoomFactor();
    if (Math.abs(page[0] * zoom - b.width) <= 3 && Math.abs(page[1] * zoom - b.height) <= 3) return false;
    w.nudging = true;
    w.setContentBounds({ ...b, width: b.width + 1, height: b.height + 1 });
    await new Promise((r) => setTimeout(r, 60));
    if (!w.isDestroyed()) w.setContentBounds(b);
    setTimeout(() => { w.nudging = false; }, 200);
    return true;
  }

  do(id, action, a, b) {
    const w = this.wins.get(String(id));
    if (!w || w.isDestroyed()) return;
    if (action === 'minimize') w.minimize();
    else if (action === 'maximize') { if (w.isFullScreen()) w.setFullScreen(false); else if (w.isMaximized()) w.unmaximize(); else w.maximize(); }
    else if (action === 'fullscreen') w.setFullScreen(!w.isFullScreen());
    else if (action === 'top') w.setAlwaysOnTop(!w.isAlwaysOnTop());
    else if (action === 'drag-end') w.drag = null;
    else if (action === 'drag-start') { const c = screen.getCursorScreenPoint(), at = w.getBounds(); w.drag = { dx: at.x - c.x, dy: at.y - c.y, width: at.width, height: at.height }; }
    else if (action === 'drag' && w.drag) { // the size is repeated because moving between differently scaled screens would change it
      const c = screen.getCursorScreenPoint();
      w.setBounds({ x: c.x + w.drag.dx, y: c.y + w.drag.dy, width: w.drag.width, height: w.drag.height });
    } else if (action === 'fit') this.fit(w, Number(a), Number(b));
  }

  // follow a phone being turned: same area, new shape, same centre
  fit(w, vw, vh) {
    if (!(vw > 0 && vh > 0)) return;
    const ratio = vw / vh;
    if (w.borderless) w.setAspectRatio(ratio);
    if (w.isMaximized() || w.isFullScreen() || w.isMinimized()) return;
    const b = w.getContentBounds();
    if (Math.abs(b.width / b.height - ratio) < 0.02) return;
    const area = screen.getDisplayMatching(b).workArea;
    let width = Math.sqrt(b.width * b.height * ratio), height = width / ratio;
    const s = Math.min(1, area.width / width, (area.height - 40) / height);
    width = Math.round(width * s); height = Math.round(height * s);
    const x = Math.round(b.x + (b.width - width) / 2), y = Math.round(b.y + (b.height - height) / 2);
    w.setContentBounds({ width, height, x: Math.max(area.x, Math.min(x, area.x + area.width - width)), y: Math.max(area.y + (w.borderless ? 0 : 32), Math.min(y, area.y + area.height - height)) });
  }

  menu(items, id) {
    return new Promise((resolve) => {
      let picked = '';
      const menu = Menu.buildFromTemplate(items.map((i) => (i ? { label: String(i.label), enabled: i.enabled !== false, type: 'checked' in i ? 'checkbox' : 'normal', checked: !!i.checked, click: () => { picked = i.id; } } : { type: 'separator' })));
      const window = this.wins.get(String(id)) || this.main;
      menu.popup({ window, callback: () => setTimeout(() => resolve(picked), 30) }); // on some systems the click arrives just after closing
    });
  }
}
module.exports = { Popouts };
