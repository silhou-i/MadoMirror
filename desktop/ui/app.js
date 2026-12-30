'use strict';
const $ = (id) => document.getElementById(id);
const tiles = new Map(); // source id, or 'airplay-0', 'airplay-1'… -> tile
let state, link, address = '', qrFor = '';
const isAir = (id) => id.startsWith('airplay-');
const own = new Set(); // sources this window publishes itself; not shown again as tiles

const hubUrl = (host) => `ws://${host}/ws`;

// ---- tiles ----
function addTile(id, name) {
  const el = $('tile').content.firstElementChild.cloneNode(true);
  const q = (s) => el.querySelector(s);
  const t = { id, name, el, video: q('video'), rec: null };
  q('.name').textContent = name;
  const muted = () => { q('.bMute').textContent = t.video.muted ? '音を出す' : '消音'; };
  q('.bMute').onclick = () => { t.video.muted = !t.video.muted; muted(); };
  q('.vol').oninput = (e) => { t.video.volume = Number(e.target.value); t.video.muted = false; muted(); };
  q('.bFull').onclick = () => big(el);
  t.video.ondblclick = () => big(el);
  el.oncontextmenu = (e) => { e.preventDefault(); tileMenu(t); };
  q('.bRec').onclick = () => (t.rec ? stopRec(t) : startRec(t));
  t.video.onresize = () => { q('.wait').hidden = true; layout(); };
  let still;
  el.onmousemove = () => { el.classList.remove('still'); clearTimeout(still); still = setTimeout(() => el.classList.add('still'), 3000); };
  tiles.set(id, t);
  $('stage').append(el);
  layout();
  tileAdded(t);
  return t;
}
function setStream(t, stream) {
  if (t.video.srcObject !== stream) { t.video.srcObject = stream; t.video.play().catch(() => {}); tileStream(t); }
}
function removeTile(id) {
  const t = tiles.get(id);
  if (!t) return;
  tiles.delete(id);
  if (t.rec) stopRec(t);
  if (t.receiver) t.receiver.stop();
  if (t.relay) t.relay.stop();
  if (t.el.classList.contains('big')) big(null);
  t.video.srcObject = null;
  tileGone(t);
  t.el.remove();
  layout();
}
// as many columns as make the pictures largest
function layout() {
  limitPhones();
  const n = tiles.size;
  $('empty').hidden = n > 0;
  mado.keepAwake(n > 0 || !!sharing);
  if (!n) { $('stage').style.gridTemplateColumns = ''; return; }
  const W = $('stage').clientWidth, H = $('stage').clientHeight;
  let best = [0, 1];
  for (let c = 1; c <= n; c++) {
    const w = W / c, h = H / Math.ceil(n / c);
    let area = 0;
    for (const { video: v } of tiles.values()) { const r = (v.videoWidth || 16) / (v.videoHeight || 9); const s = Math.min(w, h * r); area += s * s / r; }
    if (area > best[0]) best = [area, c];
  }
  $('stage').style.gridTemplateColumns = `repeat(${best[1]}, minmax(0, 1fr))`;
}
addEventListener('resize', layout);
function big(el) {
  const on = !!el && !el.classList.contains('big');
  document.querySelectorAll('.big').forEach((x) => x.classList.remove('big'));
  if (on) el.classList.add('big');
  document.body.classList.toggle('full', on);
  mado.fullscreen(on);
  document.querySelectorAll('.bFull').forEach((b) => { b.textContent = on ? '元に戻す' : '全画面'; });
  layout();
}
addEventListener('keydown', (e) => { if (e.key === 'Escape' && document.body.classList.contains('full')) big(null); });

// ---- recording ----
const REC_TYPES = ['video/mp4;codecs=avc1.640033,mp4a.40.2', 'video/mp4;codecs=avc1.42E01F,mp4a.40.2', 'video/webm;codecs=h264,opus', 'video/webm;codecs=vp9,opus', 'video/webm;codecs=vp8,opus'];
async function startRec(t) {
  const stream = t.video.srcObject;
  if (!stream || t.rec) return;
  const type = REC_TYPES.find((m) => MediaRecorder.isTypeSupported(m)) || '';
  const rec = t.rec = { size: `${t.video.videoWidth}x${t.video.videoHeight}` };
  const show = (on) => { t.el.classList.toggle('recording', on); t.el.querySelector('.rec').hidden = !on; t.el.querySelector('.bRec').textContent = on ? '録画を止める' : '録画'; };
  try {
    rec.id = await mado.recStart(t.name, type.includes('mp4') ? 'mp4' : 'webm');
    const r = rec.recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 12e6, audioBitsPerSecond: 192e3 });
    let writes = Promise.resolve(), failed = null;
    r.ondataavailable = (e) => { if (e.data.size) writes = writes.then(async () => mado.recData(rec.id, await e.data.arrayBuffer())).catch((x) => { failed = failed || x; if (r.state !== 'inactive') r.stop(); }); };
    r.onerror = (e) => { failed = failed || e.error; };
    r.onstop = async () => {
      t.video.removeEventListener('resize', turned);
      await writes;
      const file = await mado.recStop(rec.id);
      if (t.rec === rec) { t.rec = null; show(false); }
      toast(failed ? `録画の途中で保存できなくなりました（${failed.message}）。そこまでの分: ${file}` : `録画を保存しました: ${file}`);
      if (rec.again && !failed && tiles.has(t.id)) startRec(t);
    };
    // a video file has one picture size, so turning the phone starts a new file
    const turned = () => { if (`${t.video.videoWidth}x${t.video.videoHeight}` !== rec.size) { rec.again = true; if (r.state !== 'inactive') r.stop(); } };
    t.video.addEventListener('resize', turned);
    r.start(1000);
    show(true);
  } catch (e) {
    if (rec.id) await mado.recStop(rec.id);
    t.rec = null;
    show(false);
    toast(`録画を始められませんでした: ${e.message}`);
  }
}
function stopRec(t) { t.rec.again = false; if (t.rec.recorder && t.rec.recorder.state !== 'inactive') t.rec.recorder.stop(); }

// ---- receiving through this PC's hub ----
function connectHub() {
  link = new Mado.Link(hubUrl(`127.0.0.1:${state.port}`), { token: state.token, name: state.name, kind: 'host' }, {
    welcome: (m) => { for (const id of [...tiles.keys()]) if (!isAir(id)) removeTile(id); sync(m.sources); },
    sources: (m) => sync(m.sources),
    gone: (m) => removeTile(m.source),
    signal: (m) => { const t = tiles.get(m.from); if (t && t.receiver) t.receiver.signal(m.data); },
  });
}
function sync(sources) {
  for (const s of sources) {
    if (own.has(s.id) || s.kind === 'local' || tiles.has(s.id)) continue;
    const t = addTile(s.id, s.name);
    t.phone = s.kind === 'android';
    t.receiver = new Mado.Receiver(link, s.id, { stream: (x) => { if (t.phone && t.video.srcObject !== x) passOn(t, x); setStream(t, x); }, retry: () => { t.el.querySelector('.wait').hidden = false; }, connected: () => { t.limit = ''; limitPhones(); } });
  }
  for (const id of [...tiles.keys()]) if (!isAir(id) && !sources.some((s) => s.id === id)) removeTile(id);
}

// other devices watch a phone through this PC, so that the phone has only one picture to compress
function passOn(t, stream) {
  if (t.relay) t.relay.stop();
  t.relay = new Mado.Sender({ url: hubUrl(`127.0.0.1:${state.port}`), token: state.token, name: t.name, kind: 'local', stream, onready: (m) => own.add(m.id) });
}
// Side by side the pictures are small, so phones may do with fewer frames; one shown large or alone gets them all.
function limitPhones() {
  for (const t of tiles.values()) {
    if (!t.phone || !t.receiver) continue;
    const less = tiles.size > 1 && !t.el.classList.contains('big') && ![...popouts.values()].some((p) => p.tile === t);
    const limit = less ? { fps: 30, kbps: 5000 } : { fps: 60, kbps: 10000 };
    if (t.limit === limit.fps) continue;
    t.limit = limit.fps;
    link.send({ type: 'signal', to: t.id, data: { limit } });
  }
}

// ---- iPhone / iPad / Mac ----
const airs = []; // one for each receiver: { name, volume, session, relay }
let codeTimer, codeFor = -1;
const airAt = (i) => (airs[i] = airs[i] || { name: 'iPhone / iPad', volume: 1, session: null, relay: null });
mado.onAirplayEvent((i, e) => {
  const a = airAt(i);
  if (e.event === 'client') a.name = e.name || a.name;
  if (e.event === 'pin' && (e.pin || codeFor === i)) {
    codeFor = e.pin ? i : -1;
    $('airCode').hidden = !e.pin;
    $('airCodeText').textContent = e.pin;
    clearTimeout(codeTimer);
    codeTimer = setTimeout(() => { $('airCode').hidden = true; }, 60000);
  }
  if (e.event === 'video') { if (codeFor === i) $('airCode').hidden = true; startAir(i); }
  if (e.event === 'volume') { a.volume = e.value; if (a.session) a.session.volume(e.value); }
  if (e.event === 'end') endAir(i);
});
mado.onAirplayMedia((i, type, us, data) => { const a = airs[i]; if (a && a.session) a.session.media(type, us, data); });
function startAir(i) {
  endAir(i);
  const a = airAt(i);
  a.session = new AirPlaySession();
  a.session.volume(a.volume);
  setStream(addTile(`airplay-${i}`, a.name), a.session.stream);
  // pass it on, so televisions and other devices can watch it too
  a.relay = new Mado.Sender({ url: hubUrl(`127.0.0.1:${state.port}`), token: state.token, name: a.name, kind: 'local', stream: a.session.stream, onready: (m) => own.add(m.id) });
}
function endAir(i) {
  const a = airAt(i);
  if (!a.session) return;
  removeTile(`airplay-${i}`);
  a.relay.stop();
  a.session.close();
  a.relay = a.session = null;
}
$('airOn').onchange = $('airPin').onchange = $('airCount').onchange = () => mado.setAirplay({ enabled: $('airOn').checked, pin: $('airPin').checked, count: $('airCount').value });

// ---- sending this PC's screen ----
let sharing = null;
$('share').onclick = async () => {
  if ($('picker').open) return;
  fillTargets();
  $('picker').showModal();
  listScreens();
};
async function listScreens() {
  $('screens').textContent = '画面を調べています…';
  $('go').disabled = true;
  const { denied, list } = await mado.screens();
  if (denied) { $('picker').close(); toast('「システム設定 → プライバシーとセキュリティ → 画面収録」で MadoMirror を許可して、起動し直してください。'); return; }
  if (!list.length) {
    const again = document.createElement('button');
    Object.assign(again, { type: 'button', id: 'again', className: 'quiet', textContent: 'もう一度調べる', onclick: listScreens });
    $('screens').replaceChildren('画面の一覧を取得できませんでした。', again);
    return;
  }
  $('go').disabled = false;
  $('screens').replaceChildren(...list.map((s, i) => {
    const l = document.createElement('label'), r = document.createElement('input'), img = new Image(), n = document.createElement('span');
    Object.assign(r, { type: 'radio', name: 'screen', value: s.id, checked: i === 0 });
    img.src = s.image; img.alt = '';
    n.textContent = s.name;
    l.append(r, img, n);
    return l;
  }));
  controlField();
}
function fillTargets() {
  const keep = $('target').value;
  $('target').replaceChildren(new Option('テレビ・スマホのブラウザで見る', 'self'), ...state.peers.map((p) => new Option(`${p.name}（MadoMirror）`, `${p.address}:${p.port}`)), new Option('アドレスを入力する…', 'type'));
  if ([...$('target').options].some((o) => o.value === keep)) $('target').value = keep;
  else if (state.peers.length) $('target').selectedIndex = 1;
  $('pickError').textContent = '';
  targetChanged();
}
function targetChanged() {
  const v = $('target').value;
  $('hostField').hidden = v !== 'type';
  $('pinField').hidden = v === 'self';
  controlField();
}
$('target').onchange = targetChanged;
// only a whole screen, shown through this PC's own hub, can be worked from a phone
const canControl = () => !state.wayland && $('target').value === 'self' && !!document.querySelector('[name=screen]:checked')?.value.startsWith('screen');
function controlField() { $('controlField').hidden = !canControl(); }
$('screens').onchange = controlField;
$('withControl').checked = localStorage.getItem('control') === '1';
$('withControl').onchange = (e) => localStorage.setItem('control', e.target.checked ? '1' : '0');
$('go').onclick = async (e) => {
  e.preventDefault();
  const v = $('target').value;
  const fail = (m) => { $('pickError').textContent = m; };
  const picked = document.querySelector('[name=screen]:checked');
  if (!picked) return fail('送る画面を選んでください。');
  let host = v === 'self' ? `127.0.0.1:${state.port}` : v;
  if (v === 'type') {
    const m = /^(?:https?:\/\/)?([\w.-]+)(?::(\d+))?\/?$/.exec($('host').value.trim());
    if (!m) return fail('相手のアドレスを 192.168.1.10:8765 の形で入れてください。');
    host = `${m[1]}:${m[2] || 8765}`;
  }
  const pin = $('targetPin').value.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)).trim();
  if (v !== 'self' && !/^\d{6}$/.test(pin)) return fail('相手のパソコンに出ている6桁の番号を入れてください。');
  $('go').disabled = true;
  try {
    const audio = $('withAudio').checked;
    const control = canControl();
    const sharp = $('quality').value === 'sharp';
    await mado.pick(picked.value, picked.parentElement.textContent, audio);
    const stream = await navigator.mediaDevices.getDisplayMedia({
      video: { frameRate: { ideal: 60, max: 60 }, ...(sharp ? {} : { width: { max: 1920 }, height: { max: 1920 } }) },
      audio: audio ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false } : false,
    });
    stopShare();
    startShare(stream, host, v === 'self', pin, $('quality').value, control);
    if (stream.getAudioTracks().length) { sharing.source = [picked.value, picked.parentElement.textContent]; followSpeakers(sharing); }
    if (control && $('withControl').checked) await setControl(true);
    $('picker').close();
  } catch (x) {
    fail(`画面を取り込めませんでした: ${x.message}`);
  } finally { $('go').disabled = false; }
};
function startShare(stream, host, self, pin, quality, control) {
  const where = self ? '' : ($('target').selectedOptions[0].value === 'type' ? host : $('target').selectedOptions[0].text);
  const say = (m) => { $('shareState').textContent = m; };
  const count = (n) => say(self ? (n ? `画面を送っています（見ている端末: ${n}台）` : '見る端末でアドレスを開いてください') : (n ? `${where} に送っています` : `${where} につないでいます…`));
  sharing = { stream };
  sharing.sender = new Mado.Sender({
    url: hubUrl(host), token: self ? state.token : undefined, pin, name: state.name, kind: self ? 'local' : 'pc', stream, quality,
    onready: (m) => { if (self) own.add(m.id); count(0); },
    onviewers: count,
    oncontrol: self ? (m) => mado.input(m) : undefined, control: controlState(false, control), onask: control ? askControl : undefined,
    ondown: () => say('接続が切れました。つなぎ直しています…'),
    ondenied: (r) => { stopShare(); toast(r === 'blocked' ? '番号を続けて間違えたので、1分待ってからやり直してください。' : '相手の番号が違います。相手のパソコンに出ている番号を確かめてください。'); },
  });
  stream.getVideoTracks()[0].onended = stopShare;
  $('stopShare').hidden = false;
  $('control').hidden = !control;
  sharing.control = control;
  showControl(false);
  $('share').textContent = '送る画面を変える';
  count(0);
  layout();
}
function stopShare() {
  if (!sharing) return;
  const s = sharing;
  sharing = null;
  s.sender?.stop();
  mado.control(false);
  $('control').hidden = true;
  s.stream.getTracks().forEach((t) => t.stop());
  $('stopShare').hidden = true;
  $('share').textContent = 'このパソコンの画面を送る';
  $('shareState').textContent = '';
  layout();
}
$('stopShare').onclick = stopShare;

// ---- keeping the sound when the PC's speakers are switched ----
// The sound is taken from the output that was in use when sharing began. After a switch that one falls silent,
// so it is taken again from the new one.
const speakers = () => (state.platform === 'linux' ? mado.soundOutput() : pageSpeakers());
async function pageSpeakers() {
  const out = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audiooutput');
  const d = out.find((x) => x.deviceId === 'default') || out[0];
  return d ? `${d.groupId}|${d.label}` : '';
}
async function followSpeakers(s) {
  if (state.platform === 'darwin') return; // a Mac hands over the sound of the whole system, whatever plays it
  s.speakers = await speakers();
  s.stream.getAudioTracks()[0].onended = () => renewSound(s);
}
let taken = null;
async function takeSoundAgain() { // called back by the main process
  try { taken = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { max: 1 } }, audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false } }); return ''; } catch (e) { return e.message; }
}
async function renewSound(s) {
  if (s.renewing) { s.renewMore = true; return; }
  s.renewing = true;
  do {
    s.renewMore = false;
    for (let i = 0, done = false; i < 5 && !done && s === sharing; i++) {
      await new Promise((r) => setTimeout(r, 600 * (i + 1))); // a new output takes a moment to be ready
      if (s !== sharing) break;
      taken = null;
      await mado.soundAgain(...s.source).catch(() => {});
      const fresh = taken;
      taken = null;
      const track = fresh && fresh.getAudioTracks()[0];
      if (fresh) fresh.getVideoTracks().forEach((t) => t.stop());
      if (!track) continue;
      if (s !== sharing || track.readyState === 'ended') { track.stop(); continue; }
      s.stream.getAudioTracks().forEach((t) => { t.onended = null; });
      track.onended = () => renewSound(s);
      await s.sender.replaceAudio(track);
      done = true;
    }
  } while (s.renewMore && s === sharing);
  s.renewing = false;
}
async function checkSpeakers() {
  const s = sharing;
  if (!s || s.speakers === undefined) return;
  const now = await speakers();
  if (s !== sharing || now === s.speakers) return;
  s.speakers = now;
  if (now) renewSound(s);
}
navigator.mediaDevices.addEventListener('devicechange', checkSpeakers);
setInterval(checkSpeakers, 2000); // some switches come without an event

// ---- letting phones work this PC ----
// what the phones are told: can = this picture can be worked at all, blocked = why Windows is not taking it just now
function controlState(allowed, can = sharing?.control, blocked = '') { return { allowed, can: !!can, blocked, windows: state.platform !== 'darwin' }; }
async function askControl(name, answer) {
  const s = sharing;
  const r = await mado.askControl(name);
  if (s !== sharing || r.busy) return;
  if (!r.allowed) { answer({ refused: true }); return; }
  if (r.always) { localStorage.setItem('control', '1'); $('withControl').checked = true; }
  await setControl(true);
}
function showControl(on) { $('control').setAttribute('aria-pressed', on); $('control').textContent = on ? '端末からの操作: 許可中' : '端末からの操作: 止めています'; }
async function setControl(on) {
  const s = sharing;
  const error = await mado.control(on);
  if (!s || s !== sharing) return;
  const ok = on && !error;
  s.sender.setControl(controlState(ok));
  showControl(ok);
  if (error) toast(error);
}
$('control').onclick = (e) => setControl(e.target.getAttribute('aria-pressed') !== 'true');
mado.onControlLost((why) => { if (!sharing) return; sharing.sender.setControl(controlState(false)); showControl(false); toast(`端末からの操作が止まりました。${why}`); });

// ---- side panel ----
const AIR_STATE = { starting: '準備しています…', ready: '受け取れます', off: '受け取りを止めています' };
async function render(s) {
  const reconnect = state && s.port !== state.port;
  state = s;
  $('pcName').textContent = s.name;
  $('pin').textContent = s.pin;
  if (!s.addresses.some((a) => a.address === address)) address = s.addresses[0]?.address || '';
  $('address').textContent = address ? `${address}:${s.port}` : 'Wi-Fiにつながっていません';
  $('addresses').hidden = s.addresses.length < 2;
  $('addresses').replaceChildren(...s.addresses.map((a) => new Option(`${a.name}（${a.address}）`, a.address, false, a.address === address)));
  const a = s.airplay;
  const mac = s.platform === 'darwin';
  if (!$('airCount').options.length) $('airCount').append(...Array.from({ length: a.max }, (_, i) => new Option(`${i + 1}台`, i + 1)));
  $('airCount').value = a.names.length;
  $('airOn').checked = a.enabled; $('airPin').checked = a.pin;
  $('airOn').parentElement.hidden = $('airPin').parentElement.hidden = $('airCountField').hidden = $('airState').hidden = a.state === 'unavailable';
  $('appleText').textContent = a.state === 'unavailable' && mac
    ? 'Macに元からある機能で受け取れます。「システム設定 → 一般 → AirDropとContinuity」で「AirPlayレシーバー」をオンにして、iPhoneの「画面ミラーリング」からこのMacを選びます。'
    : `コントロールセンターの「画面ミラーリング」で「${s.name}」を選びます。${a.names.length > 1 ? `2台目からは、別の名前（${a.names.slice(1).map((n) => `「${n}」`).join('')}）を選ぶと同時に映せます。` : ''}`;
  $('airState').textContent = a.state === 'error' ? `受け取りの準備に失敗しました。オフにしてから、もう一度オンにしてください。${a.detail}` : (AIR_STATE[a.state] || '');
  const url = address ? `http://${address}:${s.port}/#${s.pin}` : '';
  if (url !== qrFor) { qrFor = url; $('qr').hidden = !url; if (url) $('qr').src = await mado.qr(url); }
  if (reconnect) { link.close(); connectHub(); }
}
$('addresses').onchange = (e) => { address = e.target.value; render(state); };
$('newPin').onclick = () => mado.newPin();
$('folder').onclick = () => mado.openRecordings();
$('onTop').onclick = (e) => { const on = e.target.getAttribute('aria-pressed') !== 'true'; e.target.setAttribute('aria-pressed', on); mado.onTop(on); };
let toastTimer;
function toast(m) { $('toast').textContent = m; $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 7000); }

mado.onState(render);
setInterval(async () => render(await mado.state()), 5000); // the network can change at any time
mado.ready().then(async (s) => { await render(s); connectHub(); });
mado.onControlState((s) => { if (sharing && $('control').getAttribute('aria-pressed') === 'true') sharing.sender.setControl(controlState(true, true, s === 'ok' ? '' : s)); });
