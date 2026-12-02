import { Note } from '../types/note';

export interface TrayBehaviorSettings {
  minimizeToTray: boolean;
  quickNoteGlobalShortcut: boolean;
}

export interface VaultExternalUpdatePayload {
  note: Note;
  profileId: string;
}

export interface ElectronDesktopBridge {
  isElectron?: boolean;
  getTraySettings?: () => Promise<TrayBehaviorSettings>;
  setTraySettings?: (settings: TrayBehaviorSettings) => Promise<TrayBehaviorSettings>;
  openQuickNoteWindow?: () => Promise<void>;
  closeQuickNoteWindow?: () => Promise<void>;
  setQuickNoteAlwaysOnTop?: (pinned: boolean) => Promise<void>;
  notifyQuickNoteSaved?: (payload: VaultExternalUpdatePayload) => Promise<void>;
  focusMainWindow?: () => Promise<void>;
  onTraySyncNow?: (callback: () => void) => () => void;
  onVaultExternalUpdate?: (callback: (payload: VaultExternalUpdatePayload) => void) => () => void;
  onQuickNoteFocus?: (callback: () => void) => () => void;
}

export const TRAY_SETTINGS_STORAGE_KEY = 'notenotes_tray_settings_v1';
export const VAULT_SYNC_BROADCAST_CHANNEL = 'notenotes_vault_sync';

export const DEFAULT_TRAY_SETTINGS: TrayBehaviorSettings = {
  minimizeToTray: true,
  quickNoteGlobalShortcut: true,
};

export function getElectronDesktopBridge(): ElectronDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { electronAPI?: ElectronDesktopBridge }).electronAPI;
}

export function getTrayBehaviorSettings(): TrayBehaviorSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_TRAY_SETTINGS };
  try {
    const raw = window.localStorage.getItem(TRAY_SETTINGS_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_TRAY_SETTINGS };
    const parsed = JSON.parse(raw) as Partial<TrayBehaviorSettings>;
    return {
      minimizeToTray: parsed.minimizeToTray !== false,
      quickNoteGlobalShortcut: parsed.quickNoteGlobalShortcut !== false,
    };
  } catch {
    return { ...DEFAULT_TRAY_SETTINGS };
  }
}

export function syncTraySettingsToElectron(settings: TrayBehaviorSettings): void {
  const api = getElectronDesktopBridge();
  if (api?.setTraySettings) {
    void api.setTraySettings(settings).catch(() => {
      // Ignore Electron bridge errors in preview
    });
  }
}

export function saveTrayBehaviorSettings(next: TrayBehaviorSettings): TrayBehaviorSettings {
  const normalized: TrayBehaviorSettings = {
    minimizeToTray: Boolean(next.minimizeToTray),
    quickNoteGlobalShortcut: Boolean(next.quickNoteGlobalShortcut),
  };
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(TRAY_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore localStorage quota failure
    }
  }
  syncTraySettingsToElectron(normalized);
  return normalized;
}

export function broadcastVaultExternalUpdate(payload: VaultExternalUpdatePayload): void {
  const api = getElectronDesktopBridge();
  if (api?.notifyQuickNoteSaved) {
    void api.notifyQuickNoteSaved(payload).catch(() => {
      // Ignore IPC notification error
    });
  }
  if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    try {
      const ch = new BroadcastChannel(VAULT_SYNC_BROADCAST_CHANNEL);
      ch.postMessage({ type: 'vault:note-external-update', payload });
      ch.close();
    } catch {
      // Ignore BroadcastChannel unavailability
    }
  }
}
