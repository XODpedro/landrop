'use strict';
const { app, BrowserWindow, ipcMain, shell, dialog, session, Notification } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');
const crypto = require('crypto');
const QRCode = require('qrcode');
const { Discovery } = require('./core/discovery');
const { TransferServer } = require('./core/server');
const { send, probe } = require('./core/client');
const { lanAddresses, platformName } = require('./core/util');
const hotspot = require('./core/hotspot');

const BG = '#0d0e0e';
const UDP_PORT = 47820, TCP_PORT = 47821;
let win = null, disc = null, srv = null, me = null, settings = null;
const pendingOffers = new Map();   // offer id -> resolve(accept)
const outgoing = new Map();        // transfer id -> AbortController

// A second profile (for testing two copies on one machine).
if (process.env.LANDROP_PROFILE) app.setPath('userData', path.resolve(process.env.LANDROP_PROFILE));
// A short log in the settings folder, to see what happened if the window never shows.
let logFile = null;
function log(...a) {
  try {
    if (!logFile) { logFile = path.join(app.getPath('userData'), 'log.txt'); if (fs.existsSync(logFile) && fs.statSync(logFile).size > 200_000) fs.rmSync(logFile); }
    fs.appendFileSync(logFile, `${new Date().toISOString()} [${process.pid}] ${a.map((x) => (x instanceof Error ? x.stack : typeof x === 'string' ? x : JSON.stringify(x))).join(' ')}\n`);
  } catch {}
}
process.on('uncaughtException', (e) => log('uncaught', e));
process.on('unhandledRejection', (e) => log('unhandled', e));

const firstCopy = app.requestSingleInstanceLock();
log('start', { version: app.getVersion(), firstCopy, platform: process.platform });
if (!firstCopy) app.quit();
// Opening LAN Drop again brings the running window back, even if it was hidden or minimized.
app.on('second-instance', () => {
  log('second-instance', { hasWindow: !!(win && !win.isDestroyed()), visible: !!(win && !win.isDestroyed() && win.isVisible()) });
  if (!win || win.isDestroyed()) { if (settings) createWindow(); return; }
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
});

/* ---------- settings ---------- */
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  let s = {};
  try { s = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')); } catch {}
  if (!s.id) s.id = crypto.randomUUID();
  if (!s.name) s.name = defaultName();
  if (!s.folder) s.folder = path.join(app.getPath('downloads'), 'LAN Drop');
  return s;
}
function saveSettings() { try { fs.mkdirSync(path.dirname(settingsFile()), { recursive: true }); fs.writeFileSync(settingsFile(), JSON.stringify(settings, null, 2)); } catch {} }
function defaultName() {
  const user = os.userInfo().username || '';
  const kind = process.platform === 'darwin' ? 'Mac' : process.platform === 'win32' ? 'PC' : 'Linux';
  const host = os.hostname().replace(/\.local$/, '');
  // "LAPTOP-6RIHA6CR" says nothing; "paand's PC" does.
  return /^(desktop|laptop)-[a-z0-9]+$/i.test(host) || !host ? `${user ? user + "'s " : ''}${kind}` : host;
}

/* ---------- window ---------- */
function createWindow() {
  const mac = process.platform === 'darwin';
  win = new BrowserWindow({
    width: 1120, height: 740, minWidth: 820, minHeight: 560,
    title: 'LAN Drop', backgroundColor: BG, show: false,
    titleBarStyle: mac ? 'hiddenInset' : 'hidden',
    titleBarOverlay: mac ? false : { color: BG, symbolColor: '#8a918f', height: 44 },
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true, spellcheck: false },
  });
  win.setMenuBarVisibility(false);
  win.loadFile(path.join(__dirname, 'ui', 'index.html'));
  win.once('ready-to-show', () => { win.show(); log('window shown'); });
  // Fallback: show it even if the page is slow to paint.
  setTimeout(() => { if (win && !win.isDestroyed() && !win.isVisible()) { log('show fallback'); win.show(); } }, 4000);
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('closed', () => { win = null; });
}
const push = (ch, data) => { if (win && !win.isDestroyed()) win.webContents.send(ch, data); };

/* ---------- phone link ---------- */
const qrSvg = (text) => QRCode.toString(text, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0d0e0e', light: '#d3d8d6' } });
let hs = null;   // hotspot state while this PC shares its own Wi-Fi: { ssid, passphrase, ip, startedByUs }

async function phoneInfo() {
  const addrs = lanAddresses();
  const ip = hs && hs.ip ? hs.ip : addrs[0] ? addrs[0].address : null;
  if (!ip) return { url: null, qr: null, addresses: [] };
  const url = `http://${ip}:${srv.port}/?k=${srv.phoneKey}`;
  const out = { url, qr: await qrSvg(url), ip, addresses: addrs.map((a) => a.address) };
  if (hs) out.hotspot = { ssid: hs.ssid, passphrase: hs.passphrase, qr: await qrSvg(hotspot.wifiQrText(hs.ssid, hs.passphrase)) };
  return out;
}

/** The address of this PC on its own hotspot (Windows uses 192.168.137.1). */
async function hotspotIp() {
  if (process.env.LANDROP_FAKE_HOTSPOT) return lanAddresses()[0] ? lanAddresses()[0].address : null;
  for (let i = 0; i < 20; i++) {
    const a = lanAddresses().find((x) => /^192\.168\.137\./.test(x.address));
    if (a) return a.address;
    await new Promise((r) => setTimeout(r, 500));
  }
  return null;
}

/* ---------- start-up ---------- */
async function startNetwork() {
  srv = new TransferServer({
    me, getFolder: () => settings.folder,
    askAccept: (offer) => new Promise((resolve) => {
      pendingOffers.set(offer.id, resolve);
      push('offer', offer);
      if (win && !win.isFocused()) {
        win.flashFrame(true);
        if (Notification.isSupported()) {
          const n = new Notification({ title: `${offer.from.name} wants to send you ${offer.count === 1 ? 'a file' : offer.count + ' files'}`, body: offer.names.join(', '), silent: false });
          n.on('click', () => { win.show(); win.focus(); }); n.show();
        }
      }
    }),
  });
  srv.on('offer-gone', (oid) => { if (pendingOffers.has(oid)) { pendingOffers.get(oid)(false); pendingOffers.delete(oid); } push('offer-gone', oid); });
  srv.on('transfer', (t) => push('transfer', t));
  srv.on('shared', (l) => push('shared', l));
  srv.on('phone', (p) => push('phone', p));
  setInterval(() => push('phone', srv.phoneStatus()), 3000);
  try { me.port = await srv.listen(TCP_PORT); } catch (e) { me.error = 'Could not open port ' + TCP_PORT + ': ' + e.message; return; }
  disc = new Discovery(me, { port: UDP_PORT });
  disc.on('change', (l) => push('peers', l));
  disc.on('error', (e) => push('net-error', String(e.message || e)));
  await disc.start();
}

/* ---------- IPC ---------- */
ipcMain.handle('app:meta', async () => ({
  platform: process.platform, version: app.getVersion(), me, folder: settings.folder,
  peers: disc ? disc.list() : [], shared: srv ? srv.sharedList() : [], phone: srv ? srv.phoneStatus() : null,
  link: srv && srv.port ? await phoneInfo() : null, error: me.error || null,
}));
ipcMain.handle('link:refresh', () => phoneInfo());

ipcMain.handle('hotspot:start', async () => {
  const r = await hotspot.run('start');
  log('hotspot start', { ok: r.ok, error: r.error, detail: r.detail, state: r.state });
  if (!r.ok) return { error: hotspot.explain(r) };
  const ip = await hotspotIp();
  if (!ip) { if (r.startedByUs) hotspot.run('stop'); return { error: "The hotspot started, but this computer didn't get its address on it. Try again." }; }
  hs = { ssid: r.ssid, passphrase: r.passphrase, ip, startedByUs: !!r.startedByUs };
  if (disc) disc.announce();
  return { link: await phoneInfo() };
});
ipcMain.handle('hotspot:stop', async () => {
  const mine = hs && hs.startedByUs;
  hs = null;
  if (mine) { const r = await hotspot.run('stop'); log('hotspot stop', { ok: r.ok, error: r.error }); }
  return { link: await phoneInfo() };
});
ipcMain.handle('offer:answer', (_e, oid, ok) => { const r = pendingOffers.get(oid); if (r) { pendingOffers.delete(oid); r(!!ok); } if (win) win.flashFrame(false); });

ipcMain.handle('send', (_e, peerId, paths) => {
  const peer = disc && disc.peers.get(peerId);
  if (!peer || !Array.isArray(paths) || !paths.length) return null;
  const tid = crypto.randomBytes(6).toString('hex');
  const ctl = new AbortController(); outgoing.set(tid, ctl);
  send(peer, me, paths.filter((p) => typeof p === 'string'), (u) => push('transfer', { id: tid, dir: 'out', peer: peer.name, peerOs: peer.os, ...u }), ctl.signal)
    .finally(() => outgoing.delete(tid));
  return tid;
});
ipcMain.handle('cancel', (_e, tid) => { const c = outgoing.get(tid); if (c) c.abort(); });

ipcMain.handle('pick', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], title: 'Choose files to send' });
  return r.canceled ? [] : r.filePaths;
});
ipcMain.handle('phone:share', (_e, paths) => srv.share((paths || []).filter((p) => typeof p === 'string')));
ipcMain.handle('phone:unshare', (_e, sid) => srv.unshare(sid));

ipcMain.handle('folder:change', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'], defaultPath: settings.folder, title: 'Save received files in' });
  if (r.canceled) return settings.folder;
  settings.folder = r.filePaths[0]; saveSettings(); return settings.folder;
});
ipcMain.handle('folder:open', async () => { fs.mkdirSync(settings.folder, { recursive: true }); return shell.openPath(settings.folder); });
ipcMain.handle('show', (_e, p) => {
  // Only things that landed in the receive folder.
  if (typeof p !== 'string') return;
  const rel = path.relative(settings.folder, p);
  if (!rel.startsWith('..') && !path.isAbsolute(rel)) shell.showItemInFolder(p);
});
ipcMain.handle('name:set', (_e, name) => {
  const n = String(name || '').trim().slice(0, 40);
  if (!n) return me.name;
  settings.name = me.name = n; saveSettings();
  if (disc) disc.announce();
  return n;
});
ipcMain.handle('peer:add', async (_e, address) => {
  const ip = String(address || '').trim();
  if (!/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return { error: 'Type an address like 192.168.1.20' };
  const p = await probe(ip, TCP_PORT);
  if (!p) return { error: `No LAN Drop at ${ip}` };
  if (p.id === me.id) return { error: "That's this computer" };
  disc.addManual(p); return { ok: true, name: p.name };
});
// Windows: let devices on the local network reach LAN Drop. Removes old rules for this
// exe first (a dismissed firewall prompt leaves a "block" rule, and block always wins).
ipcMain.handle('firewall:fix', async () => {
  if (process.platform !== 'win32') return { error: 'Only needed on Windows' };
  const exe = process.execPath;
  if (/["%&|<>^\r\n]/.test(exe)) return { error: 'Unusual install path' };
  const script = path.join(os.tmpdir(), 'landrop-firewall.cmd');
  fs.writeFileSync(script, [
    '@echo off',
    `netsh advfirewall firewall delete rule name=all program="${exe}"`,
    `netsh advfirewall firewall add rule name="LAN Drop" dir=in action=allow program="${exe}" enable=yes profile=any remoteip=localsubnet protocol=tcp`,
    `netsh advfirewall firewall add rule name="LAN Drop" dir=in action=allow program="${exe}" enable=yes profile=any remoteip=localsubnet protocol=udp`,
  ].join('\r\n'));
  const { execFile } = require('child_process');
  return new Promise((resolve) => {
    // Windows asks the person to approve (UAC); nothing happens without their yes.
    execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `try { $p = Start-Process -FilePath '${script.replace(/'/g, "''")}' -Verb RunAs -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode } catch { exit 1223 }`], { windowsHide: true }, (err) => {
      try { fs.rmSync(script, { force: true }); } catch {}
      log('firewall fix', err ? String(err.code) : 'ok');
      resolve(err ? { error: err.code === 1223 ? 'Cancelled' : 'Could not change the firewall' } : { ok: true });
    });
  });
});
ipcMain.handle('open:url', (_e, url) => { if (/^https:\/\/github\.com\/XODpedro\//.test(url)) shell.openExternal(url); });

/* ---------- app ---------- */
// The window itself never talks to the internet; transfers run in this process.
app.commandLine.appendSwitch('disable-component-update');
app.commandLine.appendSwitch('disable-background-networking');

app.whenReady().then(async () => {
  if (!firstCopy) return;
  settings = loadSettings(); saveSettings();
  me = { id: settings.id, name: settings.name, os: platformName(), port: TCP_PORT };
  session.defaultSession.setSpellCheckerEnabled(false);
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_d, cb) => cb({ cancel: true }));
  log('ready', { folder: settings.folder });
  // Window first, so it always appears; the network starts right after.
  createWindow();
  try { await startNetwork(); log('network', { port: me.port, error: me.error || null, addresses: lanAddresses().map((a) => a.name + ' ' + a.address) }); }
  catch (e) { me.error = String(e.message || e); log('network failed', e); }
  push('peers', disc ? disc.list() : []);
  push('net-ready', { link: srv && srv.port ? await phoneInfo() : null, error: me.error || null });
});
app.on('window-all-closed', () => {
  log('quit');
  // Turn off the hotspot if LAN Drop turned it on.
  let stopping = null;
  if (hs && hs.startedByUs) { hs = null; stopping = hotspot.run('stop', 8000); }
  try { if (disc) disc.stop(); if (srv) srv.close(); } catch (e) { log('stop failed', e); }
  if (stopping) { stopping.finally(() => app.quit()); setTimeout(() => app.exit(0), 9000).unref(); return; }
  app.quit();
  // Never stay running without a window.
  setTimeout(() => app.exit(0), 1500).unref();
});
app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) createWindow(); });
