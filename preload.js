const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  listWindows: () => ipcRenderer.invoke('windows:list'),
  setTarget: hwnd => ipcRenderer.invoke('windows:target', hwnd),
  setMode: mode => ipcRenderer.invoke('windows:mode', mode),

  listSongs: () => ipcRenderer.invoke('songs:list'),
  getFolder: () => ipcRenderer.invoke('songs:folder'),
  chooseFolder: () => ipcRenderer.invoke('songs:chooseFolder'),

  getNotes: p => ipcRenderer.invoke('songs:notes', p),
  manualStart: () => ipcRenderer.invoke('manual:start'),
  manualTap: (midis, durMs) => ipcRenderer.invoke('manual:tap', midis, durMs),
  manualStop: () => ipcRenderer.invoke('manual:stop'),
  load: p => ipcRenderer.invoke('player:load', p),
  play: () => ipcRenderer.invoke('player:play'),
  pause: () => ipcRenderer.invoke('player:pause'),
  resume: () => ipcRenderer.invoke('player:resume'),
  stop: () => ipcRenderer.invoke('player:stop'),
  seek: pos => ipcRenderer.invoke('player:seek', pos),
  setSpeed: s => ipcRenderer.invoke('player:speed', s),

  onProgress: cb => ipcRenderer.on('player:progress', (e, p) => cb(p)),
  onState: cb => ipcRenderer.on('player:state', (e, s) => cb(s)),
  onEnded: cb => ipcRenderer.on('player:ended', () => cb()),
  onHotkey: cb => ipcRenderer.on('hotkey', (e, k) => cb(k)),
});
