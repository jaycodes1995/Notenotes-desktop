import { Note } from '../types/note';
import { ElectronLocalPluginPackage } from '../types/plugin';

export interface TrayBehaviorSettings {
  minimizeToTray: boolean;
  quickNoteGlobalShortcut: boolean;
  quickNoteShortcut: string;
}

export interface TraySettingsSyncResult {
  ok: boolean;
  error?: string;
  settings?: TrayBehaviorSettings;
}

export interface VaultExternalUpdatePayload {
  note: Note;
  profileId: string;
}

export interface PersistedElectronAppState {
  activeProfileId: string;
  activeProfileUpdatedAt?: number;
  profiles?: unknown[] | null;
}

export interface ElectronDesktopBridge {
  isElectron?: boolean;
  getTraySettings?: () => Promise<TrayBehaviorSettings>;
  setTraySettings?: (
    settings: Partial<TrayBehaviorSettings>
  ) => Promise<TraySettingsSyncResult | TrayBehaviorSettings>;
  getAutoStart?: () => Promise<{ enabled: boolean }>;
  setAutoStart?: (enabled: boolean) => Promise<{ enabled: boolean }>;
  openQuickNoteWindow?: () => Promise<void>;
  closeQuickNoteWindow?: () => Promise<void>;
  setQuickNoteAlwaysOnTop?: (pinned: boolean) => Promise<void>;
  setQuickNoteOpacity?: (
    opacity: number,
    persist?: boolean
  ) => Promise<number | void>;
  notifyQuickNoteSaved?: (payload: VaultExternalUpdatePayload) => Promise<void>;
  focusMainWindow?: () => Promise<void>;
  getIsHiddenToTray?: () => Promise<boolean>;
  getActiveProfileIdSync?: () => string;
  getAppStateSync?: () => PersistedElectronAppState;
  getActiveProfileId?: () => Promise<string>;
  getAppState?: () => Promise<PersistedElectronAppState>;
  setActiveProfileIdSync?: (
    profileId: string,
    profiles?: unknown[],
    activeProfileUpdatedAt?: number
  ) => string;
  setActiveProfileId?: (
    profileId: string,
    profiles?: unknown[],
    activeProfileUpdatedAt?: number
  ) => Promise<string>;
  setProfilesRegistry?: (profiles: unknown[]) => Promise<{ ok: boolean }>;
  onHiddenToTrayChanged?: (callback: (isHidden: boolean) => void) => () => void;
  onActiveProfileChanged?: (callback: (profileId: string) => void) => () => void;
  onTraySyncNow?: (callback: () => void) => () => void;
  onVaultExternalUpdate?: (callback: (payload: VaultExternalUpdatePayload) => void) => () => void;
  onQuickNoteFocus?: (callback: () => void) => () => void;
  checkDesktopUpdate?: () => Promise<{
    supported: boolean;
    updateInfo?: { version: string; releaseDate?: string; releaseNotes?: string } | null;
    error?: string;
  }>;
  downloadDesktopUpdate?: () => Promise<{ ok: boolean; error?: string }>;
  quitAndInstallUpdate?: () => Promise<{ ok: boolean; error?: string }>;
  onUpdaterEvent?: (
    callback: (payload: { type: string; version?: string; percent?: number; message?: string }) => void
  ) => () => void;
  getPluginsDirectory?: () => Promise<{ path: string }>;
  openPluginsDirectory?: () => Promise<{ ok: boolean; path?: string; error?: string }>;
  listLocalPlugins?: () => Promise<ElectronLocalPluginPackage[]>;
  installLocalPluginDir?: (payload: {
    manifest: Record<string, unknown>;
    code?: string;
    css?: string;
  }) => Promise<{ ok: boolean; folderName?: string; path?: string; error?: string }>;
  removeLocalPluginDir?: (folderName: string) => Promise<{ ok: boolean; error?: string }>;
}

export const TRAY_SETTINGS_STORAGE_KEY = 'notenotes_tray_settings_v1';
export const QUICK_NOTE_HOTKEY_STORAGE_KEY = 'notenotes_quicknote_hotkey';
export const VAULT_SYNC_BROADCAST_CHANNEL = 'notenotes_vault_sync';
export const DEFAULT_QUICK_NOTE_SHORTCUT = 'Alt+Q';

export const QUICK_NOTE_SHORTCUT_PRESETS = [
  'Alt+Q',
  'Pause',
  'Ctrl+Shift+Space',
  'CommandOrControl+Alt+N',
  'F9',
] as const;

export const DEFAULT_TRAY_SETTINGS: TrayBehaviorSettings = {
  minimizeToTray: true,
  quickNoteGlobalShortcut: true,
  quickNoteShortcut: DEFAULT_QUICK_NOTE_SHORTCUT,
};

export function getElectronDesktopBridge(): ElectronDesktopBridge | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as Window & { electronAPI?: ElectronDesktopBridge }).electronAPI;
}

export function getTrayBehaviorSettings(): TrayBehaviorSettings {
  if (typeof window === 'undefined') return { ...DEFAULT_TRAY_SETTINGS };
  let quickNoteShortcut = DEFAULT_QUICK_NOTE_SHORTCUT;
  let minimizeToTray = DEFAULT_TRAY_SETTINGS.minimizeToTray;
  let quickNoteGlobalShortcut = DEFAULT_TRAY_SETTINGS.quickNoteGlobalShortcut;

  try {
    const raw = window.localStorage.getItem(TRAY_SETTINGS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<TrayBehaviorSettings>;
      minimizeToTray = parsed.minimizeToTray !== false;
      quickNoteGlobalShortcut = parsed.quickNoteGlobalShortcut !== false;
      if (typeof parsed.quickNoteShortcut === 'string' && parsed.quickNoteShortcut.trim()) {
        quickNoteShortcut = parsed.quickNoteShortcut.trim();
      }
    }
  } catch {
    // Ignore settings parse errors
  }

  try {
    const storedHotkey = window.localStorage.getItem(QUICK_NOTE_HOTKEY_STORAGE_KEY);
    if (storedHotkey !== null) {
      quickNoteShortcut = storedHotkey.trim();
    } else {
      window.localStorage.setItem(QUICK_NOTE_HOTKEY_STORAGE_KEY, quickNoteShortcut);
    }
  } catch {
    // Ignore localStorage access failures
  }

  return {
    minimizeToTray,
    quickNoteGlobalShortcut,
    quickNoteShortcut,
  };
}

export async function syncTraySettingsToElectron(
  settings: Partial<TrayBehaviorSettings>
): Promise<TraySettingsSyncResult> {
  const api = getElectronDesktopBridge();
  if (!api?.setTraySettings) {
    return { ok: true };
  }
  try {
    const res = await api.setTraySettings(settings);
    if (res && typeof res === 'object' && 'ok' in res) {
      return res as TraySettingsSyncResult;
    }
    return {
      ok: true,
      settings: res as TrayBehaviorSettings,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to register shortcut with desktop tray.',
    };
  }
}

export async function saveTrayBehaviorSettings(
  next: TrayBehaviorSettings
): Promise<TraySettingsSyncResult> {
  const normalized: TrayBehaviorSettings = {
    minimizeToTray: Boolean(next.minimizeToTray),
    quickNoteGlobalShortcut: Boolean(next.quickNoteGlobalShortcut),
    quickNoteShortcut:
      typeof next.quickNoteShortcut === 'string' ? next.quickNoteShortcut.trim() : '',
  };

  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(TRAY_SETTINGS_STORAGE_KEY, JSON.stringify(normalized));
      window.localStorage.setItem(QUICK_NOTE_HOTKEY_STORAGE_KEY, normalized.quickNoteShortcut);
    } catch {
      // Ignore localStorage quota failure
    }
  }

  const res = await syncTraySettingsToElectron(normalized);
  return {
    ok: res.ok,
    error: res.error,
    settings: normalized,
  };
}

const PURE_MODIFIER_KEYS = new Set([
  'Control',
  'Shift',
  'Alt',
  'Meta',
  'OS',
  'AltGraph',
  'CapsLock',
]);

const STANDALONE_SAFE_ACCELERATOR_KEYS = new Set([
  'Pause',
  'Insert',
  'Home',
  'End',
  'PageUp',
  'PageDown',
  'PrintScreen',
  'Scrolllock',
  'Numlock',
  'MediaPlayPause',
  'MediaStop',
  'MediaNextTrack',
  'MediaPreviousTrack',
  'VolumeMute',
  'VolumeUp',
  'VolumeDown',
]);

const CODE_PUNCTUATION_MAP: Record<string, string> = {
  Backquote: '`',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
};

function resolveElectronKeyToken(e: KeyboardEvent): string {
  const { key, code } = e;

  if (code === 'Space' || key === ' ' || key === 'Spacebar') return 'Space';
  if (key === 'Pause' || code === 'Pause') return 'Pause';
  if (key === 'PrintScreen' || code === 'PrintScreen') return 'PrintScreen';
  if (key === 'ScrollLock' || code === 'ScrollLock') return 'Scrolllock';
  if (key === 'NumLock' || code === 'NumLock') return 'Numlock';
  if (key === 'Insert' || code === 'Insert') return 'Insert';
  if (key === 'Delete' || code === 'Delete') return 'Delete';
  if (key === 'Home' || code === 'Home') return 'Home';
  if (key === 'End' || code === 'End') return 'End';
  if (key === 'PageUp' || code === 'PageUp') return 'PageUp';
  if (key === 'PageDown' || code === 'PageDown') return 'PageDown';
  if (key === 'Enter' || code === 'Enter' || code === 'NumpadEnter') return 'Return';
  if (key === 'Tab' || code === 'Tab') return 'Tab';
  if (key === 'Backspace' || code === 'Backspace') return 'Backspace';

  if (key === 'ArrowUp' || code === 'ArrowUp') return 'Up';
  if (key === 'ArrowDown' || code === 'ArrowDown') return 'Down';
  if (key === 'ArrowLeft' || code === 'ArrowLeft') return 'Left';
  if (key === 'ArrowRight' || code === 'ArrowRight') return 'Right';

  if (/^F([1-9]|1[0-9]|2[0-4])$/i.test(key)) {
    return key.toUpperCase();
  }
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) {
    return code;
  }

  const keyLetterMatch = /^Key([A-Z])$/.exec(code);
  if (keyLetterMatch) {
    return keyLetterMatch[1];
  }

  const digitMatch = /^Digit([0-9])$/.exec(code);
  if (digitMatch) {
    return digitMatch[1];
  }

  const numpadDigitMatch = /^Numpad([0-9])$/.exec(code);
  if (numpadDigitMatch) {
    return `num${numpadDigitMatch[1]}`;
  }
  if (code === 'NumpadAdd') return 'numadd';
  if (code === 'NumpadSubtract') return 'numsub';
  if (code === 'NumpadMultiply') return 'nummult';
  if (code === 'NumpadDivide') return 'numdiv';
  if (code === 'NumpadDecimal') return 'numdec';

  if (CODE_PUNCTUATION_MAP[code]) {
    return CODE_PUNCTUATION_MAP[code];
  }

  if (key.length === 1) {
    return key.toUpperCase();
  }

  return key.charAt(0).toUpperCase() + key.slice(1);
}

export function formatElectronAcceleratorFromEvent(e: KeyboardEvent): string | null {
  if (PURE_MODIFIER_KEYS.has(e.key)) return null;
  if (e.key === 'Escape' || e.key === 'Esc') return null;

  const modifiers: string[] = [];
  if (e.ctrlKey || e.metaKey) modifiers.push('CommandOrControl');
  if (e.altKey) modifiers.push('Alt');
  if (e.shiftKey) modifiers.push('Shift');

  const keyToken = resolveElectronKeyToken(e);
  if (!keyToken) return null;

  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(keyToken);
  const isNumpadKey = /^num([0-9]|add|sub|mult|div|dec)$/.test(keyToken);
  const isStandaloneAllowed =
    isFunctionKey || isNumpadKey || STANDALONE_SAFE_ACCELERATOR_KEYS.has(keyToken);

  if (modifiers.length === 0 && !isStandaloneAllowed) {
    return null;
  }

  return [...modifiers, keyToken].join('+');
}

function normalizeAcceleratorTokenForMatch(token: string): string {
  const lower = token.trim().toLowerCase();
  if (lower === 'commandorcontrol' || lower === 'cmdorctrl' || lower === 'ctrl' || lower === 'control' || lower === 'cmd' || lower === 'command' || lower === 'meta' || lower === 'super') {
    return 'commandorcontrol';
  }
  if (lower === 'alt' || lower === 'option') return 'alt';
  if (lower === 'shift') return 'shift';
  if (lower === 'enter' || lower === 'return') return 'return';
  if (lower === 'esc' || lower === 'escape') return 'escape';
  if (lower === 'arrowup' || lower === 'up') return 'up';
  if (lower === 'arrowdown' || lower === 'down') return 'down';
  if (lower === 'arrowleft' || lower === 'left') return 'left';
  if (lower === 'arrowright' || lower === 'right') return 'right';
  if (lower === 'scrolllock') return 'scrolllock';
  if (lower === 'numlock') return 'numlock';
  return lower;
}

export function matchesElectronAccelerator(e: KeyboardEvent, accelerator?: string): boolean {
  if (!accelerator || !accelerator.trim()) return false;
  const eventCombo = formatElectronAcceleratorFromEvent(e);
  if (!eventCombo) return false;

  const normalizeCombo = (raw: string) =>
    raw
      .split('+')
      .map(normalizeAcceleratorTokenForMatch)
      .filter(Boolean)
      .join('+');

  return normalizeCombo(eventCombo) === normalizeCombo(accelerator);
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
