// The folding menu on phones and tablets, and what its items do.
(function (global) {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };

  // act: { list, sound, full (or null), view, watching }
  function Remote(act) {
    var self = this, channel = null, allowed = false, possible = false, blocked = '', windows = true, double = false, hint = 0;
    var video = $('video'), view = this.view = new Mado.View(video, $('surface'));

    function can() { return allowed && !!channel && channel.readyState === 'open' && $('swControl').checked; }
    function input(m) { if (can()) channel.send(JSON.stringify(m)); }
    function say(text) { $('hint').textContent = text; $('hint').hidden = false; clearTimeout(hint); hint = setTimeout(function () { $('hint').hidden = true; }, 3500); }
    function open(on) { $('menu').classList.toggle('open', on); $('menuButton').setAttribute('aria-expanded', on); $('menuButton').setAttribute('aria-label', on ? 'メニューを閉じる' : 'メニューを開く'); $('menuPanel').inert = !on; }
    function setDouble(on) { double = on; $('miDouble').setAttribute('aria-pressed', on); }
    function render() {
      var ready = allowed && !!channel;
      $('controlState').textContent = ready ? ($('swControl').checked ? 'パソコンを操作できます' : '操作を止めています（見るだけ）')
        : possible ? '今は見るだけです。操作するには、パソコン側の許可が必要です。'
        : channel ? '見るだけです。操作するには、パソコンで「画面全体」を選んで送り直してください。' : 'この画面は見るだけです。';
      $('miAsk').hidden = ready || !possible;
      document.querySelectorAll('.needsControl').forEach(function (e) { e.hidden = !ready; });
      $('kWin').hidden = !windows;
      if (ready || !possible) $('ask').hidden = true;
      if (!ready) { $('keys').hidden = true; setDouble(false); }
    }
    function card(text, again) { $('askText').textContent = text; $('askGo').hidden = !again; $('askClose').textContent = again ? '見るだけにする' : '閉じる'; $('ask').hidden = false; }
    function ask() {
      if (!channel || channel.readyState !== 'open') return;
      open(false);
      channel.send('{"t":"ask"}');
      card('パソコンの画面に確認が出ます。パソコンで「許可する」を押してください。', false);
    }
    $('askGo').onclick = $('miAsk').onclick = ask;
    $('askClose').onclick = function () { $('ask').hidden = true; };

    var gestures = new Mado.Gestures($('surface'), view, {
      input: function (m) { input(m); if (m.t === 'double') setDouble(false); },
      mode: function () { return { scroll: $('swScroll').checked, double: double }; },
      tap: function (x) {
        if ($('menu').classList.contains('open')) { open(false); return true; }
        if ($('menu').hidden && x >= $('surface').clientWidth * 2 / 3) { hideMenu(false); return true; }
        if (possible && !allowed && $('ask').hidden) card('指でパソコンを操作するには、パソコン側の許可が必要です。', true);
        return false;
      },
    });

    function hideMenu(on) {
      $('swHide').checked = on;
      if (on) { open(false); say('画面の右側をタップすると、メニューがまた出ます。'); }
      $('menu').hidden = on;
    }

    $('menuButton').onclick = function () { open(!$('menu').classList.contains('open')); };
    $('swHide').onchange = function () { hideMenu(this.checked); };
    $('swControl').onchange = function () { if (!this.checked && channel && channel.readyState === 'open') channel.send('{"t":"release"}'); render(); };
    $('swScroll').onchange = function () { open(false); say(this.checked ? '1本指で上下になぞると、スクロールします。' : '1本指でなぞると、ドラッグします。'); };
    $('miDouble').onclick = function () { setDouble(!double); if (double) { open(false); say('次のタップがダブルクリックになります。'); } };
    $('miReset').onclick = function () { view.reset(); open(false); };
    $('miSound').onclick = function () { act.sound(); };
    $('swLight').onchange = function () { act.light(this.checked); open(false); say(this.checked ? '動きと細かさを下げて、軽くしました。' : '軽くするのをやめました。'); };
    $('miList').onclick = function () { act.list(); };
    if (act.full) $('miFull').onclick = function () { act.full(); open(false); }; else $('miFull').hidden = true;
    $('miKeys').onclick = function () { $('keys').hidden = false; open(false); $('typed').focus(); };
    $('keysClose').onclick = function () { $('typed').blur(); $('keys').hidden = true; };
    $('typeForm').onsubmit = function (e) {
      e.preventDefault();
      if ($('typed').value) input({ t: 'text', s: $('typed').value });
      else input({ t: 'key', k: 'enter' });
      $('typed').value = '';
    };
    document.querySelectorAll('#keyRow button').forEach(function (b) {
      b.addEventListener('pointerdown', function (e) { e.preventDefault(); }); // keep the phone's keyboard open
      b.onclick = function () { input({ t: 'key', k: b.getAttribute('data-key') }); };
    });

    var wide = null;
    function relayout() { var w = innerWidth > innerHeight; if (w !== wide) { wide = w; view.reset(); } else view.apply(); }
    addEventListener('resize', relayout);
    var shape = 0; // the picture may get finer or coarser while watching; only a new shape starts the view over
    video.addEventListener('resize', function () { var s = video.videoWidth / video.videoHeight; if (Math.abs(s / shape - 1) < 0.02) view.apply(); else view.reset(); shape = s; });

    this.channel = function (c) {
      channel = c;
      allowed = false;
      c.onmessage = function (e) {
        var m;
        try { m = JSON.parse(e.data); } catch (x) { return; }
        var before = allowed;
        var firstTime = !possible, wasBlocked = blocked;
        allowed = !!m.allowed;
        possible = !!m.can;
        blocked = m.blocked || '';
        windows = m.windows !== false;
        render();
        if (allowed && !before) say('指でパソコンを操作できます。使い方は右のメニューにあります。');
        if (allowed && blocked && blocked !== wasBlocked) say(blocked === 'admin' ? '前に出ているソフトは管理者として動いているため、Windowsの制限で操作できません。' : 'Windowsが操作を受け付けていません。ロック画面や確認画面が出ていないか見てください。');
        if (!allowed && m.refused) card('パソコン側で許可されませんでした。', true);
        else if (!allowed && possible && firstTime) card('指でパソコンを操作するには、パソコン側の許可が必要です。', true);
        if (!allowed && before) { gestures.cancel(); say('パソコン側で、操作が止められました。'); }
      };
      c.onclose = function () { if (channel === c) { gestures.cancel(); channel = null; allowed = possible = false; render(); } };
      render();
    };
    this.begin = function () { channel = null; allowed = possible = false; blocked = ''; $('ask').hidden = true; view.reset(); $('keys').hidden = true; $('hint').hidden = true; $('swHide').checked = false; $('menu').hidden = false; open(false); render(); };
    this.end = function () { gestures.cancel(); channel = null; allowed = false; $('typed').blur(); };
    this.sound = function (label) { $('miSound').textContent = label; };
    self.begin();
  }
  global.Mado.Remote = Remote;
})(window);
