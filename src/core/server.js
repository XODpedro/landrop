'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');
const { safeName, uniquePath } = require('./util');

const PHONE_PAGE = path.join(__dirname, '..', 'phone', 'index.html');
const ASK_TIMEOUT = 90_000;
const SESSION_TTL = 30 * 60_000;

const sameKey = (a, b) => {
  const x = Buffer.from(String(a || '')), y = Buffer.from(String(b || ''));
  return x.length === y.length && x.length > 0 && crypto.timingSafeEqual(x, y);
};
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' }); res.end(JSON.stringify(body)); };
const id = () => crypto.randomBytes(8).toString('hex');

function readJson(req, limit = 1 << 20) {
  return new Promise((resolve, reject) => {
    let size = 0; const parts = [];
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too big')); req.destroy(); } else parts.push(c); });
    req.on('end', () => { try { resolve(JSON.parse(Buffer.concat(parts).toString('utf8'))); } catch (e) { reject(e); } });
    req.on('error', reject);
  });
}

function phoneName(ua = '') {
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return /Mobile/.test(ua) ? 'Android phone' : 'Android tablet';
  return 'Browser';
}

/**
 * The HTTP side of LAN Drop. Other computers send an offer, the person here
 * accepts or declines, then the files stream in. The phone page uses a secret
 * key from the QR code instead of asking every time.
 */
class TransferServer extends EventEmitter {
  constructor({ me, getFolder, askAccept }) {
    super();
    this.me = me; this.getFolder = getFolder; this.askAccept = askAccept;
    this.phoneKey = crypto.randomBytes(12).toString('base64url');
    this.sessions = new Map();   // token -> incoming session
    this.shared = new Map();     // files offered to the phone
    this.phone = null;           // { name, seen }
    this.server = http.createServer((req, res) => this._handle(req, res).catch((e) => { if (!res.headersSent) json(res, 500, { error: String(e.message || e) }); else res.destroy(); }));
    this.server.requestTimeout = 0; // big files take a while
    this.server.headersTimeout = 30_000;
  }

  listen(port = 47821, tries = 10) {
    return new Promise((resolve, reject) => {
      const attempt = (p, left) => {
        const onErr = (err) => { this.server.off('listening', onOk); if (err.code === 'EADDRINUSE' && left > 0) attempt(p + 1, left - 1); else reject(err); };
        const onOk = () => { this.server.off('error', onErr); this.port = p; resolve(p); };
        this.server.once('error', onErr); this.server.once('listening', onOk);
        this.server.listen(p, '0.0.0.0');
      };
      attempt(port, tries);
    });
  }

  close() { this.server.close(); this.server.closeAllConnections?.(); }

  /* ---------- phone sharing ---------- */
  share(paths) {
    const added = [];
    for (const p of paths) {
      let st; try { st = fs.statSync(p); } catch { continue; }
      if (!st.isFile()) continue;
      const item = { id: id(), name: path.basename(p), size: st.size, path: p, added: Date.now() };
      this.shared.set(item.id, item); added.push(item);
    }
    this.emit('shared', this.sharedList());
    return added.length;
  }
  unshare(sid) { this.shared.delete(sid); this.emit('shared', this.sharedList()); }
  sharedList() { return [...this.shared.values()].map(({ path: p, ...it }) => it).sort((a, b) => b.added - a.added); }
  phoneStatus() { return this.phone && Date.now() - this.phone.seen < 8000 ? { name: this.phone.name } : null; }

  /* ---------- request handling ---------- */
  async _handle(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname;
    res.setHeader('X-Content-Type-Options', 'nosniff');

    if (req.method === 'GET' && p === '/api/info') return json(res, 200, { app: 'landrop', v: 1, id: this.me.id, name: this.me.name, os: this.me.os });

    // computer -> computer
    if (req.method === 'POST' && p === '/api/offer') return this._offer(req, res);
    if (req.method === 'PUT' && p === '/api/file') return this._file(req, res, url);
    if (req.method === 'POST' && p === '/api/cancel') { const s = this.sessions.get(url.searchParams.get('token')); if (s) this._finish(s, 'cancelled'); return json(res, 200, { ok: true }); }

    // phone
    if (req.method === 'GET' && (p === '/' || p === '/index.html')) {
      if (!sameKey(url.searchParams.get('k'), this.phoneKey)) { res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8' }); return res.end('<meta name=viewport content="width=device-width"><body style="background:#0d0e0e;color:#d3d8d6;font:16px system-ui;padding:30px">Scan the QR code shown in LAN Drop on your computer.</body>'); }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Content-Security-Policy': "default-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; img-src data:", 'Referrer-Policy': 'no-referrer' });
      return fs.createReadStream(PHONE_PAGE).pipe(res);
    }
    if (p.startsWith('/api/phone/')) {
      if (!sameKey(req.headers['x-key'] || url.searchParams.get('k'), this.phoneKey)) return json(res, 403, { error: 'bad key' });
      const was = this.phoneStatus();
      this.phone = { name: phoneName(req.headers['user-agent']), seen: Date.now() };
      if (!was) this.emit('phone', this.phoneStatus());
      if (req.method === 'GET' && p === '/api/phone/state') return json(res, 200, { name: this.me.name, os: this.me.os, shared: this.sharedList() });
      if (req.method === 'GET' && p.startsWith('/api/phone/file/')) return this._phoneDownload(req, res, p.slice('/api/phone/file/'.length));
      if (req.method === 'PUT' && p === '/api/phone/upload') return this._phoneUpload(req, res, url);
    }
    json(res, 404, { error: 'not found' });
  }

  async _offer(req, res) {
    let body;
    try { body = await readJson(req); } catch { return json(res, 400, { error: 'bad offer' }); }
    const from = body && body.from, files = body && body.files;
    if (!from || typeof from.id !== 'string' || !Array.isArray(files) || !files.length || files.length > 10000) return json(res, 400, { error: 'bad offer' });
    const list = files.map((f) => ({ name: String(f.name || ''), size: Math.max(0, Number(f.size) || 0) }));
    const offer = {
      id: id(), from: { id: from.id.slice(0, 64), name: String(from.name || 'Device').slice(0, 64), os: String(from.os || '').slice(0, 16), address: req.socket.remoteAddress },
      count: list.length, total: list.reduce((a, b) => a + b.size, 0), names: list.slice(0, 5).map((f) => f.name.split('/').pop()),
    };
    let gone = false;
    req.socket.once('close', () => { gone = true; this.emit('offer-gone', offer.id); });
    const ok = await Promise.race([this.askAccept(offer), new Promise((r) => setTimeout(() => r('timeout'), ASK_TIMEOUT))]);
    if (gone) return;
    if (ok === 'timeout') { this.emit('offer-gone', offer.id); return json(res, 408, { error: 'no answer' }); }
    if (!ok) return json(res, 403, { error: 'declined' });
    const token = crypto.randomBytes(16).toString('hex');
    const s = { token, id: offer.id, dir: 'in', from: offer.from, files: list, total: offer.total, done: 0, received: 0, saved: [], tops: new Map(), folder: this.getFolder(), state: 'active', started: Date.now() };
    fs.mkdirSync(s.folder, { recursive: true });
    this.sessions.set(token, s);
    s.timer = setTimeout(() => this._finish(s, 'failed'), SESSION_TTL);
    this._progress(s);
    json(res, 200, { token });
  }

  /** Where file i of a session goes. Folders keep their shape; clashes get " (2)". */
  _target(s, rel) {
    const segs = String(rel).split(/[\\/]+/).map(safeName).filter((x) => x && x !== '..');
    if (!segs.length) segs.push('file');
    const top = segs[0];
    if (!s.tops.has(top)) s.tops.set(top, path.basename(uniquePath(s.folder, top)));
    segs[0] = s.tops.get(top);
    const full = path.join(s.folder, ...segs);
    const rel2 = path.relative(s.folder, full);
    if (rel2.startsWith('..') || path.isAbsolute(rel2)) throw new Error('bad path');
    fs.mkdirSync(path.dirname(full), { recursive: true });
    return full;
  }

  async _file(req, res, url) {
    const s = this.sessions.get(url.searchParams.get('token'));
    const i = Number(url.searchParams.get('i'));
    if (!s || s.state !== 'active' || !Number.isInteger(i) || !s.files[i] || s.files[i].got) return json(res, 403, { error: 'no session' });
    const f = s.files[i];
    let target;
    try { target = this._target(s, f.name); } catch { return json(res, 400, { error: 'bad name' }); }
    if (fs.existsSync(target)) target = uniquePath(path.dirname(target), path.basename(target));
    const ok = await this._receive(req, target, f.size, (n) => { s.received += n; this._progress(s); });
    if (!ok) { if (s.state === 'active') this._finish(s, 'failed'); return json(res, 400, { error: 'incomplete' }); }
    f.got = true; s.done++; s.saved.push(target);
    if (s.done === s.files.length) this._finish(s, 'done'); else this._progress(s);
    json(res, 200, { ok: true });
  }

  /** Stream a request body into target via a .part file; true if all bytes arrived. */
  _receive(req, target, size, onBytes) {
    return new Promise((resolve) => {
      const part = target + '.part';
      const out = fs.createWriteStream(part);
      let got = 0, failed = false;
      const fail = () => { if (failed) return; failed = true; out.destroy(); fs.rm(part, { force: true }, () => resolve(false)); };
      req.on('data', (c) => { got += c.length; onBytes(c.length); if (got > size) { fail(); req.destroy(); } });
      req.on('aborted', fail); req.on('error', fail); out.on('error', fail);
      req.pipe(out);
      out.on('finish', () => {
        if (failed) return;
        if (got !== size) return fail();
        fs.rename(part, target, (err) => (err ? fail() : resolve(true)));
      });
    });
  }

  _finish(s, state) {
    if (s.state !== 'active') return;
    s.state = state; clearTimeout(s.timer);
    this._progress(s);
    setTimeout(() => this.sessions.delete(s.token), 60_000);
  }

  _progress(s) {
    const now = Date.now();
    if (s.state === 'active' && s._last && now - s._last < 120 && s.done < s.files.length) return;
    s._last = now;
    this.emit('transfer', { id: s.id, dir: s.dir, peer: s.from.name, peerOs: s.from.os, count: s.files.length, done: s.done, total: s.total, bytes: s.received, state: s.state, first: s.saved[0] || null, folder: s.folder, names: s.files.slice(0, 3).map((f) => f.name.split('/').pop()) });
  }

  _phoneDownload(req, res, sid) {
    const it = this.shared.get(sid);
    if (!it) return json(res, 404, { error: 'gone' });
    let st; try { st = fs.statSync(it.path); } catch { return json(res, 404, { error: 'gone' }); }
    const enc = encodeURIComponent(it.name).replace(/['()]/g, escape);
    res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': st.size, 'Content-Disposition': `attachment; filename="${it.name.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${enc}`, 'Cache-Control': 'no-store' });
    const t = { id: 'dl-' + sid + '-' + Date.now(), dir: 'out', peer: this.phone.name, peerOs: 'phone', count: 1, done: 0, total: st.size, bytes: 0, state: 'active', names: [it.name] };
    const rs = fs.createReadStream(it.path);
    let last = 0;
    rs.on('data', (c) => { t.bytes += c.length; if (Date.now() - last > 150) { last = Date.now(); this.emit('transfer', { ...t }); } });
    res.on('close', () => { t.state = t.bytes >= st.size && res.writableFinished ? 'done' : 'failed'; t.done = t.state === 'done' ? 1 : 0; this.emit('transfer', { ...t }); });
    this.emit('transfer', { ...t });
    rs.pipe(res);
  }

  async _phoneUpload(req, res, url) {
    const name = url.searchParams.get('name') || 'file';
    const size = Number(url.searchParams.get('size'));
    if (!Number.isFinite(size) || size < 0) return json(res, 400, { error: 'size' });
    const s = { token: id(), id: url.searchParams.get('batch') || id(), dir: 'in', from: { name: this.phone.name, os: 'phone' }, files: [{ name, size }], total: size, done: 0, received: 0, saved: [], tops: new Map(), folder: this.getFolder(), state: 'active' };
    fs.mkdirSync(s.folder, { recursive: true });
    let target;
    try { target = this._target(s, name); } catch { return json(res, 400, { error: 'bad name' }); }
    this._progress(s);
    let last = 0;
    const ok = await this._receive(req, target, size, (n) => { s.received += n; if (Date.now() - last > 150) { last = Date.now(); this._progress(s); } });
    s.state = ok ? 'done' : 'failed'; if (ok) { s.done = 1; s.saved.push(target); }
    this._progress(s);
    json(res, ok ? 200 : 400, { ok });
  }
}

module.exports = { TransferServer };
