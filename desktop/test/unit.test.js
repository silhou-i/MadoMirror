'use strict';
const test = require('node:test');
const assert = require('node:assert');
const path = require('path');
const http = require('http');
const WebSocket = require('ws');
const { Hub } = require('../src/hub');
const { FrameParser } = require('../src/frames');
const { lanAddresses, localHost } = require('../src/net');

const web = path.join(__dirname, '..', 'web');
async function hub(t) { const h = new Hub({ id: 'x', name: 'PC', pin: '123456', webDir: web }); await h.listen([0]); t.after(() => h.close()); return h; }
function client(h, hello) {
  const ws = new WebSocket(`ws://127.0.0.1:${h.port}/ws`);
  const got = [], waiting = [];
  ws.on('message', (d) => { got.push(JSON.parse(d)); waiting.splice(0).forEach((f) => f()); });
  ws.on('open', () => ws.send(JSON.stringify({ type: 'hello', ...hello })));
  const next = async (type) => { for (;;) { const i = got.findIndex((m) => m.type === type); if (i >= 0) return got.splice(i, 1)[0]; await new Promise((r) => waiting.push(r)); } };
  return { ws, got, next, send: (m) => ws.send(JSON.stringify(m)) };
}
const raw = (port, p) => new Promise((r) => http.get({ port, path: p }, (res) => { let b = ''; res.on('data', (d) => { b += d; }).on('end', () => r({ code: res.statusCode, body: b })); }));

test('番号が合えば入れて、違えば断る', async (t) => {
  const h = await hub(t);
  assert.equal((await client(h, { pin: '123456' }).next('welcome')).hub, 'PC');
  assert.equal((await client(h, { pin: '000000' }).next('denied')).reason, 'wrong');
  assert.equal((await client(h, { token: 'nope' }).next('denied')).reason, 'wrong');
  await client(h, { token: h.token }).next('welcome');
});
test('5回間違えると、正しい番号でもしばらく入れない', async (t) => {
  const h = await hub(t);
  for (let i = 0; i < 5; i++) await client(h, { pin: `00000${i}` }).next('denied');
  assert.equal((await client(h, { pin: '123456' }).next('denied')).reason, 'blocked');
  h.fails.forEach((f) => { f.until = Date.now() - 1; });
  await client(h, { pin: '123456' }).next('welcome');
});
test('番号なしの問い合わせは間違いに数えない', async (t) => {
  const h = await hub(t);
  for (let i = 0; i < 8; i++) await client(h, {}).next('denied');
  await client(h, { pin: '123456' }).next('welcome');
});
test('見ている相手どうしだけが信号をやり取りできる', async (t) => {
  const h = await hub(t);
  const a = client(h, { pin: '123456', name: 'スマホ' }), b = client(h, { pin: '123456' }), c = client(h, { pin: '123456' });
  const ida = (await a.next('welcome')).id; const idb = (await b.next('welcome')).id; await c.next('welcome');
  a.send({ type: 'publish', name: 'スマホ', kind: 'local' });
  const s = (await b.next('sources')).sources;
  assert.deepEqual(s, [{ id: ida, name: 'スマホ', kind: 'other' }]);
  c.send({ type: 'signal', to: ida, data: 'bad' });
  b.send({ type: 'watch', source: ida });
  assert.equal((await a.next('join')).viewer, idb);
  b.send({ type: 'signal', to: ida, data: 1 });
  assert.deepEqual(await a.next('signal'), { type: 'signal', from: idb, data: 1 });
  a.ws.close();
  assert.equal((await b.next('gone')).source, ida);
});
test('番号を変えると、つながっている端末は切れる', async (t) => {
  const h = await hub(t);
  const a = client(h, { pin: '123456' });
  await a.next('welcome');
  const closed = new Promise((r) => a.ws.on('close', r));
  h.setPin('654321');
  assert.equal(await closed, 4001);
});
test('公開フォルダーの外は配らない', async (t) => {
  const h = await hub(t);
  assert.equal((await raw(h.port, '/')).code, 200);
  for (const p of ['/../package.json', '/%2e%2e/package.json', '/..%5cpackage.json', '/%2e%2e%2fsrc/main.js', '/madomirror.apk', '/%']) assert.notEqual((await raw(h.port, p)).code, 200, p);
});
test('受信データは、どこで切れて届いても元に戻る', () => {
  const frame = (t, us, d) => { const b = Buffer.alloc(13 + d.length); b.writeUInt32LE(d.length + 9, 0); b[4] = t.charCodeAt(0); b.writeBigUInt64LE(BigInt(us), 5); d.copy(b, 13); return b; };
  const all = Buffer.concat([frame('J', 0, Buffer.from('{}')), frame('V', 5e9, Buffer.alloc(3000, 7)), frame('A', 9, Buffer.alloc(0))]);
  for (const step of [1, 3, 5, 100, 5000]) {
    const out = [];
    const p = new FrameParser((t, us, d) => out.push([t, us, d.length]));
    for (let i = 0; i < all.length; i += step) p.push(all.subarray(i, i + step));
    assert.deepEqual(out, [['J', 0, 2], ['V', 5e9, 3000], ['A', 9, 0]]);
  }
  assert.throws(() => new FrameParser(() => {}).push(Buffer.alloc(8, 255)));
});
test('仮想アダプターよりWi-Fiのアドレスを先に出す', () => {
  const v4 = (address) => [{ family: 'IPv4', internal: false, address }];
  assert.deepEqual(lanAddresses({ 'vEthernet (WSL)': v4('172.20.0.1'), 'Wi-Fi': v4('192.168.1.5'), イーサネット: v4('192.168.1.4'), x: v4('169.254.1.1') }).map((a) => a.address), ['192.168.1.5', '192.168.1.4', '172.20.0.1']);
});
test('パソコン名を、同じネットワークで使える名前に直す', () => {
  assert.equal(localHost('DESKTOP-AB12'), 'desktop-ab12.local');
  assert.equal(localHost('MacBook.local'), 'macbook.local');
  assert.equal(localHost('私のPC'), '');
});
