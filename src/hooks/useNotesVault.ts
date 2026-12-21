import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { IDBPDatabase } from 'idb';
import {
  Note,
  NoteVersion,
  ProfileColorValue,
  SyncConfig,
  SyncMode,
  SyncProgress,
  DriveBackupStatus,
  BulkDeletePromptState,
  EmptyVaultSyncPromptState,
  TaskItem,
  BacklinkInfo,
  EditorPreferences,
  ShortcutMap,
  HotstringMap,
  CustomHotstring,
  ImportSkippedItem,
  CloudDirectoryImportSummary,
  VaultProfile,
  OptionsModalTab,
} from '../types/note';
import {
  DEFAULT_EDITOR_PREFS,
  getDefaultShortcutMap,
  getDefaultHotstringMap,
  DEFAULT_CUSTOM_HOTSTRINGS,
  writeCachedHotstrings,
  writeCachedCustomHotstrings,
} from '../services/shortcuts';
import {
  getTrayBehaviorSettings,
  saveTrayBehaviorSettings,
} from '../services/desktopTraySettings';
import { parseMarkdownToNote } from '../services/sync/markdownParser';
import {
  importNotesFromOtherApps,
  ImportAppsOptions,
  ImportSourceApp,
  MultiAppImportResult,
} from '../services/import/multiAppImporter';
import { localFolderAdapter } from '../services/sync/adapters/localFolderAdapter';
import {
  googleDriveAdapter,
  scanDriveDirectoryForImport,
  importSpecificDriveFiles,
  ensureProfileDriveBackupFolder,
  backupNotesToGoogleDrive,
  backupDatedSnapshotToGoogleDrive,
  listDriveBackupFolderFiles,
  downloadRemoteDriveBackupNotes,
  trashDriveFilesBatch,
  readDriveProfileManifest,
  snapshotRemoteDriveManifestBeforePush,
  writeDriveProfileManifest,
  DEFAULT_DRIVE_BACKUP_FOLDER,
  DriveBackupUpdate,
  DriveBrowseFile,
  RemoteDriveBackupEntry,
  isDriveAuthExpiredError,
} from '../services/sync/adapters/googleDriveAdapter';
import { oneDriveAdapter, scanOneDriveFolderForImport } from '../services/sync/adapters/oneDriveAdapter';
import { dropboxAdapter, scanDropboxFolderForImport } from '../services/sync/adapters/dropboxAdapter';
import { webdavAdapter } from '../services/sync/adapters/webdavAdapter';
import { s3Adapter } from '../services/sync/adapters/s3Adapter';
import { firebaseAdapter } from '../services/sync/adapters/firebaseAdapter';
import { decryptData, encryptData } from '../services/sync/e2ee';
import { setActiveImageStoreProfile } from '../services/storage/imageStore';
import {
  getInitialActiveNoteIdForProfile,
  getInitialOpenTabsForProfile,
  getInitialSeedNotesForProfile,
  isMainVaultProfile,
} from '../services/storage/vaultSeeder';
import {
  ACTIVE_PROFILE_ID_KEY,
  createProfileRecord,
  DEFAULT_PROFILE_ID,
  getActiveProfile,
  getActiveProfileId,
  getOrCreateProfileE2eeSalt,
  hashProfilePin,
  listProfiles,
  PROFILES_REGISTRY_KEY,
  removeProfileFromRegistry,
  resolveBackupRootFolderName,
  resolveProfileRemoteBasePath,
  setActiveProfileId,
  updateProfileNoteCount,
  updateProfileRecord,
} from '../services/profileManager';
import {
  cloneProfileVault,
  closeProfileDatabase,
  deleteProfileVaultStorage,
  openProfileDatabase,
  readProfileQuickCache,
  resolveStartupProfileAsync,
  seedEmptyProfileVault,
  writeProfileQuickCache,
} from '../services/localVault';
import {
  exceedsBulkDeleteThreshold,
  formatManifestBackupFilename,
  getEffectiveSyncMode,
  hasLegacyMergeSyncMode,
  isActiveLocalVaultEmpty,
  isBackgroundSyncPaused,
  isSecondarySyncPaused,
  isSpecificSyncTargetConfigured,
  isSyncTargetConfigured,
  normalizeSyncIntervalMinutes,
  setBackgroundSyncPaused,
  setSecondarySyncPaused,
} from '../services/sync/syncGuardrails';
import {
  classifyStaleRemoteFilesForPush,
  filterActiveSyncNotes,
  INITIAL_SYNC_CHANNEL_RUNTIME,
  isNoteTrashed,
  isSecondaryMirrorEnabled,
  resolvePrimarySyncStatus,
  resolveSecondarySyncStatus,
  SyncChannelRuntimeState,
} from '../services/sync/syncManager';
import {
  GDRIVE_EXPIRED_MESSAGE,
  fetchGoogleDriveToken,
  getGoogleDriveAccessToken,
  getCurrentUser,
  isGoogleDriveTokenExpired,
  markGoogleDriveTokenExpired,
  reconnectGoogleDriveSession,
  scheduleLazyFirestoreInit,
  subscribeToAuthState,
  subscribeToDriveAuthChanges,
} from '../services/auth/firebaseAuth';
import {
  clearPersistedOAuthToken,
  DEFAULT_DROPBOX_APP_KEY,
  ensureFreshDropboxAccessToken,
  getPersistedOAuthRecord,
  getPersistedOAuthToken,
  getValidGoogleAccessToken,
  hasGoogleRefreshSession,
  hydrateDropboxSessionFromSafeStorage,
  hydrateGoogleSessionFromSafeStorage,
  savePersistedOAuthToken,
  startProactiveTokenRefreshLoop,
} from '../services/auth/directOAuth';
import {
  NoteNotesDB,
  countChangedChars,
  listNoteVersions,
  saveNoteVersionSnapshot,
  toggleVersionMilestonePin,
} from '../services/versionHistory';
import {
  computeNoteContentHash,
  findAutoCleanDuplicatePlan,
  isIgnoredDuplicateFolder,
  normalizeDuplicateTitle,
  normalizeNotebookPathKey,
} from '../services/duplicateScanner';
import {
  getElectronDesktopBridge,
  VAULT_SYNC_BROADCAST_CHANNEL,
  VaultExternalUpdatePayload,
} from '../services/desktopTraySettings';
import { isDescendantOrSelf } from '../utils/folderSearch';
import { isDefaultUntitledTitle, resolveFallbackNoteTitle } from '../utils/noteTitle';

export { isDescendantOrSelf };

const AUTO_SNAPSHOT_DEBOUNCE_MS = 5 * 60 * 1000; // 5 minutes idle after last edit
const AUTO_SNAPSHOT_CHAR_THRESHOLD = 30;

const DEFAULT_SYNC_CONFIG: SyncConfig = {
  target: 'local',
  syncMode: 'pull',
  rootBackupFolder: DEFAULT_DRIVE_BACKUP_FOLDER,
  autoSync: true,
  syncIntervalMinutes: 10,
  e2eeEnabled: false,
};

const IDLE_SYNC_PROGRESS: SyncProgress = {
  active: false,
  phase: 'idle',
  current: 0,
  total: 0,
  percentage: 0,
  message: '',
};

function migrateInboxNotebookPath(nb?: string): string {
  const trimmed = (nb || '').trim();
  if (!trimmed || trimmed === 'Inbox') return '';
  if (trimmed.startsWith('Inbox/')) return trimmed.slice('Inbox/'.length);
  return trimmed;
}

function getLastNotebookStorageKey(profileId: string): string {
  return `notenotes_last_notebook_${profileId}`;
}

function readLastNotebookForProfile(profileId: string): string | null {
  if (typeof window === 'undefined' || !profileId) return null;
  try {
    const raw = window.localStorage.getItem(getLastNotebookStorageKey(profileId));
    const trimmed = raw ? raw.trim() : '';
    return trimmed || null;
  } catch {
    return null;
  }
}

function writeLastNotebookForProfile(profileId: string, notebookPath: string | null): void {
  if (typeof window === 'undefined' || !profileId) return;
  try {
    const trimmed = notebookPath ? notebookPath.trim() : '';
    if (trimmed) {
      window.localStorage.setItem(getLastNotebookStorageKey(profileId), trimmed);
    } else {
      window.localStorage.removeItem(getLastNotebookStorageKey(profileId));
    }
  } catch {
    // Ignore storage errors
  }
}

export function getDescendantFolderIds(
  activeFolderId: string,
  folders: string[],
  notes?: Pick<Note, 'notebook'>[]
): Set<string> {
  const normalized = (activeFolderId || '').trim();
  const result = new Set<string>();
  if (!normalized) return result;
  result.add(normalized);
  const prefix = `${normalized}/`;
  for (const folder of folders) {
    if (folder === normalized || folder.startsWith(prefix)) {
      result.add(folder);
    }
  }
  if (notes) {
    for (const note of notes) {
      if (note.notebook && (note.notebook === normalized || note.notebook.startsWith(prefix))) {
        result.add(note.notebook);
      }
    }
  }
  return result;
}

export interface SidebarSummary {
  activeNotesCount: number;
  trashCount: number;
  pinnedCount: number;
  openTodosCount: number;
  folderCounts: Record<string, number>;
}

export function useNotesVault() {
  const [profiles, setProfiles] = useState<VaultProfile[]>(() => listProfiles());
  const [activeProfileId, setActiveProfileIdState] = useState<string>(() => getActiveProfileId());
  const activeProfileIdRef = useRef<string>(activeProfileId);
  activeProfileIdRef.current = activeProfileId;
  const activeProfile = useMemo(
    () => profiles.find(p => p.id === activeProfileId) || profiles[0] || getActiveProfile(),
    [profiles, activeProfileId]
  );
  const activeProfileRef = useRef<VaultProfile>(activeProfile);
  activeProfileRef.current = activeProfile;
  const profileLoadGenRef = useRef<number>(0);
  const [isVaultReady, setIsVaultReady] = useState<boolean>(false);
  const isVaultReadyRef = useRef<boolean>(false);

  const initialCache = useMemo(() => readProfileQuickCache(getActiveProfileId()), []);
  const isMobileInitial = typeof window !== 'undefined' && window.innerWidth < 768;

  const [db, setDb] = useState<IDBPDatabase<NoteNotesDB> | null>(null);
  const dbRef = useRef<IDBPDatabase<NoteNotesDB> | null>(null);

  const [notes, setNotes] = useState<Note[]>(() =>
    initialCache?.notes && initialCache.notes.length > 0
      ? initialCache.notes.map(n => ({ ...n, notebook: migrateInboxNotebookPath(n.notebook) }))
      : getInitialSeedNotesForProfile(activeProfileId)
  );
  const notesRef = useRef<Note[]>(notes);
  notesRef.current = notes;

  const [activeNoteId, setActiveNoteIdRaw] = useState<string>(() =>
    initialCache ? (initialCache.activeNoteId ?? '') : getInitialActiveNoteIdForProfile(activeProfileId)
  );
  const [openTabs, setOpenTabs] = useState<string[]>(() =>
    initialCache && Array.isArray(initialCache.openTabs)
      ? initialCache.openTabs
      : getInitialOpenTabsForProfile(activeProfileId)
  );
  const [syncConfig, setSyncConfig] = useState<SyncConfig>(() => ({
    ...DEFAULT_SYNC_CONFIG,
    profileSlug: activeProfile.slug,
  }));
  const syncConfigRef = useRef<SyncConfig>(syncConfig);
  syncConfigRef.current = syncConfig;

  // Navigation filters
  const [selectedNotebook, setSelectedNotebookRaw] = useState<string | null>(null);
  const selectedNotebookRef = useRef<string | null>(selectedNotebook);
  selectedNotebookRef.current = selectedNotebook;
  const [lastNotebookForProfile, setLastNotebookForProfile] = useState<string | null>(() =>
    readLastNotebookForProfile(getActiveProfileId())
  );
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [viewFilter, setViewFilter] = useState<'all' | 'pinned' | 'todos' | 'trash'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [includeSubnotebooks, setIncludeSubnotebooksState] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    try {
      return window.localStorage.getItem('notenotes_include_subnotebooks_v1') === 'true';
    } catch {
      return false;
    }
  });

  const setIncludeSubnotebooks = useCallback((next: boolean) => {
    setIncludeSubnotebooksState(next);
    if (typeof window !== 'undefined') {
      try {
        window.localStorage.setItem('notenotes_include_subnotebooks_v1', String(next));
      } catch {
        // ignore
      }
    }
  }, []);

  // Sidebar & Inspector UI state (collapsed by default on mobile < 768px so editor fits immediately)
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(() => !isMobileInitial);
  const [isNoteListOpen, setIsNoteListOpen] = useState<boolean>(() => !isMobileInitial);
  const [isInspectorOpen, setIsInspectorOpen] = useState<boolean>(() => !isMobileInitial);
  const [isHistoryDrawerOpen, setIsHistoryDrawerOpen] = useState<boolean>(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState<boolean>(false);
  const [isTaskModalOpen, setIsTaskModalOpen] = useState<boolean>(false);
  const [isStatsModalOpen, setIsStatsModalOpen] = useState<boolean>(false);
  const [isOptionsModalOpen, setIsOptionsModalOpen] = useState<boolean>(false);
  const [optionsModalTab, setOptionsModalTab] = useState<OptionsModalTab>('options');
  const [isNotePropertiesOpen, setIsNotePropertiesOpen] = useState<boolean>(false);
  const [isProfileModalOpen, setIsProfileModalOpen] = useState<boolean>(false);

  const openOptionsModal = useCallback((tab: OptionsModalTab = 'options') => {
    setOptionsModalTab(tab);
    setIsOptionsModalOpen(true);
  }, []);

  const isSyncModalOpen = isOptionsModalOpen && optionsModalTab === 'sync';
  const setIsSyncModalOpen = useCallback((next: boolean) => {
    if (next) {
      setOptionsModalTab('sync');
      setIsOptionsModalOpen(true);
    } else {
      setIsOptionsModalOpen(false);
    }
  }, []);

  const isImportAppsModalOpen = isOptionsModalOpen && optionsModalTab === 'import';
  const setIsImportAppsModalOpen = useCallback((next: boolean) => {
    if (next) {
      setOptionsModalTab('import');
      setIsOptionsModalOpen(true);
    } else {
      setIsOptionsModalOpen(false);
    }
  }, []);
  const [editorMode, setEditorMode] = useState<'edit' | 'split' | 'preview'>('edit');
  const [isFindReplaceOpen, setIsFindReplaceOpen] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const isSyncingRef = useRef<boolean>(isSyncing);
  isSyncingRef.current = isSyncing;
  const [isBackingUpDrive, setIsBackingUpDrive] = useState<boolean>(false);
  const isBackingUpDriveRef = useRef<boolean>(isBackingUpDrive);
  isBackingUpDriveRef.current = isBackingUpDrive;
  const [driveBackupError, setDriveBackupError] = useState<string | null>(null);
  const [driveSessionExpired, setDriveSessionExpired] = useState<boolean>(() =>
    isGoogleDriveTokenExpired(activeProfileId)
  );
  const [lastDriveBackupAt, setLastDriveBackupAt] = useState<number | null>(null);
  const [syncPaused, setSyncPausedState] = useState<boolean>(() => isBackgroundSyncPaused(getActiveProfileId()));
  const syncPausedRef = useRef<boolean>(syncPaused);
  syncPausedRef.current = syncPaused;
  const [secondarySyncPaused, setSecondarySyncPausedState] = useState<boolean>(() =>
    isSecondarySyncPaused(getActiveProfileId())
  );
  const secondarySyncPausedRef = useRef<boolean>(secondarySyncPaused);
  secondarySyncPausedRef.current = secondarySyncPaused;
  const [primarySyncRuntime, setPrimarySyncRuntime] = useState<SyncChannelRuntimeState>(
    INITIAL_SYNC_CHANNEL_RUNTIME
  );
  const [secondarySyncRuntime, setSecondarySyncRuntime] = useState<SyncChannelRuntimeState>(
    INITIAL_SYNC_CHANNEL_RUNTIME
  );
  const [bulkDeletePrompt, setBulkDeletePrompt] = useState<BulkDeletePromptState | null>(null);
  const pendingBulkDeleteActionRef = useRef<(() => Promise<void>) | null>(null);
  const [pullConfirmPrompt, setPullConfirmPrompt] = useState<{
    id: string;
    targetLabel: string;
    summary: string;
  } | null>(null);
  const pendingPullActionRef = useRef<(() => Promise<void>) | null>(null);
  const [emptyVaultPrompt, setEmptyVaultPrompt] = useState<EmptyVaultSyncPromptState | null>(null);
  const [nextAutoSyncAt, setNextAutoSyncAt] = useState<number | null>(null);
  const [lastSyncCompletedAt, setLastSyncCompletedAt] = useState<number>(() => Date.now());
  const [syncProgress, setSyncProgress] = useState<SyncProgress>(IDLE_SYNC_PROGRESS);
  const [customNotebooks, setCustomNotebooks] = useState<string[]>(
    () => initialCache?.customNotebooks || []
  );
  const customNotebooksRef = useRef<string[]>(customNotebooks);
  customNotebooksRef.current = customNotebooks;
  const [editorPrefs, setEditorPrefs] = useState<EditorPreferences>(() =>
    initialCache?.editorPrefs ? { ...DEFAULT_EDITOR_PREFS, ...initialCache.editorPrefs } : DEFAULT_EDITOR_PREFS
  );
  const editorPrefsRef = useRef<EditorPreferences>(editorPrefs);
  editorPrefsRef.current = editorPrefs;

  const activeNoteIdRef = useRef<string>(activeNoteId);
  activeNoteIdRef.current = activeNoteId;

  const setSelectedNotebook = useCallback((next: string | null) => {
    const normalized = next && next.trim() ? next.trim() : null;
    setSelectedNotebookRaw(normalized);
    if (normalized) {
      writeLastNotebookForProfile(activeProfileIdRef.current, normalized);
      setLastNotebookForProfile(normalized);
    }
  }, []);

  const setActiveNoteId = useCallback((nextOrUpdater: string | ((prev: string) => string)) => {
    const resolved =
      typeof nextOrUpdater === 'function'
        ? nextOrUpdater(activeNoteIdRef.current)
        : nextOrUpdater;
    activeNoteIdRef.current = resolved;
    setActiveNoteIdRaw(resolved);
    if (resolved) {
      const targetNote = notesRef.current.find(n => n.id === resolved);
      const nb = targetNote && !targetNote.trash ? targetNote.notebook?.trim() : '';
      if (nb) {
        writeLastNotebookForProfile(activeProfileIdRef.current, nb);
        setLastNotebookForProfile(nb);
      }
    }
  }, []);

  const [isWindowHidden, setIsWindowHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? Boolean(document.hidden) : false
  );
  useEffect(() => {
    if (typeof document === 'undefined') return;
    const onVisibilityChange = () => {
      setIsWindowHidden(Boolean(document.hidden));
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => document.removeEventListener('visibilitychange', onVisibilityChange);
  }, []);

  const [isHiddenToTray, setIsHiddenToTray] = useState<boolean>(false);
  const isHiddenToTrayRef = useRef<boolean>(false);
  isHiddenToTrayRef.current = isHiddenToTray;

  useEffect(() => {
    const api = getElectronDesktopBridge();
    if (!api) return;
    let active = true;
    void api.getIsHiddenToTray?.().then(hidden => {
      if (!active) return;
      const next = Boolean(hidden);
      isHiddenToTrayRef.current = next;
      setIsHiddenToTray(next);
    }).catch(() => {
      // Ignore bridge errors
    });
    const unsub = api.onHiddenToTrayChanged?.(hidden => {
      const next = Boolean(hidden);
      isHiddenToTrayRef.current = next;
      setIsHiddenToTray(next);
    });
    return () => {
      active = false;
      unsub?.();
    };
  }, []);

  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() => getDefaultShortcutMap());
  const [hotstrings, setHotstrings] = useState<HotstringMap>(() => getDefaultHotstringMap());
  const [customHotstrings, setCustomHotstrings] = useState<CustomHotstring[]>(DEFAULT_CUSTOM_HOTSTRINGS);

  const [toastMessage, setToastMessage] = useState<{
    id: number;
    text: string;
    tone: 'success' | 'info';
  } | null>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const showToast = useCallback((text: string, tone: 'success' | 'info' = 'success') => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    const id = Date.now();
    setToastMessage({ id, text, tone });
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(prev => (prev?.id === id ? null : prev));
      toastTimerRef.current = null;
    }, 4500);
  }, []);

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    setToastMessage(null);
  }, []);

  const dismissSyncProgress = useCallback(() => {
    setSyncProgress(IDLE_SYNC_PROGRESS);
  }, []);

  // Per-note version baseline, dirty flags, and 5-minute idle timers
  const versionBaselineRef = useRef<Map<string, { title: string; content: string }>>(new Map());
  const versionTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const contentHashTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const autoDriveBackupTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dirtyVersionNoteIdsRef = useRef<Set<string>>(new Set());
  const prevActiveNoteIdRef = useRef<string>(activeNoteId);

  // Background backup typing lock, circuit breaker, and O(1) note-level caches
  const lastKeystrokeTimeRef = useRef<number>(0);
  const driveBackupFailureCountRef = useRef<number>(0);
  const driveBackupBackoffUntilRef = useRef<number>(0);
  const scheduleAutoDriveBackupRef = useRef<() => void>(() => {});
  const wordCountCacheRef = useRef<Map<string, { rev: number; words: number }>>(new Map());
  const wikilinkCacheRef = useRef<Map<string, { rev: number; lowerSet: Set<string>; snippet: string }>>(new Map());

  // Capture keystrokes globally at the window level so background backups never run mid-keystroke
  useEffect(() => {
    const onKey = () => {
      lastKeystrokeTimeRef.current = Date.now();
    };
    window.addEventListener('keydown', onKey, { passive: true, capture: true });
    return () => window.removeEventListener('keydown', onKey, { capture: true });
  }, []);

  useEffect(() => {
    const onProfilesChanged = () => {
      setProfiles(listProfiles());
    };
    window.addEventListener('notenotes:profiles-changed', onProfilesChanged);
    return () => window.removeEventListener('notenotes:profiles-changed', onProfilesChanged);
  }, []);

  // Clean up any pending timers on unmount
  useEffect(() => {
    const timers = versionTimersRef.current;
    const hashTimers = contentHashTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
      for (const timer of hashTimers.values()) {
        clearTimeout(timer);
      }
      hashTimers.clear();
      if (autoDriveBackupTimerRef.current) {
        clearTimeout(autoDriveBackupTimerRef.current);
      }
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Sync lightweight workspace snapshot to profile-scoped localStorage cache when typing has settled (2000ms debounce)
  useEffect(() => {
    if (!isVaultReady) return;
    const profileIdForSave = activeProfileId;
    const handle = setTimeout(() => {
      if (!isVaultReadyRef.current || activeProfileIdRef.current !== profileIdForSave) return;
      writeProfileQuickCache(profileIdForSave, {
        notes,
        activeNoteId,
        openTabs,
        customNotebooks,
        editorPrefs,
      });
      const activeCount = notes.filter(n => !n.trash).length;
      updateProfileNoteCount(profileIdForSave, activeCount);
      setProfiles(prev =>
        prev.some(p => p.id === profileIdForSave && p.noteCount !== activeCount)
          ? prev.map(p => (p.id === profileIdForSave ? { ...p, noteCount: activeCount } : p))
          : prev
      );
    }, 2000);
    return () => clearTimeout(handle);
  }, [isVaultReady, activeProfileId, notes, activeNoteId, openTabs, customNotebooks, editorPrefs]);

  // Load any isolated profile's IndexedDB database + config + OAuth credentials
  const loadProfileVault = useCallback(async (profileId: string) => {
    const gen = ++profileLoadGenRef.current;
    const targetProfile = listProfiles().find(p => p.id === profileId) || getActiveProfile();
    await setActiveImageStoreProfile(targetProfile.id);
    const database = await openProfileDatabase(targetProfile.id);

    if (gen !== profileLoadGenRef.current) {
      closeProfileDatabase(database);
      return;
    }

    dbRef.current = database;
    setDb(database);

    const vaultInitializedRaw = await (
      database as unknown as { get: (store: string, key: string) => Promise<unknown> }
    ).get('config', 'vaultInitialized');
    const vaultInitialized = Boolean(vaultInitializedRaw);

    const tx = database.transaction('notes', 'readonly');
    const rawNotes = await tx.store.getAll();
    let loadedAllNotes: Note[];

    if (rawNotes.length === 0 && !vaultInitialized && isMainVaultProfile(targetProfile)) {
      const seedNotes = getInitialSeedNotesForProfile(targetProfile);
      if (seedNotes.length > 0) {
        const writeTx = database.transaction('notes', 'readwrite');
        for (const note of seedNotes) {
          await writeTx.store.put(note);
          versionBaselineRef.current.set(note.id, { title: note.title, content: note.content });
        }
        await writeTx.done;
      }
      await (database as unknown as { put: (store: string, val: unknown, key: string) => Promise<unknown> }).put(
        'config',
        true,
        'vaultInitialized'
      );
      loadedAllNotes = seedNotes;
      setNotes(seedNotes);
    } else {
      if (rawNotes.length === 0 && !vaultInitialized && !isMainVaultProfile(targetProfile)) {
        await (database as unknown as { put: (store: string, val: unknown, key: string) => Promise<unknown> }).put(
          'config',
          true,
          'vaultInitialized'
        );
      }
      const notesToMigrate: Note[] = [];
      loadedAllNotes = rawNotes.map(note => {
        const nextNotebook = migrateInboxNotebookPath(note.notebook);
        if (nextNotebook !== note.notebook) {
          const migrated = { ...note, notebook: nextNotebook };
          notesToMigrate.push(migrated);
          return migrated;
        }
        return note;
      });
      if (notesToMigrate.length > 0) {
        const migrateTx = database.transaction('notes', 'readwrite');
        for (const migrated of notesToMigrate) {
          await migrateTx.store.put(migrated);
        }
        await migrateTx.done;
      }
      for (const note of loadedAllNotes) {
        versionBaselineRef.current.set(note.id, { title: note.title, content: note.content });
      }
      setNotes(loadedAllNotes);
    }

    // Reconcile active note / open tabs against loaded notes
    const activeLoaded = loadedAllNotes.filter(n => !n.trash);
    const loadedIdSet = new Set(loadedAllNotes.map(n => n.id));
    const hadExplicitCache = Boolean(readProfileQuickCache(targetProfile.id)?.openTabs);
    setOpenTabs(prevTabs => {
      const valid = prevTabs.filter(id => loadedIdSet.has(id));
      if (valid.length > 0) return valid;
      if (hadExplicitCache && prevTabs.length === 0) return [];
      return activeLoaded[0] ? [activeLoaded[0].id] : [];
    });
    setActiveNoteIdRaw(prevActive => {
      if (prevActive && loadedIdSet.has(prevActive)) return prevActive;
      if (hadExplicitCache && prevActive === '') return '';
      return activeLoaded[0]?.id || loadedAllNotes[0]?.id || '';
    });
    setLastNotebookForProfile(readLastNotebookForProfile(targetProfile.id));

    // Ensure profile E2EE salt exists and restore profile-scoped syncPaused states
    getOrCreateProfileE2eeSalt(targetProfile.id);
    const nextPaused = isBackgroundSyncPaused(targetProfile.id);
    syncPausedRef.current = nextPaused;
    setSyncPausedState(nextPaused);
    const nextSecondaryPaused = isSecondarySyncPaused(targetProfile.id);
    secondarySyncPausedRef.current = nextSecondaryPaused;
    setSecondarySyncPausedState(nextSecondaryPaused);
    setPrimarySyncRuntime(INITIAL_SYNC_CHANNEL_RUNTIME);
    setSecondarySyncRuntime(INITIAL_SYNC_CHANNEL_RUNTIME);

    // Load config and hydrate persisted OAuth tokens scoped to this profile
    const cfg = await database.get('config', 'syncConfig');
    const baseCfg: SyncConfig =
      cfg && !Array.isArray(cfg) && 'target' in cfg
        ? cfg
        : { ...DEFAULT_SYNC_CONFIG, profileSlug: targetProfile.slug };
    const migratedFromMerge = hasLegacyMergeSyncMode(baseCfg);
    const oneDriveRec = getPersistedOAuthRecord('onedrive', targetProfile.id);
    let googleRec = getPersistedOAuthRecord('gdrive', targetProfile.id);
    if (!googleRec?.accessToken && !googleRec?.hasRefreshToken) {
      googleRec = await hydrateGoogleSessionFromSafeStorage(targetProfile.id);
    }
    let hydratedGoogleToken = getGoogleDriveAccessToken('backup', targetProfile.id);
    if (!hydratedGoogleToken && (googleRec?.hasRefreshToken || googleRec?.refreshToken)) {
      hydratedGoogleToken = await getValidGoogleAccessToken({
        profileId: targetProfile.id,
        fallbackToken: baseCfg.gdriveAccessToken,
      }).catch(() => null);
    }
    let dropboxRec = getPersistedOAuthRecord('dropbox', targetProfile.id);
    if (!dropboxRec?.accessToken && !dropboxRec?.hasRefreshToken) {
      dropboxRec = await hydrateDropboxSessionFromSafeStorage(targetProfile.id);
    }
    const hydratedCfg: SyncConfig = {
      ...DEFAULT_SYNC_CONFIG,
      ...baseCfg,
      syncMode: migratedFromMerge ? 'push' : getEffectiveSyncMode(baseCfg),
      rootBackupFolder: baseCfg.rootBackupFolder || DEFAULT_DRIVE_BACKUP_FOLDER,
      profileSlug: targetProfile.slug,
      gdriveAccessToken: hydratedGoogleToken || undefined,
      oneDriveAccessToken: baseCfg.oneDriveAccessToken || oneDriveRec?.accessToken,
      oneDriveClientId: baseCfg.oneDriveClientId || oneDriveRec?.clientId,
      dropboxAccessToken: baseCfg.dropboxAccessToken || dropboxRec?.accessToken,
      dropboxClientId: baseCfg.dropboxClientId || dropboxRec?.clientId || DEFAULT_DROPBOX_APP_KEY,
    };
    if (migratedFromMerge) {
      await database.put('config', hydratedCfg, 'syncConfig');
    }
    syncConfigRef.current = hydratedCfg;
    setSyncConfig(hydratedCfg);
    setDriveSessionExpired(isGoogleDriveTokenExpired(targetProfile.id));

    // Load custom notebooks (migrate/strip legacy 'Inbox' entry)
    const savedNbs = await database.get('config', 'customNotebooks');
    if (Array.isArray(savedNbs) && savedNbs.every((x): x is string => typeof x === 'string')) {
      const cleanedNbs = Array.from(
        new Set(savedNbs.map(migrateInboxNotebookPath).filter(Boolean))
      ).sort();
      if (cleanedNbs.length !== savedNbs.length || cleanedNbs.some((nb, i) => nb !== savedNbs[i])) {
        await database.put('config', cleanedNbs, 'customNotebooks');
      }
      setCustomNotebooks(cleanedNbs);
    } else {
      setCustomNotebooks([]);
    }

    // Load editor preferences
    const savedPrefs = await database.get('config', 'editorPrefs');
    if (savedPrefs && !Array.isArray(savedPrefs) && 'fontSize' in savedPrefs) {
      setEditorPrefs({ ...DEFAULT_EDITOR_PREFS, ...savedPrefs });
    } else {
      setEditorPrefs(DEFAULT_EDITOR_PREFS);
    }

    // Load customizable keyboard shortcuts (migrate untouched legacy defaults to Joplin bindings)
    const savedShortcuts = await database.get('config', 'shortcuts');
    if (savedShortcuts && !Array.isArray(savedShortcuts) && 'md.bold' in savedShortcuts) {
      const merged = { ...getDefaultShortcutMap(), ...(savedShortcuts as ShortcutMap) };
      let migrated = false;
      if (merged['app.commandPalette'] === 'Ctrl+K' && merged['md.link'] === 'Alt+K') {
        merged['app.commandPalette'] = 'Ctrl+Shift+P';
        merged['md.link'] = 'Ctrl+K';
        migrated = true;
      }
      if (merged['md.inlineCode'] === 'Ctrl+E' && merged['md.codeBlock'] === 'Ctrl+Shift+C') {
        merged['md.inlineCode'] = 'Ctrl+Shift+C';
        merged['md.codeBlock'] = 'Ctrl+Alt+C';
        migrated = true;
      }
      if (merged['md.bulletList'] === 'Ctrl+Shift+8') {
        merged['md.bulletList'] = 'Ctrl+Shift+L';
        migrated = true;
      }
      if (merged['md.orderedList'] === 'Ctrl+Shift+7') {
        merged['md.orderedList'] = 'Ctrl+Shift+O';
        migrated = true;
      }
      if (merged['md.checkbox'] === 'Ctrl+Shift+9') {
        merged['md.checkbox'] = 'Ctrl+Shift+X';
        migrated = true;
      }
      if (
        merged['md.image'] === 'Ctrl+Shift+M' &&
        !(savedShortcuts as Partial<ShortcutMap>)['note.moveToFolder']
      ) {
        merged['md.image'] = 'Alt+Shift+I';
        merged['note.moveToFolder'] = 'Ctrl+Shift+M';
        migrated = true;
      }
      if (migrated) {
        await database.put('config', merged, 'shortcuts');
      }
      setShortcuts(merged);
    } else {
      setShortcuts(getDefaultShortcutMap());
    }

    // Load customizable hotstrings
    const savedHotstrings = await database.get('config', 'hotstrings');
    const resolvedHotstrings: HotstringMap =
      savedHotstrings && !Array.isArray(savedHotstrings) && 'md.hr' in savedHotstrings
        ? { ...getDefaultHotstringMap(), ...(savedHotstrings as HotstringMap) }
        : getDefaultHotstringMap();
    setHotstrings(resolvedHotstrings);
    writeCachedHotstrings(resolvedHotstrings);

    // Load custom text-expansion hotstrings
    const savedCustomHotstrings = await database.get('config', 'customHotstrings');
    let resolvedCustomHotstrings: CustomHotstring[];
    if (Array.isArray(savedCustomHotstrings)) {
      resolvedCustomHotstrings = savedCustomHotstrings.filter(
        (x): x is CustomHotstring => typeof x === 'object' && x !== null && 'trigger' in x
      );
      const seededFlagKey = 'notenotes_seeded_system_hotstrings_v2';
      const alreadySeeded =
        typeof window !== 'undefined' && window.localStorage.getItem(seededFlagKey) === '1';
      if (!alreadySeeded) {
        const usedTriggers = new Set<string>([
          ...Object.values(resolvedHotstrings).map(v => (v || '').trim()).filter(Boolean),
          ...resolvedCustomHotstrings.map(c => c.trigger.trim()),
        ]);
        const missingDefaults = DEFAULT_CUSTOM_HOTSTRINGS.filter(
          def => !usedTriggers.has(def.trigger.trim())
        );
        if (missingDefaults.length > 0) {
          resolvedCustomHotstrings = [...resolvedCustomHotstrings, ...missingDefaults];
          await database.put('config', resolvedCustomHotstrings, 'customHotstrings');
        }
        if (typeof window !== 'undefined') {
          window.localStorage.setItem(seededFlagKey, '1');
        }
      }
    } else {
      resolvedCustomHotstrings = [...DEFAULT_CUSTOM_HOTSTRINGS];
    }
    setCustomHotstrings(resolvedCustomHotstrings);
    writeCachedCustomHotstrings(resolvedCustomHotstrings);

    updateProfileNoteCount(targetProfile.id, activeLoaded.length);
    setProfiles(listProfiles());

    // Lazily initialize Firestore persistentLocalCache after local-first mount
    scheduleLazyFirestoreInit();

    // Lazily backfill missing contentHash metadata after startup render so 1,000+ note boots stay <400ms
    const missingHashes = loadedAllNotes.filter(n => typeof n.contentHash !== 'string');
    if (missingHashes.length > 0) {
      setTimeout(() => {
        if (gen !== profileLoadGenRef.current) return;
        void (async () => {
          const hashMap = new Map<string, string>();
          for (let i = 0; i < missingHashes.length; i += 25) {
            const batch = missingHashes.slice(i, i + 25);
            await Promise.all(
              batch.map(async note => {
                hashMap.set(note.id, await computeNoteContentHash(note.content));
              })
            );
            await new Promise(resolve => setTimeout(resolve, 0));
          }

          if (gen !== profileLoadGenRef.current) return;
          const toUpdate: Note[] = [];
          setNotes(prev =>
            prev.map(n => {
              const computed = hashMap.get(n.id);
              if (computed === undefined || typeof n.contentHash === 'string') return n;
              const next = { ...n, contentHash: computed };
              toUpdate.push(next);
              return next;
            })
          );

          if (toUpdate.length > 0 && dbRef.current === database) {
            const txWrite = database.transaction('notes', 'readwrite');
            for (const n of toUpdate) {
              await txWrite.store.put(n);
            }
            await txWrite.done;
          }
        })();
      }, 500);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const resolved = await resolveStartupProfileAsync();
        if (cancelled) return;
        setProfiles(listProfiles());
        if (resolved.id !== activeProfileIdRef.current) {
          activeProfileIdRef.current = resolved.id;
          activeProfileRef.current = resolved;
          setActiveProfileIdState(resolved.id);
        }
        await loadProfileVault(resolved.id);
      } finally {
        if (!cancelled) {
          isVaultReadyRef.current = true;
          setIsVaultReady(true);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [loadProfileVault]);

  // Save notes helper
  const saveNoteToDb = useCallback(async (note: Note) => {
    setNotes(prev => {
      const index = prev.findIndex(n => n.id === note.id);
      if (index >= 0) {
        const copy = [...prev];
        copy[index] = note;
        return copy;
      }
      return [note, ...prev];
    });
    const activeDb = dbRef.current || db;
    if (activeDb) {
      await activeDb.put('notes', note);
    }
  }, [db]);

  const cleanVaultDuplicates = useCallback(
    async (options?: {
      showEmptyToast?: boolean;
      overrideNotes?: Note[];
      suppressToast?: boolean;
    }): Promise<{ removedCount: number; trashedCount: number; deletedCount: number }> => {
      const activeDb = dbRef.current || db;
      const sourceNotes = options?.overrideNotes || notesRef.current;
      const plan = await findAutoCleanDuplicatePlan(sourceNotes);

      const permanentlyDelete = Boolean(editorPrefsRef.current.autoCleanupDuplicateTrash);
      const removalMap = new Map<string, { keepNote: Note; olderNote: Note }>();
      for (const item of plan.removals) {
        removalMap.set(item.olderNote.id, item);
      }

      const toPersist: Note[] = [];
      const toDeleteIds: string[] = [];
      let trashedCount = 0;
      let deletedCount = 0;
      const now = Date.now();

      for (const item of plan.removals) {
        const { keepNote, olderNote } = item;
        await saveNoteVersionSnapshot(activeDb, olderNote, 'auto', false);
        if (permanentlyDelete) {
          // Also archive onto the winning note's history before permanently deleting older duplicate
          if (keepNote.id !== olderNote.id) {
            await saveNoteVersionSnapshot(activeDb, { ...olderNote, id: keepNote.id }, 'auto', false);
          }
          toDeleteIds.push(olderNote.id);
          deletedCount++;
        } else {
          const olderHash = plan.hashesById[olderNote.id] ?? olderNote.contentHash;
          toPersist.push({
            ...olderNote,
            contentHash: olderHash,
            trash: true,
            isTrashed: true,
            deletedAt: now,
            updatedAt: now,
            rev: olderNote.rev + 1,
          });
          trashedCount++;
        }
      }

      // Also persist any newly computed contentHash onto remaining active notes
      for (const n of sourceNotes) {
        if (removalMap.has(n.id) || isNoteTrashed(n)) continue;
        const computed = plan.hashesById[n.id];
        if (typeof computed === 'string' && typeof n.contentHash !== 'string') {
          toPersist.push({ ...n, contentHash: computed });
        }
      }

      const deleteSet = new Set(toDeleteIds);
      const persistMap = new Map(toPersist.map(n => [n.id, n]));

      if (activeDb && (toPersist.length > 0 || toDeleteIds.length > 0)) {
        const tx = activeDb.transaction('notes', 'readwrite');
        for (const n of toPersist) {
          await tx.store.put(n);
        }
        for (const id of toDeleteIds) {
          await tx.store.delete(id);
        }
        await tx.done;
      }

      const nextNotes = sourceNotes
        .filter(n => !deleteSet.has(n.id))
        .map(n => persistMap.get(n.id) || n);

      if (toPersist.length > 0 || toDeleteIds.length > 0) {
        notesRef.current = nextNotes;
        setNotes(nextNotes);
      }

      if (removalMap.size > 0) {
        setOpenTabs(prev => prev.filter(id => !removalMap.has(id)));
        const currentActive = activeNoteIdRef.current;
        const removedActive = removalMap.get(currentActive);
        if (removedActive) {
          setActiveNoteIdRaw(removedActive.keepNote.id);
        }
      }

      const removedCount = plan.removals.length;
      if (!options?.suppressToast) {
        if (removedCount > 0) {
          showToast(
            `Removed ${removedCount} duplicate note${removedCount === 1 ? '' : 's'}${
              permanentlyDelete ? ' (permanently deleted)' : ''
            }`
          );
        } else if (options?.showEmptyToast) {
          showToast('Vault is already clean — 0 duplicate notes found', 'info');
        }
      }

      return { removedCount, trashedCount, deletedCount };
    },
    [db, showToast]
  );

  const importNotesBatch = useCallback(
    async (
      importedNotes: Note[],
      options?: {
        source?: 'gdrive' | 'cloud' | 'local' | 'firebase' | 'zip' | 'app';
        runAutoClean?: boolean;
        showToastOnClean?: boolean;
        skipAutoSwitchTab?: boolean;
        onProgress?: (current: number, total: number, message: string) => void;
      }
    ): Promise<{
      importedCount: number;
      updatedCount: number;
      skippedCount: number;
      removedDuplicatesCount: number;
      skippedItems: ImportSkippedItem[];
    }> => {
      const activeDb = dbRef.current || db;
      const autoCleanEnabled =
        options?.runAutoClean !== undefined
          ? options.runAutoClean
          : editorPrefsRef.current.autoCleanDuplicates;
      const permanentlyDelete = Boolean(editorPrefsRef.current.autoCleanupDuplicateTrash);

      if (importedNotes.length === 0) {
        if (autoCleanEnabled) {
          const cleanRes = await cleanVaultDuplicates({ suppressToast: true });
          if ((options?.showToastOnClean || cleanRes.removedCount > 0) && cleanRes.removedCount > 0) {
            showToast(
              `Removed ${cleanRes.removedCount} duplicate note${cleanRes.removedCount === 1 ? '' : 's'}`
            );
          }
          return {
            importedCount: 0,
            updatedCount: 0,
            skippedCount: 0,
            removedDuplicatesCount: cleanRes.removedCount,
            skippedItems: [],
          };
        }
        return {
          importedCount: 0,
          updatedCount: 0,
          skippedCount: 0,
          removedDuplicatesCount: 0,
          skippedItems: [],
        };
      }

      const yieldBatch = () => new Promise<void>(resolve => setTimeout(resolve, 0));

      // Compute normalized SHA-256 content hashes in yielding batches of 20 so 1,000+ notes never freeze the UI
      const workingNotes = [...notesRef.current];
      const hashedExisting: Note[] = [];
      for (let i = 0; i < workingNotes.length; i += 20) {
        const chunk = workingNotes.slice(i, i + 20);
        const hashedChunk = await Promise.all(
          chunk.map(async n => {
            if (n.trash || isIgnoredDuplicateFolder(n.notebook) || typeof n.contentHash === 'string') {
              return n;
            }
            return { ...n, contentHash: await computeNoteContentHash(n.content) };
          })
        );
        hashedExisting.push(...hashedChunk);
        if (i + 20 < workingNotes.length) await yieldBatch();
      }

      const incomingWithHashes: Note[] = [];
      for (let i = 0; i < importedNotes.length; i += 20) {
        const chunk = importedNotes.slice(i, i + 20);
        const hashedChunk = await Promise.all(
          chunk.map(async n => ({
            ...n,
            contentHash:
              typeof n.contentHash === 'string'
                ? n.contentHash
                : await computeNoteContentHash(n.content),
          }))
        );
        incomingWithHashes.push(...hashedChunk);
        options?.onProgress?.(
          Math.min(i + chunk.length, importedNotes.length),
          importedNotes.length,
          `Verifying SHA-256 hashes (${Math.min(i + chunk.length, importedNotes.length)}/${importedNotes.length})…`
        );
        if (i + 20 < importedNotes.length) await yieldBatch();
      }

      const noteStateMap = new Map<string, Note>(hashedExisting.map(n => [n.id, n]));
      const activeHashMap = new Map<string, Note>();
      const activeTitleFolderMap = new Map<string, Note>();
      const driveFileMap = new Map<string, Note>();
      const deletedIds = new Set<string>();
      const changedNoteIds = new Set<string>();

      const extractDriveId = (n: Note): string | undefined =>
        n.driveFileId || (n.id.startsWith('gdrive_') ? n.id.slice('gdrive_'.length) : undefined);

      for (const n of hashedExisting) {
        const dId = extractDriveId(n);
        if (dId) {
          const prev = driveFileMap.get(dId);
          if (!prev || (prev.trash && !n.trash)) {
            driveFileMap.set(dId, n);
          }
        }
      }

      const indexActiveNote = (n: Note) => {
        const dId = extractDriveId(n);
        if (dId) {
          driveFileMap.set(dId, n);
        }
        if (n.trash || isIgnoredDuplicateFolder(n.notebook)) return;
        if (n.contentHash) {
          activeHashMap.set(n.contentHash, n);
        }
        const normTitle = normalizeDuplicateTitle(n.title);
        if (normTitle) {
          activeTitleFolderMap.set(`${normTitle}:::${normalizeNotebookPathKey(n.notebook)}`, n);
        }
      };

      const unindexActiveNote = (n: Note) => {
        if (n.contentHash && activeHashMap.get(n.contentHash)?.id === n.id) {
          activeHashMap.delete(n.contentHash);
        }
        const normTitle = normalizeDuplicateTitle(n.title);
        if (normTitle) {
          const tfKey = `${normTitle}:::${normalizeNotebookPathKey(n.notebook)}`;
          if (activeTitleFolderMap.get(tfKey)?.id === n.id) {
            activeTitleFolderMap.delete(tfKey);
          }
        }
      };

      for (const n of hashedExisting) {
        if (n.contentHash !== workingNotes.find(w => w.id === n.id)?.contentHash) {
          changedNoteIds.add(n.id);
        }
        indexActiveNote(n);
      }

      let importedCount = 0;
      let updatedCount = 0;
      let skippedCount = 0;
      let removedDuplicatesCount = 0;
      let firstKeptId: string | null = null;
      const skippedItems: ImportSkippedItem[] = [];
      const now = Date.now();

      for (let idx = 0; idx < incomingWithHashes.length; idx++) {
        const incoming = incomingWithHashes[idx];
        if (idx > 0 && idx % 20 === 0) {
          options?.onProgress?.(
            idx,
            incomingWithHashes.length,
            `Saving notes (${idx}/${incomingWithHashes.length})…`
          );
          await yieldBatch();
        }
        if (incoming.trash) {
          noteStateMap.set(incoming.id, incoming);
          changedNoteIds.add(incoming.id);
          continue;
        }

        const incomingDriveId = extractDriveId(incoming);
        const driveIdMatch = incomingDriveId
          ? driveFileMap.get(incomingDriveId) || noteStateMap.get(`gdrive_${incomingDriveId}`)
          : undefined;

        const resolvedIncoming: Note = driveIdMatch
          ? {
              ...incoming,
              id: driveIdMatch.id,
              driveFileId: incomingDriveId || driveIdMatch.driveFileId,
              // Always move matched Drive note into the target imported subfolder
              notebook: incoming.notebook,
              ...(driveIdMatch.driveBackupFileId && !incoming.driveBackupFileId
                ? {
                    driveBackupFileId: driveIdMatch.driveBackupFileId,
                    lastBackedUpAt: driveIdMatch.lastBackedUpAt,
                  }
                : {}),
            }
          : {
              ...incoming,
              ...(incomingDriveId ? { driveFileId: incomingDriveId } : {}),
            };

        const prevById = noteStateMap.get(resolvedIncoming.id) || driveIdMatch;
        const folderMoved =
          Boolean(prevById) &&
          (prevById!.trash ||
            normalizeNotebookPathKey(prevById!.notebook) !== normalizeNotebookPathKey(resolvedIncoming.notebook));

        // 1. Exact SHA-256 content hash match against existing active notes -> skip only if not moving folders and not a distinct Drive file.id
        if (resolvedIncoming.contentHash && activeHashMap.has(resolvedIncoming.contentHash)) {
          const existingMatch = activeHashMap.get(resolvedIncoming.contentHash)!;
          const isDriveNote = Boolean(incomingDriveId);
          const isSameNoteUnchanged =
            existingMatch.id === resolvedIncoming.id &&
            !folderMoved &&
            existingMatch.title === resolvedIncoming.title;

          if (isDriveNote ? isSameNoteUnchanged : !(existingMatch.id === resolvedIncoming.id && folderMoved)) {
            skippedCount++;
            if (skippedItems.length < 150) {
              skippedItems.push({
                name: resolvedIncoming.title,
                folderPath: resolvedIncoming.notebook,
                reason:
                  existingMatch.id === resolvedIncoming.id
                    ? 'Unchanged (already up to date)'
                    : `Identical content (SHA-256 match with "${existingMatch.title}" in ${existingMatch.notebook})`,
              });
            }
            continue;
          }
        }

        // 2. For non-Drive notes only: exact same title + folder collision with a different note ID.
        // Drive-imported notes are matched strictly by driveFileId (never by title slug or filename prefix).
        if (!incomingDriveId) {
          const normTitle = normalizeDuplicateTitle(resolvedIncoming.title);
          const tfKey = normTitle ? `${normTitle}:::${normalizeNotebookPathKey(resolvedIncoming.notebook)}` : '';
          const existingTitleFolder = tfKey ? activeTitleFolderMap.get(tfKey) : undefined;

          if (existingTitleFolder && existingTitleFolder.id !== resolvedIncoming.id) {
            if (resolvedIncoming.updatedAt >= existingTitleFolder.updatedAt) {
              await saveNoteVersionSnapshot(activeDb, existingTitleFolder, 'pre-sync', false);
              unindexActiveNote(existingTitleFolder);
              dirtyVersionNoteIdsRef.current.delete(existingTitleFolder.id);
              const pendingTimer = versionTimersRef.current.get(existingTitleFolder.id);
              if (pendingTimer) {
                clearTimeout(pendingTimer);
                versionTimersRef.current.delete(existingTitleFolder.id);
              }

              if (permanentlyDelete) {
                await saveNoteVersionSnapshot(
                  activeDb,
                  { ...existingTitleFolder, id: resolvedIncoming.id },
                  'pre-sync',
                  false
                );
                noteStateMap.delete(existingTitleFolder.id);
                deletedIds.add(existingTitleFolder.id);
              } else {
                const trashedOlder: Note = {
                  ...existingTitleFolder,
                  trash: true,
                  updatedAt: now,
                  rev: existingTitleFolder.rev + 1,
                };
                noteStateMap.set(trashedOlder.id, trashedOlder);
                changedNoteIds.add(trashedOlder.id);
              }

              noteStateMap.set(resolvedIncoming.id, resolvedIncoming);
              changedNoteIds.add(resolvedIncoming.id);
              indexActiveNote(resolvedIncoming);
              versionBaselineRef.current.set(resolvedIncoming.id, {
                title: resolvedIncoming.title,
                content: resolvedIncoming.content,
              });
              if (!firstKeptId) firstKeptId = resolvedIncoming.id;
              importedCount++;
              removedDuplicatesCount++;
            } else {
              await saveNoteVersionSnapshot(activeDb, resolvedIncoming, 'pre-sync', false);
              await saveNoteVersionSnapshot(
                activeDb,
                { ...resolvedIncoming, id: existingTitleFolder.id },
                'pre-sync',
                false
              );
              if (!permanentlyDelete) {
                const trashedIncoming: Note = {
                  ...resolvedIncoming,
                  trash: true,
                  updatedAt: now,
                };
                noteStateMap.set(trashedIncoming.id, trashedIncoming);
                changedNoteIds.add(trashedIncoming.id);
              }
              if (!firstKeptId) firstKeptId = existingTitleFolder.id;
              removedDuplicatesCount++;
            }
            continue;
          }
        }

        // 3. Genuine update (including moving an existing driveFileId note into its new target subfolder) or new import
        if (prevById) {
          unindexActiveNote(prevById);
          updatedCount++;
          if (prevById.content !== resolvedIncoming.content || prevById.title !== resolvedIncoming.title) {
            await saveNoteVersionSnapshot(activeDb, prevById, 'pre-sync', false);
            dirtyVersionNoteIdsRef.current.delete(prevById.id);
            const pendingTimer = versionTimersRef.current.get(prevById.id);
            if (pendingTimer) {
              clearTimeout(pendingTimer);
              versionTimersRef.current.delete(prevById.id);
            }
          }
        } else {
          importedCount++;
        }

        noteStateMap.set(resolvedIncoming.id, resolvedIncoming);
        changedNoteIds.add(resolvedIncoming.id);
        indexActiveNote(resolvedIncoming);
        versionBaselineRef.current.set(resolvedIncoming.id, {
          title: resolvedIncoming.title,
          content: resolvedIncoming.content,
        });
        if (!firstKeptId) firstKeptId = resolvedIncoming.id;
      }

      if (activeDb && (changedNoteIds.size > 0 || deletedIds.size > 0)) {
        const tx = activeDb.transaction('notes', 'readwrite');
        for (const id of changedNoteIds) {
          const noteToPut = noteStateMap.get(id);
          if (noteToPut) await tx.store.put(noteToPut);
        }
        for (const id of deletedIds) {
          await tx.store.delete(id);
        }
        await tx.done;
      }

      let finalNotes = Array.from(noteStateMap.values());
      notesRef.current = finalNotes;
      setNotes(finalNotes);

      if (deletedIds.size > 0 || removedDuplicatesCount > 0) {
        const trashedOrDeletedIds = new Set<string>(deletedIds);
        for (const n of finalNotes) {
          if (isNoteTrashed(n) && changedNoteIds.has(n.id)) trashedOrDeletedIds.add(n.id);
        }
        if (trashedOrDeletedIds.size > 0) {
          setOpenTabs(prev => prev.filter(t => !trashedOrDeletedIds.has(t)));
        }
      }

      if (firstKeptId && !options?.skipAutoSwitchTab) {
        setActiveNoteId(firstKeptId);
        setOpenTabs(prev => (prev.includes(firstKeptId!) ? prev : [...prev, firstKeptId!]));
      }

      // Run background vault duplicate auto-cleaner if enabled
      if (autoCleanEnabled) {
        const cleanRes = await cleanVaultDuplicates({
          overrideNotes: finalNotes,
          suppressToast: true,
        });
        removedDuplicatesCount += cleanRes.removedCount;
      }

      if (options?.showToastOnClean || removedDuplicatesCount > 0) {
        if (removedDuplicatesCount > 0 && skippedCount > 0) {
          showToast(
            `Removed ${removedDuplicatesCount} duplicate note${removedDuplicatesCount === 1 ? '' : 's'} (${skippedCount} exact skipped)`
          );
        } else if (removedDuplicatesCount > 0) {
          showToast(
            `Removed ${removedDuplicatesCount} duplicate note${removedDuplicatesCount === 1 ? '' : 's'}`
          );
        } else if (skippedCount > 0) {
          showToast(
            `Skipped ${skippedCount} duplicate note${skippedCount === 1 ? '' : 's'} already in vault`,
            'info'
          );
        }
      }

      return { importedCount, updatedCount, skippedCount, removedDuplicatesCount, skippedItems };
    },
    [db, cleanVaultDuplicates, showToast]
  );

  const applyDriveBackupUpdates = useCallback(
    async (updates: DriveBackupUpdate[]) => {
      if (updates.length === 0) return;
      const updateMap = new Map(updates.map(u => [u.noteId, u]));
      const persisted: Note[] = [];
      const nextNotes = notesRef.current.map(n => {
        const meta = updateMap.get(n.id);
        if (!meta) return n;
        const next: Note = {
          ...n,
          driveBackupFileId: meta.driveBackupFileId,
          lastBackedUpAt: meta.lastBackedUpAt,
        };
        persisted.push(next);
        return next;
      });

      if (persisted.length === 0) return;
      notesRef.current = nextNotes;
      setNotes(nextNotes);

      const activeDb = dbRef.current || db;
      if (activeDb) {
        const tx = activeDb.transaction('notes', 'readwrite');
        for (const n of persisted) {
          await tx.store.put(n);
        }
        await tx.done;
      }
    },
    [db]
  );

  const backupNotesToDrive = useCallback(
    async (opts?: {
      tokenOverride?: string;
      silent?: boolean;
      onProgress?: (progress: SyncProgress) => void;
    }): Promise<{ backedUpCount: number; failedCount: number }> => {
      if (opts?.silent) {
        // 0. Mode & Visibility Guard: silent auto-push never runs in Pull mode or when hidden to system tray
        if (
          syncPausedRef.current ||
          getEffectiveSyncMode(syncConfigRef.current) !== 'push' ||
          (typeof document !== 'undefined' && document.hidden)
        ) {
          return { backedUpCount: 0, failedCount: 0 };
        }
        // 0b. Empty-Vault Protection: never run background backup on an empty active vault
        if (isActiveLocalVaultEmpty(notesRef.current)) {
          return { backedUpCount: 0, failedCount: 0 };
        }
        // 1. Circuit breaker: if in backoff window, do not run silent auto-backup
        if (Date.now() < driveBackupBackoffUntilRef.current) {
          return { backedUpCount: 0, failedCount: 0 };
        }
        // 2. Typing lock: NEVER run mid-keystroke! Wait for 5 seconds idle
        const typingIdle = Date.now() - lastKeystrokeTimeRef.current;
        if (typingIdle < 5000) {
          scheduleAutoDriveBackupRef.current();
          return { backedUpCount: 0, failedCount: 0 };
        }
      }

      const cfg = syncConfigRef.current;
      const profileId = activeProfileIdRef.current;
      const profileSlug = activeProfileRef.current.slug;
      const rootBackupFolder = resolveBackupRootFolderName(cfg);
      const profileRemotePath = resolveProfileRemoteBasePath(cfg, profileSlug);

      let token =
        opts?.tokenOverride?.trim() ||
        (await getValidGoogleAccessToken({
          profileId,
          requiredScope: 'backup',
          fallbackToken: cfg.gdriveAccessToken,
        }).catch(() => null)) ||
        getGoogleDriveAccessToken('backup', profileId);

      if (!token) {
        if (opts?.silent) {
          if (isGoogleDriveTokenExpired(profileId)) {
            setDriveSessionExpired(true);
            setDriveBackupError(GDRIVE_EXPIRED_MESSAGE);
          }
          // Background debounced auto-backup must never pop up OAuth UI spontaneously
          return { backedUpCount: 0, failedCount: 0 };
        }
        const currentUser = getCurrentUser();
        token = await fetchGoogleDriveToken(!currentUser, 'backup', profileId);
        setDriveSessionExpired(false);
      }

      const dirtyNotes = notesRef.current.filter(
        n =>
          !isNoteTrashed(n) &&
          !/(^|\/)\.[^/]+(\/|$)/i.test((n.notebook || '').replace(/\\/g, '/').trim()) &&
          (!n.driveBackupFileId || !n.lastBackedUpAt || n.updatedAt > n.lastBackedUpAt)
      );

      if (dirtyNotes.length === 0) {
        setDriveBackupError(null);
        setLastDriveBackupAt(Date.now());
        if (syncConfigRef.current.target === 'gdrive') {
          setPrimarySyncRuntime(prev => ({
            ...prev,
            status: 'up-to-date',
            progress: 100,
            current: 0,
            total: 0,
            lastSyncAt: Date.now(),
            error: undefined,
          }));
        }
        if (!opts?.silent) {
          setSyncProgress({
            active: false,
            phase: 'done',
            current: 0,
            total: 0,
            percentage: 100,
            message: `Drive Backup: All notes are already backed up in ${profileRemotePath}.`,
          });
          showToast('Drive Backup: Up to date', 'info');
        }
        return { backedUpCount: 0, failedCount: 0 };
      }

      setIsBackingUpDrive(true);
      if (syncConfigRef.current.target === 'gdrive') {
        setPrimarySyncRuntime(prev => ({
          ...prev,
          status: 'syncing',
          progress: 5,
          current: 0,
          total: dirtyNotes.length,
          error: undefined,
        }));
      }
      if (!opts?.silent) {
        setIsSyncing(true);
        setSyncProgress({
          active: true,
          phase: 'uploading',
          current: 0,
          total: dirtyNotes.length,
          percentage: 5,
          message: `Preparing backup of ${dirtyNotes.length} note(s) to ${profileRemotePath}...`,
        });
      }
      setDriveBackupError(null);

      try {
        let backupRootId =
          cfg.driveBackupProfileKey === profileRemotePath ? cfg.driveBackupFolderId : undefined;
        if (!backupRootId) {
          const resolved = await ensureProfileDriveBackupFolder(token, rootBackupFolder, profileSlug);
          backupRootId = resolved.profileFolderId;
          const nextCfg: SyncConfig = {
            ...syncConfigRef.current,
            rootBackupFolder,
            profileSlug,
            driveBackupFolderId: backupRootId,
            driveBackupProfileKey: profileRemotePath,
          };
          syncConfigRef.current = nextCfg;
          setSyncConfig(nextCfg);
          const activeDb = dbRef.current || db;
          if (activeDb) {
            await activeDb.put('config', nextCfg, 'syncConfig');
          }
        }

        const remoteManifest = await readDriveProfileManifest(token, backupRootId);
        await snapshotRemoteDriveManifestBeforePush(token, backupRootId, undefined, {
          profileId,
          profileSlug,
          rootBackupFolder,
        });

        const res = await backupNotesToGoogleDrive(
          token,
          notesRef.current,
          backupRootId,
          profileRemotePath,
          p => {
            if (syncConfigRef.current.target === 'gdrive') {
              setPrimarySyncRuntime(prev => ({
                ...prev,
                status: 'syncing',
                progress: Math.max(5, Math.min(99, p.percentage)),
                current: p.current,
                total: p.total,
                error: undefined,
              }));
            }
            if (!opts?.silent) {
              (opts?.onProgress || setSyncProgress)(p);
            }
          },
          remoteManifest?.parsed
        );

        // On success, reset circuit breaker
        driveBackupFailureCountRef.current = 0;
        driveBackupBackoffUntilRef.current = 0;

        if (res.backedUpNotes.length > 0) {
          await applyDriveBackupUpdates(res.backedUpNotes);
          const activeAfter = filterActiveSyncNotes(notesRef.current);
          await writeDriveProfileManifest(token, backupRootId, {
            profileId,
            profileSlug,
            rootBackupFolder,
            updatedAt: Date.now(),
            noteCount: activeAfter.length,
            files: activeAfter.map(n => ({
              id: n.id,
              title: n.title,
              notebook: n.notebook,
              updatedAt: n.updatedAt,
              rev: n.rev,
              driveBackupFileId: n.driveBackupFileId,
            })),
          });
          setLastDriveBackupAt(Date.now());
          showToast(
            `Backed up ${res.backedUpNotes.length} note${
              res.backedUpNotes.length === 1 ? '' : 's'
            } to ${profileRemotePath}`
          );
        } else if (res.failedCount === 0) {
          setLastDriveBackupAt(Date.now());
        }

        if (res.failedCount > 0) {
          setDriveBackupError(`${res.failedCount} note(s) failed to back up.`);
          if (syncConfigRef.current.target === 'gdrive') {
            setPrimarySyncRuntime(prev => ({
              ...prev,
              status: 'error',
              progress: 0,
              error: `${res.failedCount} note(s) failed to back up.`,
            }));
          }
        } else if (syncConfigRef.current.target === 'gdrive') {
          setPrimarySyncRuntime(prev => ({
            ...prev,
            status: 'up-to-date',
            progress: 100,
            current: 0,
            total: 0,
            lastSyncAt: Date.now(),
            error: undefined,
          }));
        }

        if (!opts?.silent) {
          setSyncProgress({
            active: false,
            phase: res.failedCount > 0 && res.backedUpNotes.length === 0 ? 'error' : 'done',
            current: res.backedUpNotes.length,
            total: res.backedUpNotes.length + res.failedCount,
            percentage: 100,
            message: `Drive Backup complete: ${res.backedUpNotes.length} backed up to ${profileRemotePath}${
              res.failedCount > 0 ? `, ${res.failedCount} failed` : ''
            }.`,
          });
        }

        return { backedUpCount: res.backedUpNotes.length, failedCount: res.failedCount };
      } catch (err) {
        const expired = isDriveAuthExpiredError(err);
        if (expired) {
          markGoogleDriveTokenExpired(profileId);
          setDriveSessionExpired(true);
        }
        const msg = expired
          ? GDRIVE_EXPIRED_MESSAGE
          : err instanceof Error
          ? err.message
          : 'Google Drive backup failed.';
        setDriveBackupError(msg);
        if (syncConfigRef.current.target === 'gdrive') {
          setPrimarySyncRuntime(prev => ({
            ...prev,
            status: 'error',
            progress: 0,
            error: msg,
          }));
        }

        // Circuit breaker: exponential backoff (30s, 60s, 120s, 240s, 480s, 900s max)
        driveBackupFailureCountRef.current += 1;
        const failures = driveBackupFailureCountRef.current;
        const isAuthError = expired || /401|unauthorized|permission denied|expired/i.test(msg);
        const backoffSec = isAuthError ? 1800 : Math.min(900, 30 * Math.pow(2, Math.min(failures - 1, 5)));
        driveBackupBackoffUntilRef.current = Date.now() + backoffSec * 1000;

        if (!opts?.silent) {
          setSyncProgress({
            active: false,
            phase: 'error',
            current: 0,
            total: 0,
            percentage: 0,
            message: msg,
          });
          throw err;
        }

        if (failures <= 3) {
          console.warn(`[Drive Backup] Background backup failed (${failures} consecutive):`, msg);
        }
        return { backedUpCount: 0, failedCount: dirtyNotes.length };
      } finally {
        setIsBackingUpDrive(false);
        if (!opts?.silent) {
          setIsSyncing(false);
        }
      }
    },
    [db, applyDriveBackupUpdates, showToast]
  );

  const backupToGoogleDrive = useCallback(
    async (tokenOverride?: string) => {
      driveBackupFailureCountRef.current = 0;
      driveBackupBackoffUntilRef.current = 0;
      return backupNotesToDrive({ tokenOverride, silent: false });
    },
    [backupNotesToDrive]
  );

  const createDatedDriveSnapshot = useCallback(
    async (tokenOverride?: string): Promise<{ snapshotFolderName: string; backedUpCount: number; failedCount: number }> => {
      const cfg = syncConfigRef.current;
      const profileId = activeProfileIdRef.current;
      const profileSlug = activeProfileRef.current.slug;
      const rootBackupFolder = resolveBackupRootFolderName(cfg);
      const profileRemotePath = resolveProfileRemoteBasePath(cfg, profileSlug);

      let token =
        tokenOverride?.trim() ||
        (await getValidGoogleAccessToken({
          profileId,
          requiredScope: 'backup',
          fallbackToken: cfg.gdriveAccessToken,
        }).catch(() => null)) ||
        getGoogleDriveAccessToken('backup', profileId);

      if (!token) {
        const currentUser = getCurrentUser();
        token = await fetchGoogleDriveToken(!currentUser, 'backup', profileId);
        setDriveSessionExpired(false);
      }

      setIsBackingUpDrive(true);
      setIsSyncing(true);
      setSyncProgress({
        active: true,
        phase: 'uploading',
        current: 0,
        total: notesRef.current.filter(n => !n.trash).length,
        percentage: 5,
        message: `Preparing dated snapshot folder in ${profileRemotePath}...`,
      });
      setDriveBackupError(null);

      try {
        let backupRootId =
          cfg.driveBackupProfileKey === profileRemotePath ? cfg.driveBackupFolderId : undefined;
        if (!backupRootId) {
          const resolved = await ensureProfileDriveBackupFolder(token, rootBackupFolder, profileSlug);
          backupRootId = resolved.profileFolderId;
          const nextCfg: SyncConfig = {
            ...syncConfigRef.current,
            rootBackupFolder,
            profileSlug,
            driveBackupFolderId: backupRootId,
            driveBackupProfileKey: profileRemotePath,
          };
          syncConfigRef.current = nextCfg;
          setSyncConfig(nextCfg);
          const activeDb = dbRef.current || db;
          if (activeDb) {
            await activeDb.put('config', nextCfg, 'syncConfig');
          }
        }

        const res = await backupDatedSnapshotToGoogleDrive(
          token,
          notesRef.current,
          backupRootId,
          (p) => setSyncProgress(p)
        );

        showToast(`Created dated snapshot folder "${res.snapshotFolderName}" with ${res.backedUpCount} notes.`);
        setSyncProgress({
          active: false,
          phase: 'done',
          current: res.backedUpCount,
          total: res.backedUpCount + res.failedCount,
          percentage: 100,
          message: `Snapshot complete: "${res.snapshotFolderName}" (${res.backedUpCount} backed up${res.failedCount > 0 ? `, ${res.failedCount} failed` : ''}).`,
        });

        return res;
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Google Drive snapshot backup failed.';
        setDriveBackupError(msg);
        setSyncProgress({
          active: false,
          phase: 'error',
          current: 0,
          total: 0,
          percentage: 0,
          message: msg,
        });
        throw err;
      } finally {
        setIsBackingUpDrive(false);
        setIsSyncing(false);
      }
    },
    [db, showToast]
  );

  const scheduleAutoDriveBackup = useCallback(() => {
    if (syncPausedRef.current) return;
    if (getEffectiveSyncMode(syncConfigRef.current) !== 'push') return;
    const blockedByTray = isHiddenToTrayRef.current
      ? !syncConfigRef.current.allowBackgroundSyncInTray
      : typeof document !== 'undefined' && document.hidden;
    if (blockedByTray) return;
    if (!syncConfigRef.current.autoBackupDriveEdits) return;
    if (isActiveLocalVaultEmpty(notesRef.current)) return;
    // Halt auto-retries if circuit breaker backoff window is active
    if (Date.now() < driveBackupBackoffUntilRef.current) {
      return;
    }
    if (autoDriveBackupTimerRef.current) {
      clearTimeout(autoDriveBackupTimerRef.current);
    }
    // Debounce 15 seconds after typing stops so backups run silently in the background
    autoDriveBackupTimerRef.current = setTimeout(() => {
      autoDriveBackupTimerRef.current = null;
      if (syncPausedRef.current) return;
      if (getEffectiveSyncMode(syncConfigRef.current) !== 'push') return;
      const timerBlockedByTray = isHiddenToTrayRef.current
        ? !syncConfigRef.current.allowBackgroundSyncInTray
        : typeof document !== 'undefined' && document.hidden;
      if (timerBlockedByTray) return;
      if (!syncConfigRef.current.autoBackupDriveEdits) return;
      if (isActiveLocalVaultEmpty(notesRef.current)) return;

      // Do not run if user typed within the last 5 seconds
      const idleTime = Date.now() - lastKeystrokeTimeRef.current;
      if (idleTime < 5000) {
        scheduleAutoDriveBackupRef.current();
        return;
      }
      if (Date.now() < driveBackupBackoffUntilRef.current) {
        return;
      }
      if (isSyncingRef.current || isBackingUpDriveRef.current) {
        scheduleAutoDriveBackupRef.current();
        return;
      }
      void backupNotesToDrive({ silent: true });
    }, 15_000);
  }, [backupNotesToDrive]);
  scheduleAutoDriveBackupRef.current = scheduleAutoDriveBackup;

  const setSyncPaused = useCallback(
    (paused: boolean, options?: { silent?: boolean }) => {
      setBackgroundSyncPaused(paused, activeProfileIdRef.current);
      syncPausedRef.current = paused;
      setSyncPausedState(paused);

      if (paused) {
        if (autoDriveBackupTimerRef.current) {
          clearTimeout(autoDriveBackupTimerRef.current);
          autoDriveBackupTimerRef.current = null;
        }
        if (!options?.silent) {
          showToast('Background sync paused (signed-in session preserved)', 'info');
        }
      } else {
        if (!options?.silent) {
          showToast('Background sync resumed');
        }
        if (syncConfigRef.current.autoBackupDriveEdits && !isActiveLocalVaultEmpty(notesRef.current)) {
          scheduleAutoDriveBackupRef.current();
        }
      }
    },
    [showToast]
  );

  const toggleSyncPaused = useCallback(() => {
    setSyncPaused(!syncPausedRef.current);
  }, [setSyncPaused]);

  const setSecondaryPaused = useCallback(
    (paused: boolean, options?: { silent?: boolean }) => {
      setSecondarySyncPaused(paused, activeProfileIdRef.current);
      secondarySyncPausedRef.current = paused;
      setSecondarySyncPausedState(paused);

      if (!options?.silent) {
        showToast(
          paused
            ? 'Secondary mirror sync paused'
            : 'Secondary mirror sync resumed',
          paused ? 'info' : 'success'
        );
      }
    },
    [showToast]
  );

  const toggleSecondarySyncPaused = useCallback(() => {
    setSecondaryPaused(!secondarySyncPausedRef.current);
  }, [setSecondaryPaused]);

  const createNote = useCallback(async (title = 'Untitled Note', notebook?: string, content = '', isTodo = false) => {
    const targetNotebook = notebook ?? (selectedNotebook || '');
    const now = Date.now();
    const contentHash = await computeNoteContentHash(content);
    const trimmedTitle = (title || '').trim();
    const resolvedTitle = !trimmedTitle
      ? isTodo
        ? 'Untitled To-do'
        : 'Untitled Note'
      : isTodo && title === 'Untitled Note'
      ? 'Untitled To-do'
      : title;
    const newNote: Note = {
      id: Math.random().toString(36).substring(2, 11),
      title: resolvedTitle,
      content,
      contentHash,
      notebook: targetNotebook,
      tags: [],
      pinned: false,
      trash: false,
      updatedAt: now,
      createdAt: now,
      rev: 1,
      isTodo,
      todoCompleted: false,
      todoDue: null,
      locked: false,
      history: [],
    };
    versionBaselineRef.current.set(newNote.id, { title: newNote.title, content: newNote.content });
    await saveNoteToDb(newNote);
    setActiveNoteId(newNote.id);
    if (!openTabs.includes(newNote.id)) {
      setOpenTabs(prev => [...prev, newNote.id]);
    }
    const normTitle = resolvedTitle.trim().toLowerCase();
    if (
      typeof window !== 'undefined' &&
      (normTitle === 'untitled note' || (isTodo && normTitle === 'untitled to-do'))
    ) {
      window.dispatchEvent(
        new CustomEvent('notenotes:focus-note-title', {
          detail: { noteId: newNote.id },
        })
      );
    }
    if (syncConfigRef.current.autoBackupDriveEdits) {
      scheduleAutoDriveBackup();
    }
    return newNote;
  }, [openTabs, saveNoteToDb, selectedNotebook, scheduleAutoDriveBackup]);

  const normalizeNotebookPath = (raw: string) =>
    raw
      .split('/')
      .map(s => s.trim())
      .filter(Boolean)
      .join('/');

  const registerFoldersBatch = useCallback(async (folders: string[]) => {
    const cleaned = folders.map(normalizeNotebookPath).filter(Boolean);
    if (cleaned.length === 0) return;

    setCustomNotebooks(prev => {
      const next = Array.from(new Set([...prev, ...cleaned])).sort();
      const activeDb = dbRef.current || db;
      if (activeDb) {
        void activeDb.put('config', next, 'customNotebooks');
      }
      return next;
    });
  }, [db]);

  const createNotebook = useCallback(async (rawPath: string) => {
    const cleanPath = normalizeNotebookPath(rawPath);
    if (!cleanPath) return;
    setCustomNotebooks(prev => {
      const next = Array.from(new Set([...prev, cleanPath])).sort();
      const activeDb = dbRef.current || db;
      if (activeDb) {
        void activeDb.put('config', next, 'customNotebooks');
      }
      return next;
    });
    setSelectedNotebook(cleanPath);
    setViewFilter('all');
    setSelectedTag(null);
  }, [db]);

  const renameNotebook = useCallback(async (oldPath: string, rawNewPath: string) => {
    const cleanOld = normalizeNotebookPath(oldPath);
    const cleanNew = normalizeNotebookPath(rawNewPath);
    if (!cleanOld || !cleanNew || cleanOld === cleanNew) return;

    const replacePrefix = (nb: string) => {
      if (nb === cleanOld) return cleanNew;
      if (nb.startsWith(cleanOld + '/')) return cleanNew + nb.slice(cleanOld.length);
      return nb;
    };

    setCustomNotebooks(prev => {
      const next = Array.from(new Set(prev.map(replacePrefix))).sort();
      const activeDb = dbRef.current || db;
      if (activeDb) {
        void activeDb.put('config', next, 'customNotebooks');
      }
      return next;
    });

    const affected = notesRef.current.filter(n => n.notebook === cleanOld || n.notebook.startsWith(cleanOld + '/'));
    const activeDb = dbRef.current || db;
    if (affected.length > 0 && activeDb) {
      const tx = activeDb.transaction('notes', 'readwrite');
      const updatedMap = new Map<string, Note>();
      for (const n of affected) {
        const updated = { ...n, notebook: replacePrefix(n.notebook), updatedAt: Date.now(), rev: n.rev + 1 };
        await tx.store.put(updated);
        updatedMap.set(updated.id, updated);
      }
      await tx.done;
      setNotes(prev => prev.map(n => updatedMap.get(n.id) || n));
    }

    if (selectedNotebook && (selectedNotebook === cleanOld || selectedNotebook.startsWith(cleanOld + '/'))) {
      setSelectedNotebook(replacePrefix(selectedNotebook));
    } else {
      const savedLast = readLastNotebookForProfile(activeProfileIdRef.current);
      if (savedLast && (savedLast === cleanOld || savedLast.startsWith(cleanOld + '/'))) {
        const nextSaved = replacePrefix(savedLast);
        writeLastNotebookForProfile(activeProfileIdRef.current, nextSaved);
        setLastNotebookForProfile(nextSaved);
      }
    }
  }, [db, selectedNotebook, setSelectedNotebook]);

  const deleteNotebook = useCallback(async (rawPath: string) => {
    const cleanPath = normalizeNotebookPath(rawPath);
    if (!cleanPath) return;

    const isInSubtree = (nb: string) => nb === cleanPath || nb.startsWith(cleanPath + '/');

    setCustomNotebooks(prev => {
      const next = prev.filter(nb => !isInSubtree(nb));
      const activeDb = dbRef.current || db;
      if (activeDb) {
        void activeDb.put('config', next, 'customNotebooks');
      }
      return next;
    });

    const affected = notesRef.current.filter(n => isInSubtree(n.notebook));
    const activeDb = dbRef.current || db;
    if (affected.length > 0 && activeDb) {
      const tx = activeDb.transaction('notes', 'readwrite');
      const updatedMap = new Map<string, Note>();
      for (const n of affected) {
        const updated = { ...n, notebook: '', updatedAt: Date.now(), rev: n.rev + 1 };
        await tx.store.put(updated);
        updatedMap.set(updated.id, updated);
      }
      await tx.done;
      setNotes(prev => prev.map(n => updatedMap.get(n.id) || n));
    }

    if (selectedNotebook && isInSubtree(selectedNotebook)) {
      setSelectedNotebookRaw(null);
    }
    const savedLast = readLastNotebookForProfile(activeProfileIdRef.current);
    if (savedLast && isInSubtree(savedLast)) {
      writeLastNotebookForProfile(activeProfileIdRef.current, null);
      setLastNotebookForProfile(null);
    }
  }, [db, selectedNotebook]);

  const moveFolder = useCallback(
    async (folderId: string, targetParentId: string | null): Promise<void> => {
      const cleanSource = normalizeNotebookPath(folderId);
      if (!cleanSource) return;

      const cleanTargetParent = targetParentId ? normalizeNotebookPath(targetParentId) : '';

      if (isDescendantOrSelf(cleanSource, cleanTargetParent || null)) {
        showToast('Cannot move a folder into itself or one of its subfolders.', 'info');
        return;
      }

      const leafName = cleanSource.split('/').filter(Boolean).pop() || cleanSource;
      const newRootPath = cleanTargetParent ? `${cleanTargetParent}/${leafName}` : leafName;

      if (newRootPath === cleanSource) {
        showToast(
          `"${leafName}" is already in ${cleanTargetParent || 'Vault Root'}`,
          'info'
        );
        return;
      }

      const replacePrefix = (nb: string): string => {
        const cleanNb = normalizeNotebookPath(nb);
        if (!cleanNb) return '';
        if (cleanNb === cleanSource) return newRootPath;
        if (cleanNb.startsWith(`${cleanSource}/`)) {
          return `${newRootPath}${cleanNb.slice(cleanSource.length)}`;
        }
        return cleanNb;
      };

      const isInSubtree = (nb: string): boolean => {
        const cleanNb = normalizeNotebookPath(nb);
        return cleanNb === cleanSource || cleanNb.startsWith(`${cleanSource}/`);
      };

      const now = Date.now();
      const activeDb = dbRef.current || db;

      const nextFoldersSet = new Set<string>();
      for (const nb of customNotebooksRef.current) {
        const mapped = replacePrefix(nb);
        if (mapped) nextFoldersSet.add(mapped);
      }

      // Preserve any descendant subfolder paths present only on notes, plus target parent ancestors & newRootPath
      const addPathWithAncestors = (path: string) => {
        const parts = path.split('/').filter(Boolean);
        let acc = '';
        for (const part of parts) {
          acc = acc ? `${acc}/${part}` : part;
          nextFoldersSet.add(acc);
        }
      };
      addPathWithAncestors(newRootPath);

      const updatedNotesMap = new Map<string, Note>();
      const nextNotes = notesRef.current.map(n => {
        const cleanNb = normalizeNotebookPath(n.notebook || '');
        if (!cleanNb || !isInSubtree(cleanNb)) return n;
        const mappedNb = replacePrefix(cleanNb);
        addPathWithAncestors(mappedNb);
        const updated: Note = {
          ...n,
          notebook: mappedNb,
          updatedAt: now,
          rev: n.rev + 1,
        };
        updatedNotesMap.set(updated.id, updated);
        return updated;
      });

      const nextCustomNotebooks = Array.from(nextFoldersSet).sort();
      customNotebooksRef.current = nextCustomNotebooks;
      setCustomNotebooks(nextCustomNotebooks);

      if (updatedNotesMap.size > 0) {
        notesRef.current = nextNotes;
        setNotes(nextNotes);
      }

      if (activeDb) {
        await activeDb.put('config', nextCustomNotebooks, 'customNotebooks');
        if (updatedNotesMap.size > 0) {
          const tx = activeDb.transaction('notes', 'readwrite');
          for (const updated of updatedNotesMap.values()) {
            await tx.store.put(updated);
          }
          await tx.done;
        }
      }

      const currentSelected = selectedNotebookRef.current;
      if (currentSelected && isInSubtree(currentSelected)) {
        setSelectedNotebook(replacePrefix(currentSelected));
      } else {
        const savedLast = readLastNotebookForProfile(activeProfileIdRef.current);
        if (savedLast && isInSubtree(savedLast)) {
          const nextSaved = replacePrefix(savedLast);
          writeLastNotebookForProfile(activeProfileIdRef.current, nextSaved);
          setLastNotebookForProfile(nextSaved);
        }
      }

      // Mark sync runtimes dirty for outward Push (Local -> Cloud)
      setPrimarySyncRuntime(prev =>
        prev.status === 'up-to-date' ? { ...prev, status: 'idle' } : prev
      );
      setSecondarySyncRuntime(prev =>
        prev.status === 'up-to-date' ? { ...prev, status: 'idle' } : prev
      );

      if (
        syncConfigRef.current.autoBackupDriveEdits &&
        Array.from(updatedNotesMap.values()).some(n => !isNoteTrashed(n))
      ) {
        scheduleAutoDriveBackup();
      }

      const destLabel = cleanTargetParent || 'Vault Root';
      showToast(`Moved folder "${leafName}" to ${destLabel}`);
    },
    [db, scheduleAutoDriveBackup, setSelectedNotebook, showToast]
  );

  const flushEditSnapshotIfDirty = useCallback((noteId: string) => {
    const existingTimer = versionTimersRef.current.get(noteId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      versionTimersRef.current.delete(noteId);
    }

    if (!dirtyVersionNoteIdsRef.current.has(noteId)) return;
    dirtyVersionNoteIdsRef.current.delete(noteId);

    const latest = notesRef.current.find(n => n.id === noteId);
    if (!latest) return;

    const baseline = versionBaselineRef.current.get(noteId);
    if (baseline && baseline.title === latest.title && baseline.content === latest.content) {
      return;
    }

    versionBaselineRef.current.set(noteId, {
      title: latest.title,
      content: latest.content,
    });
    void saveNoteVersionSnapshot(dbRef.current, latest, 'auto', false);
  }, []);

  // Automatically trigger an auto snapshot in background when switching to another note after edits
  useEffect(() => {
    const prevId = prevActiveNoteIdRef.current;
    if (prevId && prevId !== activeNoteId) {
      flushEditSnapshotIfDirty(prevId);
    }
    prevActiveNoteIdRef.current = activeNoteId;
  }, [activeNoteId, flushEditSnapshotIfDirty]);

  const scheduleAutoVersionSnapshot = useCallback((updatedNote: Note) => {
    dirtyVersionNoteIdsRef.current.add(updatedNote.id);

    const existingTimer = versionTimersRef.current.get(updatedNote.id);
    if (existingTimer) {
      clearTimeout(existingTimer);
    }

    const timer = setTimeout(() => {
      versionTimersRef.current.delete(updatedNote.id);
      const latest = notesRef.current.find(n => n.id === updatedNote.id);
      if (!latest) return;
      const currentBase = versionBaselineRef.current.get(updatedNote.id) || {
        title: '',
        content: '',
      };
      const delta =
        countChangedChars(currentBase.content, latest.content) +
        countChangedChars(currentBase.title, latest.title);

      if (delta < AUTO_SNAPSHOT_CHAR_THRESHOLD) {
        return;
      }

      dirtyVersionNoteIdsRef.current.delete(updatedNote.id);
      versionBaselineRef.current.set(latest.id, {
        title: latest.title,
        content: latest.content,
      });
      void saveNoteVersionSnapshot(dbRef.current, latest, 'auto', false);
    }, AUTO_SNAPSHOT_DEBOUNCE_MS);

    versionTimersRef.current.set(updatedNote.id, timer);
  }, []);

  const updateNote = useCallback(async (id: string, updates: Partial<Note>) => {
    const note = notesRef.current.find(n => n.id === id);
    if (!note) return;

    if (!versionBaselineRef.current.has(id)) {
      versionBaselineRef.current.set(id, { title: note.title, content: note.content });
    }

    const now = Date.now();
    const contentChanged = typeof updates.content === 'string' && updates.content !== note.content;
    const shouldApplyAutoTitle =
      typeof updates.content === 'string' &&
      updates.title === undefined &&
      isDefaultUntitledTitle(note.title, note.isTodo);
    const autoDerivedTitle = shouldApplyAutoTitle
      ? resolveFallbackNoteTitle(note.title, {
          isTodo: note.isTodo,
          previousTitle: note.title,
          content: updates.content,
        })
      : undefined;
    const didAutoDeriveTitle =
      typeof autoDerivedTitle === 'string' && autoDerivedTitle !== note.title;
    const wasTrashed = isNoteTrashed(note);
    const isMovingToTrash =
      !wasTrashed && (updates.trash === true || updates.isTrashed === true || updates.deletedAt != null);
    const isRestoringFromTrash =
      wasTrashed && (updates.trash === false || updates.isTrashed === false);
    const updated: Note = {
      ...note,
      ...updates,
      ...(didAutoDeriveTitle ? { title: autoDerivedTitle } : {}),
      ...(isMovingToTrash
        ? { trash: true, isTrashed: true, deletedAt: updates.deletedAt ?? now }
        : {}),
      ...(isRestoringFromTrash
        ? {
            trash: false,
            isTrashed: false,
            deletedAt: null,
            driveBackupFileId: undefined,
            lastBackedUpAt: undefined,
          }
        : {}),
      contentHash: contentChanged ? undefined : note.contentHash,
      createdAt: note.createdAt || note.updatedAt,
      updatedAt: now,
      rev: note.rev + 1,
    };

    await saveNoteToDb(updated);

    if (typeof updates.content === 'string') {
      const targetContent = updates.content;
      const existingHashTimer = contentHashTimersRef.current.get(id);
      if (existingHashTimer) clearTimeout(existingHashTimer);
      contentHashTimersRef.current.set(
        id,
        setTimeout(() => {
          contentHashTimersRef.current.delete(id);
          void (async () => {
            const hash = await computeNoteContentHash(targetContent);
            const current = notesRef.current.find(n => n.id === id);
            if (!current || current.content !== targetContent) return;
            const hashedNote: Note = { ...current, contentHash: hash };
            setNotes(prev => prev.map(n => (n.id === id && n.content === targetContent ? hashedNote : n)));
            const activeDb = dbRef.current || db;
            if (activeDb) {
              await activeDb.put('notes', hashedNote);
            }
          })();
        }, 350)
      );
    }

    if (typeof updates.content === 'string' || typeof updates.title === 'string') {
      scheduleAutoVersionSnapshot(updated);
    }

    if (
      syncConfigRef.current.autoBackupDriveEdits &&
      !isNoteTrashed(updated) &&
      (isRestoringFromTrash ||
        typeof updates.content === 'string' ||
        typeof updates.title === 'string' ||
        typeof updates.notebook === 'string' ||
        Array.isArray(updates.tags) ||
        typeof updates.pinned === 'boolean' ||
        typeof updates.isTodo === 'boolean' ||
        typeof updates.todoCompleted === 'boolean')
    ) {
      scheduleAutoDriveBackup();
    }
  }, [db, saveNoteToDb, scheduleAutoVersionSnapshot, scheduleAutoDriveBackup]);

  const deleteNote = useCallback(async (id: string, permanent = false) => {
    const activeDb = dbRef.current || db;
    const note = notesRef.current.find(n => n.id === id);
    if (!note) return;

    if (permanent || isNoteTrashed(note)) {
      if (activeDb) {
        await activeDb.delete('notes', id);
      }
      setNotes(prev => prev.filter(n => n.id !== id));
      setOpenTabs(prev => prev.filter(t => t !== id));
      if (activeNoteId === id) {
        const remaining = notesRef.current.filter(n => n.id !== id);
        if (remaining.length > 0) setActiveNoteIdRaw(remaining[0].id);
      }
    } else {
      await updateNote(id, { trash: true, isTrashed: true, deletedAt: Date.now() });
    }
  }, [db, activeNoteId, updateNote]);

  const restoreNote = useCallback(async (id: string) => {
    await updateNote(id, { trash: false, isTrashed: false, deletedAt: null });
  }, [updateNote]);

  const trashNotesBatch = useCallback(async (ids: string[]) => {
    const idSet = new Set(ids);
    if (idSet.size === 0) return;

    const now = Date.now();
    const updatedNotes: Note[] = [];
    const nextNotes = notesRef.current.map(n => {
      if (!idSet.has(n.id) || isNoteTrashed(n)) return n;
      const next: Note = {
        ...n,
        trash: true,
        isTrashed: true,
        deletedAt: now,
        updatedAt: now,
        rev: n.rev + 1,
      };
      updatedNotes.push(next);
      return next;
    });

    if (updatedNotes.length === 0) return;
    setNotes(nextNotes);

    const activeDb = dbRef.current || db;
    if (activeDb) {
      const tx = activeDb.transaction('notes', 'readwrite');
      for (const n of updatedNotes) {
        await tx.store.put(n);
      }
      await tx.done;
    }

    setOpenTabs(prev => prev.filter(t => !idSet.has(t)));
    if (idSet.has(activeNoteIdRef.current)) {
      const nextActive = nextNotes.find(n => !isNoteTrashed(n)) || nextNotes[0];
      setActiveNoteIdRaw(nextActive ? nextActive.id : '');
    }
  }, [db]);

  const moveNotesBatch = useCallback(async (ids: string[], rawTargetNotebook: string): Promise<number> => {
    const idSet = new Set(ids.filter(Boolean));
    if (idSet.size === 0) return 0;

    const cleanTarget = rawTargetNotebook
      .split('/')
      .map(s => s.trim())
      .filter(Boolean)
      .join('/');

    const now = Date.now();
    const updatedNotes: Note[] = [];
    const nextNotes = notesRef.current.map(n => {
      if (!idSet.has(n.id)) return n;
      const currentNb = (n.notebook || '').trim();
      if (currentNb === cleanTarget) return n;
      const next: Note = {
        ...n,
        notebook: cleanTarget,
        updatedAt: now,
        rev: n.rev + 1,
      };
      updatedNotes.push(next);
      return next;
    });

    const activeDb = dbRef.current || db;

    // Ensure target folder path and its ancestors exist in customNotebooks if non-empty
    if (cleanTarget) {
      const parts = cleanTarget.split('/').filter(Boolean);
      const nextNotebooksSet = new Set<string>(customNotebooksRef.current);
      let acc = '';
      let addedFolder = false;
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        if (!nextNotebooksSet.has(acc)) {
          nextNotebooksSet.add(acc);
          addedFolder = true;
        }
      }
      if (addedFolder) {
        const nextList: string[] = Array.from(nextNotebooksSet).sort();
        customNotebooksRef.current = nextList;
        setCustomNotebooks(nextList);
        if (activeDb) {
          await activeDb.put('config', nextList, 'customNotebooks');
        }
      }
    }

    if (updatedNotes.length === 0) {
      showToast(
        cleanTarget
          ? `Already in "${cleanTarget}"`
          : 'Already in All Notes (Root)',
        'info'
      );
      return 0;
    }

    notesRef.current = nextNotes;
    setNotes(nextNotes);

    if (activeDb) {
      const tx = activeDb.transaction('notes', 'readwrite');
      for (const n of updatedNotes) {
        await tx.store.put(n);
      }
      await tx.done;
    }

    if (syncConfigRef.current.autoBackupDriveEdits && updatedNotes.some(n => !isNoteTrashed(n))) {
      scheduleAutoDriveBackup();
    }

    const destLabel = cleanTarget || 'All Notes (Root)';
    if (updatedNotes.length === 1) {
      showToast(`Moved "${updatedNotes[0].title || 'Untitled'}" to ${destLabel}`);
    } else {
      showToast(`Moved ${updatedNotes.length} notes to ${destLabel}`);
    }

    return updatedNotes.length;
  }, [db, scheduleAutoDriveBackup, showToast]);

  const emptyTrash = useCallback(async (): Promise<number> => {
    const trashedNotes = notesRef.current.filter(n => isNoteTrashed(n));
    if (trashedNotes.length === 0) {
      showToast('Trash is already empty', 'info');
      return 0;
    }

    const trashedIdSet = new Set(trashedNotes.map(n => n.id));
    for (const id of trashedIdSet) {
      const vTimer = versionTimersRef.current.get(id);
      if (vTimer) {
        clearTimeout(vTimer);
        versionTimersRef.current.delete(id);
      }
      const hTimer = contentHashTimersRef.current.get(id);
      if (hTimer) {
        clearTimeout(hTimer);
        contentHashTimersRef.current.delete(id);
      }
      dirtyVersionNoteIdsRef.current.delete(id);
      versionBaselineRef.current.delete(id);
    }

    const activeDb = dbRef.current || db;
    if (activeDb) {
      const tx = activeDb.transaction(['notes', 'note_versions'], 'readwrite');
      const notesStore = tx.objectStore('notes');
      const versionsStore = tx.objectStore('note_versions');
      const versionsIndex = versionsStore.index('by_noteId');

      for (const id of trashedIdSet) {
        await notesStore.delete(id);
        const versionKeys = await versionsIndex.getAllKeys(id);
        for (const vKey of versionKeys) {
          await versionsStore.delete(vKey);
        }
      }
      await tx.done;
    }

    const remaining = notesRef.current.filter(n => !trashedIdSet.has(n.id));
    setNotes(remaining);
    setOpenTabs(prev => prev.filter(t => !trashedIdSet.has(t)));
    if (trashedIdSet.has(activeNoteIdRef.current)) {
      const nextActive = remaining.find(n => !isNoteTrashed(n)) || remaining[0];
      setActiveNoteIdRaw(nextActive ? nextActive.id : '');
    }

    showToast(
      `Emptied Trash (permanently deleted ${trashedNotes.length} note${
        trashedNotes.length === 1 ? '' : 's'
      })`
    );
    return trashedNotes.length;
  }, [db, showToast]);

  const mergeDuplicateNotes = useCallback(async (keepId: string, trashIds: string[], mergedUpdates: Partial<Note>) => {
    const trashSet = new Set(trashIds.filter(id => id !== keepId));
    const now = Date.now();
    const toPersist: Note[] = [];

    const existingPrimary = notesRef.current.find(n => n.id === keepId);
    if (existingPrimary) {
      await saveNoteVersionSnapshot(dbRef.current || db, existingPrimary, 'manual', false);
    }

    setNotes(prev =>
      prev.map(n => {
        if (n.id === keepId) {
          const next: Note = {
            ...n,
            ...mergedUpdates,
            trash: false,
            isTrashed: false,
            deletedAt: null,
            updatedAt: now,
            rev: n.rev + 1,
          };
          toPersist.push(next);
          versionBaselineRef.current.set(next.id, { title: next.title, content: next.content });
          return next;
        }
        if (trashSet.has(n.id) && !isNoteTrashed(n)) {
          const next: Note = {
            ...n,
            trash: true,
            isTrashed: true,
            deletedAt: now,
            updatedAt: now,
            rev: n.rev + 1,
          };
          toPersist.push(next);
          return next;
        }
        return n;
      })
    );

    const activeDb = dbRef.current || db;
    if (activeDb && toPersist.length > 0) {
      const tx = activeDb.transaction('notes', 'readwrite');
      for (const n of toPersist) {
        await tx.store.put(n);
      }
      await tx.done;
    }

    if (trashSet.size > 0) {
      setOpenTabs(prev => prev.filter(t => !trashSet.has(t)));
      setActiveNoteId(keepId);
    }
  }, [db]);

  const togglePin = useCallback(async (id: string) => {
    const note = notesRef.current.find(n => n.id === id);
    if (note) {
      await updateNote(id, { pinned: !note.pinned });
    }
  }, [updateNote]);

  const toggleTodoType = useCallback(async (id: string) => {
    const note = notesRef.current.find(n => n.id === id);
    if (note) {
      await updateNote(id, { isTodo: !note.isTodo, todoCompleted: false });
    }
  }, [updateNote]);

  const toggleTodoCompleted = useCallback(async (id: string) => {
    const note = notesRef.current.find(n => n.id === id);
    if (note) {
      await updateNote(id, { isTodo: true, todoCompleted: !note.todoCompleted });
    }
  }, [updateNote]);

  const toggleLockNote = useCallback(async (id: string) => {
    const note = notesRef.current.find(n => n.id === id);
    if (note) {
      await updateNote(id, { locked: !note.locked });
    }
  }, [updateNote]);

  const duplicateNote = useCallback(async (id: string) => {
    const note = notesRef.current.find(n => n.id === id);
    if (!note) return;
    const now = Date.now();
    const copy: Note = {
      ...note,
      id: Math.random().toString(36).substring(2, 11),
      title: `${note.title} (Copy)`,
      createdAt: now,
      updatedAt: now,
      rev: 1,
      history: [],
    };
    versionBaselineRef.current.set(copy.id, { title: copy.title, content: copy.content });
    await saveNoteToDb(copy);
    setActiveNoteId(copy.id);
    setOpenTabs(prev => [...prev, copy.id]);
    return copy;
  }, [saveNoteToDb]);

  const loadNoteVersions = useCallback(async (noteId: string): Promise<NoteVersion[]> => {
    return listNoteVersions(dbRef.current || db, noteId);
  }, [db]);

  const saveRevisionSnapshot = useCallback(async (id: string): Promise<NoteVersion | null> => {
    const note = notesRef.current.find(n => n.id === id);
    if (!note) return null;
    dirtyVersionNoteIdsRef.current.delete(id);
    const saved = await saveNoteVersionSnapshot(dbRef.current || db, note, 'manual', false);
    versionBaselineRef.current.set(note.id, { title: note.title, content: note.content });
    return saved;
  }, [db]);

  const togglePinVersion = useCallback(async (noteId: string, versionId: string, isPinned: boolean) => {
    await toggleVersionMilestonePin(dbRef.current || db, noteId, versionId, isPinned);
  }, [db]);

  const restoreNoteVersion = useCallback(async (id: string, version: NoteVersion) => {
    const note = notesRef.current.find(n => n.id === id);
    if (!note) return;
    // Save current state before restoring so no edits are lost
    dirtyVersionNoteIdsRef.current.delete(id);
    await saveNoteVersionSnapshot(dbRef.current || db, note, 'restore', false);
    versionBaselineRef.current.set(id, { title: version.title, content: version.body });
    await updateNote(id, { title: version.title, content: version.body });
  }, [db, updateNote]);

  const restoreRevision = useCallback(async (id: string, rev: number) => {
    const note = notesRef.current.find(n => n.id === id);
    const snap = note?.history?.find(h => h.rev === rev);
    if (!note || !snap) return;
    dirtyVersionNoteIdsRef.current.delete(id);
    await saveNoteVersionSnapshot(dbRef.current || db, note, 'restore', false);
    versionBaselineRef.current.set(id, { title: snap.title, content: snap.content });
    await updateNote(id, { title: snap.title, content: snap.content });
  }, [db, updateNote]);

  const importMarkdownFiles = useCallback(async (fileList: FileList) => {
    const files = Array.from(fileList);
    if (files.length === 0) return 0;
    const targetNb = selectedNotebook || '';
    setIsSyncing(true);
    setSyncProgress({
      active: true,
      phase: 'importing',
      stage: `Importing notes (0 / ${files.length})…`,
      current: 0,
      total: files.length,
      percentage: 5,
      message: `Reading ${files.length} local file(s)…`,
    });

    try {
      const imported: Note[] = [];
      for (let i = 0; i < files.length; i++) {
        const file = files[i];
        const lower = file.name.toLowerCase();
        if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) {
          const text = await file.text();
          const baseTitle = file.name.replace(/\.(md|markdown|txt)$/i, '');
          imported.push(
            parseMarkdownToNote(text, baseTitle, targetNb, 'local', file.lastModified, {
              preserveNotebook: true,
            })
          );
        }
        if (i % 18 === 0 || i === files.length - 1) {
          setSyncProgress({
            active: true,
            phase: 'importing',
            stage: `Importing notes (${i + 1} / ${files.length})…`,
            current: i + 1,
            total: files.length,
            percentage: Math.round(((i + 1) / files.length) * 85),
            message: `Importing (${i + 1}/${files.length}): ${file.name}`,
          });
          if (i > 0 && i % 18 === 0) {
            await new Promise<void>(resolve => setTimeout(resolve, 0));
          }
        }
      }

      if (imported.length === 0) {
        throw new Error('No .md or .txt files found in selection.');
      }

      const res = await importNotesBatch(imported, {
        source: 'local',
        showToastOnClean: true,
        onProgress: (cur, tot, message) => {
          setSyncProgress({
            active: true,
            phase: 'importing',
            stage: 'Saving to vault…',
            current: cur,
            total: tot,
            percentage: Math.min(99, 85 + Math.round((cur / Math.max(1, tot)) * 14)),
            message,
          });
        },
      });
      const totalSaved = res.importedCount + res.updatedCount;
      setSyncProgress({
        active: false,
        phase: 'done',
        stage: 'Import complete',
        current: imported.length,
        total: imported.length,
        percentage: 100,
        message: `Imported ${res.importedCount} new, ${res.updatedCount} updated note(s) into "${targetNb}".`,
      });
      showToast(`Imported ${totalSaved} note${totalSaved === 1 ? '' : 's'} into ${targetNb}`);
      return totalSaved;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to import local Markdown files.';
      setSyncProgress({
        active: false,
        phase: 'error',
        stage: 'Import failed',
        current: 0,
        total: files.length,
        percentage: 0,
        message: msg,
      });
      showToast(msg, 'info');
      return 0;
    } finally {
      setIsSyncing(false);
    }
  }, [selectedNotebook, importNotesBatch, showToast]);

  const importFromOtherApps = useCallback(
    async (
      files: FileList | File[],
      sourceApp: ImportSourceApp,
      rootNotebook?: string,
      options?: ImportAppsOptions
    ): Promise<MultiAppImportResult> => {
      setIsSyncing(true);
      try {
        const res = await importNotesFromOtherApps(
          files,
          sourceApp,
          rootNotebook,
          progress => {
            setSyncProgress(progress);
          },
          options
        );
        if (res.folders.length > 0) {
          await registerFoldersBatch(res.folders);
        }
        let importedCount = 0;
        let updatedCount = 0;
        let skippedCount = res.skippedCount;
        if (res.notes.length > 0) {
          const batchCounts = await importNotesBatch(res.notes, {
            source: 'app',
            showToastOnClean: true,
            onProgress: (cur, tot, message) => {
              setSyncProgress({
                active: true,
                phase: 'importing',
                stage: 'Saving to vault…',
                current: cur,
                total: tot,
                percentage: Math.min(99, 85 + Math.round((cur / Math.max(1, tot)) * 14)),
                message,
              });
            },
          });
          importedCount = batchCounts.importedCount;
          updatedCount = batchCounts.updatedCount;
          skippedCount += batchCounts.skippedCount;
          setSelectedNotebook(res.folders[0] || null);
          setViewFilter('all');
          setSelectedTag(null);
        }
        setSyncProgress({
          active: false,
          phase: 'done',
          stage: 'Import complete',
          current: res.notes.length,
          total: res.notes.length,
          percentage: 100,
          message: `Completed: ${importedCount} new, ${updatedCount} updated across ${res.folders.length} folder(s)${
            res.imagesImported > 0 ? `, ${res.imagesImported} image(s) synced` : ''
          }${skippedCount > 0 ? `, ${skippedCount} skipped` : ''}.`,
        });
        return {
          ...res,
          skippedCount,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Failed to import notes from selected archive or folder.';
        setSyncProgress({
          active: false,
          phase: 'error',
          stage: 'Import failed',
          current: 0,
          total: 0,
          percentage: 0,
          message: msg,
        });
        throw err;
      } finally {
        setIsSyncing(false);
      }
    },
    [registerFoldersBatch, importNotesBatch]
  );

  const exportSingleNoteMarkdown = useCallback((note: Note) => {
    const fm = [
      '---',
      `title: "${note.title}"`,
      `notebook: "${note.notebook}"`,
      `tags: [${note.tags.map(t => `"${t}"`).join(', ')}]`,
      `pinned: ${note.pinned}`,
      ...(note.isTodo ? [`is_todo: true`, `todo_completed: ${Boolean(note.todoCompleted)}`] : []),
      ...(note.author ? [`author: "${note.author}"`] : []),
      ...(note.sourceUrl ? [`source_url: "${note.sourceUrl}"`] : []),
      `updatedAt: ${note.updatedAt}`,
      `rev: ${note.rev}`,
      '---',
      '',
    ].join('\n');
    const blob = new Blob([fm + note.content], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(note.title || 'untitled').replace(/[^a-z0-9\-_ ]/gi, '_')}.md`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const exportSingleNoteHtml = useCallback((note: Note) => {
    const esc = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${esc(note.title)}</title><style>body{font-family:system-ui,-apple-system,sans-serif;max-width:760px;margin:40px auto;padding:0 20px;line-height:1.6;color:#18181b}pre{background:#f4f4f5;padding:16px;border-radius:8px;overflow:auto;white-space:pre-wrap}</style></head><body><h1>${esc(note.title)}</h1><p><small>Notebook: ${esc(note.notebook)} · Updated: ${new Date(note.updatedAt).toLocaleString()}</small></p><pre>${esc(note.content)}</pre></body></html>`;
    const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(note.title || 'untitled').replace(/[^a-z0-9\-_ ]/gi, '_')}.html`;
    a.click();
    URL.revokeObjectURL(url);
  }, []);

  const updateEditorPrefs = useCallback(async (next: EditorPreferences) => {
    setEditorPrefs(next);
    const activeDb = dbRef.current || db;
    if (activeDb) {
      await activeDb.put('config', next, 'editorPrefs');
    }
  }, [db]);

  const updateShortcuts = useCallback(async (next: ShortcutMap) => {
    setShortcuts(next);
    const activeDb = dbRef.current || db;
    if (activeDb) {
      await activeDb.put('config', next, 'shortcuts');
    }
    if (typeof next['app.openQuickNote'] === 'string' && next['app.openQuickNote'].trim()) {
      const currentTray = getTrayBehaviorSettings();
      void saveTrayBehaviorSettings({
        ...currentTray,
        quickNoteShortcut: next['app.openQuickNote'].trim(),
      });
    }
  }, [db]);

  const updateHotstrings = useCallback(async (next: HotstringMap) => {
    setHotstrings(next);
    writeCachedHotstrings(next);
    const activeDb = dbRef.current || db;
    if (activeDb) {
      await activeDb.put('config', next, 'hotstrings');
    }
  }, [db]);

  const updateCustomHotstrings = useCallback(async (next: CustomHotstring[]) => {
    setCustomHotstrings(next);
    writeCachedCustomHotstrings(next);
    const activeDb = dbRef.current || db;
    if (activeDb) {
      await activeDb.put('config', next, 'customHotstrings');
    }
  }, [db]);

  const cycleEditorMode = useCallback(() => {
    setEditorMode(prev => (prev === 'edit' ? 'split' : prev === 'split' ? 'preview' : 'edit'));
  }, []);

  const updateSyncConfig = useCallback(async (newConfig: SyncConfig) => {
    const profileId = activeProfileIdRef.current;
    const profileSlug = activeProfileRef.current.slug;
    const prevRemoteBase = resolveProfileRemoteBasePath(syncConfigRef.current, profileSlug);
    const nextRoot = resolveBackupRootFolderName(newConfig);
    const normalizedConfig: SyncConfig = {
      ...newConfig,
      syncMode: getEffectiveSyncMode(newConfig),
      rootBackupFolder: nextRoot,
      profileSlug,
    };
    const nextRemoteBase = resolveProfileRemoteBasePath(normalizedConfig, profileSlug);
    if (prevRemoteBase !== nextRemoteBase) {
      normalizedConfig.driveBackupFolderId = undefined;
      normalizedConfig.driveBackupProfileKey = undefined;
    }

    syncConfigRef.current = normalizedConfig;
    setSyncConfig(normalizedConfig);

    // Keep direct OAuth localStorage mirror synchronized for OneDrive / Dropbox per-profile
    if (normalizedConfig.oneDriveAccessToken?.trim()) {
      savePersistedOAuthToken('onedrive', normalizedConfig.oneDriveAccessToken, {
        clientId: normalizedConfig.oneDriveClientId,
        profileId,
      });
    } else if ('oneDriveAccessToken' in normalizedConfig && normalizedConfig.oneDriveAccessToken === '') {
      clearPersistedOAuthToken('onedrive', profileId);
    }

    if (normalizedConfig.dropboxAccessToken?.trim()) {
      savePersistedOAuthToken('dropbox', normalizedConfig.dropboxAccessToken, {
        clientId: normalizedConfig.dropboxClientId,
        profileId,
      });
    } else if ('dropboxAccessToken' in normalizedConfig && normalizedConfig.dropboxAccessToken === '') {
      clearPersistedOAuthToken('dropbox', profileId);
    }

    driveBackupFailureCountRef.current = 0;
    driveBackupBackoffUntilRef.current = 0;
    setDriveBackupError(null);
    if (getGoogleDriveAccessToken('backup', profileId)) {
      setDriveSessionExpired(false);
    }

    const activeDb = dbRef.current || db;
    if (activeDb) {
      await activeDb.put('config', normalizedConfig, 'syncConfig');
    }
    if (normalizedConfig.autoBackupDriveEdits && normalizedConfig.syncMode === 'push') {
      scheduleAutoDriveBackup();
    } else if (autoDriveBackupTimerRef.current) {
      clearTimeout(autoDriveBackupTimerRef.current);
      autoDriveBackupTimerRef.current = null;
    }
  }, [db, scheduleAutoDriveBackup]);

  const approveBulkDeletePrompt = useCallback(async () => {
    const action = pendingBulkDeleteActionRef.current;
    pendingBulkDeleteActionRef.current = null;
    setBulkDeletePrompt(null);
    if (action) {
      await action();
    }
  }, []);

  const cancelBulkDeletePrompt = useCallback(() => {
    pendingBulkDeleteActionRef.current = null;
    setBulkDeletePrompt(null);
    setSyncProgress({
      active: false,
      phase: 'idle',
      current: 0,
      total: 0,
      percentage: 0,
      message: 'Sync cancelled — no notes were deleted.',
    });
    showToast('Sync cancelled — no notes were deleted', 'info');
  }, [showToast]);

  const approvePullConfirmPrompt = useCallback(async () => {
    const action = pendingPullActionRef.current;
    pendingPullActionRef.current = null;
    setPullConfirmPrompt(null);
    if (action) {
      await action();
    }
  }, []);

  const cancelPullConfirmPrompt = useCallback(() => {
    pendingPullActionRef.current = null;
    setPullConfirmPrompt(null);
    showToast('Pull sync cancelled — local notes untouched', 'info');
  }, [showToast]);

  const dismissEmptyVaultPrompt = useCallback(() => {
    setEmptyVaultPrompt(null);
  }, []);

  const pauseSyncFromEmptyVaultPrompt = useCallback(() => {
    setSyncPaused(true, { silent: true });
    setEmptyVaultPrompt(null);
    showToast('Sync paused until you import or create notes', 'info');
  }, [setSyncPaused, showToast]);

  const executeGoogleDriveSyncWithMode = useCallback(
    async (
      mode: SyncMode,
      effectiveConfig: SyncConfig,
      options?: {
        bypassBulkConfirm?: boolean;
        spanBasePct?: number;
        spanPct?: number;
        labelPrefix?: string;
        onChannelProgress?: (p: { current: number; total: number; percentage: number }) => void;
      }
    ): Promise<{ summary: string; aborted?: boolean }> => {
      const spanBase = options?.spanBasePct ?? 0;
      const span = options?.spanPct ?? 100;
      const prefix = options?.labelPrefix ? `${options.labelPrefix} ` : '';
      const scalePct = (localPct: number) =>
        Math.min(99, spanBase + Math.round((Math.max(0, Math.min(100, localPct)) / 100) * span));

      const profileId = activeProfileIdRef.current;
      const profileSlug = activeProfileRef.current.slug;
      const rootBackupFolder = resolveBackupRootFolderName(effectiveConfig);
      const profileRemotePath = resolveProfileRemoteBasePath(effectiveConfig, profileSlug);

      const currentUser = getCurrentUser();
      let token =
        (await getValidGoogleAccessToken({
          profileId,
          requiredScope: 'backup',
          fallbackToken: effectiveConfig.gdriveAccessToken,
        }).catch(() => null)) ||
        effectiveConfig.gdriveAccessToken?.trim() ||
        getGoogleDriveAccessToken('backup', profileId);
      if (!token) {
        token = await fetchGoogleDriveToken(!currentUser, 'backup', profileId);
        setDriveSessionExpired(false);
      }

      const activeDb = dbRef.current || db;
      let backupRootId =
        effectiveConfig.driveBackupProfileKey === profileRemotePath
          ? effectiveConfig.driveBackupFolderId
          : undefined;
      if (!backupRootId) {
        const resolved = await ensureProfileDriveBackupFolder(token, rootBackupFolder, profileSlug);
        backupRootId = resolved.profileFolderId;
        const nextCfg: SyncConfig = {
          ...syncConfigRef.current,
          rootBackupFolder,
          profileSlug,
          driveBackupFolderId: backupRootId,
          driveBackupProfileKey: profileRemotePath,
        };
        syncConfigRef.current = nextCfg;
        setSyncConfig(nextCfg);
        if (activeDb) {
          await activeDb.put('config', nextCfg, 'syncConfig');
        }
      }

      const activeLocalNotes = filterActiveSyncNotes(notesRef.current);
      const trashedLocalNotes = notesRef.current.filter(n => isNoteTrashed(n));

      // Empty-Vault Protection: NEVER propagate deletions or overwrite Drive when local vault has 0 active notes
      if (mode === 'push' && isActiveLocalVaultEmpty(notesRef.current)) {
        setSyncPaused(true, { silent: true });
        setEmptyVaultPrompt({
          id: `empty_${Date.now()}`,
          mode,
          reason:
            `Your local vault has 0 active notes. To prevent wiping ${profileRemotePath} on Google Drive, sync was paused.`,
        });
        return { summary: 'Paused: empty local vault protected Google Drive.', aborted: true };
      }

      const normalizeNotebookSegmentsKey = (nb: string) => {
        const parts = (nb || '')
          .replace(/\\/g, '/')
          .split('/')
          .map(s => s.trim())
          .filter(Boolean);
        if (parts.length > 0 && ['notenotes_backup', rootBackupFolder.toLowerCase(), 'google drive'].includes(parts[0].toLowerCase())) {
          parts.shift();
        }
        if (parts.length > 0 && parts[0].toLowerCase() === profileSlug.toLowerCase()) {
          parts.shift();
        }
        return parts.join('/').toLowerCase();
      };

      const sanitizeTitleKey = (title: string) =>
        (title || 'Untitled Note')
          .replace(/[\\/:*?"<>|]/g, '_')
          .trim()
          .replace(/\.md$/i, '')
          .toLowerCase();

      const makePathKey = (nb: string, title: string) =>
        `${normalizeNotebookSegmentsKey(nb)}:::${sanitizeTitleKey(title)}`;

      setSyncProgress({
        active: true,
        phase: 'scanning',
        stage: `${prefix}Scanning ${profileRemotePath}…`,
        current: 0,
        total: activeLocalNotes.length,
        percentage: scalePct(8),
        message: `Inspecting ${profileRemotePath} on Google Drive…`,
      });
      options?.onChannelProgress?.({
        current: 0,
        total: activeLocalNotes.length,
        percentage: 8,
      });

      const remoteEntries = await listDriveBackupFolderFiles(token, backupRootId);

      const localByDriveId = new Map<string, Note>();
      const localById = new Map<string, Note>();
      const localByPathKey = new Map<string, Note>();
      for (const n of activeLocalNotes) {
        localById.set(n.id, n);
        if (n.driveBackupFileId) localByDriveId.set(n.driveBackupFileId, n);
        localByPathKey.set(makePathKey(n.notebook, n.title), n);
      }

      if (mode === 'push') {
        const {
          allStaleRemote: staleRemoteFiles,
          unaccountedRemoteDeletes,
          matchedTrashedNoteIds,
          requiresBulkDeleteConfirmation,
        } = classifyStaleRemoteFilesForPush({
          remoteEntries,
          activeLocalNotes,
          trashedLocalNotes,
          getRemoteDriveId: rf => rf.id,
          getRemoteNotebook: rf => rf.notebook,
          getRemoteTitle: rf => rf.name.replace(/\.(md|markdown|mdown|mkd)$/i, ''),
          stripPrefixes: { rootBackupFolder, profileSlug },
        });

        // Bulk-delete guardrail: soft-trashed local notes remove their remote files cleanly without tripping >5 guardrail;
        // only pause & confirm when >5 unaccounted remote notes would be removed.
        if (requiresBulkDeleteConfirmation && !options?.bypassBulkConfirm) {
          setSyncPaused(true, { silent: true });
          pendingBulkDeleteActionRef.current = async () => {
            setIsSyncing(true);
            setIsBackingUpDrive(true);
            try {
              const confirmed = await executeGoogleDriveSyncWithMode('push', effectiveConfig, {
                bypassBulkConfirm: true,
              });
              if (!confirmed.aborted) {
                setSyncProgress({
                  active: false,
                  phase: 'done',
                  stage: 'Push complete',
                  current: activeLocalNotes.length,
                  total: activeLocalNotes.length,
                  percentage: 100,
                  message: confirmed.summary,
                });
                showToast(confirmed.summary);
              }
            } finally {
              setIsBackingUpDrive(false);
              setIsSyncing(false);
            }
          };
          setBulkDeletePrompt({
            id: `bulk_${Date.now()}`,
            target: 'Google Drive',
            deleteCount: unaccountedRemoteDeletes.length,
            mode: 'push',
            summary: `Push Local → Drive will upload local changes and move ${unaccountedRemoteDeletes.length} unaccounted stale note${
              unaccountedRemoteDeletes.length === 1 ? '' : 's'
            } in ${profileRemotePath} to Google Drive Trash.`,
          });
          return { summary: 'Awaiting confirmation before deleting stale Drive notes.', aborted: true };
        }

        const remoteManifest = await readDriveProfileManifest(token, backupRootId);
        await snapshotRemoteDriveManifestBeforePush(token, backupRootId, remoteEntries, {
          profileId,
          profileSlug,
          rootBackupFolder,
        });

        // Delta-only upload of locally modified/unbacked active notes (trashed notes excluded)
        const backupRes = await backupNotesToGoogleDrive(
          token,
          activeLocalNotes,
          backupRootId,
          profileRemotePath,
          p => {
            setSyncProgress({
              ...p,
              active: true,
              stage: `${prefix}${p.stage || 'Pushing notes to Drive…'}`,
              percentage: scalePct(15 + Math.round(p.percentage * 0.65)),
            });
            options?.onChannelProgress?.({
              current: p.current,
              total: p.total,
              percentage: 15 + Math.round(p.percentage * 0.65),
            });
          },
          remoteManifest?.parsed
        );
        if (backupRes.backedUpNotes.length > 0) {
          await applyDriveBackupUpdates(backupRes.backedUpNotes);
        }

        let trashedRemote = 0;
        if (staleRemoteFiles.length > 0) {
          const trashRes = await trashDriveFilesBatch(
            token,
            staleRemoteFiles.map(r => r.id),
            p => {
              setSyncProgress({
                ...p,
                active: true,
                stage: `${prefix}${p.stage || 'Cleaning stale Drive files…'}`,
                percentage: scalePct(80 + Math.round(p.percentage * 0.18)),
              });
              options?.onChannelProgress?.({
                current: p.current,
                total: p.total,
                percentage: 80 + Math.round(p.percentage * 0.18),
              });
            }
          );
          trashedRemote = trashRes.trashedCount;

          // Clear stale Drive file IDs on local trashed notes so restoring later re-uploads cleanly to active folders
          if (matchedTrashedNoteIds.length > 0) {
            const clearedSet = new Set(matchedTrashedNoteIds);
            const clearedNotes: Note[] = [];
            const updatedList = notesRef.current.map(n => {
              if (!clearedSet.has(n.id) || (!n.driveBackupFileId && !n.lastBackedUpAt)) return n;
              const next: Note = {
                ...n,
                driveBackupFileId: undefined,
                lastBackedUpAt: undefined,
              };
              clearedNotes.push(next);
              return next;
            });
            if (clearedNotes.length > 0) {
              notesRef.current = updatedList;
              setNotes(updatedList);
              if (activeDb) {
                const tx = activeDb.transaction('notes', 'readwrite');
                for (const cn of clearedNotes) {
                  await tx.store.put(cn);
                }
                await tx.done;
              }
            }
          }
        }

        const activeAfterPush = filterActiveSyncNotes(notesRef.current);
        await writeDriveProfileManifest(token, backupRootId, {
          profileId,
          profileSlug,
          rootBackupFolder,
          updatedAt: Date.now(),
          noteCount: activeAfterPush.length,
          files: activeAfterPush.map(n => ({
            id: n.id,
            title: n.title,
            notebook: n.notebook,
            updatedAt: n.updatedAt,
            rev: n.rev,
            driveBackupFileId: n.driveBackupFileId,
          })),
        });

        setLastDriveBackupAt(Date.now());
        setDriveBackupError(null);
        driveBackupFailureCountRef.current = 0;
        driveBackupBackoffUntilRef.current = 0;

        return {
          summary: `Push Local → Drive complete: ${backupRes.backedUpNotes.length} uploaded/updated${
            trashedRemote > 0 ? `, ${trashedRemote} stale removed` : ''
          }.`,
        };
      }

      if (mode === 'pull') {
        const remoteIdSet = new Set(remoteEntries.map(r => r.id));
        const remotePathSet = new Set(
          remoteEntries.map(rf =>
            makePathKey(rf.notebook, rf.name.replace(/\.(md|markdown|mdown|mkd)$/i, ''))
          )
        );
        const staleLocalNotes = activeLocalNotes.filter(
          n =>
            !(n.driveBackupFileId && remoteIdSet.has(n.driveBackupFileId)) &&
            !remotePathSet.has(makePathKey(n.notebook, n.title))
        );

        // Bulk-Delete Guardrail: pause & confirm if > 5 local notes would be deleted from IndexedDB
        if (exceedsBulkDeleteThreshold(staleLocalNotes.length) && !options?.bypassBulkConfirm) {
          setSyncPaused(true, { silent: true });
          pendingBulkDeleteActionRef.current = async () => {
            setIsSyncing(true);
            setIsBackingUpDrive(true);
            try {
              const confirmed = await executeGoogleDriveSyncWithMode('pull', effectiveConfig, {
                bypassBulkConfirm: true,
              });
              if (!confirmed.aborted) {
                setSyncProgress({
                  active: false,
                  phase: 'done',
                  stage: 'Pull complete',
                  current: 1,
                  total: 1,
                  percentage: 100,
                  message: confirmed.summary,
                });
                showToast(confirmed.summary);
              }
            } finally {
              setIsBackingUpDrive(false);
              setIsSyncing(false);
            }
          };
          setBulkDeletePrompt({
            id: `bulk_${Date.now()}`,
            target: 'Local Vault',
            deleteCount: staleLocalNotes.length,
            mode: 'pull',
            summary: `Pull Drive → Local matches ${remoteEntries.length} remote note(s) and is about to remove ${staleLocalNotes.length} local note(s) not present in ${profileRemotePath}.`,
          });
          return { summary: 'Awaiting confirmation before deleting local notes.', aborted: true };
        }

        const downloadedRemote = await downloadRemoteDriveBackupNotes(token, remoteEntries, p => {
          setSyncProgress({
            ...p,
            active: true,
            stage: `${prefix}${p.stage || 'Pulling Drive notes…'}`,
            percentage: scalePct(15 + Math.round(p.percentage * 0.75)),
          });
          options?.onChannelProgress?.({
            current: p.current,
            total: p.total,
            percentage: 15 + Math.round(p.percentage * 0.75),
          });
        });

        const remoteFolders = Array.from(new Set(downloadedRemote.map(n => n.notebook).filter(Boolean)));
        if (remoteFolders.length > 0) {
          await registerFoldersBatch(remoteFolders);
        }

        const noteMap = new Map<string, Note>(notesRef.current.map(n => [n.id, n]));
        const changedIds = new Set<string>();
        const deleteIds = new Set<string>();

        for (const stale of staleLocalNotes) {
          await saveNoteVersionSnapshot(activeDb, stale, 'pre-sync', false);
          noteMap.delete(stale.id);
          deleteIds.add(stale.id);
        }

        for (const rNote of downloadedRemote) {
          const matchedLocal =
            (rNote.driveBackupFileId ? localByDriveId.get(rNote.driveBackupFileId) : undefined) ||
            localById.get(rNote.id) ||
            localByPathKey.get(makePathKey(rNote.notebook, rNote.title));

          if (matchedLocal) {
            if (matchedLocal.content !== rNote.content || matchedLocal.title !== rNote.title) {
              await saveNoteVersionSnapshot(activeDb, matchedLocal, 'pre-sync', false);
            }
            const merged: Note = {
              ...matchedLocal,
              ...rNote,
              id: matchedLocal.id,
              trash: false,
              contentHash: await computeNoteContentHash(rNote.content),
            };
            noteMap.set(merged.id, merged);
            changedIds.add(merged.id);
          } else {
            const withHash: Note = {
              ...rNote,
              contentHash: await computeNoteContentHash(rNote.content),
            };
            noteMap.set(withHash.id, withHash);
            changedIds.add(withHash.id);
          }
        }

        if (activeDb && (changedIds.size > 0 || deleteIds.size > 0)) {
          const tx = activeDb.transaction('notes', 'readwrite');
          for (const id of changedIds) {
            const item = noteMap.get(id);
            if (item) await tx.store.put(item);
          }
          for (const id of deleteIds) {
            await tx.store.delete(id);
          }
          await tx.done;
        }

        const nextNotes = Array.from(noteMap.values());
        notesRef.current = nextNotes;
        setNotes(nextNotes);
        if (deleteIds.size > 0) {
          setOpenTabs(prev => prev.filter(id => !deleteIds.has(id)));
          if (deleteIds.has(activeNoteIdRef.current)) {
            const fallback = nextNotes.find(n => !isNoteTrashed(n)) || nextNotes[0];
            setActiveNoteIdRaw(fallback ? fallback.id : '');
          }
        }
        setLastDriveBackupAt(Date.now());
        setDriveBackupError(null);
        return {
          summary: `Pull Drive → Local complete: synced ${downloadedRemote.length} remote note(s)${
            staleLocalNotes.length > 0 ? `, removed ${staleLocalNotes.length} local note(s)` : ''
          }.`,
        };
      }

      return { summary: 'Pull Drive → Local complete.' };
    },
    [db, applyDriveBackupUpdates, registerFoldersBatch, setSyncPaused, showToast]
  );

  const restoreFromGoogleDriveForEmptyVault = useCallback(async () => {
    setEmptyVaultPrompt(null);
    setSyncPaused(false, { silent: true });
    const cfg = syncConfigRef.current;
    const profileId = activeProfileIdRef.current;
    const validGoogleToken = await getValidGoogleAccessToken({
      profileId,
      requiredScope: 'backup',
      fallbackToken: cfg.gdriveAccessToken,
    }).catch(() => null);
    const effectiveConfig: SyncConfig = {
      ...cfg,
      rootBackupFolder: resolveBackupRootFolderName(cfg),
      profileSlug: activeProfileRef.current.slug,
      gdriveAccessToken: validGoogleToken || getGoogleDriveAccessToken('backup', profileId) || undefined,
    };
    setIsSyncing(true);
    setIsBackingUpDrive(true);
    try {
      const res = await executeGoogleDriveSyncWithMode('pull', effectiveConfig, {
        bypassBulkConfirm: true,
      });
      if (!res.aborted) {
        setSyncProgress({
          active: false,
          phase: 'done',
          stage: 'Restore complete',
          current: 1,
          total: 1,
          percentage: 100,
          message: res.summary,
        });
        showToast(res.summary);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to restore notes from Google Drive.';
      setSyncProgress({
        active: false,
        phase: 'error',
        stage: 'Restore failed',
        current: 0,
        total: 0,
        percentage: 0,
        message: msg,
      });
      showToast(msg, 'info');
    } finally {
      setIsBackingUpDrive(false);
      setIsSyncing(false);
    }
  }, [executeGoogleDriveSyncWithMode, setSyncPaused, showToast]);

  // Multi-cloud sync execution + independent Primary / Secondary Mirror Backup
  const triggerSync = useCallback(
    async (options?: {
      scheduled?: boolean;
      bypassBulkConfirm?: boolean;
      bypassPullConfirm?: boolean;
      targetScope?: 'all' | 'primary' | 'secondary';
      modeOverride?: SyncMode;
    }) => {
      const cfg = syncConfigRef.current;
      const profileId = activeProfileIdRef.current;
      const profileSlug = activeProfileRef.current.slug;
      const syncMode = options?.modeOverride ?? getEffectiveSyncMode(cfg);
      const targetScope = options?.targetScope ?? 'all';

      const effectiveConfig: SyncConfig = {
        ...cfg,
        rootBackupFolder: resolveBackupRootFolderName(cfg),
        profileSlug,
        syncMode,
        gdriveAccessToken: getGoogleDriveAccessToken('backup', profileId) || undefined,
        oneDriveAccessToken:
          cfg.oneDriveAccessToken?.trim() || getPersistedOAuthToken('onedrive', profileId) || undefined,
        dropboxAccessToken:
          cfg.dropboxAccessToken?.trim() || getPersistedOAuthToken('dropbox', profileId) || undefined,
      };

      const channelTargets: { target: SyncConfig['target']; channel: 'primary' | 'secondary' }[] = [];
      if (targetScope !== 'secondary') {
        const primaryAllowed =
          !options?.scheduled ||
          (!syncPausedRef.current &&
            isSpecificSyncTargetConfigured(effectiveConfig.target, effectiveConfig, profileId) &&
            !(effectiveConfig.target === 'gdrive' && driveSessionExpired));
        if (primaryAllowed) {
          channelTargets.push({ target: effectiveConfig.target, channel: 'primary' });
        }
      }
      if (targetScope !== 'primary' && isSecondaryMirrorEnabled(effectiveConfig)) {
        const secondaryAllowed =
          !options?.scheduled ||
          (!secondarySyncPausedRef.current &&
            isSpecificSyncTargetConfigured(effectiveConfig.secondaryTarget, effectiveConfig, profileId));
        if (secondaryAllowed) {
          channelTargets.push({ target: effectiveConfig.secondaryTarget!, channel: 'secondary' });
        }
      }

      if (options?.scheduled) {
        const blockedByTrayGuard = isHiddenToTrayRef.current
          ? !cfg.allowBackgroundSyncInTray
          : typeof document !== 'undefined' && document.hidden;
        if (
          syncMode !== 'push' ||
          blockedByTrayGuard ||
          isSyncingRef.current ||
          isBackingUpDriveRef.current ||
          channelTargets.length === 0
        ) {
          return;
        }
      }

      if (channelTargets.length === 0) {
        return;
      }

      if (
        syncMode === 'pull' &&
        !options?.scheduled &&
        !options?.bypassPullConfirm &&
        !options?.bypassBulkConfirm &&
        channelTargets.some(ct => ct.target !== 'none')
      ) {
        const activeTargets = channelTargets.filter(ct => ct.target !== 'none');
        const targetLabel = activeTargets
          .map(ct =>
            ct.target === 'gdrive'
              ? 'Google Drive'
              : ct.target === 'onedrive'
              ? 'OneDrive'
              : ct.target === 'dropbox'
              ? 'Dropbox'
              : ct.target === 'local'
              ? 'Local Folder'
              : ct.target.toUpperCase()
          )
          .join(' + ');
        const remotePath = resolveProfileRemoteBasePath(effectiveConfig, profileSlug);
        pendingPullActionRef.current = async () => {
          await triggerSync({
            ...options,
            bypassPullConfirm: true,
          });
        };
        setPullConfirmPrompt({
          id: `pull_${Date.now()}`,
          targetLabel,
          summary: `Pull from ${targetLabel} (${remotePath}/) will download remote notes into this local vault and overwrite or remove local notes not present on remote.`,
        });
        return;
      }

      const activeNotes = filterActiveSyncNotes(notesRef.current);
      const trashedNotes = notesRef.current.filter(n => isNoteTrashed(n));
      const total = activeNotes.length;

      const updateChannelRuntime = (
        channel: 'primary' | 'secondary',
        updater:
          | Partial<SyncChannelRuntimeState>
          | ((prev: SyncChannelRuntimeState) => SyncChannelRuntimeState)
      ) => {
        const setter = channel === 'primary' ? setPrimarySyncRuntime : setSecondarySyncRuntime;
        setter(prev => (typeof updater === 'function' ? updater(prev) : { ...prev, ...updater }));
      };

      // Empty-Vault Protection when non-local target would push an empty vault
      if (
        isActiveLocalVaultEmpty(notesRef.current) &&
        syncMode !== 'pull' &&
        channelTargets.some(ct => ct.target !== 'local' && ct.target !== 'none')
      ) {
        if (channelTargets.some(ct => ct.channel === 'primary')) {
          setSyncPaused(true, { silent: true });
        }
        if (channelTargets.some(ct => ct.channel === 'secondary')) {
          setSecondaryPaused(true, { silent: true });
        }
        setEmptyVaultPrompt({
          id: `empty_${Date.now()}`,
          mode: syncMode,
          reason:
            'Your local vault has 0 active notes. To prevent wiping cloud backups, background sync was paused.',
        });
        return;
      }

      setIsSyncing(true);
      for (const ct of channelTargets) {
        updateChannelRuntime(ct.channel, {
          status: 'syncing',
          progress: total === 0 ? 100 : 4,
          current: 0,
          total,
          error: undefined,
        });
      }
      setSyncProgress({
        active: true,
        phase: 'uploading',
        stage: 'Preparing sync…',
        current: 0,
        total,
        percentage: total === 0 ? 100 : 4,
        message:
          total === 0
            ? 'Checking remote vault…'
            : channelTargets.length > 1
            ? `Preparing dual sync (${channelTargets[0].target} + ${channelTargets[1].target})…`
            : `Preparing ${total} note(s) for sync…`,
      });

      const syncedLabels: string[] = [];
      const failedLabels: string[] = [];

      try {
        for (let tIdx = 0; tIdx < channelTargets.length; tIdx++) {
          const { target, channel } = channelTargets[tIdx];
          const basePct = Math.round((tIdx / channelTargets.length) * 100);
          const spanPct = Math.round(100 / channelTargets.length);

          try {
            if (target === 'gdrive' && !effectiveConfig.e2eeEnabled) {
              setIsBackingUpDrive(true);
              try {
                const gRes = await executeGoogleDriveSyncWithMode(syncMode, effectiveConfig, {
                  bypassBulkConfirm: options?.bypassBulkConfirm,
                  spanBasePct: basePct,
                  spanPct,
                  labelPrefix:
                    channelTargets.length > 1 ? `[${tIdx + 1}/${channelTargets.length}]` : '',
                  onChannelProgress: p =>
                    updateChannelRuntime(channel, {
                      status: 'syncing',
                      current: p.current,
                      total: p.total,
                      progress: p.percentage,
                    }),
                });
                if (gRes.aborted) {
                  updateChannelRuntime(channel, {
                    status: 'idle',
                    progress: 0,
                    current: 0,
                    total: 0,
                  });
                  setSyncProgress(IDLE_SYNC_PROGRESS);
                  return;
                }
                updateChannelRuntime(channel, {
                  status: 'up-to-date',
                  progress: 100,
                  current: 0,
                  total: 0,
                  lastSyncAt: Date.now(),
                  error: undefined,
                });
                syncedLabels.push(gRes.summary);
              } finally {
                setIsBackingUpDrive(false);
              }
              continue;
            }

            let adapter = localFolderAdapter;
            let runConfig = effectiveConfig;

            if (target === 'gdrive') {
              adapter = googleDriveAdapter;
              const token =
                (await getValidGoogleAccessToken({
                  profileId,
                  requiredScope: 'backup',
                  fallbackToken: effectiveConfig.gdriveAccessToken,
                }).catch(() => null)) ||
                effectiveConfig.gdriveAccessToken?.trim() ||
                getGoogleDriveAccessToken('backup', profileId) ||
                (await fetchGoogleDriveToken(false, 'backup', profileId));
              setDriveSessionExpired(false);
              runConfig = { ...effectiveConfig, gdriveAccessToken: token };
            } else if (target === 'onedrive') {
              if (!effectiveConfig.oneDriveAccessToken?.trim()) {
                throw new Error(
                  'OneDrive access token is missing. Use "Sign In & Grab OAuth Token" or paste a token in Sync Settings.'
                );
              }
              adapter = oneDriveAdapter;
            } else if (target === 'dropbox') {
              const refreshedDropboxToken = await ensureFreshDropboxAccessToken(
                profileId,
                effectiveConfig.dropboxClientId
              );
              const resolvedDropboxToken =
                refreshedDropboxToken?.trim() || effectiveConfig.dropboxAccessToken?.trim();
              if (!resolvedDropboxToken) {
                throw new Error(
                  'Dropbox access token is missing. Use "Sign In & Grab OAuth Token" or paste a token in Sync Settings.'
                );
              }
              runConfig = {
                ...effectiveConfig,
                dropboxAccessToken: resolvedDropboxToken,
                dropboxClientId: effectiveConfig.dropboxClientId?.trim() || DEFAULT_DROPBOX_APP_KEY,
              };
              if (resolvedDropboxToken !== effectiveConfig.dropboxAccessToken) {
                effectiveConfig.dropboxAccessToken = resolvedDropboxToken;
                const nextCfg: SyncConfig = {
                  ...syncConfigRef.current,
                  dropboxAccessToken: resolvedDropboxToken,
                  dropboxClientId: runConfig.dropboxClientId,
                };
                syncConfigRef.current = nextCfg;
                setSyncConfig(nextCfg);
              }
              adapter = dropboxAdapter;
            } else if (target === 'webdav') {
              if (!effectiveConfig.webdavUrl?.trim()) {
                throw new Error('WebDAV Server URL is required before syncing.');
              }
              adapter = webdavAdapter;
            } else if (target === 's3') {
              if (!effectiveConfig.s3Endpoint?.trim() || !effectiveConfig.s3Bucket?.trim()) {
                throw new Error('S3 Endpoint URL and Bucket Name are required before syncing.');
              }
              adapter = s3Adapter;
            } else if (target === 'firebase') {
              adapter = firebaseAdapter;
            }

            updateChannelRuntime(channel, {
              status: 'syncing',
              current: 0,
              total,
              progress: 10,
            });

            const remoteFiles = await adapter.listFiles(runConfig);
            const manifestFile = remoteFiles.find(rf => rf.path === 'manifest.json');
            let parsedRemoteManifest: {
              files?: { id: string; title: string; notebook: string; updatedAt: number; rev: number }[];
            } | null = null;
            if (manifestFile?.content) {
              try {
                parsedRemoteManifest = JSON.parse(manifestFile.content);
              } catch {
                parsedRemoteManifest = null;
              }
            }

            const remoteNoteFiles = remoteFiles.filter(rf => {
              const clean = rf.path.replace(/\\/g, '/').toLowerCase();
              if (clean === 'manifest.json' || /^manifest\.backup-.*\.json$/.test(clean)) return false;
              return clean.endsWith('.md') || clean.endsWith('.enc');
            });

            const parsedRemoteNotes: { path: string; note: Note }[] = [];
            for (const rf of remoteNoteFiles) {
              let rawText = rf.content || '';
              if (!rawText) continue;
              if (rf.path.endsWith('.enc')) {
                if (!runConfig.e2eeEnabled || !runConfig.e2eePassphrase) continue;
                try {
                  rawText = await decryptData(rawText, runConfig.e2eePassphrase);
                } catch {
                  continue;
                }
              }
              const parts = rf.path.replace(/\\/g, '/').split('/');
              const rawTitle = (parts.pop() || rf.path).replace(/\.(md|enc)$/i, '');
              const rawNotebook = parts.join('/') || '';
              const parsed = parseMarkdownToNote(rawText, rawTitle, rawNotebook, target, rf.updatedAt);
              parsedRemoteNotes.push({ path: rf.path, note: parsed });
            }

            const makeNotePathKey = (nb: string, title: string) =>
              `${(nb || '').trim().toLowerCase()}:::${(title || 'Untitled Note').trim().toLowerCase()}`;

            if (syncMode === 'pull') {
              const remoteKeySet = new Set(
                parsedRemoteNotes.map(r => makeNotePathKey(r.note.notebook, r.note.title))
              );
              const remoteIdSet = new Set(parsedRemoteNotes.map(r => r.note.id));
              const staleLocalNotes = activeNotes.filter(
                n => !remoteIdSet.has(n.id) && !remoteKeySet.has(makeNotePathKey(n.notebook, n.title))
              );

              if (exceedsBulkDeleteThreshold(staleLocalNotes.length) && !options?.bypassBulkConfirm) {
                if (channel === 'primary') {
                  setSyncPaused(true, { silent: true });
                } else {
                  setSecondaryPaused(true, { silent: true });
                }
                pendingBulkDeleteActionRef.current = async () => {
                  await triggerSync({
                    bypassBulkConfirm: true,
                    targetScope: channel,
                    modeOverride: syncMode,
                  });
                };
                setBulkDeletePrompt({
                  id: `bulk_${Date.now()}`,
                  target: 'Local Vault',
                  deleteCount: staleLocalNotes.length,
                  mode: 'pull',
                  summary: `Pull from ${adapter.name} found ${parsedRemoteNotes.length} remote note(s) and is about to remove ${staleLocalNotes.length} local note(s).`,
                });
                updateChannelRuntime(channel, {
                  status: 'idle',
                  progress: 0,
                  current: 0,
                  total: 0,
                });
                setSyncProgress(IDLE_SYNC_PROGRESS);
                return;
              }

              updateChannelRuntime(channel, {
                status: 'syncing',
                current: parsedRemoteNotes.length,
                total: Math.max(1, parsedRemoteNotes.length),
                progress: 65,
              });

              if (parsedRemoteNotes.length > 0) {
                await importNotesBatch(
                  parsedRemoteNotes.map(r => r.note),
                  {
                    source:
                      target === 'local' || target === 'gdrive' || target === 'firebase'
                        ? target
                        : 'cloud',
                  }
                );
              }

              const activeDb = dbRef.current || db;
              if (staleLocalNotes.length > 0 && activeDb) {
                const staleIds = new Set(staleLocalNotes.map(s => s.id));
                const tx = activeDb.transaction('notes', 'readwrite');
                for (const stale of staleLocalNotes) {
                  await saveNoteVersionSnapshot(activeDb, stale, 'pre-sync', false);
                  await tx.store.delete(stale.id);
                }
                await tx.done;
                const remaining = notesRef.current.filter(n => !staleIds.has(n.id));
                notesRef.current = remaining;
                setNotes(remaining);
                setOpenTabs(prev => prev.filter(id => !staleIds.has(id)));
              }

              updateChannelRuntime(channel, {
                status: 'up-to-date',
                progress: 100,
                current: 0,
                total: 0,
                lastSyncAt: Date.now(),
                error: undefined,
              });
              syncedLabels.push(`${adapter.name} (pulled ${parsedRemoteNotes.length})`);
              continue;
            }

            // Push mode: check remote deletions & delta uploads
            const remoteMetaByKey = new Map<string, { rev: number; updatedAt: number }>();
            const remoteMetaById = new Map<string, { rev: number; updatedAt: number }>();
            for (const r of parsedRemoteNotes) {
              remoteMetaById.set(r.note.id, { rev: r.note.rev || 1, updatedAt: r.note.updatedAt || 0 });
              remoteMetaByKey.set(makeNotePathKey(r.note.notebook, r.note.title), {
                rev: r.note.rev || 1,
                updatedAt: r.note.updatedAt || 0,
              });
            }
            if (parsedRemoteManifest?.files) {
              for (const mf of parsedRemoteManifest.files) {
                if (!remoteMetaById.has(mf.id)) {
                  remoteMetaById.set(mf.id, { rev: mf.rev || 1, updatedAt: mf.updatedAt || 0 });
                }
                const k = makeNotePathKey(mf.notebook, mf.title);
                if (!remoteMetaByKey.has(k)) {
                  remoteMetaByKey.set(k, { rev: mf.rev || 1, updatedAt: mf.updatedAt || 0 });
                }
              }
            }

            const parsedByPath = new Map(parsedRemoteNotes.map(p => [p.path, p.note]));
            const parsedRemoteEntries = remoteNoteFiles
              .map(rf => ({ rf, parsed: parsedByPath.get(rf.path) }))
              .filter((item): item is { rf: (typeof remoteNoteFiles)[number]; parsed: Note } =>
                Boolean(item.parsed)
              );

            const {
              allStaleRemote,
              unaccountedRemoteDeletes,
              requiresBulkDeleteConfirmation,
            } = classifyStaleRemoteFilesForPush({
              remoteEntries: parsedRemoteEntries,
              activeLocalNotes: activeNotes,
              trashedLocalNotes: trashedNotes,
              getRemoteNoteId: item => item.parsed.id,
              getRemoteNotebook: item => item.parsed.notebook,
              getRemoteTitle: item => item.parsed.title,
            });
            const staleRemoteFiles = allStaleRemote.map(item => item.rf);

            if (requiresBulkDeleteConfirmation && !options?.bypassBulkConfirm) {
              if (channel === 'primary') {
                setSyncPaused(true, { silent: true });
              } else {
                setSecondaryPaused(true, { silent: true });
              }
              pendingBulkDeleteActionRef.current = async () => {
                await triggerSync({
                  bypassBulkConfirm: true,
                  targetScope: channel,
                  modeOverride: syncMode,
                });
              };
              setBulkDeletePrompt({
                id: `bulk_${Date.now()}`,
                target: adapter.name,
                deleteCount: unaccountedRemoteDeletes.length,
                mode: 'push',
                summary: `Push Local → ${adapter.name} will remove ${unaccountedRemoteDeletes.length} unaccounted stale remote note${
                  unaccountedRemoteDeletes.length === 1 ? '' : 's'
                }.`,
              });
              updateChannelRuntime(channel, {
                status: 'idle',
                progress: 0,
                current: 0,
                total: 0,
              });
              setSyncProgress(IDLE_SYNC_PROGRESS);
              return;
            }

            const deltaNotesToUpload = activeNotes.filter(note => {
              const remoteMeta =
                remoteMetaById.get(note.id) ||
                remoteMetaByKey.get(makeNotePathKey(note.notebook, note.title));
              if (!remoteMeta) return true;
              const localRev = note.rev || 1;
              return localRev > remoteMeta.rev || note.updatedAt > remoteMeta.updatedAt + 2000;
            });

            const willMutateRemote = deltaNotesToUpload.length > 0 || staleRemoteFiles.length > 0;

            // Pre-Push Safeguard: save manifest.backup-<YYYYMMDD-HHMM>.json before modifying/deleting files
            if (willMutateRemote && target !== 'firebase' && (manifestFile?.content || remoteNoteFiles.length > 0)) {
              const snapshotContent =
                manifestFile?.content ||
                JSON.stringify(
                  {
                    profileId,
                    profileSlug,
                    rootBackupFolder: resolveBackupRootFolderName(runConfig),
                    updatedAt: Date.now(),
                    noteCount: parsedRemoteNotes.length,
                    files: parsedRemoteNotes.map(r => ({
                      id: r.note.id,
                      title: r.note.title,
                      notebook: r.note.notebook,
                      updatedAt: r.note.updatedAt,
                      rev: r.note.rev,
                    })),
                  },
                  null,
                  2
                );
              await adapter.uploadFile(runConfig, {
                path: formatManifestBackupFilename(),
                content: snapshotContent,
                updatedAt: Date.now(),
                rev: '1',
              });
            }

            for (let i = 0; i < deltaNotesToUpload.length; i++) {
              const note = deltaNotesToUpload[i];
              const channelPct = Math.round(((i + 1) / Math.max(1, deltaNotesToUpload.length)) * 95);
              const pct = basePct + Math.round(((i + 1) / Math.max(1, deltaNotesToUpload.length)) * spanPct);
              updateChannelRuntime(channel, {
                status: 'syncing',
                current: i + 1,
                total: deltaNotesToUpload.length,
                progress: Math.max(5, Math.min(99, channelPct)),
              });
              setSyncProgress({
                active: true,
                phase: 'uploading',
                stage:
                  channelTargets.length > 1
                    ? `[${tIdx + 1}/${channelTargets.length}] ${adapter.name} (${i + 1}/${deltaNotesToUpload.length})…`
                    : `Delta upload to ${adapter.name} (${i + 1}/${deltaNotesToUpload.length})…`,
                current: i + 1,
                total: deltaNotesToUpload.length,
                percentage: Math.min(99, pct),
                message: `${adapter.name}: ${note.title}`,
              });

              let content =
                `---\ntitle: "${note.title}"\nnotebook: "${note.notebook}"\ntags: [${note.tags.map(t => `"${t}"`).join(', ')}]\npinned: ${note.pinned}\nupdatedAt: ${note.updatedAt}\nrev: ${note.rev}\n---\n\n` +
                note.content;
              let filename = `${note.notebook ? note.notebook + '/' : ''}${note.title}.md`;

              if (runConfig.e2eeEnabled && runConfig.e2eePassphrase) {
                content = await encryptData(content, runConfig.e2eePassphrase);
                filename = filename.replace('.md', '.enc');
              }

              await adapter.uploadFile(runConfig, {
                path: filename,
                content,
                updatedAt: note.updatedAt,
                rev: note.rev.toString(),
              });

              if (i > 0 && i % 15 === 0) {
                await new Promise<void>(resolve => setTimeout(resolve, 0));
              }
            }

            for (const stale of staleRemoteFiles) {
              await adapter.deleteFile(runConfig, stale.path);
            }

            if (target !== 'firebase' && (willMutateRemote || !manifestFile)) {
              const manifestPayload = {
                profileId,
                profileSlug,
                rootBackupFolder: resolveBackupRootFolderName(runConfig),
                updatedAt: Date.now(),
                noteCount: activeNotes.length,
                files: activeNotes.map(n => ({
                  id: n.id,
                  title: n.title,
                  notebook: n.notebook,
                  updatedAt: n.updatedAt,
                  rev: n.rev,
                })),
              };
              await adapter.uploadFile(runConfig, {
                path: 'manifest.json',
                content: JSON.stringify(manifestPayload, null, 2),
                updatedAt: Date.now(),
                rev: '1',
              });
            }

            updateChannelRuntime(channel, {
              status: 'up-to-date',
              progress: 100,
              current: 0,
              total: 0,
              lastSyncAt: Date.now(),
              error: undefined,
            });
            syncedLabels.push(`${adapter.name} (${deltaNotesToUpload.length} delta)`);
          } catch (channelErr) {
            console.error(`Sync failed (${channel}/${target}):`, channelErr);
            const expired = target === 'gdrive' && isDriveAuthExpiredError(channelErr);
            if (expired) {
              markGoogleDriveTokenExpired(profileId);
              setDriveSessionExpired(true);
              setDriveBackupError(GDRIVE_EXPIRED_MESSAGE);
            }
            const errMsg = expired
              ? GDRIVE_EXPIRED_MESSAGE
              : channelErr instanceof Error
              ? channelErr.message
              : 'Sync failed.';
            updateChannelRuntime(channel, {
              status: 'error',
              progress: 0,
              current: 0,
              total: 0,
              error: errMsg,
            });
            failedLabels.push(errMsg);
          }
        }

        if (syncedLabels.length === 0 && failedLabels.length > 0) {
          const msg = failedLabels[0];
          setSyncProgress({
            active: false,
            phase: 'error',
            stage: 'Sync failed',
            current: 0,
            total,
            percentage: 0,
            message: msg,
          });
          showToast(msg, 'info');
          return;
        }

        const summary =
          syncedLabels.length === 1 &&
          channelTargets.length === 1 &&
          channelTargets[0].target === 'gdrive' &&
          !effectiveConfig.e2eeEnabled
            ? syncedLabels[0]
            : syncedLabels.length > 1
            ? `Synced ${total} note(s) (${syncedLabels.join(' + ')}).`
            : failedLabels.length > 0
            ? `Synced ${syncedLabels.join(', ')} (error on another target: ${failedLabels[0]}).`
            : `Synced vault (${syncedLabels[0] || 'sync target'}).`;

        let didResetToManual = false;
        if (
          !options?.scheduled &&
          syncMode === 'push' &&
          syncedLabels.length > 0 &&
          failedLabels.length === 0 &&
          syncConfigRef.current.resetToManualAfterPush
        ) {
          const latestCfg = syncConfigRef.current;
          const prevInterval = normalizeSyncIntervalMinutes(
            latestCfg.syncIntervalMinutes,
            latestCfg.autoSync
          );
          if (latestCfg.autoSync !== false || prevInterval > 0) {
            const resetCfg: SyncConfig = {
              ...latestCfg,
              autoSync: false,
              syncIntervalMinutes: 0,
            };
            syncConfigRef.current = resetCfg;
            setSyncConfig(resetCfg);
            setNextAutoSyncAt(null);
            const activeDb = dbRef.current || db;
            if (activeDb) {
              await activeDb.put('config', resetCfg, 'syncConfig');
            }
            didResetToManual = true;
          }
        }

        setLastSyncCompletedAt(Date.now());
        setSyncProgress({
          active: false,
          phase: failedLabels.length > 0 && syncedLabels.length === 0 ? 'error' : 'done',
          stage: failedLabels.length > 0 ? 'Sync completed with errors' : 'Sync complete',
          current: total,
          total,
          percentage: 100,
          message: summary,
        });
        if (!options?.scheduled || failedLabels.length > 0) {
          const toastText = didResetToManual ? `${summary} · Auto-Push reset to Manual Only` : summary;
          showToast(toastText, failedLabels.length > 0 ? 'info' : 'success');
        }
      } finally {
        setIsSyncing(false);
        setLastSyncCompletedAt(Date.now());
      }
    },
    [
      db,
      driveSessionExpired,
      importNotesBatch,
      executeGoogleDriveSyncWithMode,
      setSecondaryPaused,
      setSyncPaused,
      showToast,
    ]
  );

  const pushPrimarySync = useCallback(
    () => triggerSync({ targetScope: 'primary', modeOverride: 'push' }),
    [triggerSync]
  );

  const pushSecondarySync = useCallback(
    () => triggerSync({ targetScope: 'secondary', modeOverride: 'push' }),
    [triggerSync]
  );

  // Unified Joplin-style explicit manual Cloud Drive directory importer (folders + .md files)
  const importCloudDriveDirectory = useCallback(
    async (
      provider: 'gdrive' | 'onedrive' | 'dropbox',
      folderRef?: string,
      folderName?: string,
      tokenOverride?: string,
      destinationNotebook?: string
    ): Promise<CloudDirectoryImportSummary> => {
      setIsSyncing(true);
      setSyncProgress({
        active: true,
        phase: 'scanning',
        current: 0,
        total: 0,
        percentage: 2,
        message: `Connecting to ${provider === 'gdrive' ? 'Google Drive' : provider === 'onedrive' ? 'OneDrive' : 'Dropbox'}...`,
      });

      try {
        let result: {
          notes: Note[];
          folders: string[];
          failedCount?: number;
          scannedSubfoldersCount?: number;
          skippedItems?: ImportSkippedItem[];
        };
        let targetLabel = folderName || folderRef || 'Cloud Drive';

        if (provider === 'gdrive') {
          const currentUser = getCurrentUser();
          const profileId = activeProfileIdRef.current;
          const token =
            tokenOverride?.trim() ||
            (await getValidGoogleAccessToken({
              profileId,
              requiredScope: 'full',
            }).catch(() => null)) ||
            getGoogleDriveAccessToken('full', profileId) ||
            (await fetchGoogleDriveToken(!currentUser, 'full', profileId));
          setDriveSessionExpired(false);

          const isRoot = !folderRef || folderRef === 'root';
          targetLabel = isRoot
            ? 'Google Drive'
            : folderName || syncConfig.gdriveFolderName || 'Google Drive Folder';
          const targetId = isRoot ? 'root' : folderRef;

          result = await scanDriveDirectoryForImport(token, targetId, targetLabel, (progress) => {
            setSyncProgress(progress);
          });
        } else if (provider === 'onedrive') {
          const token =
            tokenOverride?.trim() ||
            syncConfig.oneDriveAccessToken?.trim() ||
            getPersistedOAuthToken('onedrive', activeProfileIdRef.current);
          if (!token) {
            throw new Error('Enter or grab a OneDrive access token before scanning folders.');
          }
          const pathToScan = (folderRef ?? 'NoteNotes').trim();
          targetLabel = pathToScan || 'OneDrive';
          result = await scanOneDriveFolderForImport(token, pathToScan, (progress) => {
            setSyncProgress(progress);
          });
        } else {
          const activePid = activeProfileIdRef.current;
          const refreshedToken = tokenOverride?.trim()
            ? null
            : await ensureFreshDropboxAccessToken(activePid, syncConfig.dropboxClientId);
          const token =
            tokenOverride?.trim() ||
            refreshedToken?.trim() ||
            syncConfig.dropboxAccessToken?.trim() ||
            getPersistedOAuthToken('dropbox', activePid);
          if (!token) {
            throw new Error('Enter or grab a Dropbox access token before scanning folders.');
          }
          const pathToScan = (folderRef ?? '').trim();
          targetLabel = pathToScan.replace(/^\/+/, '') || 'Dropbox';
          result = await scanDropboxFolderForImport(
            token,
            pathToScan,
            (progress) => {
              setSyncProgress(progress);
            },
            {
              profileId: activePid,
              clientId: syncConfig.dropboxClientId || DEFAULT_DROPBOX_APP_KEY,
            }
          );
        }

        const cleanDest = destinationNotebook?.trim();
        if (cleanDest) {
          const remapPath = (nb: string) => {
            if (nb === targetLabel) return cleanDest;
            if (nb.startsWith(`${targetLabel}/`)) return `${cleanDest}${nb.slice(targetLabel.length)}`;
            return `${cleanDest}/${nb}`;
          };
          result = {
            ...result,
            folders: Array.from(new Set(result.folders.map(remapPath))),
            notes: result.notes.map(n => ({ ...n, notebook: remapPath(n.notebook) })),
          };
        }

        if (result.folders.length > 0) {
          await registerFoldersBatch(result.folders);
        }

        let importedCount = 0;
        let updatedCount = 0;
        let skippedCount = 0;
        let removedDuplicatesCount = 0;
        const failedCount = result.failedCount ?? 0;
        const scannedSubfoldersCount =
          result.scannedSubfoldersCount ?? Math.max(0, result.folders.length - 1);
        const combinedSkippedItems: ImportSkippedItem[] = [...(result.skippedItems || [])];

        if (result.notes.length > 0) {
          setSyncProgress({
            active: true,
            phase: 'importing',
            stage: 'Saving to vault…',
            current: 0,
            total: result.notes.length,
            percentage: 95,
            message: `Checking SHA-256 hashes & saving ${result.notes.length} note(s)…`,
          });
          const counts = await importNotesBatch(result.notes, {
            source: provider === 'gdrive' ? 'gdrive' : 'cloud',
            runAutoClean: editorPrefsRef.current.autoCleanDuplicates,
            showToastOnClean: true,
            onProgress: (cur, tot, message) => {
              setSyncProgress({
                active: true,
                phase: 'importing',
                stage: 'Saving to vault…',
                current: cur,
                total: tot,
                percentage: Math.min(99, 95 + Math.round((cur / Math.max(1, tot)) * 4)),
                message,
              });
            },
          });
          importedCount = counts.importedCount;
          updatedCount = counts.updatedCount;
          skippedCount = counts.skippedCount;
          removedDuplicatesCount = counts.removedDuplicatesCount;
          for (const item of counts.skippedItems) {
            if (combinedSkippedItems.length < 200) {
              combinedSkippedItems.push(item);
            }
          }
          setSelectedNotebook(result.folders[0] || null);
          setViewFilter('all');
          setSelectedTag(null);
        } else if (editorPrefsRef.current.autoCleanDuplicates) {
          const cleanRes = await cleanVaultDuplicates({ suppressToast: true });
          removedDuplicatesCount = cleanRes.removedCount;
          if (removedDuplicatesCount > 0) {
            showToast(
              `Removed ${removedDuplicatesCount} duplicate note${removedDuplicatesCount === 1 ? '' : 's'}`
            );
          }
        }

        const summaryMsg =
          result.notes.length > 0 || result.folders.length > 0 || failedCount > 0
            ? `Import from "${targetLabel}": ${scannedSubfoldersCount} subfolder(s) scanned, ${importedCount} imported, ${updatedCount} updated, ${combinedSkippedItems.length} skipped, ${removedDuplicatesCount} duplicate(s) cleaned.`
            : `No .md files found in "${targetLabel}" (${scannedSubfoldersCount} subfolder(s) scanned).`;

        setSyncProgress({
          active: false,
          phase: 'done',
          stage: 'Import complete',
          current: result.notes.length,
          total: result.notes.length + failedCount,
          percentage: 100,
          message: summaryMsg,
        });

        return {
          notesCount: result.notes.length,
          importedCount,
          updatedCount,
          skippedCount,
          removedDuplicatesCount,
          failedCount,
          foldersCount: result.folders.length,
          scannedSubfoldersCount,
          skippedItems: combinedSkippedItems,
        };
      } catch (err) {
        console.error('Cloud folder import failed:', err);
        setSyncProgress({
          active: false,
          phase: 'error',
          current: 0,
          total: 0,
          percentage: 0,
          message: err instanceof Error ? err.message : 'Failed to import folder from cloud drive.',
        });
        throw err;
      } finally {
        setIsSyncing(false);
      }
    },
    [syncConfig, registerFoldersBatch, importNotesBatch, cleanVaultDuplicates, showToast]
  );

  const importSpecificGoogleDriveFiles = useCallback(
    async (
      files: DriveBrowseFile[],
      notebookName = 'Google Drive',
      tokenOverride?: string
    ): Promise<CloudDirectoryImportSummary> => {
      setIsSyncing(true);
      setSyncProgress({
        active: true,
        phase: 'downloading',
        current: 0,
        total: files.length,
        percentage: 5,
        message: `Downloading ${files.length} selected file(s) from Google Drive...`,
      });

      try {
        const currentUser = getCurrentUser();
        const profileId = activeProfileIdRef.current;
        const token =
          tokenOverride?.trim() ||
          (await getValidGoogleAccessToken({
            profileId,
            requiredScope: 'full',
          }).catch(() => null)) ||
          getGoogleDriveAccessToken('full', profileId) ||
          (await fetchGoogleDriveToken(!currentUser, 'full', profileId));
        setDriveSessionExpired(false);

        const result = await importSpecificDriveFiles(token, files, notebookName, (p) => setSyncProgress(p));
        if (result.folders.length > 0) {
          await registerFoldersBatch(result.folders);
        }

        let importedCount = 0;
        let updatedCount = 0;
        let skippedCount = 0;
        let removedDuplicatesCount = 0;
        const failedCount = result.failedCount ?? 0;
        const combinedSkippedItems: ImportSkippedItem[] = [...(result.skippedItems || [])];

        if (result.notes.length > 0) {
          const counts = await importNotesBatch(result.notes, {
            source: 'gdrive',
            runAutoClean: editorPrefsRef.current.autoCleanDuplicates,
            showToastOnClean: true,
          });
          importedCount = counts.importedCount;
          updatedCount = counts.updatedCount;
          skippedCount = counts.skippedCount;
          removedDuplicatesCount = counts.removedDuplicatesCount;
          for (const item of counts.skippedItems) {
            if (combinedSkippedItems.length < 200) {
              combinedSkippedItems.push(item);
            }
          }
          setSelectedNotebook(result.folders[0] || null);
          setViewFilter('all');
          setSelectedTag(null);
        }

        setSyncProgress({
          active: false,
          phase: 'done',
          current: result.notes.length,
          total: files.length,
          percentage: 100,
          message: `Imported ${importedCount} new, ${updatedCount} updated file(s) into "${notebookName}".`,
        });

        return {
          notesCount: result.notes.length,
          importedCount,
          updatedCount,
          skippedCount,
          removedDuplicatesCount,
          failedCount,
          foldersCount: result.folders.length,
          scannedSubfoldersCount: 0,
          skippedItems: combinedSkippedItems,
        };
      } catch (err) {
        setSyncProgress({
          active: false,
          phase: 'error',
          current: 0,
          total: 0,
          percentage: 0,
          message: err instanceof Error ? err.message : 'Failed to import selected Google Drive files.',
        });
        throw err;
      } finally {
        setIsSyncing(false);
      }
    },
    [registerFoldersBatch, importNotesBatch]
  );

  // Scan the 'NoteNotes' (or selected) Google Drive folder for .md files and import them into the vault
  const scanAndImportGoogleDrive = useCallback(
    async (folderId?: string, folderName?: string) => {
      const res = await importCloudDriveDirectory('gdrive', folderId, folderName);
      return res.notesCount;
    },
    [importCloudDriveDirectory]
  );

  // Derived active note (null when no tab/note is selected)
  const activeNote = useMemo(() => {
    if (!activeNoteId) return null;
    return notes.find(n => n.id === activeNoteId) || null;
  }, [notes, activeNoteId]);

  // Notebooks tree list (expands nested paths like Work/Projects -> Work, Work/Projects)
  const prevNotebooksRef = useRef<string[]>([]);
  const notebooks = useMemo(() => {
    const set = new Set<string>();
    const addWithAncestors = (path: string) => {
      const parts = path.split('/').map(s => s.trim()).filter(Boolean);
      let acc = '';
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        set.add(acc);
      }
    };
    customNotebooks.forEach(addWithAncestors);
    notes.forEach(n => {
      if (n.notebook) addWithAncestors(n.notebook);
    });
    const next = Array.from(set).sort();
    const prev = prevNotebooksRef.current;
    if (next.length === prev.length && next.every((v, i) => v === prev[i])) {
      return prev;
    }
    prevNotebooksRef.current = next;
    return next;
  }, [notes, customNotebooks]);

  // Tags list (structurally memoized so note body edits don't change array identity)
  const prevTagsRef = useRef<string[]>([]);
  const tags = useMemo(() => {
    const set = new Set<string>();
    notes.forEach(n => {
      n.tags?.forEach(t => set.add(t));
    });
    const next = Array.from(set).sort();
    const prev = prevTagsRef.current;
    if (next.length === prev.length && next.every((v, i) => v === prev[i])) {
      return prev;
    }
    prevTagsRef.current = next;
    return next;
  }, [notes]);

  // Sidebar folder counts & view counts (single-pass & structurally memoized)
  const prevSidebarSummaryRef = useRef<SidebarSummary | null>(null);
  const sidebarSummary = useMemo<SidebarSummary>(() => {
    let activeNotesCount = 0;
    let trashCount = 0;
    let pinnedCount = 0;
    let openTodosCount = 0;
    const folderCounts: Record<string, number> = {};

    for (const note of notes) {
      if (note.trash) {
        trashCount++;
        continue;
      }
      activeNotesCount++;
      if (note.pinned) pinnedCount++;
      if (note.isTodo && !note.todoCompleted) openTodosCount++;
      if (note.notebook) {
        const parts = note.notebook.split('/').filter(Boolean);
        let prefix = '';
        for (let i = 0; i < parts.length; i++) {
          prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
          folderCounts[prefix] = (folderCounts[prefix] || 0) + 1;
        }
      }
    }

    const prev = prevSidebarSummaryRef.current;
    if (
      prev &&
      prev.activeNotesCount === activeNotesCount &&
      prev.trashCount === trashCount &&
      prev.pinnedCount === pinnedCount &&
      prev.openTodosCount === openTodosCount
    ) {
      const prevKeys = Object.keys(prev.folderCounts);
      const nextKeys = Object.keys(folderCounts);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every(k => prev.folderCounts[k] === folderCounts[k])
      ) {
        return prev;
      }
    }

    const nextSummary: SidebarSummary = {
      activeNotesCount,
      trashCount,
      pinnedCount,
      openTodosCount,
      folderCounts,
    };
    prevSidebarSummaryRef.current = nextSummary;
    return nextSummary;
  }, [notes]);

  const trimmedSearchQuery = searchQuery.trim();
  const activeFolderSubtree = useMemo(() => {
    if (!selectedNotebook) return null;
    if (!includeSubnotebooks && !trimmedSearchQuery) return null;
    return getDescendantFolderIds(selectedNotebook, notebooks);
  }, [selectedNotebook, includeSubnotebooks, trimmedSearchQuery, notebooks]);

  // Filtered & sorted notes list
  const filteredNotes = useMemo(() => {
    const list = notes.filter(n => {
      if (viewFilter === 'trash') return n.trash;
      if (n.trash) return false;
      if (viewFilter === 'pinned' && !n.pinned) return false;
      if (viewFilter === 'todos' && !n.isTodo) return false;
      if (selectedNotebook) {
        const matchesNotebook = activeFolderSubtree
          ? activeFolderSubtree.has(n.notebook)
          : n.notebook === selectedNotebook;
        if (!matchesNotebook) return false;
      }
      if (selectedTag && !n.tags?.includes(selectedTag)) return false;
      if (trimmedSearchQuery) {
        const q = trimmedSearchQuery.toLowerCase();
        return n.title.toLowerCase().includes(q) || n.content.toLowerCase().includes(q);
      }
      return true;
    });

    const dir = editorPrefs.sortOrder === 'asc' ? 1 : -1;
    const wcCache = wordCountCacheRef.current;
    const wordCountOf = (n: Note) => {
      const cached = wcCache.get(n.id);
      if (cached && cached.rev === n.rev) return cached.words;
      const t = n.content.trim();
      const w = t ? t.split(/\s+/).length : 0;
      wcCache.set(n.id, { rev: n.rev, words: w });
      return w;
    };

    return [...list].sort((a, b) => {
      if (editorPrefs.pinnedFirst && a.pinned !== b.pinned) {
        return a.pinned ? -1 : 1;
      }
      if (editorPrefs.sortBy === 'title') {
        return a.title.localeCompare(b.title) * dir;
      }
      if (editorPrefs.sortBy === 'createdAt') {
        return ((a.createdAt || a.updatedAt) - (b.createdAt || b.updatedAt)) * dir;
      }
      if (editorPrefs.sortBy === 'words') {
        return (wordCountOf(a) - wordCountOf(b)) * dir;
      }
      return (a.updatedAt - b.updatedAt) * dir;
    });
  }, [
    notes,
    viewFilter,
    selectedNotebook,
    activeFolderSubtree,
    selectedTag,
    trimmedSearchQuery,
    editorPrefs,
  ]);

  // Global tasks aggregator (lazy: only computed when Tasks modal is open)
  const allTasks = useMemo(() => {
    if (!isTaskModalOpen) return [];
    const tasks: TaskItem[] = [];
    notes.filter(n => !n.trash).forEach(note => {
      if (!note.content.includes('- [')) return;
      const lines = note.content.split('\n');
      lines.forEach((line, idx) => {
        const trimmed = line.trim();
        if (trimmed.startsWith('- [ ]') || trimmed.startsWith('- [x]')) {
          const completed = trimmed.startsWith('- [x]');
          const text = trimmed.substring(5).trim();
          tasks.push({
            id: `${note.id}-${idx}`,
            noteId: note.id,
            noteTitle: note.title,
            text,
            completed,
            lineIndex: idx,
          });
        }
      });
    });
    return tasks;
  }, [notes, isTaskModalOpen]);

  const toggleTaskInNote = useCallback(async (noteId: string, lineIndex: number) => {
    const note = notesRef.current.find(n => n.id === noteId);
    if (!note) return;
    const lines = note.content.split('\n');
    if (lines[lineIndex]) {
      if (lines[lineIndex].includes('- [ ]')) {
        lines[lineIndex] = lines[lineIndex].replace('- [ ]', '- [x]');
      } else if (lines[lineIndex].includes('- [x]')) {
        lines[lineIndex] = lines[lineIndex].replace('- [x]', '- [ ]');
      }
      await updateNote(noteId, { content: lines.join('\n') });
    }
  }, [updateNote]);

  // Outgoing wikilinks and incoming backlinks for active note (lazy, rev-cached & structurally memoized)
  const prevOutgoingWikilinksRef = useRef<string[]>([]);
  const outgoingWikilinks = useMemo(() => {
    const next =
      !isInspectorOpen || !activeNote || !activeNote.content.includes('[[')
        ? []
        : Array.from(
            new Set(
              Array.from(activeNote.content.matchAll(/\[\[([^\]]+)\]\]/g), m => m[1])
            )
          );
    const prev = prevOutgoingWikilinksRef.current;
    if (next.length === prev.length && next.every((v, i) => v === prev[i])) {
      return prev;
    }
    prevOutgoingWikilinksRef.current = next;
    return next;
  }, [activeNote, isInspectorOpen]);

  const prevIncomingBacklinksRef = useRef<BacklinkInfo[]>([]);
  const incomingBacklinks = useMemo(() => {
    if (!isInspectorOpen || !activeNote) {
      if (prevIncomingBacklinksRef.current.length === 0) return prevIncomingBacklinksRef.current;
      prevIncomingBacklinksRef.current = [];
      return prevIncomingBacklinksRef.current;
    }
    const backlinks: BacklinkInfo[] = [];
    const targetTitle = activeNote.title.toLowerCase();
    if (!targetTitle) {
      if (prevIncomingBacklinksRef.current.length === 0) return prevIncomingBacklinksRef.current;
      prevIncomingBacklinksRef.current = [];
      return prevIncomingBacklinksRef.current;
    }
    const linkCache = wikilinkCacheRef.current;

    for (const note of notes) {
      if (note.trash || note.id === activeNote.id) continue;
      let cached = linkCache.get(note.id);
      if (!cached || cached.rev !== note.rev) {
        const lowerSet = new Set<string>();
        if (note.content.includes('[[')) {
          const matches = note.content.matchAll(/\[\[([^\]]+)\]\]/g);
          for (const m of matches) {
            lowerSet.add(m[1].toLowerCase());
          }
        }
        cached = {
          rev: note.rev,
          lowerSet,
          snippet: note.content.substring(0, 100) + '...',
        };
        linkCache.set(note.id, cached);
      }
      if (cached.lowerSet.has(targetTitle)) {
        backlinks.push({
          sourceNoteId: note.id,
          sourceTitle: note.title,
          snippet: cached.snippet,
        });
      }
    }
    const prev = prevIncomingBacklinksRef.current;
    if (
      backlinks.length === prev.length &&
      backlinks.every(
        (b, i) =>
          b.sourceNoteId === prev[i].sourceNoteId &&
          b.sourceTitle === prev[i].sourceTitle &&
          b.snippet === prev[i].snippet
      )
    ) {
      return prev;
    }
    prevIncomingBacklinksRef.current = backlinks;
    return backlinks;
  }, [activeNote, notes, isInspectorOpen]);

  const prevDriveBackupStatusRef = useRef<DriveBackupStatus | null>(null);
  const driveBackupStatus = useMemo<DriveBackupStatus>(() => {
    const activeNotes = notes.filter(
      n => !n.trash && !/(^|\/)\.[^/]+(\/|$)/i.test((n.notebook || '').replace(/\\/g, '/').trim())
    );
    const pendingCount = activeNotes.filter(
      n => !n.driveBackupFileId || !n.lastBackedUpAt || n.updatedAt > n.lastBackedUpAt
    ).length;
    const hasAnyBackup = activeNotes.some(n => Boolean(n.driveBackupFileId));

    let nextStatus: DriveBackupStatus;
    if (isBackingUpDrive) {
      const count = pendingCount > 0 ? pendingCount : 1;
      nextStatus = {
        state: 'backing-up',
        pendingCount,
        label: `Backing up ${count} note${count === 1 ? '' : 's'}...`,
        lastRunAt: lastDriveBackupAt ?? undefined,
      };
    } else if (syncPaused) {
      nextStatus = {
        state: 'paused',
        pendingCount,
        label: pendingCount > 0 ? `Sync Paused (${pendingCount} local)` : 'Sync Paused',
        lastRunAt: lastDriveBackupAt ?? undefined,
      };
    } else if (driveSessionExpired) {
      nextStatus = {
        state: 'error',
        pendingCount,
        label: 'Drive session expired — reconnect',
        lastRunAt: lastDriveBackupAt ?? undefined,
      };
    } else if (driveBackupError) {
      nextStatus = {
        state: 'error',
        pendingCount,
        label: 'Drive Backup: Attention needed',
        lastRunAt: lastDriveBackupAt ?? undefined,
      };
    } else if (hasAnyBackup || syncConfig.autoBackupDriveEdits || syncConfig.driveBackupFolderId || lastDriveBackupAt) {
      if (pendingCount === 0) {
        nextStatus = {
          state: 'up-to-date',
          pendingCount: 0,
          label: 'Drive Backup: Up to date',
          lastRunAt: lastDriveBackupAt ?? undefined,
        };
      } else {
        nextStatus = {
          state: 'pending',
          pendingCount,
          label: `Drive Backup: ${pendingCount} pending`,
          lastRunAt: lastDriveBackupAt ?? undefined,
        };
      }
    } else {
      nextStatus = {
        state: 'idle',
        pendingCount,
        label: `Drive Backup (${activeProfile.slug}): Ready`,
      };
    }

    const prev = prevDriveBackupStatusRef.current;
    if (
      prev &&
      prev.state === nextStatus.state &&
      prev.pendingCount === nextStatus.pendingCount &&
      prev.label === nextStatus.label &&
      prev.lastRunAt === nextStatus.lastRunAt
    ) {
      return prev;
    }
    prevDriveBackupStatusRef.current = nextStatus;
    return nextStatus;
  }, [notes, isBackingUpDrive, syncPaused, driveSessionExpired, driveBackupError, syncConfig.autoBackupDriveEdits, syncConfig.driveBackupFolderId, lastDriveBackupAt, activeProfile.slug]);

  const flushAndClearTimersForProfileSwitch = useCallback(async () => {
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('notenotes:flush-editor'));
      await new Promise<void>(resolve => setTimeout(resolve, 45));
    }

    for (const timer of versionTimersRef.current.values()) {
      clearTimeout(timer);
    }
    versionTimersRef.current.clear();

    for (const timer of contentHashTimersRef.current.values()) {
      clearTimeout(timer);
    }
    contentHashTimersRef.current.clear();

    if (autoDriveBackupTimerRef.current) {
      clearTimeout(autoDriveBackupTimerRef.current);
      autoDriveBackupTimerRef.current = null;
    }

    dirtyVersionNoteIdsRef.current.clear();
    versionBaselineRef.current.clear();
    wordCountCacheRef.current.clear();
    wikilinkCacheRef.current.clear();
  }, []);

  const switchProfile = useCallback(
    async (
      targetProfileId: string,
      options?: { skipPersistActive?: boolean; silentToast?: boolean; forceReload?: boolean }
    ): Promise<boolean> => {
      const isSameProfile = targetProfileId === activeProfileIdRef.current;
      if (isSameProfile && !options?.forceReload) {
        if (!options?.skipPersistActive) {
          setActiveProfileId(targetProfileId);
        }
        return true;
      }

      const currentProfiles = listProfiles();
      const targetProfile = currentProfiles.find(p => p.id === targetProfileId);
      if (!targetProfile) return false;

      const previousProfileId = activeProfileIdRef.current;

      // Prevent quick-cache or auto-sync from running mid-transition
      isVaultReadyRef.current = false;
      setIsVaultReady(false);

      // Flush pending draft edits and wait for DB put to settle before closing old DB
      await flushAndClearTimersForProfileSwitch();

      // Snapshot previous profile quick cache + note count only when switching to a different vault
      if (!isSameProfile) {
        writeProfileQuickCache(previousProfileId, {
          notes: notesRef.current,
          activeNoteId: activeNoteIdRef.current,
          openTabs,
          customNotebooks,
          editorPrefs: editorPrefsRef.current,
        });
        updateProfileNoteCount(
          previousProfileId,
          notesRef.current.filter(n => !n.trash).length
        );
      }

      // Pause background sync during transition to prevent cross-vault writes
      syncPausedRef.current = true;
      setSyncPausedState(true);

      // Close active DB before switching
      closeProfileDatabase(dbRef.current);
      dbRef.current = null;
      setDb(null);

      // Activate target profile immediately and persist synchronously
      if (!options?.skipPersistActive) {
        setActiveProfileId(targetProfile.id);
      }
      setProfiles(listProfiles());
      activeProfileIdRef.current = targetProfile.id;
      activeProfileRef.current = targetProfile;
      setActiveProfileIdState(targetProfile.id);

      // Reset transient UI state & open tabs
      setSelectedNotebookRaw(null);
      setLastNotebookForProfile(readLastNotebookForProfile(targetProfile.id));
      setSelectedTag(null);
      setViewFilter('all');
      setSearchQuery('');
      setDriveBackupError(null);
      setLastDriveBackupAt(null);
      setBulkDeletePrompt(null);
      pendingBulkDeleteActionRef.current = null;
      setEmptyVaultPrompt(null);
      setSyncProgress(IDLE_SYNC_PROGRESS);
      setIsHistoryDrawerOpen(false);
      setIsNotePropertiesOpen(false);
      setIsFindReplaceOpen(false);

      // Hydrate quick cache immediately for <100ms UI switch
      const cachedTarget = readProfileQuickCache(targetProfile.id);
      const cachedNotes = cachedTarget?.notes || [];
      const cachedTabs = cachedTarget?.openTabs || [];
      if (cachedTarget && cachedNotes.length > 0) {
        const migratedCached = cachedNotes.map(n => ({
          ...n,
          notebook: migrateInboxNotebookPath(n.notebook),
        }));
        notesRef.current = migratedCached;
        setNotes(migratedCached);
        setOpenTabs(
          Array.isArray(cachedTarget.openTabs)
            ? cachedTarget.openTabs
            : [migratedCached[0].id]
        );
        setActiveNoteIdRaw(
          typeof cachedTarget.activeNoteId === 'string'
            ? cachedTarget.activeNoteId
            : migratedCached[0].id
        );
        setCustomNotebooks(cachedTarget.customNotebooks || []);
        setEditorPrefs(
          cachedTarget.editorPrefs
            ? { ...DEFAULT_EDITOR_PREFS, ...cachedTarget.editorPrefs }
            : DEFAULT_EDITOR_PREFS
        );
      } else {
        notesRef.current = [];
        setNotes([]);
        setOpenTabs([]);
        setActiveNoteIdRaw('');
        setCustomNotebooks([]);
        setEditorPrefs(
          cachedTarget?.editorPrefs
            ? { ...DEFAULT_EDITOR_PREFS, ...cachedTarget.editorPrefs }
            : DEFAULT_EDITOR_PREFS
        );
      }

      try {
        // Load target profile IndexedDB, imageStore, OAuth tokens, and config
        await loadProfileVault(targetProfile.id);
      } finally {
        if (activeProfileIdRef.current === targetProfile.id) {
          isVaultReadyRef.current = true;
          setIsVaultReady(true);
        }
      }

      if (!options?.silentToast) {
        showToast(`Switched to "${targetProfile.name}" vault (${targetProfile.slug})`);
      }
      return true;
    },
    [customNotebooks, flushAndClearTimersForProfileSwitch, loadProfileVault, openTabs, showToast]
  );

  const switchProfileRef = useRef(switchProfile);
  switchProfileRef.current = switchProfile;

  const createNewProfile = useCallback(
    async (opts: {
      name: string;
      slug?: string;
      color?: ProfileColorValue;
      pin?: string;
      switchImmediately?: boolean;
    }): Promise<VaultProfile> => {
      let profile = createProfileRecord({
        name: opts.name,
        slug: opts.slug,
        color: opts.color,
      });

      if (opts.pin?.trim()) {
        const pinHash = await hashProfilePin(profile.id, opts.pin.trim());
        if (pinHash) {
          profile = updateProfileRecord(profile.id, { pinHash }) || { ...profile, pinHash };
        }
      }

      await seedEmptyProfileVault(profile);

      setProfiles(listProfiles());
      if (opts.switchImmediately !== false) {
        await switchProfile(profile.id);
      } else {
        showToast(`Created isolated vault "${profile.name}"`);
      }
      return profile;
    },
    [showToast, switchProfile]
  );

  const cloneActiveProfile = useCallback(
    async (opts: {
      name: string;
      slug?: string;
      color?: ProfileColorValue;
      pin?: string;
      switchImmediately?: boolean;
    }): Promise<VaultProfile> => {
      await flushAndClearTimersForProfileSwitch();
      const sourceProfile = activeProfileRef.current;
      let targetProfile = createProfileRecord({
        name: opts.name,
        slug: opts.slug,
        color: opts.color || sourceProfile.color,
      });

      if (opts.pin?.trim()) {
        const pinHash = await hashProfilePin(targetProfile.id, opts.pin.trim());
        if (pinHash) {
          targetProfile =
            updateProfileRecord(targetProfile.id, { pinHash }) || { ...targetProfile, pinHash };
        }
      }

      const cloned = await cloneProfileVault(sourceProfile.id, targetProfile, dbRef.current);
      setProfiles(listProfiles());

      if (opts.switchImmediately !== false) {
        await switchProfile(targetProfile.id);
        showToast(
          `Cloned ${cloned.noteCount} note(s) into "${targetProfile.name}" (sync paused for safety)`
        );
      } else {
        showToast(
          `Cloned ${cloned.noteCount} note(s) into isolated vault "${targetProfile.name}"`
        );
      }
      return targetProfile;
    },
    [flushAndClearTimersForProfileSwitch, showToast, switchProfile]
  );

  const updateProfileDetails = useCallback(
    async (
      profileId: string,
      updates: { name?: string; color?: ProfileColorValue; newPin?: string; clearPin?: boolean }
    ) => {
      let pinHashUpdate: string | undefined;
      if (updates.clearPin) {
        pinHashUpdate = undefined;
      } else if (updates.newPin?.trim()) {
        pinHashUpdate = await hashProfilePin(profileId, updates.newPin.trim());
      }

      const patch: Partial<Omit<VaultProfile, 'id' | 'createdAt'>> = {};
      if (updates.name !== undefined) patch.name = updates.name.trim();
      if (updates.color !== undefined) patch.color = updates.color;
      if (updates.clearPin) patch.pinHash = undefined;
      else if (pinHashUpdate !== undefined) patch.pinHash = pinHashUpdate;

      updateProfileRecord(profileId, patch);
      setProfiles(listProfiles());
      showToast('Vault profile updated');
    },
    [showToast]
  );

  const deleteProfile = useCallback(
    async (targetProfileId: string): Promise<boolean> => {
      const all = listProfiles();
      if (all.length <= 1) {
        showToast('Cannot delete the last remaining vault profile', 'info');
        return false;
      }

      const target = all.find(p => p.id === targetProfileId);
      if (!target) return false;

      if (targetProfileId === activeProfileIdRef.current) {
        const fallback = all.find(p => p.id !== targetProfileId);
        if (!fallback) return false;
        await switchProfile(fallback.id);
      }

      await deleteProfileVaultStorage(targetProfileId);
      writeLastNotebookForProfile(targetProfileId, null);
      removeProfileFromRegistry(targetProfileId);
      setProfiles(listProfiles());
      showToast(`Deleted local vault "${target.name}" (cloud backups left untouched)`, 'info');
      return true;
    },
    [showToast, switchProfile]
  );

  const triggerSyncRef = useRef<
    (options?: {
      scheduled?: boolean;
      bypassBulkConfirm?: boolean;
      targetScope?: 'all' | 'primary' | 'secondary';
      modeOverride?: SyncMode;
    }) => Promise<void>
  >(triggerSync);
  triggerSyncRef.current = triggerSync;

  useEffect(() => {
    if (!isVaultReady) {
      setNextAutoSyncAt(null);
      return;
    }
    const effectiveMode = getEffectiveSyncMode(syncConfig);
    const intervalMinutes = normalizeSyncIntervalMinutes(
      syncConfig.syncIntervalMinutes,
      syncConfig.autoSync
    );
    const primaryReady =
      !syncPaused &&
      !(syncConfig.target === 'gdrive' && driveSessionExpired) &&
      isSpecificSyncTargetConfigured(syncConfig.target, syncConfig, activeProfileId);
    const secondaryReady =
      isSecondaryMirrorEnabled(syncConfig) &&
      !secondarySyncPaused &&
      isSpecificSyncTargetConfigured(syncConfig.secondaryTarget, syncConfig, activeProfileId);

    const blockedByTrayOrHidden = isHiddenToTray
      ? !syncConfig.allowBackgroundSyncInTray
      : isWindowHidden;

    if (
      effectiveMode !== 'push' ||
      intervalMinutes === 0 ||
      blockedByTrayOrHidden ||
      (!primaryReady && !secondaryReady)
    ) {
      setNextAutoSyncAt(null);
      return;
    }

    const delayMs = intervalMinutes * 60_000;
    const targetAt = Date.now() + delayMs;
    setNextAutoSyncAt(primaryReady ? targetAt : null);

    const timerId = window.setTimeout(() => {
      void triggerSyncRef.current({ scheduled: true });
    }, delayMs);

    return () => {
      window.clearTimeout(timerId);
    };
  }, [
    isVaultReady,
    syncConfig.syncMode,
    syncConfig.autoSync,
    syncConfig.syncIntervalMinutes,
    syncConfig.allowBackgroundSyncInTray,
    syncConfig.target,
    syncConfig.secondaryMirrorEnabled,
    syncConfig.secondaryTarget,
    syncConfig.gdriveAccessToken,
    syncConfig.oneDriveAccessToken,
    syncConfig.dropboxAccessToken,
    syncConfig.webdavUrl,
    syncConfig.s3Endpoint,
    syncConfig.s3Bucket,
    syncConfig.localFolderPath,
    syncPaused,
    secondarySyncPaused,
    driveSessionExpired,
    isWindowHidden,
    isHiddenToTray,
    activeProfileId,
    lastSyncCompletedAt,
  ]);

  const primarySync = useMemo(
    () =>
      resolvePrimarySyncStatus({
        syncConfig,
        profileId: activeProfileId,
        runtime: primarySyncRuntime,
        isPaused: syncPaused,
        isBackingUpDrive,
        driveBackupStatus,
        driveSessionExpired,
        driveBackupError,
      }),
    [
      syncConfig,
      activeProfileId,
      primarySyncRuntime,
      syncPaused,
      isBackingUpDrive,
      driveBackupStatus,
      driveSessionExpired,
      driveBackupError,
    ]
  );

  const secondarySync = useMemo(
    () =>
      resolveSecondarySyncStatus({
        syncConfig,
        profileId: activeProfileId,
        runtime: secondarySyncRuntime,
        isPaused: secondarySyncPaused,
      }),
    [syncConfig, activeProfileId, secondarySyncRuntime, secondarySyncPaused]
  );

  const applyExternalNoteUpdate = useCallback(
    (incomingNote: Note, targetProfileId?: string) => {
      if (targetProfileId && targetProfileId !== activeProfileIdRef.current) {
        return;
      }

      const existing = notesRef.current.find(n => n.id === incomingNote.id);
      if (
        existing &&
        existing.rev === incomingNote.rev &&
        existing.updatedAt >= incomingNote.updatedAt &&
        existing.content === incomingNote.content &&
        existing.title === incomingNote.title
      ) {
        return;
      }

      versionBaselineRef.current.set(incomingNote.id, {
        title: incomingNote.title,
        content: incomingNote.content,
      });

      setNotes(prev => {
        const idx = prev.findIndex(n => n.id === incomingNote.id);
        let nextList: Note[];
        if (idx >= 0) {
          nextList = [...prev];
          nextList[idx] = incomingNote;
        } else {
          nextList = [incomingNote, ...prev];
        }
        notesRef.current = nextList;
        return nextList;
      });

      if (incomingNote.notebook) {
        setCustomNotebooks(prev => {
          if (prev.includes(incomingNote.notebook)) return prev;
          return [...prev, incomingNote.notebook].sort();
        });
      }

      if (syncConfigRef.current.autoBackupDriveEdits && !isNoteTrashed(incomingNote)) {
        scheduleAutoDriveBackupRef.current();
      }
    },
    []
  );

  const reconnectGoogleDrive = useCallback(async () => {
    const profileId = activeProfileIdRef.current;
    const profileSlug = activeProfileRef.current.slug;
    const cfg = syncConfigRef.current;
    const rootBackupFolder = resolveBackupRootFolderName(cfg);
    const profileRemotePath = resolveProfileRemoteBasePath(cfg, profileSlug);

    const session = await reconnectGoogleDriveSession(profileId, 'backup');
    setDriveSessionExpired(false);
    setDriveBackupError(null);
    driveBackupFailureCountRef.current = 0;
    driveBackupBackoffUntilRef.current = 0;

    if (session.driveAccessToken) {
      try {
        const resolved = await ensureProfileDriveBackupFolder(
          session.driveAccessToken,
          rootBackupFolder,
          profileSlug
        );
        const nextCfg: SyncConfig = {
          ...syncConfigRef.current,
          target: syncConfigRef.current.target === 'none' ? 'gdrive' : syncConfigRef.current.target,
          rootBackupFolder,
          profileSlug,
          driveBackupFolderId: resolved.profileFolderId,
          driveBackupProfileKey: profileRemotePath,
          gdriveAccessToken: session.driveAccessToken,
        };
        syncConfigRef.current = nextCfg;
        setSyncConfig(nextCfg);
        const activeDb = dbRef.current || db;
        if (activeDb) {
          await activeDb.put('config', nextCfg, 'syncConfig');
        }
      } catch (err) {
        console.warn('Could not verify NoteNotes_Backup folder immediately after reconnect:', err);
      }
    }

    showToast(`Google Drive reconnected (${profileRemotePath})`);
  }, [db, showToast]);

  const dismissDriveSessionExpired = useCallback(() => {
    setDriveSessionExpired(false);
  }, []);

  useEffect(() => {
    const syncExpiryFlag = () => {
      const pid = activeProfileIdRef.current;
      const expired = isGoogleDriveTokenExpired(pid);
      setDriveSessionExpired(expired);
      if (expired) {
        setDriveBackupError(GDRIVE_EXPIRED_MESSAGE);
      } else if (getGoogleDriveAccessToken('backup', pid) || hasGoogleRefreshSession(pid)) {
        setDriveBackupError(prev => (prev === GDRIVE_EXPIRED_MESSAGE ? null : prev));
      }
    };

    const stopProactiveRefresh = startProactiveTokenRefreshLoop();
    const unsubDrive = subscribeToDriveAuthChanges(syncExpiryFlag);
    const unsubAuth = subscribeToAuthState(user => {
      if (!user && !hasGoogleRefreshSession(activeProfileIdRef.current)) {
        setDriveSessionExpired(false);
      } else {
        syncExpiryFlag();
      }
    });

    return () => {
      stopProactiveRefresh();
      unsubDrive();
      unsubAuth();
    };
  }, []);

  useEffect(() => {
    const api = getElectronDesktopBridge();
    const unsubTraySync = api?.onTraySyncNow?.(() => {
      void triggerSyncRef.current();
    });
    const unsubExternal = api?.onVaultExternalUpdate?.((payload: VaultExternalUpdatePayload) => {
      if (payload?.note) {
        applyExternalNoteUpdate(payload.note, payload.profileId);
        showToast(`Quick note saved: "${payload.note.title}"`);
      }
    });
    const unsubActiveProfile = api?.onActiveProfileChanged?.((nextProfileId: string) => {
      const cleanId = (nextProfileId || '').trim();
      setProfiles(listProfiles());
      if (cleanId && cleanId !== activeProfileIdRef.current) {
        void switchProfileRef.current(cleanId, { skipPersistActive: true, silentToast: true });
      }
    });

    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === PROFILES_REGISTRY_KEY) {
        setProfiles(listProfiles());
      }
      if (event.key === ACTIVE_PROFILE_ID_KEY && event.newValue) {
        const cleanId = event.newValue.trim();
        setProfiles(listProfiles());
        if (cleanId && cleanId !== activeProfileIdRef.current) {
          void switchProfileRef.current(cleanId, { skipPersistActive: true, silentToast: true });
        }
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('storage', handleStorageChange);
    }

    let channel: BroadcastChannel | null = null;
    if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
      try {
        channel = new BroadcastChannel(VAULT_SYNC_BROADCAST_CHANNEL);
        channel.onmessage = (event: MessageEvent) => {
          const data = event.data as { type?: string; payload?: VaultExternalUpdatePayload } | null;
          if (data?.type === 'vault:note-external-update' && data.payload?.note) {
            applyExternalNoteUpdate(data.payload.note, data.payload.profileId);
          }
        };
      } catch {
        channel = null;
      }
    }

    return () => {
      unsubTraySync?.();
      unsubExternal?.();
      unsubActiveProfile?.();
      if (typeof window !== 'undefined') {
        window.removeEventListener('storage', handleStorageChange);
      }
      try {
        channel?.close();
      } catch {
        // Ignore close errors
      }
    };
  }, [applyExternalNoteUpdate, showToast]);

  return {
    profiles,
    activeProfile,
    activeProfileId,
    isProfileModalOpen,
    setIsProfileModalOpen,
    switchProfile,
    createNewProfile,
    cloneActiveProfile,
    updateProfileDetails,
    deleteProfile,
    notes,
    activeNote,
    activeNoteId,
    setActiveNoteId,
    openTabs,
    setOpenTabs,
    syncConfig,
    updateSyncConfig,
    syncPaused,
    setSyncPaused,
    toggleSyncPaused,
    secondarySyncPaused,
    toggleSecondarySyncPaused,
    primarySync,
    secondarySync,
    pushPrimarySync,
    pushSecondarySync,
    nextAutoSyncAt,
    bulkDeletePrompt,
    approveBulkDeletePrompt,
    cancelBulkDeletePrompt,
    pullConfirmPrompt,
    approvePullConfirmPrompt,
    cancelPullConfirmPrompt,
    emptyVaultPrompt,
    restoreFromGoogleDriveForEmptyVault,
    pauseSyncFromEmptyVaultPrompt,
    dismissEmptyVaultPrompt,
    triggerSync,
    backupToGoogleDrive,
    createDatedDriveSnapshot,
    driveBackupStatus,
    driveSessionExpired,
    reconnectGoogleDrive,
    dismissDriveSessionExpired,
    scanAndImportGoogleDrive,
    importCloudDriveDirectory,
    importSpecificGoogleDriveFiles,
    importNotesBatch,
    isSyncing,
    syncProgress,
    setSyncProgress,
    dismissSyncProgress,
    notebooks,
    tags,
    sidebarSummary,
    filteredNotes,
    selectedNotebook,
    setSelectedNotebook,
    lastNotebookForProfile,
    includeSubnotebooks,
    setIncludeSubnotebooks,
    selectedTag,
    setSelectedTag,
    viewFilter,
    setViewFilter,
    searchQuery,
    setSearchQuery,
    isSidebarOpen,
    setIsSidebarOpen,
    isNoteListOpen,
    setIsNoteListOpen,
    isInspectorOpen,
    setIsInspectorOpen,
    isHistoryDrawerOpen,
    setIsHistoryDrawerOpen,
    isCommandPaletteOpen,
    setIsCommandPaletteOpen,
    isTaskModalOpen,
    setIsTaskModalOpen,
    isSyncModalOpen,
    setIsSyncModalOpen,
    isStatsModalOpen,
    setIsStatsModalOpen,
    isOptionsModalOpen,
    setIsOptionsModalOpen,
    optionsModalTab,
    setOptionsModalTab,
    openOptionsModal,
    isNotePropertiesOpen,
    setIsNotePropertiesOpen,
    isImportAppsModalOpen,
    setIsImportAppsModalOpen,
    editorMode,
    setEditorMode,
    cycleEditorMode,
    isFindReplaceOpen,
    setIsFindReplaceOpen,
    editorPrefs,
    updateEditorPrefs,
    shortcuts,
    updateShortcuts,
    hotstrings,
    updateHotstrings,
    customHotstrings,
    updateCustomHotstrings,
    createNote,
    createNotebook,
    renameNotebook,
    deleteNotebook,
    moveFolder,
    updateNote,
    moveNotesBatch,
    deleteNote,
    restoreNote,
    trashNotesBatch,
    emptyTrash,
    cleanVaultDuplicates,
    mergeDuplicateNotes,
    toastMessage,
    showToast,
    dismissToast,
    togglePin,
    toggleTodoType,
    toggleTodoCompleted,
    toggleLockNote,
    duplicateNote,
    saveRevisionSnapshot,
    restoreRevision,
    loadNoteVersions,
    restoreNoteVersion,
    togglePinVersion,
    flushEditSnapshotIfDirty,
    importMarkdownFiles,
    importFromOtherApps,
    exportSingleNoteMarkdown,
    exportSingleNoteHtml,
    applyExternalNoteUpdate,
    allTasks,
    toggleTaskInNote,
    outgoingWikilinks,
    incomingBacklinks,
  };
}
