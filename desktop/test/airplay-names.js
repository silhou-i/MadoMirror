'use strict';
// node test/airplay-names.js HELPER [prefix command]: two receivers at once must show up as two, each at its own port.
const { spawn } = require('child_process');
const os = require('os');
const path = require('path');
const { Bonjour } = require('bonjour-service');
const { FrameParser } = require('../src/frames');
const [helper, ...prefix] = process.argv.slice(2);
const want = new Map(), found = new Map();
const kids = ['居間のPC', '居間のPC 2'].map((name, i) => {
  const cmd = [...prefix, helper, '--name', name, '--mac', `02:11:22:33:44:5${i}`, '--key', path.join(os.tmpdir(), `names-${process.pid}-${i}.pem`)];
  const p = spawn(cmd[0], cmd.slice(1), { stdio: ['pipe', 'pipe', 'inherit'] });
  const f = new FrameParser((t, us, d) => { const e = JSON.parse(d); if (e.event === 'ready') want.set(name, e.port); });
  p.stdout.on('data', (d) => f.push(d));
  return p;
});
const b = new Bonjour();
// look only once both are up: starting Wine can take a while
const up = setInterval(() => { if (want.size < 2) return; clearInterval(up); setTimeout(look, 1500); }, 200);
const end = setTimeout(finish, 45000);
function look() { b.find({ type: 'airplay' }, (s) => found.set(s.name, { port: s.port, id: s.txt.deviceid, pk: (s.txt.pk || '').slice(0, 8) })); setTimeout(finish, 5000); }
function finish() {
  clearTimeout(end);
  kids.forEach((p) => p.stdin.end());
  console.log(Object.fromEntries(want), Object.fromEntries(found));
  const v = [...want.keys()].map((n) => found.get(n));
  const ok = want.size === 2 && v.every(Boolean) && [...want].every(([n, port]) => found.get(n).port === port) && v[0].id !== v[1].id && v[0].pk !== v[1].pk;
  console.log(ok ? 'PASS' : 'FAIL');
  setTimeout(() => process.exit(ok ? 0 : 1), 1000);
}
