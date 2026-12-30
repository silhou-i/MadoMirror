'use strict';
const os = require('os');

const VIRTUAL = /vethernet|virtualbox|vmware|vmnet|hyper-v|wsl|docker|^br-|^veth|tailscale|zerotier|^utun|^tun|^tap|vpn|loopback|bluetooth/i;

// This machine's LAN addresses, the likeliest one to be reachable first.
function lanAddresses(ifaces = os.networkInterfaces()) {
  const out = [];
  for (const [name, list] of Object.entries(ifaces)) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' || a.internal || a.address.startsWith('169.254.')) continue;
      let score = 0;
      if (VIRTUAL.test(name)) score += 100;
      if (!/^(192\.168|10|172\.(1[6-9]|2\d|3[01]))\./.test(a.address)) score += 50;
      if (/^192\.168\.56\./.test(a.address)) score += 60; // VirtualBox host-only
      if (/wi-?fi|wlan|^wl|^en0$|ワイヤレス/i.test(name)) score -= 10;
      out.push({ name, address: a.address, score });
    }
  }
  return out.sort((a, b) => a.score - b.score).map(({ name, address }) => ({ name, address }));
}

// the name other devices on the same network can find this computer by
function localHost(hostname) {
  const n = hostname.replace(/\.local$/i, '').toLowerCase();
  return /^[a-z0-9]([a-z0-9-]*[a-z0-9])?$/.test(n) ? `${n}.local` : '';
}

module.exports = { localHost, lanAddresses };
