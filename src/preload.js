'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const on = (ch) => (cb) => { const f = (_e, d) => cb(d); ipcRenderer.on(ch, f); return () => ipcRenderer.removeListener(ch, f); };

contextBridge.exposeInMainWorld('ld', {
  meta: () => ipcRenderer.invoke('app:meta'),
  refreshLink: () => ipcRenderer.invoke('link:refresh'),
  answer: (id, ok) => ipcRenderer.invoke('offer:answer', id, ok),
  send: (peerId, paths) => ipcRenderer.invoke('send', peerId, paths),
  cancel: (id) => ipcRenderer.invoke('cancel', id),
  pick: () => ipcRenderer.invoke('pick'),
  share: (paths) => ipcRenderer.invoke('phone:share', paths),
  unshare: (id) => ipcRenderer.invoke('phone:unshare', id),
  changeFolder: () => ipcRenderer.invoke('folder:change'),
  openFolder: () => ipcRenderer.invoke('folder:open'),
  show: (p) => ipcRenderer.invoke('show', p),
  setName: (n) => ipcRenderer.invoke('name:set', n),
  addPeer: (ip) => ipcRenderer.invoke('peer:add', ip),
  hotspotOn: () => ipcRenderer.invoke('hotspot:start'),
  hotspotOff: () => ipcRenderer.invoke('hotspot:stop'),
  fixFirewall: () => ipcRenderer.invoke('firewall:fix'),
  openUrl: (u) => ipcRenderer.invoke('open:url', u),
  pathFor: (file) => webUtils.getPathForFile(file),
  onPeers: on('peers'), onOffer: on('offer'), onOfferGone: on('offer-gone'), onTransfer: on('transfer'),
  onShared: on('shared'), onPhone: on('phone'), onNetError: on('net-error'), onNetReady: on('net-ready'),
});
