const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  isElectron: true,
  googleSignIn: (scopes) => ipcRenderer.invoke('auth:google-sign-in', scopes),
  oauthCapture: (options) => ipcRenderer.invoke('auth:oauth-capture', options),
  refreshDropboxAccessToken: (payload) => ipcRenderer.invoke('auth:dropbox-refresh-token', payload),
  getDropboxRefreshTokenStatus: (profileId) => ipcRenderer.invoke('auth:dropbox-token-status', profileId),
  getDropboxSession: (profileId) => ipcRenderer.invoke('auth:dropbox-get-session', profileId),
  saveDropboxSession: (payload) => ipcRenderer.invoke('auth:dropbox-save-session', payload),
  clearDropboxRefreshToken: (profileId) => ipcRenderer.invoke('auth:dropbox-clear-token', profileId),
  importLocalFolder: () => ipcRenderer.invoke('dialog:import-local-folder'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  getTraySettings: () => ipcRenderer.invoke('tray:get-settings'),
  setTraySettings: (settings) => ipcRenderer.invoke('tray:set-settings', settings),
  getAutoStart: () => ipcRenderer.invoke('get-auto-start'),
  setAutoStart: (enabled) => ipcRenderer.invoke('set-auto-start', Boolean(enabled)),
  openQuickNoteWindow: () => ipcRenderer.invoke('quick-note:open'),
  closeQuickNoteWindow: () => ipcRenderer.invoke('quick-note:close'),
  setQuickNoteAlwaysOnTop: (pinned) => ipcRenderer.invoke('quick-note:set-always-on-top', pinned),
  notifyQuickNoteSaved: (payload) => ipcRenderer.invoke('quick-note:notify-saved', payload),
  focusMainWindow: () => ipcRenderer.invoke('window:open-main'),
  getActiveProfileIdSync: () => ipcRenderer.sendSync('profile:get-active-sync'),
  getAppStateSync: () => ipcRenderer.sendSync('profile:get-app-state-sync'),
  getActiveProfileId: () => ipcRenderer.invoke('profile:get-active'),
  getAppState: () => ipcRenderer.invoke('profile:get-app-state'),
  setActiveProfileIdSync: (profileId, profiles, activeProfileUpdatedAt) =>
    ipcRenderer.sendSync('profile:set-active-sync', {
      activeProfileId: profileId,
      activeProfileUpdatedAt: typeof activeProfileUpdatedAt === 'number' ? activeProfileUpdatedAt : Date.now(),
      ...(Array.isArray(profiles) ? { profiles } : {}),
    }),
  setActiveProfileId: (profileId, profiles, activeProfileUpdatedAt) =>
    ipcRenderer.invoke('profile:set-active', {
      activeProfileId: profileId,
      activeProfileUpdatedAt: typeof activeProfileUpdatedAt === 'number' ? activeProfileUpdatedAt : Date.now(),
      ...(Array.isArray(profiles) ? { profiles } : {}),
    }),
  setProfilesRegistry: (profiles) => ipcRenderer.invoke('profile:set-registry', profiles),
  onActiveProfileChanged: (callback) => {
    const listener = (_event, profileId) => callback(profileId);
    ipcRenderer.on('profile:active-changed', listener);
    return () => ipcRenderer.removeListener('profile:active-changed', listener);
  },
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
