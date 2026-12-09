// 画面側（renderer.js）に、安全に使える機能だけを渡す
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desk', {
  getCharacters: () => ipcRenderer.invoke('get-characters'),
  getCharacterImage: (name) => ipcRenderer.invoke('get-character-image', name),
  characterShown: (name) => ipcRenderer.send('character-shown', name),
  showMenu: () => ipcRenderer.send('show-menu'),
  moveBy: (dx, dy) => ipcRenderer.send('move-by', dx, dy),
  zoomChanged: (zoom) => ipcRenderer.send('zoom-changed', zoom),
  onSetZoom: (cb) => ipcRenderer.on('set-zoom', (_e, z) => cb(z)),
  setIgnore: (ignore) => ipcRenderer.send('set-ignore', ignore),
  ready: () => ipcRenderer.send('renderer-ready'),
  listenFailed: () => ipcRenderer.send('listen-failed'),
  onPlay: (cb) => ipcRenderer.on('play', (_e, song) => cb(song)),
  onStop: (cb) => ipcRenderer.on('stop', () => cb()),
  onSetCharacter: (cb) => ipcRenderer.on('set-character', (_e, name) => cb(name)),
  onNowPlaying: (cb) => ipcRenderer.on('now-playing', (_e, info) => cb(info)),
  onUpdateReady: (cb) => ipcRenderer.on('update-ready', (_e, version) => cb(version)),
  onPower: (cb) => ipcRenderer.on('power', (_e, info) => cb(info)),
  onComment: (cb) => ipcRenderer.on('comment', (_e, text) => cb(text)),
  // PCで流れている曲の操作（'toggle' / 'play' / 'pause' / 'next' / 'prev'）
  media: (cmd) => ipcRenderer.send('media', cmd),
  updateClick: () => ipcRenderer.send('update-click'),
});

// 文言（多言語）。言語を切り替えたら 'i18n-changed' で新しい文言が届く
contextBridge.exposeInMainWorld('i18n', {
  get: () => ipcRenderer.sendSync('i18n-get'),
  onChange: (cb) => ipcRenderer.on('i18n-changed', (_e, pack) => cb(pack)),
});
