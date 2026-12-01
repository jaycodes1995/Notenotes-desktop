import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { openDB, IDBPDatabase } from 'idb';
import {
  Note,
  NoteVersion,
  SyncConfig,
  SyncProgress,
  DriveBackupStatus,
  TaskItem,
  BacklinkInfo,
  EditorPreferences,
  ShortcutMap,
  HotstringMap,
  CustomHotstring,
  ImportSkippedItem,
  CloudDirectoryImportSummary,
} from '../types/note';
import {
  DEFAULT_EDITOR_PREFS,
  getDefaultShortcutMap,
  getDefaultHotstringMap,
  DEFAULT_CUSTOM_HOTSTRINGS,
} from '../services/shortcuts';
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
  ensureNoteNotesDriveFolder,
  backupNotesToGoogleDrive,
  backupDatedSnapshotToGoogleDrive,
  DEFAULT_DRIVE_BACKUP_FOLDER,
  DriveBackupUpdate,
  DriveBrowseFile,
} from '../services/sync/adapters/googleDriveAdapter';
import { oneDriveAdapter, scanOneDriveFolderForImport } from '../services/sync/adapters/oneDriveAdapter';
import { dropboxAdapter, scanDropboxFolderForImport } from '../services/sync/adapters/dropboxAdapter';
import { webdavAdapter } from '../services/sync/adapters/webdavAdapter';
import { s3Adapter } from '../services/sync/adapters/s3Adapter';
import { firebaseAdapter } from '../services/sync/adapters/firebaseAdapter';
import { encryptData } from '../services/sync/e2ee';
import {
  fetchGoogleDriveToken,
  getGoogleDriveAccessToken,
  getCurrentUser,
  scheduleLazyFirestoreInit,
} from '../services/auth/firebaseAuth';
import {
  clearPersistedOAuthToken,
  getPersistedOAuthRecord,
  getPersistedOAuthToken,
  savePersistedOAuthToken,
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

const QUICK_CACHE_KEY = 'notenotes_quick_cache_v1';
const AUTO_SNAPSHOT_DEBOUNCE_MS = 5 * 60 * 1000; // 5 minutes idle after last edit
const AUTO_SNAPSHOT_CHAR_THRESHOLD = 30;

const DEFAULT_SYNC_CONFIG: SyncConfig = {
  target: 'local',
  autoSync: false,
  syncIntervalMinutes: 15,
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

const INITIAL_NOTES: Note[] = [
  {
    id: 'welcome',
    title: 'Welcome to NoteNotes Desktop',
    content: `# Welcome to NoteNotes Desktop 🚀\n\nNoteNotes is an ultra-fast, local-first Markdown knowledge base designed for Windows and web.\n\n## Key Features\n- **3-Pane Workspace**: Folders, tags, open tabs, live preview, and backlinks inspector.\n- **WikiLinks**: Connect notes instantly using \[[Getting Started]] or \[[Markdown Guide]].\n- **Global Tasks**: Track todo items across all notes with Ctrl+T.\n- **Multi-Cloud & E2EE**: Sync securely with local folders, Google Drive, OneDrive, Dropbox, WebDAV, and S3 with zero-knowledge encryption.\n\n- [x] Explore the sidebar notebooks\n- [ ] Try creating a new note with Ctrl+N\n- [ ] Open the Command Palette with Ctrl+K`,
    notebook: 'Getting Started',
    tags: ['welcome', 'docs'],
    pinned: true,
    trash: false,
    updatedAt: Date.now(),
    rev: 1,
  },
  {
    id: 'getting-started',
    title: 'Getting Started',
    content: `# Getting Started with Markdown\n\nWrite effortlessly using standard Markdown syntax.\n\nCheck out our \[[Welcome to NoteNotes Desktop]] for overview.`,
    notebook: 'Getting Started',
    tags: ['docs'],
    pinned: true,
    trash: false,
    updatedAt: Date.now(),
    rev: 1,
  },
  {
    id: 'markdown-guide',
    title: 'Markdown Guide',
    content: `# Markdown Syntax Cheatsheet\n\n## Formatting\n- **Bold** (*Italic*)\n- Lists and task checklists\n- \`code snippets\`\n\n- [ ] Review markdown documentation\n- [x] Configure sync target`,
    notebook: 'Guides',
    tags: ['markdown', 'guide'],
    pinned: false,
    trash: false,
    updatedAt: Date.now(),
    rev: 1,
  },
];

interface QuickCacheSnapshot {
  notes?: Note[];
  activeNoteId?: string;
  openTabs?: string[];
  customNotebooks?: string[];
  editorPrefs?: EditorPreferences;
}

function readQuickCache(): QuickCacheSnapshot | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(QUICK_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as QuickCacheSnapshot;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeQuickCache(snapshot: QuickCacheSnapshot): void {
  if (typeof window === 'undefined') return;
  try {
    // Keep quick cache compact (<= 100 recent notes + open tabs) so JSON.stringify stays <3ms
    // and never overflows localStorage quota on 2,000+ note / 600k+ word vaults; IndexedDB is authoritative.
    const allNotes = snapshot.notes || [];
    const openSet = new Set(snapshot.openTabs || []);
    if (snapshot.activeNoteId) openSet.add(snapshot.activeNoteId);

    const openNotes = allNotes.filter(n => openSet.has(n.id));
    const otherRecent =
      allNotes.length <= 100
        ? allNotes.filter(n => !openSet.has(n.id))
        : [...allNotes]
            .filter(n => !openSet.has(n.id))
            .sort((a, b) => b.updatedAt - a.updatedAt)
            .slice(0, Math.max(0, 100 - openNotes.length));

    const compactNotes = [...openNotes, ...otherRecent].map(({ history: _h, ...rest }) => rest);
    window.localStorage.setItem(
      QUICK_CACHE_KEY,
      JSON.stringify({
        ...snapshot,
        notes: compactNotes,
      })
    );
  } catch {
    // Ignore localStorage quota exceeded for very large vaults; IndexedDB remains authoritative
  }
}

function migrateInboxNotebookPath(nb?: string): string {
  const trimmed = (nb || '').trim();
  if (!trimmed || trimmed === 'Inbox') return '';
  if (trimmed.startsWith('Inbox/')) return trimmed.slice('Inbox/'.length);
  return trimmed;
}

export function useNotesVault() {
  const initialCache = useMemo(() => readQuickCache(), []);
  const isMobileInitial = typeof window !== 'undefined' && window.innerWidth < 768;

  const [db, setDb] = useState<IDBPDatabase<NoteNotesDB> | null>(null);
  const dbRef = useRef<IDBPDatabase<NoteNotesDB> | null>(null);

  const [notes, setNotes] = useState<Note[]>(() =>
    initialCache?.notes && initialCache.notes.length > 0
      ? initialCache.notes.map(n => ({ ...n, notebook: migrateInboxNotebookPath(n.notebook) }))
      : INITIAL_NOTES
  );
  const notesRef = useRef<Note[]>(notes);
  notesRef.current = notes;

  const [activeNoteId, setActiveNoteId] = useState<string>(() => initialCache?.activeNoteId || 'welcome');
  const [openTabs, setOpenTabs] = useState<string[]>(() =>
    initialCache?.openTabs && initialCache.openTabs.length > 0 ? initialCache.openTabs : ['welcome']
  );
  const [syncConfig, setSyncConfig] = useState<SyncConfig>(DEFAULT_SYNC_CONFIG);
  const syncConfigRef = useRef<SyncConfig>(syncConfig);
  syncConfigRef.current = syncConfig;

  // Navigation filters
  const [selectedNotebook, setSelectedNotebook] = useState<string | null>(null);
  const [selectedTag, setSelectedTag] = useState<string | null>(null);
  const [viewFilter, setViewFilter] = useState<'all' | 'pinned' | 'todos' | 'trash'>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Sidebar & Inspector UI state (collapsed by default on mobile < 768px so editor fits immediately)
  const [isSidebarOpen, setIsSidebarOpen] = useState<boolean>(() => !isMobileInitial);
  const [isNoteListOpen, setIsNoteListOpen] = useState<boolean>(() => !isMobileInitial);
  const [isInspectorOpen, setIsInspectorOpen] = useState<boolean>(() => !isMobileInitial);
  const [isHistoryDrawerOpen, setIsHistoryDrawerOpen] = useState<boolean>(false);
  const [isCommandPaletteOpen, setIsCommandPaletteOpen] = useState<boolean>(false);
  const [isTaskModalOpen, setIsTaskModalOpen] = useState<boolean>(false);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState<boolean>(false);
  const [isStatsModalOpen, setIsStatsModalOpen] = useState<boolean>(false);
  const [isOptionsModalOpen, setIsOptionsModalOpen] = useState<boolean>(false);
  const [isNotePropertiesOpen, setIsNotePropertiesOpen] = useState<boolean>(false);
  const [isImportAppsModalOpen, setIsImportAppsModalOpen] = useState<boolean>(false);
  const [editorMode, setEditorMode] = useState<'edit' | 'preview'>('edit');
  const [isFindReplaceOpen, setIsFindReplaceOpen] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const isSyncingRef = useRef<boolean>(isSyncing);
  isSyncingRef.current = isSyncing;
  const [isBackingUpDrive, setIsBackingUpDrive] = useState<boolean>(false);
  const isBackingUpDriveRef = useRef<boolean>(isBackingUpDrive);
  isBackingUpDriveRef.current = isBackingUpDrive;
  const [driveBackupError, setDriveBackupError] = useState<string | null>(null);
  const [lastDriveBackupAt, setLastDriveBackupAt] = useState<number | null>(null);
  const [syncProgress, setSyncProgress] = useState<SyncProgress>(IDLE_SYNC_PROGRESS);
  const [customNotebooks, setCustomNotebooks] = useState<string[]>(
    () => initialCache?.customNotebooks || ['Getting Started', 'Guides', 'Work/Projects', 'Personal/Journal']
  );
  const [editorPrefs, setEditorPrefs] = useState<EditorPreferences>(() =>
    initialCache?.editorPrefs ? { ...DEFAULT_EDITOR_PREFS, ...initialCache.editorPrefs } : DEFAULT_EDITOR_PREFS
  );
  const editorPrefsRef = useRef<EditorPreferences>(editorPrefs);
  editorPrefsRef.current = editorPrefs;

  const activeNoteIdRef = useRef<string>(activeNoteId);
  activeNoteIdRef.current = activeNoteId;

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

  // Sync lightweight workspace snapshot to localStorage cache when typing has settled (2000ms debounce)
  useEffect(() => {
    const handle = setTimeout(() => {
      writeQuickCache({
        notes,
        activeNoteId,
        openTabs,
        customNotebooks,
        editorPrefs,
      });
    }, 2000);
    return () => clearTimeout(handle);
  }, [notes, activeNoteId, openTabs, customNotebooks, editorPrefs]);

  // Initialize IndexedDB (v2 with note_versions store; never loads note_versions at startup)
  useEffect(() => {
    async function initDB() {
      const database = await openDB<NoteNotesDB>('notenotes_desktop_db', 2, {
        upgrade(upgradeDb) {
          if (!upgradeDb.objectStoreNames.contains('notes')) {
            upgradeDb.createObjectStore('notes', { keyPath: 'id' });
          }
          if (!upgradeDb.objectStoreNames.contains('config')) {
            upgradeDb.createObjectStore('config');
          }
          if (!upgradeDb.objectStoreNames.contains('note_versions')) {
            const store = upgradeDb.createObjectStore('note_versions', { keyPath: 'id' });
            store.createIndex('by_noteId', 'noteId');
          }
        },
      });
      dbRef.current = database;
      setDb(database);

      // Load notes (only notes store — note_versions stays lazy for instant startup)
      const tx = database.transaction('notes', 'readonly');
      const rawNotes = await tx.store.getAll();
      let loadedAllNotes: Note[];
      if (rawNotes.length === 0) {
        const writeTx = database.transaction('notes', 'readwrite');
        for (const note of INITIAL_NOTES) {
          await writeTx.store.put(note);
          versionBaselineRef.current.set(note.id, { title: note.title, content: note.content });
        }
        await writeTx.done;
        loadedAllNotes = INITIAL_NOTES;
        setNotes(INITIAL_NOTES);
      } else {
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

      // Load config and hydrate persisted direct OAuth tokens/clientIds across .exe restarts
      const cfg = await database.get('config', 'syncConfig');
      const baseCfg: SyncConfig =
        cfg && !Array.isArray(cfg) && 'target' in cfg ? cfg : DEFAULT_SYNC_CONFIG;
      const gdriveRec = getPersistedOAuthRecord('gdrive');
      const oneDriveRec = getPersistedOAuthRecord('onedrive');
      const dropboxRec = getPersistedOAuthRecord('dropbox');
      const hydratedCfg: SyncConfig = {
        ...baseCfg,
        gdriveAccessToken: baseCfg.gdriveAccessToken || gdriveRec?.accessToken,
        gdriveClientId: baseCfg.gdriveClientId || gdriveRec?.clientId,
        oneDriveAccessToken: baseCfg.oneDriveAccessToken || oneDriveRec?.accessToken,
        oneDriveClientId: baseCfg.oneDriveClientId || oneDriveRec?.clientId,
        dropboxAccessToken: baseCfg.dropboxAccessToken || dropboxRec?.accessToken,
        dropboxClientId: baseCfg.dropboxClientId || dropboxRec?.clientId,
      };
      syncConfigRef.current = hydratedCfg;
      setSyncConfig(hydratedCfg);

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
      }

      // Load editor preferences
      const savedPrefs = await database.get('config', 'editorPrefs');
      if (savedPrefs && !Array.isArray(savedPrefs) && 'fontSize' in savedPrefs) {
        setEditorPrefs({ ...DEFAULT_EDITOR_PREFS, ...savedPrefs });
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
        if (migrated) {
          await database.put('config', merged, 'shortcuts');
        }
        setShortcuts(merged);
      }

      // Load customizable hotstrings
      const savedHotstrings = await database.get('config', 'hotstrings');
      if (savedHotstrings && !Array.isArray(savedHotstrings) && 'md.hr' in savedHotstrings) {
        setHotstrings({ ...getDefaultHotstringMap(), ...(savedHotstrings as HotstringMap) });
      }

      // Load custom text-expansion hotstrings
      const savedCustomHotstrings = await database.get('config', 'customHotstrings');
      if (Array.isArray(savedCustomHotstrings)) {
        setCustomHotstrings(
          savedCustomHotstrings.filter(
            (x): x is CustomHotstring => typeof x === 'object' && x !== null && 'trigger' in x
          )
        );
      }

      // Lazily initialize Firestore persistentLocalCache after local-first mount
      scheduleLazyFirestoreInit();

      // Lazily backfill missing contentHash metadata after startup render so 1,000+ note boots stay <400ms
      const missingHashes = loadedAllNotes.filter(n => typeof n.contentHash !== 'string');
      if (missingHashes.length > 0) {
        setTimeout(() => {
          void (async () => {
            const hashMap = new Map<string, string>();
            for (let i = 0; i < missingHashes.length; i += 25) {
              const batch = missingHashes.slice(i, i + 25);
              await Promise.all(
                batch.map(async note => {
                  hashMap.set(note.id, await computeNoteContentHash(note.content));
                })
              );
              // Yield between batches so typing/rendering stays silky smooth
              await new Promise(resolve => setTimeout(resolve, 0));
            }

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

            if (toUpdate.length > 0) {
              const txWrite = database.transaction('notes', 'readwrite');
              for (const n of toUpdate) {
                await txWrite.store.put(n);
              }
              await txWrite.done;
            }
          })();
        }, 500);
      }
    }
    void initDB();
  }, []);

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
            updatedAt: now,
            rev: olderNote.rev + 1,
          });
          trashedCount++;
        }
      }

      // Also persist any newly computed contentHash onto remaining active notes
      for (const n of sourceNotes) {
        if (removalMap.has(n.id) || n.trash) continue;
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
          setActiveNoteId(removedActive.keepNote.id);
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
          if (n.trash && changedNoteIds.has(n.id)) trashedOrDeletedIds.add(n.id);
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
      let token =
        opts?.tokenOverride?.trim() ||
        cfg.gdriveAccessToken?.trim() ||
        getPersistedOAuthToken('gdrive') ||
        getGoogleDriveAccessToken('backup');

      if (!token) {
        if (opts?.silent) {
          // Background debounced auto-backup must never pop up OAuth UI spontaneously
          return { backedUpCount: 0, failedCount: 0 };
        }
        const currentUser = getCurrentUser();
        token = await fetchGoogleDriveToken(!currentUser, 'backup');
      }

      const dirtyNotes = notesRef.current.filter(
        n =>
          !n.trash &&
          !/(^|\/)\.[^/]+(\/|$)/i.test((n.notebook || '').replace(/\\/g, '/').trim()) &&
          (!n.driveBackupFileId || !n.lastBackedUpAt || n.updatedAt > n.lastBackedUpAt)
      );

      if (dirtyNotes.length === 0) {
        setDriveBackupError(null);
        setLastDriveBackupAt(Date.now());
        if (!opts?.silent) {
          setSyncProgress({
            active: false,
            phase: 'done',
            current: 0,
            total: 0,
            percentage: 100,
            message: `Drive Backup: All notes are already backed up in ${DEFAULT_DRIVE_BACKUP_FOLDER}.`,
          });
          showToast('Drive Backup: Up to date', 'info');
        }
        return { backedUpCount: 0, failedCount: 0 };
      }

      setIsBackingUpDrive(true);
      if (!opts?.silent) {
        setIsSyncing(true);
        setSyncProgress({
          active: true,
          phase: 'uploading',
          current: 0,
          total: dirtyNotes.length,
          percentage: 5,
          message: `Preparing backup of ${dirtyNotes.length} note(s) to ${DEFAULT_DRIVE_BACKUP_FOLDER}...`,
        });
      }
      setDriveBackupError(null);

      try {
        let backupRootId = cfg.driveBackupFolderId;
        if (!backupRootId) {
          backupRootId = await ensureNoteNotesDriveFolder(token, DEFAULT_DRIVE_BACKUP_FOLDER);
          const nextCfg: SyncConfig = {
            ...syncConfigRef.current,
            driveBackupFolderId: backupRootId,
          };
          syncConfigRef.current = nextCfg;
          setSyncConfig(nextCfg);
          const activeDb = dbRef.current || db;
          if (activeDb) {
            await activeDb.put('config', nextCfg, 'syncConfig');
          }
        }

        const res = await backupNotesToGoogleDrive(
          token,
          notesRef.current,
          backupRootId,
          DEFAULT_DRIVE_BACKUP_FOLDER,
          opts?.silent ? undefined : opts?.onProgress || (p => setSyncProgress(p))
        );

        // On success, reset circuit breaker
        driveBackupFailureCountRef.current = 0;
        driveBackupBackoffUntilRef.current = 0;

        if (res.backedUpNotes.length > 0) {
          await applyDriveBackupUpdates(res.backedUpNotes);
          setLastDriveBackupAt(Date.now());
          showToast(
            `Backed up ${res.backedUpNotes.length} note${
              res.backedUpNotes.length === 1 ? '' : 's'
            } to ${DEFAULT_DRIVE_BACKUP_FOLDER}`
          );
        } else if (res.failedCount === 0) {
          setLastDriveBackupAt(Date.now());
        }

        if (res.failedCount > 0) {
          setDriveBackupError(`${res.failedCount} note(s) failed to back up.`);
        }

        if (!opts?.silent) {
          setSyncProgress({
            active: false,
            phase: res.failedCount > 0 && res.backedUpNotes.length === 0 ? 'error' : 'done',
            current: res.backedUpNotes.length,
            total: res.backedUpNotes.length + res.failedCount,
            percentage: 100,
            message: `Drive Backup complete: ${res.backedUpNotes.length} backed up to ${DEFAULT_DRIVE_BACKUP_FOLDER}${
              res.failedCount > 0 ? `, ${res.failedCount} failed` : ''
            }.`,
          });
        }

        return { backedUpCount: res.backedUpNotes.length, failedCount: res.failedCount };
      } catch (err) {
        const msg = err instanceof Error ? err.message : 'Google Drive backup failed.';
        setDriveBackupError(msg);

        // Circuit breaker: exponential backoff (30s, 60s, 120s, 240s, 480s, 900s max)
        driveBackupFailureCountRef.current += 1;
        const failures = driveBackupFailureCountRef.current;
        const isAuthError = /401|unauthorized|permission denied|expired/i.test(msg);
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
      let token =
        tokenOverride?.trim() ||
        cfg.gdriveAccessToken?.trim() ||
        getPersistedOAuthToken('gdrive') ||
        getGoogleDriveAccessToken('backup');

      if (!token) {
        const currentUser = getCurrentUser();
        token = await fetchGoogleDriveToken(!currentUser, 'backup');
      }

      setIsBackingUpDrive(true);
      setIsSyncing(true);
      setSyncProgress({
        active: true,
        phase: 'uploading',
        current: 0,
        total: notesRef.current.filter(n => !n.trash).length,
        percentage: 5,
        message: 'Preparing dated snapshot folder in Google Drive...',
      });
      setDriveBackupError(null);

      try {
        let backupRootId = cfg.driveBackupFolderId;
        if (!backupRootId) {
          backupRootId = await ensureNoteNotesDriveFolder(token, DEFAULT_DRIVE_BACKUP_FOLDER);
          const nextCfg: SyncConfig = {
            ...syncConfigRef.current,
            driveBackupFolderId: backupRootId,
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
    if (!syncConfigRef.current.autoBackupDriveEdits) return;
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
      if (!syncConfigRef.current.autoBackupDriveEdits) return;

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

  const createNote = useCallback(async (title = 'Untitled Note', notebook?: string, content = '', isTodo = false) => {
    const targetNotebook = notebook ?? (selectedNotebook || '');
    const now = Date.now();
    const contentHash = await computeNoteContentHash(content);
    const newNote: Note = {
      id: Math.random().toString(36).substring(2, 11),
      title: isTodo && title === 'Untitled Note' ? 'Untitled To-do' : title,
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
    }
  }, [db, selectedNotebook]);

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
      setSelectedNotebook(null);
    }
  }, [db, selectedNotebook]);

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
    const updated: Note = {
      ...note,
      ...updates,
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
      !updated.trash &&
      (typeof updates.content === 'string' ||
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

    if (permanent || note.trash) {
      if (activeDb) {
        await activeDb.delete('notes', id);
      }
      setNotes(prev => prev.filter(n => n.id !== id));
      setOpenTabs(prev => prev.filter(t => t !== id));
      if (activeNoteId === id) {
        const remaining = notesRef.current.filter(n => n.id !== id);
        if (remaining.length > 0) setActiveNoteId(remaining[0].id);
      }
    } else {
      await updateNote(id, { trash: true });
    }
  }, [db, activeNoteId, updateNote]);

  const restoreNote = useCallback(async (id: string) => {
    await updateNote(id, { trash: false });
  }, [updateNote]);

  const trashNotesBatch = useCallback(async (ids: string[]) => {
    const idSet = new Set(ids);
    if (idSet.size === 0) return;

    const now = Date.now();
    const updatedNotes: Note[] = [];
    const nextNotes = notesRef.current.map(n => {
      if (!idSet.has(n.id) || n.trash) return n;
      const next: Note = { ...n, trash: true, updatedAt: now, rev: n.rev + 1 };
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
      const nextActive = nextNotes.find(n => !n.trash) || nextNotes[0];
      setActiveNoteId(nextActive ? nextActive.id : '');
    }
  }, [db]);

  const emptyTrash = useCallback(async (): Promise<number> => {
    const trashedNotes = notesRef.current.filter(n => n.trash);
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
      const nextActive = remaining.find(n => !n.trash) || remaining[0];
      setActiveNoteId(nextActive ? nextActive.id : '');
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
            updatedAt: now,
            rev: n.rev + 1,
          };
          toPersist.push(next);
          versionBaselineRef.current.set(next.id, { title: next.title, content: next.content });
          return next;
        }
        if (trashSet.has(n.id) && !n.trash) {
          const next: Note = { ...n, trash: true, updatedAt: now, rev: n.rev + 1 };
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
  }, [db]);

  const updateHotstrings = useCallback(async (next: HotstringMap) => {
    setHotstrings(next);
    const activeDb = dbRef.current || db;
    if (activeDb) {
      await activeDb.put('config', next, 'hotstrings');
    }
  }, [db]);

  const updateCustomHotstrings = useCallback(async (next: CustomHotstring[]) => {
    setCustomHotstrings(next);
    const activeDb = dbRef.current || db;
    if (activeDb) {
      await activeDb.put('config', next, 'customHotstrings');
    }
  }, [db]);

  const cycleEditorMode = useCallback(() => {
    setEditorMode(prev => (prev === 'edit' ? 'preview' : 'edit'));
  }, []);

  const updateSyncConfig = useCallback(async (newConfig: SyncConfig) => {
    syncConfigRef.current = newConfig;
    setSyncConfig(newConfig);

    // Keep direct OAuth localStorage mirror synchronized so tokens survive .exe restarts
    if (newConfig.gdriveAccessToken?.trim()) {
      savePersistedOAuthToken('gdrive', newConfig.gdriveAccessToken, {
        clientId: newConfig.gdriveClientId,
      });
    } else if ('gdriveAccessToken' in newConfig && newConfig.gdriveAccessToken === '') {
      clearPersistedOAuthToken('gdrive');
    }

    if (newConfig.oneDriveAccessToken?.trim()) {
      savePersistedOAuthToken('onedrive', newConfig.oneDriveAccessToken, {
        clientId: newConfig.oneDriveClientId,
      });
    } else if ('oneDriveAccessToken' in newConfig && newConfig.oneDriveAccessToken === '') {
      clearPersistedOAuthToken('onedrive');
    }

    if (newConfig.dropboxAccessToken?.trim()) {
      savePersistedOAuthToken('dropbox', newConfig.dropboxAccessToken, {
        clientId: newConfig.dropboxClientId,
      });
    } else if ('dropboxAccessToken' in newConfig && newConfig.dropboxAccessToken === '') {
      clearPersistedOAuthToken('dropbox');
    }

    driveBackupFailureCountRef.current = 0;
    driveBackupBackoffUntilRef.current = 0;
    setDriveBackupError(null);

    const activeDb = dbRef.current || db;
    if (activeDb) {
      await activeDb.put('config', newConfig, 'syncConfig');
    }
    if (newConfig.autoBackupDriveEdits) {
      scheduleAutoDriveBackup();
    } else if (autoDriveBackupTimerRef.current) {
      clearTimeout(autoDriveBackupTimerRef.current);
      autoDriveBackupTimerRef.current = null;
    }
  }, [db, scheduleAutoDriveBackup]);

  // Multi-cloud sync execution + optional Secondary Mirror Backup
  const triggerSync = useCallback(async () => {
    const cfg = syncConfigRef.current;
    const activeNotes = notesRef.current.filter(n => !n.trash);
    const total = activeNotes.length;

    const effectiveConfig: SyncConfig = {
      ...cfg,
      gdriveAccessToken: cfg.gdriveAccessToken?.trim() || getPersistedOAuthToken('gdrive') || undefined,
      oneDriveAccessToken:
        cfg.oneDriveAccessToken?.trim() || getPersistedOAuthToken('onedrive') || undefined,
      dropboxAccessToken:
        cfg.dropboxAccessToken?.trim() || getPersistedOAuthToken('dropbox') || undefined,
    };

    const targets: SyncConfig['target'][] = [effectiveConfig.target];
    if (
      effectiveConfig.secondaryMirrorEnabled &&
      effectiveConfig.secondaryTarget &&
      effectiveConfig.secondaryTarget !== 'none' &&
      effectiveConfig.secondaryTarget !== effectiveConfig.target
    ) {
      targets.push(effectiveConfig.secondaryTarget);
    }

    // Fast path: single non-E2EE Google Drive target uses incremental NoteNotes_Backup sync
    if (targets.length === 1 && targets[0] === 'gdrive' && !effectiveConfig.e2eeEnabled) {
      await backupToGoogleDrive(effectiveConfig.gdriveAccessToken);
      return;
    }

    setIsSyncing(true);
    setSyncProgress({
      active: true,
      phase: 'uploading',
      stage: 'Preparing sync…',
      current: 0,
      total,
      percentage: total === 0 ? 100 : 4,
      message:
        total === 0
          ? 'Nothing to sync.'
          : targets.length > 1
          ? `Preparing dual sync (${targets[0]} + ${targets[1]})…`
          : `Preparing ${total} note(s) for sync…`,
    });

    const syncedLabels: string[] = [];

    try {
      for (let tIdx = 0; tIdx < targets.length; tIdx++) {
        const target = targets[tIdx];
        const basePct = Math.round((tIdx / targets.length) * 100);
        const spanPct = Math.round(100 / targets.length);

        if (target === 'gdrive' && !effectiveConfig.e2eeEnabled) {
          const gRes = await backupNotesToDrive({
            tokenOverride: effectiveConfig.gdriveAccessToken,
            silent: true,
            onProgress: (p) => {
              const scaled = basePct + Math.round((p.percentage / 100) * spanPct);
              setSyncProgress({
                ...p,
                active: true,
                stage:
                  targets.length > 1
                    ? `[${tIdx + 1}/${targets.length}] Google Drive Backup…`
                    : p.stage,
                percentage: Math.min(99, scaled),
              });
            },
          });
          syncedLabels.push(`Google Drive (${gRes.backedUpCount} updated)`);
          continue;
        }

        let adapter = localFolderAdapter;
        let runConfig = effectiveConfig;

        if (target === 'gdrive') {
          adapter = googleDriveAdapter;
          const token =
            effectiveConfig.gdriveAccessToken?.trim() ||
            getGoogleDriveAccessToken('backup') ||
            (await fetchGoogleDriveToken(false, 'backup'));
          runConfig = { ...effectiveConfig, gdriveAccessToken: token };
        } else if (target === 'onedrive') {
          if (!effectiveConfig.oneDriveAccessToken?.trim()) {
            throw new Error(
              'OneDrive access token is missing. Use "Sign In & Grab OAuth Token" or paste a token in Sync Settings.'
            );
          }
          adapter = oneDriveAdapter;
        } else if (target === 'dropbox') {
          if (!effectiveConfig.dropboxAccessToken?.trim()) {
            throw new Error(
              'Dropbox access token is missing. Use "Sign In & Grab OAuth Token" or paste a token in Sync Settings.'
            );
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

        // If syncing with Firestore (non-E2EE), check for newer remote notes
        const skippedUploadIds = new Set<string>();
        if (target === 'firebase' && !runConfig.e2eeEnabled) {
          const remoteFiles = await adapter.listFiles(runConfig);
          const notesToUpdateLocally: Note[] = [];
          for (const rf of remoteFiles) {
            if (!rf.content || rf.path.endsWith('.enc')) continue;
            const parts = rf.path.split('/');
            const rawTitle = (parts.pop() || rf.path).replace(/\.md$/i, '');
            const rawNotebook = parts.join('/') || '';
            const parsed = parseMarkdownToNote(rf.content, rawTitle, rawNotebook, 'firebase', rf.updatedAt);
            const localMatch = activeNotes.find(
              n =>
                n.id === parsed.id ||
                (n.title.trim().toLowerCase() === parsed.title.trim().toLowerCase() &&
                  n.notebook.trim().toLowerCase() === parsed.notebook.trim().toLowerCase())
            );
            if (localMatch && rf.updatedAt > localMatch.updatedAt + 5000) {
              notesToUpdateLocally.push({
                ...parsed,
                id: localMatch.id,
                rev: Math.max(localMatch.rev + 1, parsed.rev),
              });
              skippedUploadIds.add(localMatch.id);
            }
          }
          if (notesToUpdateLocally.length > 0) {
            await importNotesBatch(notesToUpdateLocally, { source: 'firebase' });
          }
        }

        for (let i = 0; i < activeNotes.length; i++) {
          const note = activeNotes[i];
          if (skippedUploadIds.has(note.id)) continue;
          const pct = basePct + Math.round(((i + 1) / Math.max(1, total)) * spanPct);
          setSyncProgress({
            active: true,
            phase: 'uploading',
            stage:
              targets.length > 1
                ? `[${tIdx + 1}/${targets.length}] ${adapter.name} (${i + 1}/${total})…`
                : `Syncing to ${adapter.name} (${i + 1}/${total})…`,
            current: i + 1,
            total,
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

        syncedLabels.push(adapter.name);
      }

      const summary =
        syncedLabels.length > 1
          ? `Synced ${total} note(s) to ${syncedLabels[0]} + mirrored to ${syncedLabels[1]}.`
          : `Synced ${total} note(s) to ${syncedLabels[0] || 'sync target'}.`;

      setSyncProgress({
        active: false,
        phase: 'done',
        stage: 'Sync complete',
        current: total,
        total,
        percentage: 100,
        message: summary,
      });
      showToast(summary);
    } catch (err) {
      console.error('Sync failed:', err);
      const msg = err instanceof Error ? err.message : 'Sync failed.';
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
    } finally {
      setIsSyncing(false);
    }
  }, [importNotesBatch, backupToGoogleDrive, backupNotesToDrive, showToast]);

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
          let token =
            tokenOverride?.trim() ||
            syncConfig.gdriveAccessToken?.trim() ||
            getPersistedOAuthToken('gdrive') ||
            getGoogleDriveAccessToken('full') ||
            (await fetchGoogleDriveToken(!currentUser, 'full'));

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
            getPersistedOAuthToken('onedrive');
          if (!token) {
            throw new Error('Enter or grab a OneDrive access token before scanning folders.');
          }
          const pathToScan = (folderRef ?? 'NoteNotes').trim();
          targetLabel = pathToScan || 'OneDrive';
          result = await scanOneDriveFolderForImport(token, pathToScan, (progress) => {
            setSyncProgress(progress);
          });
        } else {
          const token =
            tokenOverride?.trim() ||
            syncConfig.dropboxAccessToken?.trim() ||
            getPersistedOAuthToken('dropbox');
          if (!token) {
            throw new Error('Enter or grab a Dropbox access token before scanning folders.');
          }
          const pathToScan = (folderRef ?? '').trim();
          targetLabel = pathToScan.replace(/^\/+/, '') || 'Dropbox';
          result = await scanDropboxFolderForImport(token, pathToScan, (progress) => {
            setSyncProgress(progress);
          });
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
        const token =
          tokenOverride?.trim() ||
          syncConfig.gdriveAccessToken?.trim() ||
          getPersistedOAuthToken('gdrive') ||
          getGoogleDriveAccessToken('full') ||
          (await fetchGoogleDriveToken(!currentUser, 'full'));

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

  // Derived active note
  const activeNote = useMemo(() => {
    return notes.find(n => n.id === activeNoteId) || notes[0] || null;
  }, [notes, activeNoteId]);

  // Notebooks tree list (expands nested paths like Work/Projects -> Work, Work/Projects)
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
    return Array.from(set).sort();
  }, [notes, customNotebooks]);

  // Tags list
  const tags = useMemo(() => {
    const set = new Set<string>();
    notes.forEach(n => {
      n.tags?.forEach(t => set.add(t));
    });
    return Array.from(set).sort();
  }, [notes]);

  // Filtered & sorted notes list
  const filteredNotes = useMemo(() => {
    const list = notes.filter(n => {
      if (viewFilter === 'trash') return n.trash;
      if (n.trash) return false;
      if (viewFilter === 'pinned' && !n.pinned) return false;
      if (viewFilter === 'todos' && !n.isTodo) return false;
      if (selectedNotebook) {
        const matchesNotebook = n.notebook === selectedNotebook || n.notebook.startsWith(`${selectedNotebook}/`);
        if (!matchesNotebook) return false;
      }
      if (selectedTag && !n.tags?.includes(selectedTag)) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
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
  }, [notes, viewFilter, selectedNotebook, selectedTag, searchQuery, editorPrefs]);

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

  // Outgoing wikilinks and incoming backlinks for active note (lazy & rev-cached)
  const outgoingWikilinks = useMemo(() => {
    if (!isInspectorOpen || !activeNote || !activeNote.content.includes('[[')) return [];
    const matches = activeNote.content.matchAll(/\[\[([^\]]+)\]\]/g);
    const links = new Set<string>();
    for (const m of matches) {
      links.add(m[1]);
    }
    return Array.from(links);
  }, [activeNote, isInspectorOpen]);

  const incomingBacklinks = useMemo(() => {
    if (!isInspectorOpen || !activeNote) return [];
    const backlinks: BacklinkInfo[] = [];
    const targetTitle = activeNote.title.toLowerCase();
    if (!targetTitle) return [];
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
    return backlinks;
  }, [activeNote, notes, isInspectorOpen]);

  const driveBackupStatus = useMemo<DriveBackupStatus>(() => {
    const activeNotes = notes.filter(
      n => !n.trash && !/(^|\/)\.[^/]+(\/|$)/i.test((n.notebook || '').replace(/\\/g, '/').trim())
    );
    const pendingCount = activeNotes.filter(
      n => !n.driveBackupFileId || !n.lastBackedUpAt || n.updatedAt > n.lastBackedUpAt
    ).length;
    const hasAnyBackup = activeNotes.some(n => Boolean(n.driveBackupFileId));

    if (isBackingUpDrive) {
      const count = pendingCount > 0 ? pendingCount : 1;
      return {
        state: 'backing-up',
        pendingCount,
        label: `Backing up ${count} note${count === 1 ? '' : 's'}...`,
        lastRunAt: lastDriveBackupAt ?? undefined,
      };
    }

    if (driveBackupError) {
      return {
        state: 'error',
        pendingCount,
        label: 'Drive Backup: Attention needed',
        lastRunAt: lastDriveBackupAt ?? undefined,
      };
    }

    if (hasAnyBackup || syncConfig.autoBackupDriveEdits || syncConfig.driveBackupFolderId || lastDriveBackupAt) {
      if (pendingCount === 0) {
        return {
          state: 'up-to-date',
          pendingCount: 0,
          label: 'Drive Backup: Up to date',
          lastRunAt: lastDriveBackupAt ?? undefined,
        };
      }
      return {
        state: 'pending',
        pendingCount,
        label: `Drive Backup: ${pendingCount} pending`,
        lastRunAt: lastDriveBackupAt ?? undefined,
      };
    }

    return {
      state: 'idle',
      pendingCount,
      label: 'Drive Backup: Ready',
    };
  }, [notes, isBackingUpDrive, driveBackupError, syncConfig.autoBackupDriveEdits, syncConfig.driveBackupFolderId, lastDriveBackupAt]);

  return {
    notes,
    activeNote,
    activeNoteId,
    setActiveNoteId,
    openTabs,
    setOpenTabs,
    syncConfig,
    updateSyncConfig,
    triggerSync,
    backupToGoogleDrive,
    createDatedDriveSnapshot,
    driveBackupStatus,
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
    filteredNotes,
    selectedNotebook,
    setSelectedNotebook,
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
    updateNote,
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
    allTasks,
    toggleTaskInNote,
    outgoingWikilinks,
    incomingBacklinks,
  };
}
