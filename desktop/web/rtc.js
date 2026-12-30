// WebRTC shared by the desktop app and the browser viewer. Written without optional chaining
// and other recent syntax, because television browsers run it too.
(function (global) {
  'use strict';

  var ICE = { iceServers: [], bundlePolicy: 'max-bundle' }; // same LAN only, so no outside server is contacted
  var QUALITY = {
    smooth: { hint: 'motion', bitrate: 8000000, prefer: 'maintain-framerate', start: 4000 },
    sharp: { hint: 'detail', bitrate: 20000000, prefer: 'maintain-resolution', start: 8000 },
  };

  // What each viewer gets. Everyone starts at the top; a viewer that cannot keep up, or that this device cannot
  // encode for in time, goes down on its own, and comes back up when things have been quiet for a while.
  var LEVELS = {
    smooth: [{ fps: 60, scale: 1, share: 1 }, { fps: 30, scale: 1, share: 0.6 }, { fps: 30, scale: 1.5, share: 0.35 }],
    sharp: [{ fps: 60, scale: 1, share: 1 }, { fps: 30, scale: 1, share: 0.6 }, { fps: 15, scale: 1, share: 0.4 }],
  };
  var CHECK_MS = 2000;

  function Pace(max) { this.max = max; this.level = 0; this.bad = 0; this.good = 0; this.patience = 10; this.skip = 1; this.since = 0; }
  // one look every CHECK_MS; true when the level changed
  Pace.prototype.note = function (bad) {
    this.since++;
    if (this.skip > 0) { this.skip--; return false; } // the figures still belong to the level before
    if (bad) {
      this.good = 0;
      if (++this.bad < 2 || this.level >= this.max) return false;
      if (this.raised && this.since < 8) this.patience = Math.min(this.patience * 2, 160); // going up was a mistake: wait longer next time
      this.set(this.level + 1, false);
      return true;
    }
    this.bad = 0;
    if (!this.level || ++this.good < this.patience) return false;
    this.set(this.level - 1, true);
    return true;
  };
  Pace.prototype.set = function (level, raised) { this.level = level; this.raised = raised; this.bad = this.good = this.since = 0; this.skip = 1; };

  function pick(report, type) {
    var found = null;
    report.forEach(function (s) { if (s.type === type && (s.kind || s.mediaType) === 'video') found = s; });
    return found;
  }
  // the change of some counters since the last look
  function change(s, last, keys) {
    var d = {}, ok = !!last && last.id === s.id;
    keys.forEach(function (k) { d[k] = ok ? (s[k] || 0) - (last[k] || 0) : 0; });
    d.ms = ok ? s.timestamp - last.timestamp : 0;
    return d;
  }
  // is making the picture too much for this device, or carrying it too much for the network?
  function sendingBad(s, last, source) {
    var d = change(s, last, ['framesEncoded', 'totalEncodeTime']);
    if (!d.ms) return false;
    if (s.qualityLimitationReason === 'cpu') return true;
    if (s.qualityLimitationReason === 'bandwidth' && s.targetBitrate && s.targetBitrate < 2000000) return true;
    if (d.framesEncoded < 20) return false; // a still screen sends next to nothing
    var fps = d.framesEncoded * 1000 / d.ms;
    return d.totalEncodeTime * 1000 / d.framesEncoded > 1500 / fps || (!!source && source.framesPerSecond > 20 && fps < 25 && fps < source.framesPerSecond * 0.6);
  }
  function watchingBad(s, last) {
    var d = change(s, last, ['framesReceived', 'framesDropped', 'framesDecoded', 'totalDecodeTime', 'jitterBufferDelay', 'jitterBufferEmittedCount']);
    if (!d.ms || d.framesReceived < 20) return false;
    return d.framesDropped > d.framesReceived * 0.15
      || (d.framesDecoded > 0 && d.totalDecodeTime / d.framesDecoded > 1.2 * d.ms / 1000 / d.framesReceived)
      || (d.jitterBufferEmittedCount > 0 && d.jitterBufferDelay / d.jitterBufferEmittedCount > 0.15);
  }

  function mungeSdp(sdp, startKbps) {
    var opus = /a=rtpmap:(\d+) opus\/48000/i.exec(sdp);
    if (opus) sdp = sdp.replace(new RegExp('a=fmtp:' + opus[1] + ' [^\\r\\n]*'), function (line) {
      return line.indexOf('stereo=1') >= 0 ? line : line + ';stereo=1;sprop-stereo=1;maxaveragebitrate=192000';
    });
    if (startKbps) sdp = sdp.replace(/a=rtpmap:(\d+) (H264|VP8|VP9|AV1)\/90000\r\n/g, function (line, pt) {
      var fmtp = new RegExp('a=fmtp:' + pt + ' ');
      return fmtp.test(sdp) ? line : line + 'a=fmtp:' + pt + ' x-google-start-bitrate=' + startKbps + '\r\n';
    }).replace(/a=fmtp:(\d+) ((?!apt=|minptime|x-google)[^\r\n]*(?:packetization-mode|profile-id|profile=)[^\r\n]*)/g, 'a=fmtp:$1 $2;x-google-start-bitrate=' + startKbps);
    return sdp;
  }

  // Signalling connection to a hub. Comes back by itself after a network drop.
  function Link(url, hello, on) { this.url = url; this.hello = hello; this.on = on; this.wait = 500; this.closed = false; this.open(); }
  Link.prototype.open = function () {
    var self = this;
    var ws = this.ws = new WebSocket(this.url);
    var welcomed = false;
    ws.onopen = function () { ws.send(JSON.stringify(Object.assign({ type: 'hello' }, self.hello))); };
    ws.onmessage = function (e) {
      var m = JSON.parse(e.data);
      if (m.type === 'welcome') { welcomed = true; self.id = m.id; self.wait = 500; }
      if (m.type === 'denied') self.closed = true;
      if (self.on[m.type]) self.on[m.type](m);
    };
    ws.onclose = function (e) {
      if (ws !== self.ws) return;
      if (e.code === 4001) { self.closed = true; if (self.on.denied) self.on.denied({ reason: 'changed' }); return; }
      if (self.closed) return;
      if (self.on.down) self.on.down({ everConnected: welcomed });
      self.timer = setTimeout(function () { self.open(); }, self.wait);
      self.wait = Math.min(self.wait * 2, 5000);
    };
  };
  Link.prototype.send = function (m) { if (this.ws && this.ws.readyState === 1) this.ws.send(JSON.stringify(m)); };
  Link.prototype.close = function () { this.closed = true; clearTimeout(this.timer); if (this.ws) this.ws.close(); };

  // Sends one MediaStream to every device that asks for it.
  function Sender(opts) {
    var self = this;
    this.stream = opts.stream;
    this.quality = QUALITY[opts.quality] || QUALITY.smooth;
    this.levels = LEVELS[opts.quality] || LEVELS.smooth;
    this.peers = {};
    this.stream.getVideoTracks().forEach(function (t) { if ('contentHint' in t) t.contentHint = self.quality.hint; });
    this.link = new Link(opts.url, { pin: opts.pin, token: opts.token, name: opts.name, kind: opts.kind }, {
      welcome: function (m) { self.dropAll(); self.link.send({ type: 'publish', name: opts.name, kind: opts.kind }); if (opts.onready) opts.onready(m); },
      denied: function (m) { self.stop(); if (opts.ondenied) opts.ondenied(m.reason); },
      down: function (m) { if (opts.ondown) opts.ondown(m); },
      join: function (m) { self.join(m.viewer, m.name); },
      leave: function (m) { self.drop(m.viewer); },
      signal: function (m) { self.signal(m.from, m.data); },
    });
    this.onviewers = opts.onviewers || function () {};
    this.oncontrol = opts.oncontrol; // set when viewers may be allowed to work this computer
    this.onask = opts.onask; // a viewer without permission asks for it
    this.control = opts.control || { allowed: false };
    this.timer = setInterval(function () { self.check(); }, CHECK_MS);
  }
  Sender.prototype.join = function (viewer, name) {
    var self = this;
    this.drop(viewer);
    var pc = new RTCPeerConnection(ICE);
    var peer = this.peers[viewer] = { pc: pc, queue: [], pace: new Pace(this.levels.length - 1) };
    pc.onicecandidate = function (e) { if (e.candidate) self.link.send({ type: 'signal', to: viewer, data: { candidate: e.candidate } }); };
    pc.onconnectionstatechange = function () { if (pc.connectionState === 'failed' && self.peers[viewer] === peer) self.drop(viewer); };
    this.stream.getTracks().forEach(function (track) {
      var tr = pc.addTransceiver(track, { direction: 'sendonly', streams: [self.stream] });
      if (track.kind !== 'video') { peer.audio = tr.sender; return; }
      preferH264(tr);
      peer.video = tr.sender;
      var p = tr.sender.getParameters();
      p.degradationPreference = self.quality.prefer;
      if (!p.encodings || !p.encodings.length) p.encodings = [{}];
      p.encodings[0].networkPriority = 'high';
      tr.sender.setParameters(p).then(function () { self.tune(peer); }).catch(function () {});
    });
    if (this.oncontrol) {
      var dc = peer.dc = pc.createDataChannel('control');
      dc.onopen = function () { dc.send(JSON.stringify(self.control)); };
      dc.onmessage = function (e) {
        if (self.peers[viewer] !== peer || typeof e.data !== 'string' || e.data.length > 20000) return;
        var m;
        try { m = JSON.parse(e.data); } catch (x) { return; }
        if (self.control.allowed) self.oncontrol(m);
        else if (m && m.t === 'ask' && self.onask && !(peer.askAgain > Date.now())) {
          peer.askAgain = Date.now() + 5000;
          self.onask(name || '端末', function (state) { if (dc.readyState === 'open') dc.send(JSON.stringify(Object.assign({}, self.control, state))); });
        }
      };
    }
    pc.createOffer().then(function (o) {
      return pc.setLocalDescription(o);
    }).then(function () {
      self.link.send({ type: 'signal', to: viewer, data: { sdp: pc.localDescription } });
    }).catch(function () { self.drop(viewer); });
    this.changed();
  };
  Sender.prototype.changed = function () {
    Object.keys(this.peers).forEach(function (v) { this.tune(this.peers[v]); }, this); // the network is shared out anew
    this.onviewers(Object.keys(this.peers).length);
  };
  // applies a viewer's level
  Sender.prototype.tune = function (peer) {
    if (!peer.video) return;
    var l = this.levels[peer.light ? this.levels.length - 1 : peer.pace.level], n = Math.max(1, Object.keys(this.peers).length);
    var rate = Math.round(this.quality.bitrate * Math.min(1, 2 / n) * l.share);
    var p = peer.video.getParameters();
    if (!p.encodings || !p.encodings.length) return;
    var e = p.encodings[0];
    if (e.maxFramerate === l.fps && e.scaleResolutionDownBy === l.scale && e.maxBitrate === rate) return;
    e.maxFramerate = l.fps; e.scaleResolutionDownBy = l.scale; e.maxBitrate = rate;
    peer.video.setParameters(p).catch(function () {});
  };
  Sender.prototype.check = function () {
    var self = this;
    Object.keys(this.peers).forEach(function (v) {
      var peer = self.peers[v];
      if (!peer.video || peer.pc.connectionState !== 'connected') return;
      peer.pc.getStats().then(function (r) {
        if (self.peers[v] !== peer) return;
        var s = pick(r, 'outbound-rtp');
        if (!s) return;
        var bad = sendingBad(s, peer.last, pick(r, 'media-source')) || !!peer.far;
        peer.last = s;
        peer.far = false; // said again with the next report, if it still holds
        if (peer.pace.note(bad)) self.tune(peer);
      }).catch(function () {});
    });
  };
  Sender.prototype.signal = function (from, data) {
    var peer = this.peers[from];
    if (!peer || !data) return;
    if (data.load) {
      if (data.load.bad) peer.far = true;
      if (!!data.load.light !== !!peer.light) { peer.light = !!data.load.light; this.tune(peer); }
      return;
    }
    if (data.sdp) {
      peer.pc.setRemoteDescription({ type: 'answer', sdp: mungeSdp(data.sdp.sdp, this.quality.start) }).then(function () {
        peer.queue.splice(0).forEach(function (c) { peer.pc.addIceCandidate(c).catch(function () {}); });
      }).catch(function () {});
    } else if (data.candidate) {
      if (peer.pc.remoteDescription) peer.pc.addIceCandidate(data.candidate).catch(function () {});
      else peer.queue.push(data.candidate);
    }
  };
  Sender.prototype.drop = function (viewer) {
    if (!this.peers[viewer]) return;
    if (this.peers[viewer].dc) this.oncontrol({ t: 'release' }); // it may have left in the middle of a drag
    this.peers[viewer].pc.close();
    delete this.peers[viewer];
    this.changed();
  };
  // swaps the sound for everyone watching, without a break in the picture
  Sender.prototype.replaceAudio = function (track) {
    var stream = this.stream;
    stream.getAudioTracks().forEach(function (t) { stream.removeTrack(t); t.stop(); });
    stream.addTrack(track);
    return Promise.all(Object.keys(this.peers).map(function (v) { var s = this.peers[v].audio; return s && s.replaceTrack(track).catch(function () {}); }, this));
  };
  Sender.prototype.setControl = function (state) {
    this.control = state;
    Object.keys(this.peers).forEach(function (v) { var dc = this.peers[v].dc; if (dc && dc.readyState === 'open') dc.send(JSON.stringify(state)); }, this);
  };
  Sender.prototype.dropAll = function () { Object.keys(this.peers).forEach(this.drop, this); };
  Sender.prototype.stop = function () { clearInterval(this.timer); this.dropAll(); this.link.send({ type: 'unpublish' }); this.link.close(); };

  // Nearly every phone, television and PC decodes H.264 in hardware, which keeps the delay low.
  function preferH264(tr) {
    if (!tr.setCodecPreferences || !RTCRtpSender.getCapabilities) return;
    var all = RTCRtpSender.getCapabilities('video').codecs;
    var h264 = all.filter(function (c) { return /h264/i.test(c.mimeType) && /packetization-mode=1/.test(c.sdpFmtpLine || ''); });
    try { tr.setCodecPreferences(h264.concat(all.filter(function (c) { return h264.indexOf(c) < 0; }))); } catch (e) { /* keep the default order */ }
  }

  // Receives one source over an open Link. The owner passes 'signal' messages from that source in.
  function Receiver(link, source, on) { this.link = link; this.source = source; this.on = on; this.stopped = false; this.light = false; var self = this; this.checks = setInterval(function () { self.check(); }, CHECK_MS); this.start(); }
  // tells the sender when this device cannot keep up
  Receiver.prototype.check = function () {
    var self = this, pc = this.pc;
    if (!pc || pc.connectionState !== 'connected' || !pc.getStats) return;
    if (typeof document !== 'undefined' && document.hidden) { this.last = null; return; } // a hidden page skips pictures on purpose
    pc.getStats().then(function (r) {
      var s = pc === self.pc && pick(r, 'inbound-rtp');
      if (!s) return;
      if (watchingBad(s, self.last)) self.load(true);
      self.last = s;
    }).catch(function () {});
  };
  Receiver.prototype.load = function (bad) { this.link.send({ type: 'signal', to: this.source, data: { load: { bad: bad, light: this.light } } }); };
  Receiver.prototype.setLight = function (on) { this.light = on; if (this.pc) this.load(false); };
  Receiver.prototype.start = function () {
    clearTimeout(this.timer);
    if (this.pc) this.pc.close();
    this.pc = null;
    this.queue = [];
    if (this.stopped) return;
    this.link.send({ type: 'watch', source: this.source });
    this.later(8000); // ask again if nothing has arrived by then
  };
  Receiver.prototype.later = function (ms) {
    var self = this;
    clearTimeout(this.timer);
    this.timer = setTimeout(function () { if (self.on.retry) self.on.retry(); self.start(); }, ms);
  };
  Receiver.prototype.signal = function (data) {
    var self = this;
    if (this.stopped || !data) return;
    if (data.sdp) {
      if (this.pc) this.pc.close();
      var pc = this.pc = new RTCPeerConnection(ICE);
      pc.onicecandidate = function (e) { if (e.candidate) self.link.send({ type: 'signal', to: self.source, data: { candidate: e.candidate } }); };
      pc.ontrack = function (e) {
        try { e.receiver.jitterBufferTarget = 0; } catch (x) { /* not supported */ }
        try { e.receiver.playoutDelayHint = 0; } catch (x) { /* not supported */ }
        if (self.on.stream) self.on.stream(e.streams[0] || new MediaStream([e.track]));
      };
      pc.ondatachannel = function (e) { if (pc === self.pc && self.on.channel) self.on.channel(e.channel); };
      pc.onconnectionstatechange = function () {
        if (pc !== self.pc) return;
        if (pc.connectionState === 'connected') { clearTimeout(self.timer); if (self.light) self.load(false); if (self.on.connected) self.on.connected(); }
        if (pc.connectionState === 'failed') self.later(200);
        if (pc.connectionState === 'disconnected') self.later(3000);
      };
      pc.setRemoteDescription(data.sdp).then(function () { return pc.createAnswer(); }).then(function (a) {
        return pc.setLocalDescription({ type: 'answer', sdp: mungeSdp(a.sdp) });
      }).then(function () {
        self.link.send({ type: 'signal', to: self.source, data: { sdp: pc.localDescription } });
        self.queue.splice(0).forEach(function (c) { pc.addIceCandidate(c).catch(function () {}); });
      }).catch(function () { if (pc === self.pc) self.later(1000); });
    } else if (data.candidate) {
      if (this.pc && this.pc.remoteDescription && this.pc.localDescription) this.pc.addIceCandidate(data.candidate).catch(function () {});
      else this.queue.push(data.candidate);
    }
  };
  Receiver.prototype.stop = function () {
    this.stopped = true;
    clearInterval(this.checks);
    clearTimeout(this.timer);
    if (this.pc) this.pc.close();
    this.pc = null;
    this.link.send({ type: 'unwatch', source: this.source });
  };

  global.Mado = { Link: Link, Sender: Sender, Receiver: Receiver, mungeSdp: mungeSdp, Pace: Pace };
})(typeof window === 'undefined' ? module.exports : window);
