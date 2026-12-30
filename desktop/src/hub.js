'use strict';
// The hub every device meets at. It serves the viewer page and relays WebRTC
// signalling; pictures and sound go directly between devices, never through it.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { WebSocketServer } = require('ws');

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.apk': 'application/vnd.android.package-archive' };
const MAX_FAILS = 5;
const BLOCK_MS = 60000;

class Hub extends EventEmitter {
  constructor({ id, name, pin, webDir, apkPath, host = '' }) {
    super();
    Object.assign(this, { id, name, pin, webDir, apkPath, host });
    this.token = crypto.randomBytes(24).toString('hex'); // lets this app's own window in without the PIN
    this.clients = new Map(); // client id -> { ws, name, kind, source, watching }
    this.fails = new Map(); // ip -> { count, until }
    this.port = 0;
  }

  async listen(ports) {
    for (const port of ports) {
      this.server = http.createServer((req, res) => this.serve(req, res));
      const ok = await new Promise((resolve, reject) => {
        this.server.once('error', (e) => (e.code === 'EADDRINUSE' || e.code === 'EACCES' ? resolve(false) : reject(e)));
        this.server.listen(port, '0.0.0.0', () => resolve(true)); // every address shown is IPv4, and some PCs have IPv6 off
      });
      if (!ok) continue;
      this.port = this.server.address().port;
      this.wss = new WebSocketServer({ server: this.server, path: '/ws', maxPayload: 256 * 1024 });
      this.wss.on('connection', (ws, req) => this.connect(ws, req.socket.remoteAddress || ''));
      this.timer = setInterval(() => {
        for (const ws of this.wss.clients) {
          if (ws.dead) { ws.terminate(); continue; }
          ws.dead = true;
          ws.ping();
        }
      }, 5000);
      return this.port;
    }
    throw new Error('空いているポートがありません');
  }

  close() {
    clearInterval(this.timer);
    if (this.wss) for (const ws of this.wss.clients) ws.terminate();
    if (this.server) this.server.close();
  }

  setPin(pin) {
    this.pin = pin;
    for (const c of this.clients.values()) if (!c.local) c.ws.close(4001, 'pin changed');
  }

  serve(req, res) {
    let p;
    try { p = decodeURIComponent(req.url.split(/[?#]/)[0]); } catch { res.writeHead(400).end(); return; }
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405).end(); return; }
    if (p === '/info') {
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ app: 'madomirror', id: this.id, name: this.name, host: this.host, airNames: this.airNames || [], apk: this.hasApk() }));
      return;
    }
    let file;
    if (p === '/madomirror.apk') file = this.hasApk() ? this.apkPath : null;
    else {
      file = path.join(this.webDir, p === '/' ? 'index.html' : path.normalize(p));
      if (!file.startsWith(this.webDir + path.sep)) file = null;
    }
    const st = file && fs.statSync(file, { throwIfNoEntry: false });
    if (!st || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }).end('not found'); return; }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'content-length': st.size,
      'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY' });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(file).on('error', () => res.destroy()).pipe(res);
  }

  hasApk() { return !!this.apkPath && fs.existsSync(this.apkPath); }

  blocked(ip) {
    const f = this.fails.get(ip);
    if (f && f.until && f.until < Date.now()) { this.fails.delete(ip); return false; }
    return !!(f && f.until);
  }

  checkPin(ip, msg) {
    if (typeof msg.token === 'string' && safeEqual(msg.token, this.token)) return 'local';
    if (this.blocked(ip)) return 'blocked';
    if (safeEqual(String(msg.pin || ''), this.pin)) { this.fails.delete(ip); return 'ok'; }
    if (msg.pin) { // an empty PIN is a page asking whether one is needed, not a guess
      const f = this.fails.get(ip) || { count: 0, until: 0 };
      if (++f.count >= MAX_FAILS) f.until = Date.now() + BLOCK_MS;
      this.fails.set(ip, f);
    }
    return 'wrong';
  }

  connect(ws, ip) {
    let me = null;
    ws.on('error', () => {});
    ws.on('pong', () => { ws.dead = false; });
    const late = setTimeout(() => { if (!me) ws.close(4000, 'no hello'); }, 10000);
    ws.on('message', (raw) => {
      let m;
      try { m = JSON.parse(raw); } catch { return; }
      if (!m || typeof m !== 'object') return;
      if (!me) {
        if (m.type !== 'hello') return;
        const r = this.checkPin(ip, m);
        if (r !== 'ok' && r !== 'local') { send(ws, { type: 'denied', reason: r }); ws.close(4003, r); return; }
        clearTimeout(late);
        me = { id: crypto.randomUUID(), ws, local: r === 'local', name: text(m.name, '名前なし'), kind: text(m.kind, 'other'), source: null, watching: new Set() };
        this.clients.set(me.id, me);
        send(ws, { type: 'welcome', id: me.id, hub: this.name, sources: this.sources(me) });
        if (me.local && me.kind === 'host') this.broadcast();
        this.emit('change');
        return;
      }
      this.handle(me, m);
    });
    ws.on('close', () => {
      clearTimeout(late);
      if (!me) return;
      this.clients.delete(me.id);
      for (const s of me.watching) this.sendTo(s, { type: 'leave', viewer: me.id });
      if (me.source) this.dropSource(me);
      if (me.local && me.kind === 'host') this.broadcast();
      this.emit('change');
    });
  }

  handle(me, m) {
    if (m.type === 'publish') {
      const kind = text(m.kind, me.kind);
      me.source = { name: text(m.name, me.name), kind: kind === 'local' && !me.local ? 'other' : kind };
      this.broadcast();
    } else if (m.type === 'unpublish') {
      if (me.source) this.dropSource(me);
    } else if (m.type === 'watch') {
      const src = this.clients.get(m.source);
      if (!src || !src.source || src === me || this.hidden(src, me)) { send(me.ws, { type: 'gone', source: m.source }); return; }
      me.watching.add(src.id);
      send(src.ws, { type: 'join', viewer: me.id, name: me.name });
    } else if (m.type === 'unwatch') {
      if (me.watching.delete(m.source)) this.sendTo(m.source, { type: 'leave', viewer: me.id });
    } else if (m.type === 'signal') {
      // only between a viewer and a source it is watching
      const to = this.clients.get(m.to);
      if (to && (me.watching.has(to.id) || to.watching.has(me.id))) send(to.ws, { type: 'signal', from: me.id, data: m.data });
    }
    this.emit('change');
  }

  dropSource(me) {
    me.source = null;
    for (const c of this.clients.values()) if (c.watching.delete(me.id)) send(c.ws, { type: 'gone', source: me.id });
    this.broadcast();
  }

  // A phone should compress its picture once, not once for every viewer: only this PC watches it, and passes it on.
  hidden(src, viewer) {
    return src.source.kind === 'android' && !viewer.local && [...this.clients.values()].some((c) => c.local && c.kind === 'host');
  }

  sources(viewer) {
    return [...this.clients.values()].filter((c) => c.source && !this.hidden(c, viewer)).map((c) => ({ id: c.id, name: c.source.name, kind: c.source.kind }));
  }

  viewers() { return [...this.clients.values()].filter((c) => !c.local && c.watching.size).length; }
  broadcast() { for (const c of this.clients.values()) send(c.ws, { type: 'sources', sources: this.sources(c) }); }
  sendTo(id, m) { const c = this.clients.get(id); if (c) send(c.ws, m); }
}

function send(ws, m) { if (ws.readyState === 1) ws.send(JSON.stringify(m)); }
function text(v, fallback) { return (typeof v === 'string' && v.trim().slice(0, 60)) || fallback; }
function safeEqual(a, b) {
  const h = (s) => crypto.createHash('sha256').update(s).digest();
  return crypto.timingSafeEqual(h(a), h(b));
}

module.exports = { Hub };
