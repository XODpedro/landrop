'use strict';
const dgram = require('dgram');
const { EventEmitter } = require('events');
const { lanAddresses } = require('./util');

/**
 * Finds other LAN Drop apps on the network with small UDP broadcasts.
 * Every app says "I'm here" every 2 s; a device that goes quiet for 7 s is gone.
 */
class Discovery extends EventEmitter {
  constructor(me, { port = 47820, interval = 2000, timeout = 7000 } = {}) {
    super();
    this.me = me; // { id, name, os, port }
    this.port = port; this.interval = interval; this.timeout = timeout;
    this.peers = new Map();
    this.sock = null; this.timer = null;
  }

  start() {
    return new Promise((resolve) => {
      const s = dgram.createSocket({ type: 'udp4', reuseAddr: true });
      this.sock = s;
      s.on('error', (err) => { this.emit('error', err); resolve(false); });
      s.on('message', (buf, rinfo) => this._onMessage(buf, rinfo));
      s.bind(this.port, () => {
        try { s.setBroadcast(true); } catch {}
        this.timer = setInterval(() => { this.announce(); this._expire(); }, this.interval);
        this.announce();
        resolve(true);
      });
    });
  }

  stop() {
    clearInterval(this.timer); this.timer = null;
    if (this.sock) { try { this._send({ ...this._beacon(), bye: true }); this.sock.close(); } catch {} this.sock = null; }
  }

  _beacon() { return { app: 'landrop', v: 1, id: this.me.id, name: this.me.name, os: this.me.os, port: this.me.port }; }

  _send(msg, address) {
    if (!this.sock) return;
    const buf = Buffer.from(JSON.stringify(msg));
    const targets = address ? [address] : ['255.255.255.255', ...new Set(lanAddresses().map((a) => a.broadcast))];
    for (const t of targets) this.sock.send(buf, this.port, t, () => {});
  }

  announce() { this._send(this._beacon()); }

  _onMessage(buf, rinfo) {
    let m;
    try { m = JSON.parse(buf.toString('utf8')); } catch { return; }
    if (!m || m.app !== 'landrop' || m.id === this.me.id || typeof m.id !== 'string') return;
    if (m.bye) { if (this.peers.delete(m.id)) this.emit('change', this.list()); return; }
    const port = Number(m.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) return;
    const peer = { id: m.id.slice(0, 64), name: String(m.name || 'Device').slice(0, 64), os: String(m.os || '').slice(0, 16), address: rinfo.address, port, seen: Date.now() };
    const old = this.peers.get(peer.id);
    this.peers.set(peer.id, peer);
    if (!old) this._send(this._beacon(), rinfo.address); // say hi back right away
    if (!old || old.name !== peer.name || old.address !== peer.address || old.port !== peer.port) this.emit('change', this.list());
  }

  _expire() {
    const now = Date.now(); let changed = false;
    for (const [id, p] of this.peers) if (now - p.seen > this.timeout) { this.peers.delete(id); changed = true; }
    if (changed) this.emit('change', this.list());
  }

  /** Add a device by IP when the network blocks broadcasts. */
  addManual(peer) { peer.seen = Date.now() + 1e12; this.peers.set(peer.id, peer); this.emit('change', this.list()); }

  list() { return [...this.peers.values()].map(({ seen, ...p }) => p).sort((a, b) => a.name.localeCompare(b.name)); }
}

module.exports = { Discovery };
