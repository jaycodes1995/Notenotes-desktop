const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  googleSignIn: (scopes) => ipcRenderer.invoke('auth:google-sign-in', scopes),
  oauthCapture: (options) => ipcRenderer.invoke('auth:oauth-capture', options),
  importLocalFolder: () => ipcRenderer.invoke('dialog:import-local-folder'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
});
