'use strict';
(() => {
  const $ = (s) => document.querySelector(s);
  const api = window.ld;
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = (b) => { const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0; b = b || 0; while (b >= 1000 && i < 4) { b /= 1000; i++; } return (i ? b.toFixed(b < 10 ? 1 : 0) : Math.round(b)) + ' ' + u[i]; };
  const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;

  const ICON = {
    windows: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="M9 20h6M12 16v4"/></svg>',
    mac: '<svg viewBox="0 0 24 24"><rect x="4" y="5" width="16" height="11" rx="1.5"/><path d="M2 19h20"/></svg>',
    linux: '<svg viewBox="0 0 24 24"><rect x="3" y="4" width="18" height="12" rx="2"/><path d="m7 8 2.5 2L7 12M11.5 12H15M9 20h6M12 16v4"/></svg>',
    phone: '<svg viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="2.5"/><path d="M11 18.5h2"/></svg>',
  };
  const osIcon = (os) => ICON[os] || ICON.windows;
  const ARROW_OUT = '<svg viewBox="0 0 24 24"><path d="M12 19V5M6 11l6-6 6 6"/></svg>';
  const ARROW_IN = '<svg viewBox="0 0 24 24"><path d="M12 5v14M6 13l6 6 6-6"/></svg>';

  let meta = null, peers = [], phone = null, shared = [];
  const transfers = new Map();   // id -> transfer (newest last)
  const tidPeer = new Map();     // outgoing transfer id -> peer id
  const speed = new Map();       // id -> { t, b, v }
  const offers = [];

  /* ---------- devices ---------- */
  function activeFor(peerId) {
    for (const [tid, pid] of tidPeer) { if (pid !== peerId) continue; const t = transfers.get(tid); if (t && (t.state === 'waiting' || t.state === 'active')) return t; }
    return null;
  }
  function renderDevices() {
    const el = $('#devices');
    let html = '';
    if (meta && meta.error) html += `<div class="dev error">${esc(meta.error)}. Close other copies of LAN Drop and try again.</div>`;
    for (const p of peers) {
      const t = activeFor(p.id);
      const sub = t ? (t.state === 'waiting' ? '<span class="sub">Waiting for them to accept…</span>' : `<span class="sub ok">Sending · ${Math.floor((t.bytes / (t.total || 1)) * 100)}%</span>`) : `<span class="sub">${esc(p.address)}</span>`;
      html += `<button class="dev" data-peer="${esc(p.id)}"><span class="ic">${osIcon(p.os)}</span><div><b>${esc(p.name)}</b>${sub}</div><span class="hint">Drop files here or click to choose</span>${t && t.state === 'active' ? `<i class="pg" style="width:${((t.bytes / (t.total || 1)) * 100).toFixed(1)}%"></i>` : ''}</button>`;
    }
    if (!peers.length) html += `<div class="dev search"><div class="radar"><i></i><i></i><i></i><b></b></div><b>Looking for computers…</b><span class="muted">Open LAN Drop on another computer on the same Wi-Fi and it shows up here.</span></div>`;
    html += `<button class="dev phone ${phone ? 'on' : ''}" data-phone="1"><span class="ic">${ICON.phone}</span><div><b>${phone ? esc(phone.name) : 'Your phone'}</b><span class="sub ${phone ? 'ok' : ''}">${phone ? 'Connected' : 'Scan the code on the right'}</span></div><span class="hint">${phone ? 'Drop files here to open them on your phone' : 'No app needed, it works in the browser'}</span></button>`;
    el.innerHTML = html;
  }

  $('#devices').addEventListener('click', async (e) => {
    const b = e.target.closest('.dev[data-peer], .dev[data-phone]');
    if (!b) return;
    const paths = await api.pick();
    if (paths.length) deliver(b, paths);
  });
  function deliver(tile, paths) {
    if (tile.dataset.phone) { api.share(paths); return; }
    const pid = tile.dataset.peer;
    api.send(pid, paths).then((tid) => { if (tid) { tidPeer.set(tid, pid); renderDevices(); } });
  }

  // Drag and drop onto a tile.
  let overTile = null;
  const setOver = (t) => { if (overTile === t) return; if (overTile) overTile.classList.remove('over'); overTile = t; if (t) t.classList.add('over'); };
  document.addEventListener('dragover', (e) => { e.preventDefault(); const t = e.target.closest && e.target.closest('.dev[data-peer], .dev[data-phone]'); setOver(t); e.dataTransfer.dropEffect = t ? 'copy' : 'none'; });
  document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) setOver(null); });
  document.addEventListener('drop', (e) => {
    e.preventDefault();
    const t = overTile; setOver(null);
    if (!t) return;
    const paths = [...e.dataTransfer.files].map((f) => api.pathFor(f)).filter(Boolean);
    if (paths.length) deliver(t, paths);
  });

  /* ---------- activity ---------- */
  function title(t) { const n = t.names || []; const first = n[0] || 'Files'; return t.count > 1 ? `${first} and ${plural(t.count - 1, 'more')}` : first; }
  function status(t) {
    const to = t.dir === 'out' ? 'to' : 'from';
    switch (t.state) {
      case 'waiting': return ['wait', `Waiting for ${t.peer} to accept…`];
      case 'active': {
        const sp = speed.get(t.id);
        return ['', `${t.dir === 'out' ? 'Sending to' : 'Receiving from'} ${t.peer} · ${fmt(t.bytes)} of ${fmt(t.total)}${sp && sp.v > 0 ? ` · ${fmt(sp.v)}/s` : ''}`];
      }
      case 'done': return ['ok', `${t.dir === 'out' ? 'Sent to' : 'Received from'} ${t.peer} · ${fmt(t.total)}`];
      case 'declined': return ['bad', `${t.peer} declined`];
      case 'cancelled': return ['bad', `Cancelled ${to} ${t.peer}`];
      default: return ['bad', `Failed ${to} ${t.peer}${t.error ? ' · ' + t.error : ''}`];
    }
  }
  function renderActivity() {
    const list = [...transfers.values()].reverse().slice(0, 40);
    $('#clear').hidden = !list.some((t) => !['waiting', 'active'].includes(t.state));
    if (!list.length) { $('#activity').innerHTML = '<li class="none">Files you send and receive show up here.</li>'; return; }
    $('#activity').innerHTML = list.map((t) => {
      const [cls, txt] = status(t);
      const live = t.state === 'active' || t.state === 'waiting';
      const pct = t.total ? (t.bytes / t.total) * 100 : 0;
      const btn = t.dir === 'out' && live && tidPeer.has(t.id) ? `<button class="link" data-cancel="${esc(t.id)}">Cancel</button>`
        : t.dir === 'in' && t.state === 'done' && t.first ? `<button class="link" data-show="${esc(t.first)}">Show</button>` : '';
      return `<li><span class="dir ${t.dir}">${t.dir === 'out' ? ARROW_OUT : ARROW_IN}</span><div><div class="t">${esc(title(t))}</div><div class="s ${cls}">${esc(txt)}</div>${t.state === 'active' ? `<div class="tr"><i style="width:${pct.toFixed(1)}%"></i></div>` : ''}</div><div class="end">${btn}</div></li>`;
    }).join('');
  }
  $('#activity').addEventListener('click', (e) => {
    const c = e.target.closest('[data-cancel]'); if (c) api.cancel(c.dataset.cancel);
    const s = e.target.closest('[data-show]'); if (s) api.show(s.dataset.show);
  });
  $('#clear').onclick = () => { for (const [id, t] of transfers) if (!['waiting', 'active'].includes(t.state)) transfers.delete(id); renderActivity(); };

  let raf = 0;
  const redraw = () => { if (raf) return; raf = requestAnimationFrame(() => { raf = 0; renderActivity(); renderDevices(); }); };
  api.onTransfer((t) => {
    const prev = transfers.get(t.id);
    const now = performance.now(), sp = speed.get(t.id);
    if (t.state === 'active') {
      if (!sp) speed.set(t.id, { t: now, b: t.bytes, v: 0 });
      else if (now - sp.t > 700) { const v = ((t.bytes - sp.b) / (now - sp.t)) * 1000; speed.set(t.id, { t: now, b: t.bytes, v: sp.v ? sp.v * 0.6 + v * 0.4 : v }); }
    }
    if (prev) transfers.delete(t.id); // keep newest last
    transfers.set(t.id, { ...prev, ...t });
    redraw();
  });

  /* ---------- incoming offers ---------- */
  function showOffer() {
    const o = offers[0];
    $('#offer').hidden = !o;
    if (!o) return;
    $('#ofIcon').innerHTML = osIcon(o.from.os);
    $('#ofName').textContent = o.from.name;
    $('#ofWhat').textContent = `wants to send you ${o.count === 1 ? 'a file' : plural(o.count, 'file')} · ${fmt(o.total)}`;
    $('#ofNames').innerHTML = o.names.map((n) => `<li>${esc(n)}</li>`).join('') + (o.count > o.names.length ? `<li class="more">and ${plural(o.count - o.names.length, 'more')}</li>` : '');
    $('#ofYes').focus();
  }
  const answer = (ok) => { const o = offers.shift(); if (o) api.answer(o.id, ok); showOffer(); };
  $('#ofYes').onclick = () => answer(true);
  $('#ofNo').onclick = () => answer(false);
  api.onOffer((o) => { offers.push(o); if (offers.length === 1) showOffer(); });
  api.onOfferGone((id) => { const i = offers.findIndex((o) => o.id === id); if (i >= 0) { offers.splice(i, 1); showOffer(); } });

  /* ---------- phone ---------- */
  let lastUrl = null;
  function renderLink(link) {
    if (link === null && meta && !meta.link && !meta.error && !meta._started) { meta._started = true; $('#qr').className = 'qr off'; $('#qr').textContent = 'Starting…'; return; }
    if (!link || !link.url) {
      $('#qr').className = 'qr off'; $('#qr').textContent = 'Not connected to a network. Join Wi-Fi to use your phone.';
      $('#url').textContent = ''; $('#meAddr').textContent = ''; lastUrl = null; return;
    }
    const hsOn = !!link.hotspot;
    $('#normBox').hidden = hsOn; $('#hsBox').hidden = !hsOn;
    const key = link.url + (hsOn ? '|' + link.hotspot.ssid + '|' + link.hotspot.passphrase : '');
    if (key === lastUrl) return;
    lastUrl = key;
    if (hsOn) {
      $('#hsQr').innerHTML = link.hotspot.qr; $('#hsSsid').textContent = link.hotspot.ssid; $('#hsPass').textContent = link.hotspot.passphrase;
      $('#hsUrlQr').innerHTML = link.qr; $('#hsUrl').textContent = link.url.replace(/\?k=.*/, '');
      $('#meAddr').textContent = '· ' + link.ip;
      return;
    }
    $('#qr').className = 'qr'; $('#qr').innerHTML = link.qr;
    $('#url').textContent = link.url.replace(/\?k=.*/, '');
    $('#meAddr').textContent = '· ' + link.ip;
  }
  function renderShared() {
    $('#shared').innerHTML = shared.length ? shared.map((s) => `<li><span class="t">${esc(s.name)}</span><span class="s">${fmt(s.size)}</span><button class="link x" data-unshare="${esc(s.id)}">Remove</button></li>`).join('')
      : '<li class="none">Drop files on the phone tile and open them on your phone.</li>';
  }
  $('#shared').addEventListener('click', (e) => { const b = e.target.closest('[data-unshare]'); if (b) api.unshare(b.dataset.unshare); });
  api.onShared((l) => { shared = l; renderShared(); });
  api.onPhone((p) => { const changed = !!p !== !!phone || (p && phone && p.name !== phone.name); phone = p; if (changed) renderDevices(); });
  setInterval(async () => renderLink(await api.refreshLink()), 15000);

  $('#fwBtn').onclick = async () => {
    $('#fwMsg').textContent = 'Windows will ask you to allow this…';
    const r = await api.fixFirewall();
    $('#fwMsg').textContent = r.ok ? 'Done. Scan the code again on your phone.' : r.error === 'Cancelled' ? 'Cancelled.' : r.error;
  };

  $('#hsOn').onclick = async () => {
    $('#hsOn').disabled = true; $('#hsMsg').textContent = 'Starting the hotspot…';
    const r = await api.hotspotOn();
    $('#hsOn').disabled = false;
    if (r.error) { $('#hsMsg').textContent = r.error; return; }
    $('#hsMsg').textContent = ''; renderLink(r.link);
  };
  $('#hsOff').onclick = async () => {
    $('#hsOff').disabled = true;
    const r = await api.hotspotOff();
    $('#hsOff').disabled = false; lastUrl = null; renderLink(r.link);
  };

  /* ---------- this computer ---------- */
  $('#meName').onclick = () => {
    const b = $('#meName'), inp = document.createElement('input');
    inp.value = meta.me.name; inp.maxLength = 40; b.replaceWith(inp); inp.focus(); inp.select();
    let done = false;
    const finish = async (save) => {
      if (done) return; done = true;
      if (save && inp.value.trim()) meta.me.name = await api.setName(inp.value);
      b.textContent = meta.me.name; inp.replaceWith(b);
    };
    inp.onkeydown = (e) => { if (e.key === 'Enter') finish(true); if (e.key === 'Escape') finish(false); };
    inp.onblur = () => finish(true);
  };
  $('#folder').onclick = () => api.openFolder();
  $('#changeFolder').onclick = async () => { const f = await api.changeFolder(); $('#folder').textContent = f; $('#folder').title = f; };

  /* ---------- add by IP ---------- */
  $('#addIp').onclick = () => { $('#ipBox').hidden = false; $('#ipErr').textContent = ''; $('#ipIn').value = ''; $('#ipIn').focus(); };
  $('#ipNo').onclick = () => { $('#ipBox').hidden = true; };
  $('#ipForm').onsubmit = async (e) => {
    e.preventDefault();
    $('#ipErr').textContent = 'Looking…';
    const r = await api.addPeer($('#ipIn').value);
    if (r.error) $('#ipErr').textContent = r.error; else $('#ipBox').hidden = true;
  };
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#ipBox').hidden) $('#ipBox').hidden = true;
  });

  /* ---------- start ---------- */
  api.onPeers((l) => { peers = l; renderDevices(); });
  api.onNetError((m) => { if (meta) { meta.error = m; renderDevices(); } });
  api.onNetReady((r) => { if (meta) { meta.error = r.error; } renderLink(r.link); renderDevices(); });
  (async () => {
    meta = await api.meta();
    document.body.classList.add(meta.platform === 'darwin' ? 'mac' : meta.platform === 'win32' ? 'win' : 'linux');
    $('#meName').textContent = meta.me.name;
    $('#folder').textContent = meta.folder; $('#folder').title = meta.folder;
    $('#ver').textContent = 'v' + meta.version;
    peers = meta.peers; phone = meta.phone; shared = meta.shared;
    $('#fw').hidden = meta.platform !== 'win32';
    $('#hsOffer').hidden = meta.platform !== 'win32';
    $('#isoTxt').hidden = meta.platform === 'win32';
    renderLink(meta.link); renderDevices(); renderShared(); renderActivity();
  })();
})();
