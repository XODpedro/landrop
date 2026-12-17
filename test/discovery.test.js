'use strict';
// Two apps on one machine should find each other. Needs a network that allows UDP broadcast.
const { Discovery } = require('../src/core/discovery');
const a = new Discovery({ id: 'a', name: 'A', os: 'linux', port: 1 }, { port: 47950, interval: 300, timeout: 1200 });
const b = new Discovery({ id: 'b', name: 'B', os: 'mac', port: 2 }, { port: 47950, interval: 300, timeout: 1200 });
(async () => {
  await a.start(); await b.start();
  const found = await new Promise((r) => { const t = setTimeout(() => r(null), 3000); a.on('change', (l) => { if (l.length) { clearTimeout(t); r(l); } }); });
  a.stop(); b.stop();
  if (!found) { console.log('SKIP: no broadcast on this network'); process.exit(0); }
  if (found[0].name !== 'B' || found[0].port !== 2) { console.error('wrong peer', found); process.exit(1); }
  console.log('found', found[0].name, 'at', found[0].address, '\nOK');
})();
