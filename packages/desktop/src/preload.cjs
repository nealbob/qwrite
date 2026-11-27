// Spike: marks the page as running in the desktop app. Native dialogs etc. come in phase 1.
const { contextBridge } = require('electron');
contextBridge.exposeInMainWorld('qwriteDesktop', { version: 1, platform: process.platform });
