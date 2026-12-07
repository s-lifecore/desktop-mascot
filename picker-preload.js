// 「画像の一覧からキャラを選ぶ画面」とメインのやりとり
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('picker', {
  getData: () => ipcRenderer.invoke('picker-data'),
  choose: (name) => ipcRenderer.send('picker-choose', name),
  random: () => ipcRenderer.send('picker-random'),
  setFixed: (on) => ipcRenderer.send('picker-fixed', on),
  onCurrent: (cb) => ipcRenderer.on('picker-current', (_e, info) => cb(info)),
});

// 文言（多言語）。言語を切り替えたら 'i18n-changed' で新しい文言が届く
contextBridge.exposeInMainWorld('i18n', {
  get: () => ipcRenderer.sendSync('i18n-get'),
  onChange: (cb) => ipcRenderer.on('i18n-changed', (_e, pack) => cb(pack)),
});
