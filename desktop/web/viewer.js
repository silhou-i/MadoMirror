(function () {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };
  var ua = navigator.userAgent;
  var isAndroid = /Android/.test(ua) && !/TV|BRAVIA|AFT|SMART-TV/i.test(ua);
  var isApple = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
  var isTv = /Web0S|WebOS|Tizen|SMART-TV|SmartTV|BRAVIA|Android TV|AFT|HbbTV|NetCast/i.test(ua);
  // opened from the Home Screen icon rather than in Safari
  var isApp = navigator.standalone === true;
  var video = $('video');
  var link = null, receiver = null, current = null, pin = '', pcHost = '', sources = [], choseList = false, idle = null, lock = null;
  var light = false; // the viewer asked for a lighter picture
  var remote = null; // phones and tablets only

  function show(name) { ['join', 'home', 'watch'].forEach(function (p) { $(p).hidden = p !== name; }); }
  function store(v) { try { if (v === undefined) return localStorage.getItem('pin') || ''; localStorage.setItem('pin', v); } catch (e) { /* private mode */ } return ''; }

  function connect() {
    if (link) link.close();
    var name = isTv ? 'テレビ' : isApple ? 'iPhone / iPad' : isAndroid ? 'Android' : 'ブラウザ';
    link = new Mado.Link('ws://' + location.host + '/ws', { pin: pin, name: name, kind: 'viewer' }, {
      welcome: function (m) {
        store(pin);
        $('error').textContent = '';
        $('hub').textContent = m.hub + ' につながりました';
        $('airName').textContent = m.hub;
        if ($('watch').hidden) show('home');
        if (hash && hash[2] && !isApp && isApple && $('installSteps').hidden) steps();
        update(m.sources);
        if (receiver) { var r = receiver; receiver = null; r.stop(); }
        if (current) reselect();
      },
      denied: function (m) {
        closeWatch();
        show('join');
        $('error').textContent = m.reason === 'blocked' ? '番号を続けて間違えたので、1分待ってからもう一度入れてください。'
          : m.reason === 'changed' ? '番号が新しくなりました。パソコンに出ている番号を入れてください。'
          : pin ? '番号が違います。パソコンに出ている番号を確かめてください。' : '';
        store('');
        $('pin').value = '';
        if (!isTv) $('pin').focus();
      },
      down: function (m) {
        if (m.everConnected || !$('watch').hidden) $('status').textContent = 'パソコンとの接続が切れました。つなぎ直しています…';
        else $('error').textContent = 'パソコンにつながりません。同じWi-Fiにいるか確かめてください。';
      },
      sources: function (m) { update(m.sources); },
      gone: function (m) { if (current && current.id === m.source) ended(); },
      signal: function (m) { if (receiver && m.from === receiver.source) receiver.signal(m.data); },
    });
  }

  function update(list) {
    var before = sources.length;
    sources = list;
    var box = $('sources');
    box.textContent = '';
    list.forEach(function (s) {
      var b = document.createElement('button');
      b.textContent = s.name;
      b.onclick = function () { watch(s); };
      box.appendChild(b);
    });
    $('none').hidden = list.length > 0;
    if (!list.length) choseList = false;
    // a television, or a page left open for watching, starts by itself
    if (!current && list.length === 1 && !choseList && (isTv || before === 0) && !document.hidden && !(isAndroid || isApple)) watch(list[0]);
    else if (current && !receiver) reselect();
  }

  // the same device gets a new id when it reconnects, so find it by name
  function reselect() {
    var same = sources.filter(function (s) { return s.id === current.id; })[0] || sources.filter(function (s) { return s.name === current.name; })[0];
    if (same) watch(same);
  }

  function watch(s) {
    if (receiver) receiver.stop();
    current = s;
    show('watch');
    if (remote) remote.begin();
    $('title').textContent = s.name;
    $('status').textContent = '映像を待っています…';
    receiver = new Mado.Receiver(link, s.id, {
      stream: function (stream) { if (video.srcObject !== stream) video.srcObject = stream; play(); },
      connected: function () { $('status').textContent = ''; },
      channel: function (c) { if (remote) remote.channel(c); },
      retry: function () { $('status').textContent = '映像を待っています…'; },
    });
    receiver.light = light;
    wake();
    if (navigator.wakeLock) navigator.wakeLock.request('screen').then(function (l) { lock = l; }).catch(function () {});
  }
  function play() { var p = video.play(); if (p) p.catch(function () { video.muted = true; label(); video.play().catch(function () {}); }); }
  function label() { var t = video.muted ? '音を出す' : '音を消す'; $('sound').textContent = t; if (remote) remote.sound(t); }

  function ended() {
    if (receiver) { receiver.stop(); receiver = null; }
    video.srcObject = null;
    $('status').textContent = '画面の送信が止まりました。再開すると、また映ります。';
    wake();
  }
  function closeWatch() {
    if (remote) remote.end();
    if (receiver) receiver.stop();
    receiver = null; current = null;
    video.srcObject = null;
    if (lock) { lock.release().catch(function () {}); lock = null; }
    if (document.fullscreenElement) document.exitFullscreen();
  }

  function wake() {
    document.body.classList.remove('idle');
    clearTimeout(idle);
    if (!$('watch').hidden) idle = setTimeout(function () { if (receiver) document.body.classList.add('idle'); }, 3500);
  }
  ['mousemove', 'touchstart', 'keydown', 'click'].forEach(function (e) { document.addEventListener(e, wake, { passive: true }); });

  $('back').onclick = function () { choseList = true; closeWatch(); document.body.classList.remove('idle'); show('home'); };
  $('sound').onclick = function () { video.muted = !video.muted; label(); video.play().catch(function () {}); };
  $('full').onclick = function () {
    if (document.fullscreenElement) document.exitFullscreen();
    else if ($('watch').requestFullscreen) $('watch').requestFullscreen();
    else if (video.webkitEnterFullscreen) video.webkitEnterFullscreen();
  };
  $('pinForm').onsubmit = function (e) {
    e.preventDefault();
    pin = $('pin').value.replace(/[０-９]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) - 0xfee0); }).replace(/\D/g, '');
    if (pin.length !== 6) { $('error').textContent = '6桁の数字を入れてください。'; return; }
    connect();
  };

  // "#123456i" is the address the Home Screen icon keeps, so it must stay in the address bar while the icon is made.
  // The icon has its own storage: a number typed there later is newer than the one in its address.
  var hash = /^#(\d{6})(i?)$/.exec(location.hash);
  pin = isApp ? store() || (hash ? hash[1] : '') : hash ? hash[1] : store();
  if (hash && !hash[2]) history.replaceState(null, '', location.pathname);

  function steps() { $('installAsk').hidden = true; $('installSteps').hidden = false; $('install').scrollIntoView(); }
  // The PC's number address can change from day to day; its name does not. Use the name when this network can find it.
  function startInstall() {
    var here = location.pathname + '#' + pin + 'i';
    var stay = function () { history.replaceState(null, '', here); steps(); };
    if (!pcHost || location.hostname === pcHost) { stay(); return; }
    var base = 'http://' + pcHost + (location.port ? ':' + location.port : ''), done = false;
    var finish = function (found) { if (done) return; done = true; if (found) location.href = base + here; else stay(); };
    $('installStart').disabled = true;
    setTimeout(function () { finish(false); }, 3000);
    fetch(base + '/info', { mode: 'no-cors', cache: 'no-store' }).then(function () { finish(true); }, function () { finish(false); });
  }
  $('install').hidden = !isApple || isApp;
  $('installStart').onclick = startInstall;
  if (isApp) $('full').hidden = true;
  if (isApple || isAndroid) {
    document.body.classList.add('mobile');
    remote = new Mado.Remote({ list: $('back').onclick, sound: $('sound').onclick, light: function (on) { light = on; if (receiver) receiver.setLight(on); }, full: $('watch').requestFullscreen && !isApp ? $('full').onclick : null });
  }

  fetch('/info').then(function (r) { return r.json(); }).then(function (info) {
    pcHost = info.host || '';
    var more = (info.airNames || []).slice(1);
    if (more.length) { $('airMore').textContent = 'ほかのiPhoneやiPadが先に使っているときは、' + more.map(function (n) { return '「' + n + '」'; }).join('') + 'を選ぶと同時に映せます。'; $('airMore').hidden = false; }
    if (isAndroid) {
      $('sendAndroid').hidden = !info.apk;
      $('openApp').onclick = function () {
        location.href = 'intent://connect?host=' + encodeURIComponent(location.hostname) + '&port=' + (location.port || 80) + '&pin=' + pin +
          '#Intent;scheme=madomirror;package=org.madomirror.app;S.browser_fallback_url=' + encodeURIComponent(location.origin + '/madomirror.apk') + ';end';
      };
    }
  }).catch(function () {});
  $('sendApple').hidden = !isApple;
  $('sendPc').hidden = isAndroid || isApple || isTv;
  label();
  if (pin) connect(); else show('join');
})();
