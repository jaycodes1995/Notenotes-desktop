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
  refreshGoogleAccessToken: (payload) => ipcRenderer.invoke('auth:google-refresh-token', payload),
  startGoogleOAuth: (options) => ipcRenderer.invoke('auth:google-oauth-start', options),
  refreshGoogleOAuth: (payload) => ipcRenderer.invoke('auth:google-oauth-refresh', payload),
  getGoogleRefreshTokenStatus: (profileId) => ipcRenderer.invoke('auth:google-token-status', profileId),
  getGoogleSession: (profileId) => ipcRenderer.invoke('auth:google-get-session', profileId),
  saveGoogleSession: (payload) => ipcRenderer.invoke('auth:google-save-session', payload),
  clearGoogleRefreshToken: (profileId) => ipcRenderer.invoke('auth:google-clear-token', profileId),
  importLocalFolder: () => ipcRenderer.invoke('dialog:import-local-folder'),
  openExternal: (url) => ipcRenderer.invoke('shell:open-external', url),
  getAppVersion: () => ipcRenderer.invoke('app:get-version'),
  getPerfSettings: () => ipcRenderer.invoke('perf:get-settings'),
  setDisableHardwareAcceleration: (disabled) =>
    ipcRenderer.invoke('perf:set-hardware-acceleration', Boolean(disabled)),
  relaunchApp: () => ipcRenderer.invoke('app:relaunch'),
  getTraySettings: () => ipcRenderer.invoke('tray:get-settings'),
  setTraySettings: (settings) => ipcRenderer.invoke('tray:set-settings', settings),
  getAutoStart: () => ipcRenderer.invoke('get-auto-start'),
  setAutoStart: (enabled) => ipcRenderer.invoke('set-auto-start', Boolean(enabled)),
  openQuickNoteWindow: () => ipcRenderer.invoke('quick-note:open'),
  closeQuickNoteWindow: () => ipcRenderer.invoke('quick-note:close'),
  setQuickNoteAlwaysOnTop: (pinned) => ipcRenderer.invoke('quick-note:set-always-on-top', pinned),
  setQuickNoteOpacity: (opacity, persist = true) =>
    ipcRenderer.invoke('quick-note:set-opacity', opacity, persist),
  notifyQuickNoteSaved: (payload) => ipcRenderer.invoke('quick-note:notify-saved', payload),
  focusMainWindow: () => ipcRenderer.invoke('window:open-main'),
  getIsHiddenToTray: () => ipcRenderer.invoke('window:is-hidden-to-tray'),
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
  onHiddenToTrayChanged: (callback) => {
    const listener = (_event, isHidden) => callback(Boolean(isHidden));
    ipcRenderer.on('window:hidden-to-tray-changed', listener);
    return () => ipcRenderer.removeListener('window:hidden-to-tray-changed', listener);
  },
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
  updater: {
    check: () => ipcRenderer.invoke('updater:check'),
    download: () => ipcRenderer.invoke('updater:download'),
    install: () => ipcRenderer.invoke('updater:install'),
    onStatus: (callback) => {
      if (typeof callback !== 'function') return () => {};
      const listener = (_event, payload) => callback(payload);
      ipcRenderer.on('updater:status', listener);
      return () => ipcRenderer.removeListener('updater:status', listener);
    },
  },
  checkDesktopUpdate: () => ipcRenderer.invoke('updater:check'),
  downloadDesktopUpdate: () => ipcRenderer.invoke('updater:download'),
  quitAndInstallUpdate: () => ipcRenderer.invoke('updater:install'),
  onUpdaterEvent: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, payload) => callback(payload);
    ipcRenderer.on('updater:status', listener);
    return () => ipcRenderer.removeListener('updater:status', listener);
  },
  getPluginsDirectory: () => ipcRenderer.invoke('plugins:get-directory'),
  openPluginsDirectory: () => ipcRenderer.invoke('plugins:open-directory'),
  listLocalPlugins: () => ipcRenderer.invoke('plugins:list-local-dir'),
  installLocalPluginDir: (payload) => ipcRenderer.invoke('plugins:install-local-dir', payload),
  removeLocalPluginDir: (folderName) => ipcRenderer.invoke('plugins:remove-local-dir', folderName),
});
