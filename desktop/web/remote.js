// The folding menu on phones and tablets, and what its items do.
(function (global) {
  'use strict';
  var $ = function (id) { return document.getElementById(id); };

  // act: { list, sound, full (or null), view, watching }
  function Remote(act) {
    var self = this, channel = null, allowed = false, windows = true, double = false, hint = 0;
    var video = $('video'), view = this.view = new Mado.View(video, $('surface'));

    function can() { return allowed && !!channel && channel.readyState === 'open' && $('swControl').checked; }
    function input(m) { if (can()) channel.send(JSON.stringify(m)); }
    function say(text) { $('hint').textContent = text; $('hint').hidden = false; clearTimeout(hint); hint = setTimeout(function () { $('hint').hidden = true; }, 3500); }
    function open(on) { $('menu').classList.toggle('open', on); $('menuButton').setAttribute('aria-expanded', on); $('menuButton').setAttribute('aria-label', on ? 'メニューを閉じる' : 'メニューを開く'); $('menuPanel').inert = !on; }
    function setDouble(on) { double = on; $('miDouble').setAttribute('aria-pressed', on); }
    function render() {
      var ready = allowed && !!channel;
      $('controlState').textContent = ready ? ($('swControl').checked ? 'パソコンを操作できます' : '操作を止めています（見るだけ）')
        : channel ? '見るだけです。操作するには、パソコンのMadoMirrorで「端末からの操作」を許可してください。' : 'この画面は見るだけです。';
      document.querySelectorAll('.needsControl').forEach(function (e) { e.hidden = !ready; });
      $('kWin').hidden = !windows;
      if (!ready) { $('keys').hidden = true; setDouble(false); }
    }

    var gestures = new Mado.Gestures($('surface'), view, {
      input: function (m) { input(m); if (m.t === 'double') setDouble(false); },
      mode: function () { return { scroll: $('swScroll').checked, double: double }; },
      tap: function (x) {
        if ($('menu').classList.contains('open')) { open(false); return true; }
        if ($('menu').hidden && x >= $('surface').clientWidth * 2 / 3) { hideMenu(false); return true; }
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
    video.addEventListener('resize', function () { view.reset(); });

    this.channel = function (c) {
      channel = c;
      allowed = false;
      c.onmessage = function (e) {
        var m;
        try { m = JSON.parse(e.data); } catch (x) { return; }
        var before = allowed;
        allowed = !!m.allowed;
        windows = m.windows !== false;
        render();
        if (allowed && !before) say('指でパソコンを操作できます。使い方は右のメニューにあります。');
        if (!allowed && before) { gestures.cancel(); say('パソコン側で、操作が止められました。'); }
      };
      c.onclose = function () { if (channel === c) { gestures.cancel(); channel = null; allowed = false; render(); } };
      render();
    };
    this.begin = function () { channel = null; allowed = false; view.reset(); $('keys').hidden = true; $('hint').hidden = true; $('swHide').checked = false; $('menu').hidden = false; open(false); render(); };
    this.end = function () { gestures.cancel(); channel = null; allowed = false; $('typed').blur(); };
    this.sound = function (label) { $('miSound').textContent = label; };
    self.begin();
  }
  global.Mado.Remote = Remote;
})(window);
