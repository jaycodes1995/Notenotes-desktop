const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  googleSignIn: (scopes) => ipcRenderer.invoke('auth:google-sign-in', scopes),
  oauthCapture: (options) => ipcRenderer.invoke('auth:oauth-capture', options),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
});
