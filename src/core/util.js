'use strict';
const os = require('os');
const fs = require('fs');
const path = require('path');

/** LAN IPv4 addresses with their broadcast address, best guess first. */
function lanAddresses() {
  const out = [];
  for (const [name, list] of Object.entries(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.family !== 'IPv4' && a.family !== 4) continue;
      if (a.internal) continue;
      if (/^169\.254\./.test(a.address)) continue; // no DHCP
      const ip = a.address.split('.').map(Number), mask = a.netmask.split('.').map(Number);
      const broadcast = ip.map((b, i) => (b & mask[i]) | (~mask[i] & 255)).join('.');
      // Virtual adapters (VPN, VirtualBox, WSL, Docker) go last.
      // Windows' own hotspot (192.168.137.x) also goes last: phones only use it in hotspot mode.
      const virtual = /(vbox|virtual|vmware|vethernet|wsl|docker|br-|veth|utun|tun|tap|zerotier|tailscale|hamachi|loopback)/i.test(name) || /^192\.168\.137\./.test(a.address);
      const priv = /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(a.address);
      out.push({ name, address: a.address, netmask: a.netmask, broadcast, score: (virtual ? 0 : 2) + (priv ? 1 : 0) });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;
/** Make a file name from another device safe to write here. */
function safeName(name) {
  let n = String(name || '').split(/[\\/]/).pop();
  n = n.replace(/[\x00-\x1f<>:"|?*]/g, '_').replace(/^[.\s]+/, '').replace(/[.\s]+$/, '').slice(0, 200);
  if (!n || RESERVED.test(n)) n = 'file' + (n ? '_' + n : '');
  return n;
}

/** A path in dir that doesn't exist yet: "photo.jpg", "photo (2).jpg", ... */
function uniquePath(dir, name) {
  const ext = path.extname(name), base = name.slice(0, name.length - ext.length);
  let p = path.join(dir, name), i = 2;
  while (fs.existsSync(p) || fs.existsSync(p + '.part')) p = path.join(dir, `${base} (${i++})${ext}`);
  return p;
}

function platformName(p = process.platform) {
  return p === 'win32' ? 'windows' : p === 'darwin' ? 'mac' : p === 'linux' ? 'linux' : p;
}

module.exports = { lanAddresses, safeName, uniquePath, platformName };
