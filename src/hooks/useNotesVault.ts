import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { openDB, IDBPDatabase } from 'idb';
import {
  Note,
  NoteVersion,
  SyncConfig,
  SyncProgress,
  TaskItem,
  BacklinkInfo,
  EditorPreferences,
  ShortcutMap,
  HotstringMap,
  CustomHotstring,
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
  ImportSourceApp,
  MultiAppImportResult,
} from '../services/import/multiAppImporter';
import { localFolderAdapter } from '../services/sync/adapters/localFolderAdapter';
import {
  googleDriveAdapter,
  scanDriveDirectoryForImport,
  ensureNoteNotesDriveFolder,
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
  NoteNotesDB,
  countChangedChars,
  listNoteVersions,
  saveNoteVersionSnapshot,
  toggleVersionMilestonePin,
} from '../services/versionHistory';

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
    content: `# Welcome to NoteNotes Desktop 🚀\n\nNoteNotes is an ultra-fast, local-first Markdown knowledge base designed for Windows and web.\n\n## Key Features\n- **3-Pane Workspace**: Folders, tags, open tabs, live preview, and backlinks inspector.\n- **WikiLinks**: Connect notes instantly using \[[Getting Started]] or \[[Markdown Guide]].\n- **Global Tasks**: Track todo items across all notes with Ctrl+T.\n- **Knowledge Graph**: Visualize your vault connections with Ctrl+G.\n- **Multi-Cloud & E2EE**: Sync securely with local folders, Google Drive, OneDrive, Dropbox, WebDAV, and S3 with zero-knowledge encryption.\n\n- [x] Explore the sidebar notebooks\n- [ ] Try creating a new note with Ctrl+N\n- [ ] Open the Command Palette with Ctrl+K`,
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
    // Strip legacy inline history arrays from quick cache to keep startup reads sub-millisecond
    const compactNotes = (snapshot.notes || []).map(({ history: _h, ...rest }) => rest);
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

export function useNotesVault() {
  const initialCache = useMemo(() => readQuickCache(), []);
  const isMobileInitial = typeof window !== 'undefined' && window.innerWidth < 768;

  const [db, setDb] = useState<IDBPDatabase<NoteNotesDB> | null>(null);
  const dbRef = useRef<IDBPDatabase<NoteNotesDB> | null>(null);

  const [notes, setNotes] = useState<Note[]>(() =>
    initialCache?.notes && initialCache.notes.length > 0 ? initialCache.notes : INITIAL_NOTES
  );
  const notesRef = useRef<Note[]>(notes);
  notesRef.current = notes;

  const [activeNoteId, setActiveNoteId] = useState<string>(() => initialCache?.activeNoteId || 'welcome');
  const [openTabs, setOpenTabs] = useState<string[]>(() =>
    initialCache?.openTabs && initialCache.openTabs.length > 0 ? initialCache.openTabs : ['welcome']
  );
  const [syncConfig, setSyncConfig] = useState<SyncConfig>(DEFAULT_SYNC_CONFIG);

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
  const [isGraphModalOpen, setIsGraphModalOpen] = useState<boolean>(false);
  const [isSyncModalOpen, setIsSyncModalOpen] = useState<boolean>(false);
  const [isStatsModalOpen, setIsStatsModalOpen] = useState<boolean>(false);
  const [isOptionsModalOpen, setIsOptionsModalOpen] = useState<boolean>(false);
  const [isNotePropertiesOpen, setIsNotePropertiesOpen] = useState<boolean>(false);
  const [isImportAppsModalOpen, setIsImportAppsModalOpen] = useState<boolean>(false);
  const [editorMode, setEditorMode] = useState<'edit' | 'preview' | 'split'>(() =>
    isMobileInitial ? 'edit' : 'split'
  );
  const [isFindReplaceOpen, setIsFindReplaceOpen] = useState<boolean>(false);
  const [isSyncing, setIsSyncing] = useState<boolean>(false);
  const [syncProgress, setSyncProgress] = useState<SyncProgress>(IDLE_SYNC_PROGRESS);
  const [customNotebooks, setCustomNotebooks] = useState<string[]>(
    () => initialCache?.customNotebooks || ['Getting Started', 'Guides', 'Work/Projects', 'Personal/Journal']
  );
  const [editorPrefs, setEditorPrefs] = useState<EditorPreferences>(() =>
    initialCache?.editorPrefs ? { ...DEFAULT_EDITOR_PREFS, ...initialCache.editorPrefs } : DEFAULT_EDITOR_PREFS
  );
  const [shortcuts, setShortcuts] = useState<ShortcutMap>(() => getDefaultShortcutMap());
  const [hotstrings, setHotstrings] = useState<HotstringMap>(() => getDefaultHotstringMap());
  const [customHotstrings, setCustomHotstrings] = useState<CustomHotstring[]>(DEFAULT_CUSTOM_HOTSTRINGS);

  // Per-note version baseline, dirty flags, and 5-minute idle timers
  const versionBaselineRef = useRef<Map<string, { title: string; content: string }>>(new Map());
  const versionTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(new Map());
  const dirtyVersionNoteIdsRef = useRef<Set<string>>(new Set());
  const prevActiveNoteIdRef = useRef<string>(activeNoteId);

  // Clean up any pending version debounce timers on unmount
  useEffect(() => {
    const timers = versionTimersRef.current;
    return () => {
      for (const timer of timers.values()) {
        clearTimeout(timer);
      }
      timers.clear();
    };
  }, []);

  // Sync lightweight workspace snapshot to localStorage cache for <400ms cold starts
  useEffect(() => {
    const handle = setTimeout(() => {
      writeQuickCache({
        notes,
        activeNoteId,
        openTabs,
        customNotebooks,
        editorPrefs,
      });
    }, 150);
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
      const allNotes = await tx.store.getAll();
      if (allNotes.length === 0) {
        const writeTx = database.transaction('notes', 'readwrite');
        for (const note of INITIAL_NOTES) {
          await writeTx.store.put(note);
          versionBaselineRef.current.set(note.id, { title: note.title, content: note.content });
        }
        setNotes(INITIAL_NOTES);
      } else {
        for (const note of allNotes) {
          versionBaselineRef.current.set(note.id, { title: note.title, content: note.content });
        }
        setNotes(allNotes);
      }

      // Load config
      const cfg = await database.get('config', 'syncConfig');
      if (cfg && !Array.isArray(cfg) && 'target' in cfg) {
        setSyncConfig(cfg);
      }

      // Load custom notebooks
      const savedNbs = await database.get('config', 'customNotebooks');
      if (Array.isArray(savedNbs) && savedNbs.every((x): x is string => typeof x === 'string')) {
        setCustomNotebooks(savedNbs);
      }

      // Load editor preferences
      const savedPrefs = await database.get('config', 'editorPrefs');
      if (savedPrefs && !Array.isArray(savedPrefs) && 'fontSize' in savedPrefs) {
        setEditorPrefs({ ...DEFAULT_EDITOR_PREFS, ...savedPrefs });
      }

      // Load customizable keyboard shortcuts
      const savedShortcuts = await database.get('config', 'shortcuts');
      if (savedShortcuts && !Array.isArray(savedShortcuts) && 'md.bold' in savedShortcuts) {
        setShortcuts({ ...getDefaultShortcutMap(), ...(savedShortcuts as ShortcutMap) });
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

  const importNotesBatch = useCallback(
    async (importedNotes: Note[]): Promise<{ importedCount: number; updatedCount: number }> => {
      if (importedNotes.length === 0) return { importedCount: 0, updatedCount: 0 };

      const existingMap = new Map(notesRef.current.map(n => [n.id, n]));
      let importedCount = 0;
      let updatedCount = 0;
      const activeDb = dbRef.current || db;

      // Capture pre-sync snapshots before cloud sync / import replaces existing local notes
      for (const incomingNote of importedNotes) {
        const prevNote = existingMap.get(incomingNote.id);
        if (prevNote) {
          updatedCount++;
          if (prevNote.content !== incomingNote.content || prevNote.title !== incomingNote.title) {
            await saveNoteVersionSnapshot(activeDb, prevNote, 'pre-sync', false);
            dirtyVersionNoteIdsRef.current.delete(prevNote.id);
            const pendingTimer = versionTimersRef.current.get(prevNote.id);
            if (pendingTimer) {
              clearTimeout(pendingTimer);
              versionTimersRef.current.delete(prevNote.id);
            }
          }
        } else {
          importedCount++;
        }
        versionBaselineRef.current.set(incomingNote.id, {
          title: incomingNote.title,
          content: incomingNote.content,
        });
      }

      if (activeDb) {
        const tx = activeDb.transaction('notes', 'readwrite');
        for (const note of importedNotes) {
          await tx.store.put(note);
        }
        await tx.done;
      }

      setNotes(prev => {
        const map = new Map(prev.map(n => [n.id, n]));
        for (const note of importedNotes) {
          map.set(note.id, note);
        }
        return Array.from(map.values());
      });

      if (importedNotes[0]) {
        setActiveNoteId(importedNotes[0].id);
        setOpenTabs(prev => (prev.includes(importedNotes[0].id) ? prev : [...prev, importedNotes[0].id]));
      }

      return { importedCount, updatedCount };
    },
    [db]
  );

  const createNote = useCallback(async (title = 'Untitled Note', notebook?: string, content = '', isTodo = false) => {
    const targetNotebook = notebook ?? (selectedNotebook || 'Inbox');
    const now = Date.now();
    const newNote: Note = {
      id: Math.random().toString(36).substring(2, 11),
      title: isTodo && title === 'Untitled Note' ? 'Untitled To-do' : title,
      content,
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
    return newNote;
  }, [openTabs, saveNoteToDb, selectedNotebook]);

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
        const updated = { ...n, notebook: 'Inbox', updatedAt: Date.now(), rev: n.rev + 1 };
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
    const updated: Note = {
      ...note,
      ...updates,
      createdAt: note.createdAt || note.updatedAt,
      updatedAt: now,
      rev: note.rev + 1,
    };

    await saveNoteToDb(updated);

    if (typeof updates.content === 'string' || typeof updates.title === 'string') {
      scheduleAutoVersionSnapshot(updated);
    }
  }, [saveNoteToDb, scheduleAutoVersionSnapshot]);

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
    setNotes(prev =>
      prev.map(n => {
        if (!idSet.has(n.id) || n.trash) return n;
        const next: Note = { ...n, trash: true, updatedAt: now, rev: n.rev + 1 };
        updatedNotes.push(next);
        return next;
      })
    );

    const activeDb = dbRef.current || db;
    if (activeDb && updatedNotes.length > 0) {
      const tx = activeDb.transaction('notes', 'readwrite');
      for (const n of updatedNotes) {
        await tx.store.put(n);
      }
      await tx.done;
    }

    setOpenTabs(prev => prev.filter(t => !idSet.has(t)));
  }, [db]);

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
    const imported: Note[] = [];
    const targetNb = selectedNotebook || 'Inbox';
    for (let i = 0; i < fileList.length; i++) {
      const file = fileList[i];
      if (!file.name.toLowerCase().endsWith('.md') && !file.name.toLowerCase().endsWith('.txt')) continue;
      const text = await file.text();
      const baseTitle = file.name.replace(/\.(md|txt)$/i, '');
      imported.push(parseMarkdownToNote(text, baseTitle, targetNb, 'local', file.lastModified));
    }
    if (imported.length > 0) {
      await importNotesBatch(imported);
    }
    return imported.length;
  }, [selectedNotebook, importNotesBatch]);

  const importFromOtherApps = useCallback(
    async (
      files: FileList | File[],
      sourceApp: ImportSourceApp,
      rootNotebook?: string
    ): Promise<MultiAppImportResult> => {
      setIsSyncing(true);
      try {
        const res = await importNotesFromOtherApps(files, sourceApp, rootNotebook, progress => {
          setSyncProgress(progress);
        });
        if (res.folders.length > 0) {
          await registerFoldersBatch(res.folders);
        }
        if (res.notes.length > 0) {
          await importNotesBatch(res.notes);
          setSelectedNotebook(res.folders[0] || null);
          setViewFilter('all');
          setSelectedTag(null);
        }
        return res;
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
    setEditorMode(prev => (prev === 'split' ? 'edit' : prev === 'edit' ? 'preview' : 'split'));
  }, []);

  const updateSyncConfig = useCallback(async (newConfig: SyncConfig) => {
    setSyncConfig(newConfig);
    const activeDb = dbRef.current || db;
    if (activeDb) {
      await activeDb.put('config', newConfig, 'syncConfig');
    }
  }, [db]);

  // Sync execution with real-time percentage progress
  const triggerSync = useCallback(async () => {
    const activeNotes = notesRef.current.filter(n => !n.trash);
    const total = activeNotes.length;

    setIsSyncing(true);
    setSyncProgress({
      active: true,
      phase: 'uploading',
      current: 0,
      total,
      percentage: total === 0 ? 100 : 5,
      message: total === 0 ? 'Nothing to sync.' : `Preparing ${total} note(s) for sync...`,
    });

    try {
      let adapter = localFolderAdapter;
      let effectiveConfig = syncConfig;

      if (syncConfig.target === 'gdrive') {
        adapter = googleDriveAdapter;
        const token = syncConfig.gdriveAccessToken?.trim() || getGoogleDriveAccessToken() || (await fetchGoogleDriveToken());
        effectiveConfig = { ...syncConfig, gdriveAccessToken: token };
      } else if (syncConfig.target === 'onedrive') {
        adapter = oneDriveAdapter;
      } else if (syncConfig.target === 'dropbox') {
        adapter = dropboxAdapter;
      } else if (syncConfig.target === 'webdav') {
        adapter = webdavAdapter;
      } else if (syncConfig.target === 's3') {
        adapter = s3Adapter;
      } else if (syncConfig.target === 'firebase') {
        adapter = firebaseAdapter;
      }

      // If syncing with Firestore (non-E2EE), check for newer remote notes and save pre-sync snapshots before overwriting
      const skippedUploadIds = new Set<string>();
      if (syncConfig.target === 'firebase' && !effectiveConfig.e2eeEnabled) {
        const remoteFiles = await adapter.listFiles(effectiveConfig);
        const notesToUpdateLocally: Note[] = [];
        for (const rf of remoteFiles) {
          if (!rf.content || rf.path.endsWith('.enc')) continue;
          const parts = rf.path.split('/');
          const rawTitle = (parts.pop() || rf.path).replace(/\.md$/i, '');
          const rawNotebook = parts.join('/') || 'Inbox';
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
          await importNotesBatch(notesToUpdateLocally);
        }
      }

      for (let i = 0; i < activeNotes.length; i++) {
        const note = activeNotes[i];
        if (skippedUploadIds.has(note.id)) continue;
        const pct = Math.round(((i + 1) / Math.max(1, total)) * 100);
        setSyncProgress({
          active: true,
          phase: 'uploading',
          current: i + 1,
          total,
          percentage: pct,
          message: `Syncing (${i + 1}/${total}): ${note.title}`,
        });

        let content =
          `---\ntitle: "${note.title}"\nnotebook: "${note.notebook}"\ntags: [${note.tags.map(t => `"${t}"`).join(', ')}]\npinned: ${note.pinned}\nupdatedAt: ${note.updatedAt}\nrev: ${note.rev}\n---\n\n` +
          note.content;
        let filename = `${note.notebook ? note.notebook + '/' : ''}${note.title}.md`;

        if (effectiveConfig.e2eeEnabled && effectiveConfig.e2eePassphrase) {
          content = await encryptData(content, effectiveConfig.e2eePassphrase);
          filename = filename.replace('.md', '.enc');
        }

        await adapter.uploadFile(effectiveConfig, {
          path: filename,
          content,
          updatedAt: note.updatedAt,
          rev: note.rev.toString(),
        });
      }

      setSyncProgress({
        active: false,
        phase: 'done',
        current: total,
        total,
        percentage: 100,
        message: `Synced ${total} note(s) to ${adapter.name}.`,
      });
    } catch (err) {
      console.error('Sync failed:', err);
      setSyncProgress({
        active: false,
        phase: 'error',
        current: 0,
        total,
        percentage: 0,
        message: err instanceof Error ? err.message : 'Sync failed.',
      });
    } finally {
      setIsSyncing(false);
    }
  }, [syncConfig, importNotesBatch]);

  // Unified Joplin-style Cloud Drive directory importer (folders + .md files)
  const importCloudDriveDirectory = useCallback(
    async (
      provider: 'gdrive' | 'onedrive' | 'dropbox',
      folderRef?: string,
      folderName?: string,
      tokenOverride?: string
    ): Promise<{
      notesCount: number;
      importedCount: number;
      updatedCount: number;
      failedCount: number;
      foldersCount: number;
    }> => {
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
        let result: { notes: Note[]; folders: string[]; failedCount?: number };
        let targetLabel = folderName || folderRef || 'Cloud Drive';

        if (provider === 'gdrive') {
          const currentUser = getCurrentUser();
          let token = tokenOverride?.trim() || syncConfig.gdriveAccessToken?.trim() || getGoogleDriveAccessToken();
          if (!currentUser || !token) {
            token = await fetchGoogleDriveToken(!currentUser);
          }

          const isRoot = folderRef === 'root';
          targetLabel = isRoot
            ? 'Google Drive'
            : folderName || syncConfig.gdriveFolderName || 'NoteNotes';
          const targetId = isRoot
            ? 'root'
            : folderRef || syncConfig.gdriveFolderId || (await ensureNoteNotesDriveFolder(token, 'NoteNotes'));

          result = await scanDriveDirectoryForImport(token, targetId, targetLabel, (progress) => {
            setSyncProgress(progress);
          });
        } else if (provider === 'onedrive') {
          const token = tokenOverride?.trim() || syncConfig.oneDriveAccessToken?.trim();
          if (!token) {
            throw new Error('Enter a OneDrive access token before scanning folders.');
          }
          const pathToScan = (folderRef ?? 'NoteNotes').trim();
          targetLabel = pathToScan || 'OneDrive';
          result = await scanOneDriveFolderForImport(token, pathToScan, (progress) => {
            setSyncProgress(progress);
          });
        } else {
          const token = tokenOverride?.trim() || syncConfig.dropboxAccessToken?.trim();
          if (!token) {
            throw new Error('Enter a Dropbox access token before scanning folders.');
          }
          const pathToScan = (folderRef ?? '').trim();
          targetLabel = pathToScan.replace(/^\/+/, '') || 'Dropbox';
          result = await scanDropboxFolderForImport(token, pathToScan, (progress) => {
            setSyncProgress(progress);
          });
        }

        if (result.folders.length > 0) {
          await registerFoldersBatch(result.folders);
        }

        let importedCount = 0;
        let updatedCount = 0;
        const failedCount = result.failedCount ?? 0;

        if (result.notes.length > 0) {
          setSyncProgress({
            active: true,
            phase: 'importing',
            current: result.notes.length,
            total: result.notes.length,
            percentage: 98,
            message: `Saving ${result.notes.length} note(s) and ${result.folders.length} folder(s)...`,
          });
          const counts = await importNotesBatch(result.notes);
          importedCount = counts.importedCount;
          updatedCount = counts.updatedCount;
          setSelectedNotebook(result.folders[0] || null);
          setViewFilter('all');
          setSelectedTag(null);
        }

        const summaryMsg =
          result.notes.length > 0 || result.folders.length > 0 || failedCount > 0
            ? `Import from "${targetLabel}": ${importedCount} imported, ${updatedCount} updated, ${failedCount} failed across ${result.folders.length} folder(s).`
            : `No .md files found in "${targetLabel}".`;

        setSyncProgress({
          active: false,
          phase: 'done',
          current: result.notes.length,
          total: result.notes.length + failedCount,
          percentage: 100,
          message: summaryMsg,
        });

        return {
          notesCount: result.notes.length,
          importedCount,
          updatedCount,
          failedCount,
          foldersCount: result.folders.length,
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
    [syncConfig, registerFoldersBatch, importNotesBatch]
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
    const set = new Set<string>(['Inbox']);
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
    const wordCountOf = (n: Note) => (n.content.trim() ? n.content.trim().split(/\s+/).length : 0);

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

  // Global tasks aggregator
  const allTasks = useMemo(() => {
    const tasks: TaskItem[] = [];
    notes.filter(n => !n.trash).forEach(note => {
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
  }, [notes]);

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

  // Outgoing wikilinks and incoming backlinks for active note
  const outgoingWikilinks = useMemo(() => {
    if (!activeNote) return [];
    const matches = activeNote.content.matchAll(/\[\[([^\]]+)\]\]/g);
    const links = new Set<string>();
    for (const m of matches) {
      links.add(m[1]);
    }
    return Array.from(links);
  }, [activeNote]);

  const incomingBacklinks = useMemo(() => {
    if (!activeNote) return [];
    const backlinks: BacklinkInfo[] = [];
    const targetTitle = activeNote.title.toLowerCase();

    notes.filter(n => !n.trash && n.id !== activeNote.id).forEach(note => {
      const matches = note.content.matchAll(/\[\[([^\]]+)\]\]/g);
      for (const m of matches) {
        if (m[1].toLowerCase() === targetTitle) {
          backlinks.push({
            sourceNoteId: note.id,
            sourceTitle: note.title,
            snippet: note.content.substring(0, 100) + '...',
          });
          break;
        }
      }
    });
    return backlinks;
  }, [activeNote, notes]);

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
    scanAndImportGoogleDrive,
    importCloudDriveDirectory,
    importNotesBatch,
    isSyncing,
    syncProgress,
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
    isGraphModalOpen,
    setIsGraphModalOpen,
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
    mergeDuplicateNotes,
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
