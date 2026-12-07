// 「自分のキャラを設定する画面」とメインのやりとり
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('setup', {
  onLoad: (cb) => ipcRenderer.on('setup-load', (_e, job) => cb(job)),
  save: (result) => ipcRenderer.send('setup-save', result),
  cancel: () => ipcRenderer.send('setup-cancel'),
});

// 文言（多言語）。言語を切り替えたら 'i18n-changed' で新しい文言が届く
contextBridge.exposeInMainWorld('i18n', {
  get: () => ipcRenderer.sendSync('i18n-get'),
  onChange: (cb) => ipcRenderer.on('i18n-changed', (_e, pack) => cb(pack)),
});
