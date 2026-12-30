'use strict';
// A picture in a window of its own. The window is an empty page filled in from here, so it shows
// the very same stream as the tile; sound stays with the tile and is never played twice.
// A window's frame cannot be switched on or off, so changing it opens a new window in the same place.
const popouts = new Map(); // number -> { id, tile, name, borderless, view, doc, video, state }
let popoutCount = 0;

const ICONS = {
  top: 'M5 2h6l-1 5 2 2H4l2-2zM8 9v5',
  frame: 'M2 3h12v10H2zM2 6h12',
  minimize: 'M3 8h10',
  maximize: 'M3 3h10v10H3z',
  restore: 'M3 5.5h7.5V13H3zM5.5 5.5V3H13v7.5h-2.5',
  close: 'M3.5 3.5l9 9M12.5 3.5l-9 9',
};
const BUTTONS = [['top', '常に手前に表示'], ['frame', '通常のウィンドウにする'], ['minimize', '最小化'], ['maximize', '最大化'], ['close', '閉じる']];

function openPopout(t) {
  const p = { id: String(++popoutCount), tile: t, name: t.name, borderless: false, view: null, state: {} };
  popouts.set(p.id, p);
  showPopout(p);
  limitPhones();
}

function showPopout(p) {
  const old = p.view;
  const src = p.tile && p.tile.video;
  const view = window.open('about:blank', `pop:${p.id}:${p.borderless ? 1 : 0}:${(src && src.videoWidth) || 16}x${(src && src.videoHeight) || 9}`);
  if (!view) { if (!old) popouts.delete(p.id); toast('別ウィンドウを開けませんでした。'); return; }
  const doc = view.document;
  p.view = view;
  p.doc = doc;
  doc.documentElement.lang = 'ja';
  doc.title = `${p.name} - MadoMirror`;
  const css = doc.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('popout.css', location.href).href;
  doc.head.append(css);
  doc.body.className = p.borderless ? 'borderless' : '';
  const video = p.video = doc.createElement('video');
  video.muted = true;
  video.autoplay = true;
  const wait = doc.createElement('p');
  wait.id = 'wait';
  doc.body.append(video, wait, controls(p, doc));
  video.onresize = () => { if (p.view === view) { mado.popDo(p.id, 'fit', video.videoWidth, video.videoHeight); waiting(p); } };
  attach(p);
  waiting(p);
  popState(p);
  pointer(p, view, doc, video);
  view.addEventListener('pagehide', () => { if (p.view === view) { popouts.delete(p.id); limitPhones(); } });
  if (old) { // the old window goes away once the new one has a picture to show
    const done = () => { clearTimeout(timer); video.removeEventListener('playing', done); if (!old.closed) old.close(); };
    const timer = setTimeout(done, 600);
    video.addEventListener('playing', done);
  }
}

function controls(p, doc) {
  const box = doc.createElement('div');
  box.id = 'controls';
  BUTTONS.forEach(([action, label], i) => {
    const b = doc.createElement('button');
    b.className = action;
    b.style.setProperty('--i', i);
    b.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path/></svg>';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.querySelector('path').setAttribute('d', ICONS[action]);
    b.onclick = () => { b.blur(); popAction(p, action); };
    box.append(b);
  });
  return box;
}

function popAction(p, action) {
  if (action === 'frame') { p.borderless = !p.borderless; showPopout(p); } else if (action === 'close') p.view.close();
  else if (action === 'mute') p.tile?.el.querySelector('.bMute').click();
  else mado.popDo(p.id, action);
}

function pointer(p, view, doc, video) {
  const box = doc.getElementById('controls');
  let hide, still, drag = false;
  const near = (on) => { clearTimeout(hide); if (on) box.classList.add('near'); else hide = setTimeout(() => box.classList.remove('near'), 350); };
  doc.addEventListener('pointermove', (e) => {
    near(!drag && e.clientX > view.innerWidth - 260 && e.clientY < 90);
    doc.body.classList.remove('still');
    clearTimeout(still);
    still = setTimeout(() => doc.body.classList.add('still'), 3000);
    if (drag) mado.popDo(p.id, 'drag');
  });
  doc.documentElement.addEventListener('pointerleave', () => near(false));
  // without a title bar the picture itself is the handle
  video.addEventListener('pointerdown', (e) => {
    if (!p.borderless || e.button !== 0 || p.state.maximized || p.state.fullscreen) return;
    drag = true;
    video.setPointerCapture(e.pointerId);
    mado.popDo(p.id, 'drag-start');
  });
  video.addEventListener('lostpointercapture', () => { drag = false; mado.popDo(p.id, 'drag-end'); });
  video.ondblclick = () => popAction(p, p.borderless ? 'maximize' : 'fullscreen');
  doc.addEventListener('keydown', (e) => {
    if (e.key === 'F11' || (e.key === 'Escape' && p.state.fullscreen)) { e.preventDefault(); popAction(p, 'fullscreen'); }
  });
  doc.addEventListener('contextmenu', async (e) => {
    e.preventDefault();
    const muted = p.tile && p.tile.video.muted;
    const pick = await mado.menu([
      { id: 'frame', label: 'ボーダーレス（枠なし）で表示', checked: p.borderless },
      { id: 'top', label: '常に手前に表示', checked: !!p.state.onTop },
      null,
      { id: 'minimize', label: '最小化' },
      { id: 'maximize', label: p.state.maximized ? '元の大きさに戻す' : '最大化' },
      { id: 'fullscreen', label: p.state.fullscreen ? '全画面をやめる' : '全画面' },
      null,
      { id: 'mute', label: muted ? '音を出す' : '消音', enabled: !!p.tile },
      null,
      { id: 'close', label: 'ウィンドウを閉じる' },
    ], p.id);
    if (pick && p.view === view) popAction(p, pick);
  });
}

function attach(p) {
  const stream = p.tile ? p.tile.video.srcObject : null;
  if (p.video.srcObject !== stream) p.video.srcObject = stream;
  if (stream) p.video.play().catch(() => {});
}
function waiting(p) {
  const w = p.doc.getElementById('wait');
  w.hidden = !!p.tile && p.video.videoWidth > 0;
  w.textContent = p.tile ? '映像を待っています…' : '画面の送信が止まりました。再開すると、また映ります。';
}
function popState(p) {
  if (!p.doc) return; // the first report can come before the window is filled in; showPopout asks again
  const b = (a) => p.doc.querySelector(`#controls .${a}`);
  b('top').setAttribute('aria-pressed', !!p.state.onTop);
  const label = p.state.maximized ? '元の大きさに戻す' : '最大化';
  b('maximize').title = label;
  b('maximize').setAttribute('aria-label', label);
  b('maximize').querySelector('path').setAttribute('d', ICONS[p.state.maximized ? 'restore' : 'maximize']);
}
mado.onPopState((id, s) => { const p = popouts.get(id); if (p) { p.state = s; popState(p); } });

// called by the tiles
function tileAdded(t) { for (const p of popouts.values()) if (!p.tile && p.name === t.name) { p.tile = t; attach(p); waiting(p); } }
function tileStream(t) { for (const p of popouts.values()) if (p.tile === t) attach(p); }
function tileGone(t) { for (const p of popouts.values()) if (p.tile === t) { p.tile = null; attach(p); waiting(p); } }
async function tileMenu(t) {
  const pick = await mado.menu([
    { id: 'pop', label: '別ウィンドウで開く' },
    { id: 'full', label: document.body.classList.contains('full') ? '元に戻す' : '全画面' },
    null,
    { id: 'mute', label: t.video.muted ? '音を出す' : '消音' },
    { id: 'rec', label: t.rec ? '録画を止める' : '録画' },
  ]);
  if (!pick || !tiles.has(t.id)) return;
  if (pick === 'pop') openPopout(t);
  else t.el.querySelector({ full: '.bFull', mute: '.bMute', rec: '.bRec' }[pick]).click();
}
