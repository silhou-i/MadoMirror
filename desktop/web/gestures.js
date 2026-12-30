// Fingers on the picture. One finger works the PC, two fingers move and enlarge the picture.
(function (global) {
  'use strict';
  var MOVE = 10; // px a finger may wobble and still be a tap
  var SETTLE = 70; // ms to wait for a second finger before a drag begins
  var DOUBLE = 280; // ms in which a second tap makes a right click
  var NEAR = 40; // px between the two taps
  var MAX_ZOOM = 8;

  // Where the picture is on the screen: fitted to the box, then enlarged and moved.
  function View(video, box) { this.video = video; this.box = box; this.reset(); }
  View.prototype.reset = function () { this.s = 1; this.x = 0; this.y = 0; this.apply(); };
  View.prototype.fit = function () {
    var W = this.box.clientWidth, H = this.box.clientHeight, r = (this.video.videoWidth || 16) / (this.video.videoHeight || 9);
    var w = Math.min(W, H * r), h = w / r;
    return { W: W, H: H, w: w, h: h, l: (W - w) / 2, t: (H - h) / 2 };
  };
  View.prototype.apply = function () {
    var f = this.fit(), s = this.s;
    // the picture may be pushed a little past the edge, to get it out from under a finger or the menu
    function hold(at, base, size, room) { var left = at + s * base; return Math.max(Math.min(0, room - s * size) - room * 0.3, Math.min(Math.max(0, room - s * size) + room * 0.3, left)) - s * base; }
    this.x = hold(this.x, f.l, f.w, f.W);
    this.y = hold(this.y, f.t, f.h, f.H);
    this.video.style.transform = s === 1 && !this.x && !this.y ? '' : 'translate(' + this.x + 'px,' + this.y + 'px) scale(' + s + ')';
  };
  // screen point -> 0..1 on the picture; ok says whether it was on the picture
  View.prototype.map = function (X, Y) {
    var f = this.fit(), u = ((X - this.x) / this.s - f.l) / f.w, v = ((Y - this.y) / this.s - f.t) / f.h;
    return { x: Math.max(0, Math.min(1, u)), y: Math.max(0, Math.min(1, v)), ok: u >= 0 && u <= 1 && v >= 0 && v <= 1 };
  };
  View.prototype.pinch = function (from, to, scale) {
    var s = Math.max(1, Math.min(MAX_ZOOM, this.s * scale)), k = s / this.s;
    this.x = to.x - (from.x - this.x) * k;
    this.y = to.y - (from.y - this.y) * k;
    this.s = s;
    this.apply();
  };

  // on.input(message) works the PC. on.tap(x, y) may take a tap for itself by returning true.
  // on.mode() -> { scroll: one finger turns the wheel, double: the next tap is a double click }
  function Gestures(el, view, on) {
    var mode = '', start = null, last = null, pinch = null, tap = null, queued = null, frame = 0;

    function send(t, p, extra) { var m = view.map(p.x, p.y); var o = { t: t, x: m.x, y: m.y }; for (var k in extra) o[k] = extra[k]; on.input(o); }
    function at(t) { return { x: t.clientX, y: t.clientY }; }
    function far(a, b) { return Math.sqrt((a.x - b.x) * (a.x - b.x) + (a.y - b.y) * (a.y - b.y)); }
    function pair(e) { var a = at(e.targetTouches[0]), b = at(e.targetTouches[1]); return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, d: Math.max(1, far(a, b)) }; }
    function flush() { cancelAnimationFrame(frame); frame = 0; if (queued) { send('move', queued); queued = null; } }
    function endDrag() { if (mode !== 'drag') return; flush(); send('up', last); }
    function clickWaiting() { if (!tap) return; clearTimeout(tap.timer); var p = tap; tap = null; send('click', p); }
    function beginDrag() {
      if (!view.map(start.x, start.y).ok) { mode = 'none'; return; }
      clickWaiting();
      if (on.mode().scroll) { mode = 'scroll'; return; }
      mode = 'drag';
      send('down', start);
    }
    function moved(p) {
      if (mode === 'drag') { queued = p; if (!frame) frame = requestAnimationFrame(function () { frame = 0; flush(); }); }
      if (mode === 'scroll' && Math.abs(p.y - last.y) >= 1) send('scroll', start, { d: (p.y - last.y) * 4 });
      last = p;
    }

    el.addEventListener('touchstart', function (e) {
      e.preventDefault();
      if (e.targetTouches.length === 1) { mode = 'wait'; start = last = at(e.targetTouches[0]); start.time = Date.now(); return; }
      endDrag();
      mode = 'pinch';
      pinch = pair(e);
    }, { passive: false });
    el.addEventListener('touchmove', function (e) {
      e.preventDefault();
      if (mode === 'pinch') {
        if (e.targetTouches.length < 2) return;
        var now = pair(e);
        view.pinch(pinch, now, now.d / pinch.d);
        pinch = now;
        return;
      }
      var p = at(e.targetTouches[0]);
      if (mode === 'wait' && far(p, start) > MOVE && Date.now() - start.time >= SETTLE) beginDrag();
      if (mode === 'wait') last = p; else moved(p);
    }, { passive: false });
    el.addEventListener('touchend', function (e) {
      e.preventDefault();
      if (mode === 'wait' && far(last, start) > MOVE) { var to = last; last = start; beginDrag(); moved(to); } // a very quick flick
      if (mode === 'drag') endDrag();
      else if (mode === 'wait') tapped(start);
      if (e.targetTouches.length === 0) mode = '';
      else if (mode === 'pinch' && e.targetTouches.length >= 2) pinch = pair(e);
      else mode = 'none'; // the finger left over from a pinch does nothing
    }, { passive: false });
    el.addEventListener('touchcancel', function () { endDrag(); mode = ''; });
    ['gesturestart', 'contextmenu'].forEach(function (n) { el.addEventListener(n, function (e) { e.preventDefault(); }); });

    function tapped(p) {
      if (on.tap(p.x, p.y)) return;
      if (!view.map(p.x, p.y).ok) return;
      if (on.mode().double) { send('double', p); return; }
      if (tap && far(tap, p) <= NEAR) { clearTimeout(tap.timer); p = tap; tap = null; send('right', p); return; }
      clickWaiting();
      tap = { x: p.x, y: p.y, timer: setTimeout(clickWaiting, DOUBLE) };
    }
    this.cancel = function () { if (tap) clearTimeout(tap.timer); tap = null; endDrag(); mode = ''; };
  }

  global.Mado.View = View;
  global.Mado.Gestures = Gestures;
})(window);
