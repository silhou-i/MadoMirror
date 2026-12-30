// Runs inside osascript (JavaScript for Automation), which can reach the system's event functions without
// anything compiled. Reads the same commands as input/input-helper.c; "k CMD KEYCODE" uses Mac key codes.
ObjC.import('Foundation');
ObjC.import('CoreGraphics');
var at = { x: 0, y: 0 }, held = { l: false, r: false }, last = { t: 0, x: 0, y: 0, n: 0 };
function mouse(type, button, clicks) {
  var e = $.CGEventCreateMouseEvent($(), type, at, button);
  if (clicks) $.CGEventSetIntegerValueField(e, 1, clicks); // 1 = kCGMouseEventClickState
  $.CGEventPost(0, e);
}
function press(side, down) {
  var right = side === 'r';
  if (down && !right) {
    var now = Date.now();
    last.n = now - last.t < 400 && Math.abs(at.x - last.x) < 4 && Math.abs(at.y - last.y) < 4 ? last.n + 1 : 1;
    last.t = now; last.x = at.x; last.y = at.y;
  }
  held[side] = down;
  mouse(right ? (down ? 3 : 4) : (down ? 1 : 2), right ? 1 : 0, right ? 1 : last.n || 1);
}
function run1(line) {
  var a = line.split(' ');
  if (a[0] === 'm') { at = { x: Number(a[1]), y: Number(a[2]) }; mouse(held.l ? 6 : held.r ? 7 : 5, held.r ? 1 : 0); }
  else if (a[0] === 'd') press(a[1], true);
  else if (a[0] === 'u') press(a[1], false);
  else if (a[0] === 'w') $.CGEventPost(0, $.CGEventCreateScrollWheelEvent2($(), 0, 1, Math.round(Number(a[1]) / 2), 0, 0));
  else if (a[0] === 'k') [true, false].forEach(function (down) {
    var e = $.CGEventCreateKeyboardEvent($(), Number(a[2]), down);
    $.CGEventSetFlags(e, a[1] === '1' ? 0x100000 : 0);
    $.CGEventPost(0, e);
  });
}
var input = $.NSFileHandle.fileHandleWithStandardInput, rest = '';
for (;;) {
  var d = input.availableData;
  if (Number(d.length) === 0) break;
  rest += ObjC.unwrap($.NSString.alloc.initWithDataEncoding(d, 4));
  var lines = rest.split('\n');
  rest = lines.pop();
  lines.forEach(function (l) { try { run1(l); } catch (e) { /* one bad command must not stop the rest */ } });
}
if (held.l) press('l', false);
if (held.r) press('r', false);
