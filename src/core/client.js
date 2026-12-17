'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');

/** Every file under the given paths, with the name it should have on the other side. */
function expand(paths) {
  const out = [];
  const walk = (abs, rel) => {
    let st; try { st = fs.lstatSync(abs); } catch { return; }
    if (st.isSymbolicLink()) return;
    if (st.isFile()) out.push({ abs, name: rel, size: st.size });
    else if (st.isDirectory()) { let list = []; try { list = fs.readdirSync(abs); } catch {} for (const n of list) walk(path.join(abs, n), rel + '/' + n); }
  };
  for (const p of paths) walk(p, path.basename(p));
  return out;
}

function request(peer, method, pathName, { body, headers = {}, stream, onBytes, signal } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: peer.address, port: peer.port, method, path: pathName, headers, timeout: 0, signal });
    req.on('response', (res) => {
      const parts = [];
      res.on('data', (c) => parts.push(c));
      res.on('end', () => { let data = {}; try { data = JSON.parse(Buffer.concat(parts).toString('utf8')); } catch {} resolve({ status: res.statusCode, data }); });
    });
    req.on('error', reject);
    if (stream) {
      stream.on('data', (c) => onBytes && onBytes(c.length));
      stream.on('error', (e) => { req.destroy(e); reject(e); });
      stream.pipe(req);
    } else req.end(body);
  });
}

/** Ask a device who it is (used for "Add by IP"). */
async function probe(address, port = 47821) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), 3000);
  try {
    const r = await request({ address, port }, 'GET', '/api/info', { signal: ctl.signal });
    if (r.status === 200 && r.data.app === 'landrop') return { id: r.data.id, name: r.data.name, os: r.data.os, address, port, manual: true };
  } catch {} finally { clearTimeout(t); }
  return null;
}

/**
 * Send files and folders to another LAN Drop.
 * onUpdate gets { state, bytes, total, done, count }; state is
 * waiting -> active -> done | declined | failed | cancelled.
 */
async function send(peer, me, paths, onUpdate, signal) {
  const files = expand(paths);
  const total = files.reduce((a, b) => a + b.size, 0);
  const t = { state: 'waiting', bytes: 0, total, done: 0, count: files.length, names: files.slice(0, 3).map((f) => path.basename(f.abs)) };
  const tell = (() => { let last = 0; return (force) => { const now = Date.now(); if (force || now - last > 120) { last = now; onUpdate({ ...t }); } }; })();
  if (!files.length) { t.state = 'failed'; t.error = 'Nothing to send'; tell(true); return t; }
  tell(true);
  let token = null;
  try {
    const offer = JSON.stringify({ from: { id: me.id, name: me.name, os: me.os }, files: files.map((f) => ({ name: f.name, size: f.size })) });
    const r = await request(peer, 'POST', '/api/offer', { body: offer, headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(offer) }, signal });
    if (r.status === 403) { t.state = 'declined'; tell(true); return t; }
    if (r.status === 408) { t.state = 'failed'; t.error = 'No answer'; tell(true); return t; }
    if (r.status !== 200 || !r.data.token) throw new Error(r.data.error || 'HTTP ' + r.status);
    token = r.data.token;
    t.state = 'active'; tell(true);
    for (let i = 0; i < files.length; i++) {
      const f = files[i];
      const res = await request(peer, 'PUT', `/api/file?token=${token}&i=${i}`, {
        headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': f.size },
        stream: fs.createReadStream(f.abs), onBytes: (n) => { t.bytes += n; tell(); }, signal,
      });
      if (res.status !== 200) throw new Error(res.data.error || 'HTTP ' + res.status);
      t.done++; tell(true);
    }
    t.state = 'done'; tell(true);
  } catch (e) {
    if (signal && signal.aborted) {
      t.state = 'cancelled';
      if (token) request(peer, 'POST', '/api/cancel?token=' + token).catch(() => {});
    } else { t.state = 'failed'; t.error = e.code === 'ECONNREFUSED' || e.code === 'EHOSTUNREACH' || e.code === 'ETIMEDOUT' ? 'Device not reachable' : String(e.message || e); }
    tell(true);
  }
  return t;
}

module.exports = { send, probe, expand };
