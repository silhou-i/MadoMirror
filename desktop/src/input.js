'use strict';
// Turns what a phone's fingers did into pointer and key input on this computer.
// Everything from the network is checked here; the helpers only ever see numbers this file made.
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');

// name: [Windows virtual key, Mac key code, X11 name, with Ctrl / Command]
const KEYS = {
  enter: [0x0d, 36, 'Return'], esc: [0x1b, 53, 'Escape'], backspace: [0x08, 51, 'BackSpace'], tab: [0x09, 48, 'Tab'],
  left: [0x25, 123, 'Left'], up: [0x26, 126, 'Up'], right: [0x27, 124, 'Right'], down: [0x28, 125, 'Down'], win: [0x5b, 0, 'Super_L'],
  copy: [0x43, 8, 'c', 1], paste: [0x56, 9, 'v', 1], undo: [0x5a, 6, 'z', 1], all: [0x41, 0, 'a', 1],
};
const MAX_TEXT = 2000;

/** One message from a phone -> helper commands. rect is the shared screen in the helper's units. */
function commands(m, rect) {
  if (!m || typeof m !== 'object') return [];
  const place = () => {
    if (typeof m.x !== 'number' || typeof m.y !== 'number' || !(m.x >= 0 && m.x <= 1 && m.y >= 0 && m.y <= 1)) return null;
    return ['m', rect.x + Math.min(rect.width - 1, Math.floor(m.x * rect.width)), rect.y + Math.min(rect.height - 1, Math.floor(m.y * rect.height))];
  };
  const p = place();
  const left = [['d', 'l'], ['u', 'l']];
  switch (m.t) {
    case 'click': return p ? [p, ...left] : [];
    case 'double': return p ? [p, ...left, ...left] : [];
    case 'right': return p ? [p, ['d', 'r'], ['u', 'r']] : [];
    case 'down': return p ? [p, ['d', 'l']] : [];
    case 'move': return p ? [p] : [];
    case 'up': return p ? [p, ['u', 'l']] : [['u', 'l']];
    case 'scroll': return p && Number.isFinite(m.d) ? [p, ['w', Math.round(Math.max(-1200, Math.min(1200, m.d)))]] : [];
    case 'key': return Object.hasOwn(KEYS, m.k) ? [['k', m.k]] : [];
    case 'text': return typeof m.s === 'string' && m.s ? [['t', m.s.slice(0, MAX_TEXT).replace(/\r\n?/g, '\n')]] : [];
    default: return [];
  }
}

const hex = (s) => [...Array(s.length).keys()].map((i) => s.charCodeAt(i).toString(16).padStart(4, '0')).join('');
const lines = {
  win32: (c) => (c[0] === 'k' ? `k ${KEYS[c[1]][3] || 0} ${KEYS[c[1]][0]}` : c[0] === 't' ? `t ${hex(c[1])}` : c.join(' ')),
  darwin: (c) => (c[0] === 'k' ? (c[1] === 'win' ? '' : `k ${KEYS[c[1]][3] || 0} ${KEYS[c[1]][1]}`) : c.join(' ')),
  linux: ([a, b, c]) => {
    const button = b === 'r' ? 3 : 1;
    if (a === 'm') return `mousemove ${b} ${c}`;
    if (a === 'd') return `mousedown ${button}`;
    if (a === 'u') return `mouseup ${button}`;
    if (a === 'w') return `click --repeat ${Math.max(1, Math.round(Math.abs(b) / 120))} ${b > 0 ? 4 : 5}`;
    if (a === 'k') return `key ${KEYS[b][3] ? 'ctrl+' : ''}${KEYS[b][2]}`;
    return `key ${[...b].map((ch) => (ch === '\n' ? 'Return' : `U${ch.codePointAt(0).toString(16)}`)).join(' ')}`;
  },
};

class Input {
  /** exe: the Windows helper. getRect: where the shared screen is now. paste: types text through the clipboard (Mac). */
  constructor({ exe, getRect, paste, onfail, onstate }) { Object.assign(this, { exe, getRect, paste, onfail, onstate, down: false }); }

  start() {
    this.stop();
    const [cmd, args] = process.platform === 'win32' ? [this.exe, []]
      : process.platform === 'darwin' ? ['/usr/bin/osascript', ['-l', 'JavaScript', '-e', fs.readFileSync(path.join(__dirname, 'input-mac.js'), 'utf8')]]
      : ['xdotool', ['-']];
    const child = this.child = spawn(cmd, args, { stdio: ['pipe', process.platform === 'win32' ? 'pipe' : 'ignore', 'ignore'], windowsHide: true });
    if (child.stdout) child.stdout.on('data', (d) => { const w = String(d).trim().split(/\s+/).pop(); if (this.child === child && this.onstate) this.onstate(w); });
    child.stdin.on('error', () => {});
    let over = false;
    const gone = (e) => { if (over) return; over = true; if (this.child === child) { this.child = null; this.onfail(e && e.code === 'ENOENT' && cmd === 'xdotool' ? '「xdotool」を入れてから、もう一度許可してください。' : e && e.message ? e.message : '操作の部品が止まりました'); } };
    child.on('error', gone);
    child.on('exit', gone);
  }

  stop() {
    const c = this.child;
    if (!c) return;
    this.release();
    this.child = null;
    c.stdin.end();
  }

  release() { if (this.down) { this.down = false; this.write([['u', 'l']]); } }

  send(m) {
    if (!this.child) return;
    if (m && m.t === 'release') { this.release(); return; }
    const rect = this.getRect();
    if (!rect) return;
    const list = commands(m, rect);
    if (!list.length) return;
    if (m.t === 'down') this.down = true;
    if (m.t === 'up') { if (!this.down) return; this.down = false; }
    if (m.t === 'text' && process.platform === 'darwin') { this.paste(list[0][1], () => this.write([['k', 'paste']])); return; }
    if (m.t === 'double') { this.write(list.slice(0, 3)); setTimeout(() => this.write(list.slice(3)), 40); return; } // two clicks at the very same moment are not a double click
    this.write(list);
  }

  write(list) { if (this.child) this.child.stdin.write(list.map(lines[process.platform] || lines.linux).filter(Boolean).map((l) => `${l}\n`).join('')); }
}

module.exports = { Input, commands, lines };
