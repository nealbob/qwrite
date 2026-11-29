// The desktop bridge the web app uses when present (packages/web/src/desktop.ts).
const { contextBridge, ipcRenderer } = require('electron');

let flushFn = null;
ipcRenderer.on('qwrite:flush', async () => {
  try {
    if (flushFn) await flushFn();
  } finally {
    ipcRenderer.send('qwrite:flushed');
  }
});

contextBridge.exposeInMainWorld('qwriteDesktop', {
  version: 1,
  platform: process.platform,
  pick: (opts) => ipcRenderer.invoke('qwrite:pick', opts),
  openPath: (p) => ipcRenderer.invoke('qwrite:openPath', p),
  quit: () => ipcRenderer.send('qwrite:quit'),
  onFlushRequest: (fn) => {
    flushFn = fn;
  },
});
