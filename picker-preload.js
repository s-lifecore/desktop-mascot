// 「画像の一覧からキャラを選ぶ画面」とメインのやりとり
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('picker', {
  getData: () => ipcRenderer.invoke('picker-data'),
  choose: (name) => ipcRenderer.send('picker-choose', name),
  random: () => ipcRenderer.send('picker-random'),
  setFixed: (on) => ipcRenderer.send('picker-fixed', on),
  onCurrent: (cb) => ipcRenderer.on('picker-current', (_e, info) => cb(info)),
});
