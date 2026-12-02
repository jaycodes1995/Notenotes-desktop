const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  googleSignIn: (scopes) => ipcRenderer.invoke('auth:google-sign-in', scopes),
  oauthCapture: (options) => ipcRenderer.invoke('auth:oauth-capture', options),
  importLocalFolder: () => ipcRenderer.invoke('dialog:import-local-folder'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  getTraySettings: () => ipcRenderer.invoke('tray:get-settings'),
  setTraySettings: (settings) => ipcRenderer.invoke('tray:set-settings', settings),
  openQuickNoteWindow: () => ipcRenderer.invoke('quick-note:open'),
  closeQuickNoteWindow: () => ipcRenderer.invoke('quick-note:close'),
  setQuickNoteAlwaysOnTop: (pinned) => ipcRenderer.invoke('quick-note:set-always-on-top', pinned),
  notifyQuickNoteSaved: (payload) => ipcRenderer.invoke('quick-note:notify-saved', payload),
  focusMainWindow: () => ipcRenderer.invoke('window:open-main'),
  onTraySyncNow: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('tray:sync-now', listener);
    return () => ipcRenderer.removeListener('tray:sync-now', listener);
  },
  onVaultExternalUpdate: (callback) => {
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('vault:note-external-update', listener);
    return () => ipcRenderer.removeListener('vault:note-external-update', listener);
  },
  onQuickNoteFocus: (callback) => {
    const listener = () => callback();
    ipcRenderer.on('quick-note:focus', listener);
    return () => ipcRenderer.removeListener('quick-note:focus', listener);
  },
});
