'use strict';
// Two LAN Drops and a phone in one process: offer, accept, decline, folders, phone up and down.
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const assert = require('assert');
const http = require('http');
const { TransferServer } = require('../src/core/server');
const { send, probe } = require('../src/core/client');
const { safeName } = require('../src/core/util');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'landrop-'));
const inbox = path.join(tmp, 'inbox');
const src = path.join(tmp, 'src');
fs.mkdirSync(path.join(src, 'Album', 'raw'), { recursive: true });
const big = crypto.randomBytes(25 * 1024 * 1024);
fs.writeFileSync(path.join(src, 'video.bin'), big);
fs.writeFileSync(path.join(src, 'Album', 'a.txt'), 'hello');
fs.writeFileSync(path.join(src, 'Album', 'raw', 'b.txt'), 'world');
fs.writeFileSync(path.join(src, 'Album', 'raw', 'empty.txt'), '');

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const req = (port, method, p, headers = {}, body) => new Promise((resolve, reject) => {
  const r = http.request({ host: '127.0.0.1', port, method, path: p, headers }, (res) => { const c = []; res.on('data', (d) => c.push(d)); res.on('end', () => resolve({ status: res.statusCode, body: Buffer.concat(c), headers: res.headers })); });
  r.on('error', reject); r.end(body);
});

(async () => {
  let answer = true;
  const events = [];
  const B = new TransferServer({ me: { id: 'b', name: 'Desk B', os: 'linux' }, getFolder: () => inbox, askAccept: async (o) => { events.push(o); return answer; } });
  const port = await B.listen(47900);
  const peer = { address: '127.0.0.1', port };
  const me = { id: 'a', name: 'Laptop A', os: 'windows' };

  // probe
  const p = await probe('127.0.0.1', port);
  assert.strictEqual(p.name, 'Desk B');

  // send a big file + a folder
  const ups = [];
  const t0 = Date.now();
  const r = await send(peer, me, [path.join(src, 'video.bin'), path.join(src, 'Album')], (u) => ups.push(u));
  assert.strictEqual(r.state, 'done', JSON.stringify(r));
  assert.strictEqual(sha(fs.readFileSync(path.join(inbox, 'video.bin'))), sha(big));
  assert.strictEqual(fs.readFileSync(path.join(inbox, 'Album', 'raw', 'b.txt'), 'utf8'), 'world');
  assert.strictEqual(fs.statSync(path.join(inbox, 'Album', 'raw', 'empty.txt')).size, 0);
  assert.strictEqual(events[0].count, 4);
  assert.ok(ups.some((u) => u.state === 'waiting') && ups.at(-1).state === 'done');
  console.log(`sent 25 MB + folder in ${Date.now() - t0} ms, ${ups.length} updates`);

  // again: names must not clash
  const r2 = await send(peer, me, [path.join(src, 'video.bin'), path.join(src, 'Album')], () => {});
  assert.strictEqual(r2.state, 'done');
  assert.ok(fs.existsSync(path.join(inbox, 'video (2).bin')) && fs.existsSync(path.join(inbox, 'Album (2)', 'a.txt')));

  // decline
  answer = false;
  const r3 = await send(peer, me, [path.join(src, 'Album', 'a.txt')], () => {});
  assert.strictEqual(r3.state, 'declined');
  answer = true;

  // no token, bad token, path tricks
  assert.strictEqual((await req(port, 'PUT', '/api/file?token=nope&i=0', {}, 'x')).status, 403);
  assert.strictEqual(safeName('../../etc/passwd'), 'passwd');
  assert.strictEqual(safeName('con.txt'), 'file_con.txt');
  assert.strictEqual(safeName('a<b>:c?.txt'), 'a_b__c_.txt');

  // phone: no key -> 403
  assert.strictEqual((await req(port, 'GET', '/')).status, 403);
  assert.strictEqual((await req(port, 'GET', '/api/phone/state')).status, 403);
  const k = B.phoneKey;
  const page = await req(port, 'GET', '/?k=' + k);
  assert.strictEqual(page.status, 200); assert.ok(page.body.toString().includes('LAN Drop'));

  // phone uploads
  const ua = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)', 'x-key': k };
  const photo = crypto.randomBytes(3 * 1024 * 1024);
  const up = await req(port, 'PUT', `/api/phone/upload?name=${encodeURIComponent('IMG_0001 ção.HEIC')}&size=${photo.length}`, ua, photo);
  assert.strictEqual(up.status, 200);
  assert.strictEqual(sha(fs.readFileSync(path.join(inbox, 'IMG_0001 ção.HEIC'))), sha(photo));
  assert.deepStrictEqual(B.phoneStatus(), { name: 'iPhone' });
  // a short body must not be saved
  const bad = await req(port, 'PUT', `/api/phone/upload?name=cut.bin&size=100`, ua, Buffer.alloc(50));
  assert.strictEqual(bad.status, 400); assert.ok(!fs.existsSync(path.join(inbox, 'cut.bin')) && !fs.existsSync(path.join(inbox, 'cut.bin.part')));

  // phone downloads
  assert.strictEqual(B.share([path.join(src, 'video.bin')]), 1);
  const st = JSON.parse((await req(port, 'GET', '/api/phone/state', ua)).body);
  assert.strictEqual(st.shared[0].name, 'video.bin'); assert.ok(!('path' in st.shared[0]));
  const dl = await req(port, 'GET', `/api/phone/file/${st.shared[0].id}?k=${k}`, { 'user-agent': ua['user-agent'] });
  assert.strictEqual(dl.status, 200); assert.strictEqual(sha(dl.body), sha(big));
  assert.ok(/attachment/.test(dl.headers['content-disposition']));

  // nothing left behind
  const parts = [];
  (function walk(d) { for (const n of fs.readdirSync(d)) { const f = path.join(d, n); if (fs.statSync(f).isDirectory()) walk(f); else if (n.endsWith('.part')) parts.push(f); } })(inbox);
  assert.deepStrictEqual(parts, []);

  B.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('OK');
  process.exit(0);
})().catch((e) => { console.error(e); process.exit(1); });
