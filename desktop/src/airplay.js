'use strict';
// Runs airplay-helper (iPhone / iPad / Mac screen mirroring) and passes on what it receives.
const { spawn } = require('child_process');
const { EventEmitter } = require('events');
const fs = require('fs');
const { FrameParser } = require('./frames');

class AirPlay extends EventEmitter {
  constructor({ exe, keyFile, mac }) { super(); Object.assign(this, { exe, keyFile, mac }); this.state = 'off'; this.quickExits = 0; }

  available() { return !!this.exe && fs.existsSync(this.exe); }

  start({ name, pin }) {
    if (!this.available()) { this.set('unavailable'); return; }
    this.stop();
    this.options = { name, pin };
    const args = ['--name', name, '--mac', this.mac, '--key', this.keyFile, '--size', '1920x1080@60'];
    if (pin) args.push('--pin');
    const p = this.proc = spawn(this.exe, args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    const started = Date.now();
    this.set('starting');
    p.stdin.on('error', () => {});
    let log = '';
    p.stderr.on('data', (d) => { log = (log + d).slice(-2000); });
    const parser = new FrameParser((type, us, data) => {
      if (p !== this.proc) return;
      if (type === 'J') {
        const e = JSON.parse(data.toString('utf8'));
        if (e.event === 'ready') { this.port = e.port; this.set('ready'); }
        this.emit('event', e);
      } else this.emit('media', type, us, data);
    });
    p.stdout.on('data', (d) => { try { parser.push(d); } catch { p.kill(); } });
    const gone = (why) => {
      if (p !== this.proc) return;
      this.proc = null;
      this.emit('event', { event: 'end' });
      this.quickExits = Date.now() - started < 10000 ? this.quickExits + 1 : 0;
      this.set('error', `${why} ${log}`.trim());
      if (this.quickExits < 3) this.retry = setTimeout(() => this.start(this.options), 2000);
    };
    p.on('error', (e) => gone(e.message));
    p.on('exit', (code) => gone(`exit ${code}`));
  }

  stop() {
    clearTimeout(this.retry);
    const p = this.proc;
    this.proc = null;
    if (p) { p.stdin.end(); setTimeout(() => p.kill(), 1500).unref(); this.emit('event', { event: 'end' }); }
    this.set('off');
  }

  set(state, detail = '') { this.state = state; this.detail = detail; this.emit('state', state, detail); }
}

// An iPhone or iPad takes a whole receiver to itself, so there is one for each that may mirror at the same time.
// Each has its own name in the phone's list, and its own address and key, or the phone would take them for one.
const MAX_RECEIVERS = 4;
class Receivers extends EventEmitter {
  constructor({ exe, keyFile, mac }) { super(); Object.assign(this, { exe, keyFile, mac, list: [] }); }

  static names(name, count) { return Array.from({ length: count }, (_, i) => (i ? `${name} ${i + 1}` : name)); }

  start({ name, pin, count }) {
    this.stop();
    this.list = Receivers.names(name, count).map((n, i) => {
      const a = new AirPlay({ exe: this.exe, keyFile: i ? this.keyFile.replace(/(\.\w+)?$/, `-${i + 1}$1`) : this.keyFile, mac: this.address(i) });
      a.on('event', (e) => this.emit('event', i, e));
      a.on('media', (...m) => this.emit('media', i, ...m));
      a.on('state', () => this.emit('state'));
      a.start({ name: n, pin });
      return a;
    });
    this.emit('state');
  }
  address(i) { const b = this.mac.split(':'); b[5] = ((parseInt(b[5], 16) + i) & 255).toString(16).padStart(2, '0'); return b.join(':'); }

  stop() { for (const a of this.list) a.stop(); this.list = []; }

  // the one that needs attention first
  get state() { return ['unavailable', 'error', 'starting', 'ready'].find((s) => this.list.some((a) => a.state === s)) || 'off'; }
  get detail() { return (this.list.find((a) => a.state === 'error') || {}).detail || ''; }
  get ports() { return this.list.map((a) => a.port || 0); }
}

module.exports = { AirPlay, Receivers, MAX_RECEIVERS };
