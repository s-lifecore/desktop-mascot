// 「自分のキャラを設定する画面」とメインのやりとり
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('setup', {
  onLoad: (cb) => ipcRenderer.on('setup-load', (_e, job) => cb(job)),
  save: (result) => ipcRenderer.send('setup-save', result),
  cancel: () => ipcRenderer.send('setup-cancel'),
});
