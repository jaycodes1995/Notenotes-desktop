import { deleteDB, IDBPDatabase, openDB } from 'idb';
import {
  CustomHotstring,
  EditorPreferences,
  HotstringMap,
  Note,
  NoteVersion,
  ShortcutMap,
  SyncConfig,
  VaultProfile,
} from '../types/note';
import { NoteNotesDB } from './versionHistory';
import {
  clearAllProfileLocalStorage,
  DEFAULT_PROFILE_ID,
  getOrCreateProfileE2eeSalt,
  readProfileLocalStorage,
  reconcileActiveProfileFromStorageAndElectron,
  removeProfileLocalStorage,
  updateProfileNoteCount,
  writeProfileLocalStorage,
} from './profileManager';
import {
  cloneImageStore,
  deleteProfileImageDb,
} from './storage/imageStore';
import { setBackgroundSyncPaused } from './sync/syncGuardrails';
import { computeNoteContentHash } from './duplicateScanner';
import { isDefaultUntitledTitle, resolveFallbackNoteTitle } from '../utils/noteTitle';

const LEGACY_DEFAULT_DB_NAME = 'notenotes_desktop_db';
const LEGACY_QUICK_CACHE_KEY = 'notenotes_quick_cache_v1';
const LEGACY_OAUTH_STORAGE_KEY = 'notenotes_direct_oauth_tokens_v1';

export interface QuickCacheSnapshot {
  notes?: Note[];
  activeNoteId?: string;
  openTabs?: string[];
  customNotebooks?: string[];
  editorPrefs?: EditorPreferences;
}

export function getProfileDbName(profileId: string): string {
  if (!profileId || profileId === DEFAULT_PROFILE_ID) {
    return LEGACY_DEFAULT_DB_NAME;
  }
  return `notenotes-db-${profileId}`;
}

export async function openProfileDatabase(profileId: string): Promise<IDBPDatabase<NoteNotesDB>> {
  const dbName = getProfileDbName(profileId);
  return openDB<NoteNotesDB>(dbName, 2, {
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
}

export function closeProfileDatabase(database: IDBPDatabase<NoteNotesDB> | null | undefined): void {
  if (!database) return;
  try {
    database.close();
  } catch {
    // Ignore already-closed errors
  }
}

export function readProfileQuickCache(profileId: string): QuickCacheSnapshot | null {
  try {
    const raw = readProfileLocalStorage(
      profileId,
      'quick_cache_v1',
      profileId === DEFAULT_PROFILE_ID ? LEGACY_QUICK_CACHE_KEY : undefined
    );
    if (!raw) return null;
    const parsed = JSON.parse(raw) as QuickCacheSnapshot;
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function writeProfileQuickCache(profileId: string, snapshot: QuickCacheSnapshot): void {
  try {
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
    writeProfileLocalStorage(
      profileId,
      'quick_cache_v1',
      JSON.stringify({
        ...snapshot,
        notes: compactNotes,
      }),
      profileId === DEFAULT_PROFILE_ID ? LEGACY_QUICK_CACHE_KEY : undefined
    );
  } catch {
    // Ignore localStorage quota exceeded for large vaults; IndexedDB remains authoritative
  }
}

export function clearProfileQuickCache(profileId: string): void {
  removeProfileLocalStorage(
    profileId,
    'quick_cache_v1',
    profileId === DEFAULT_PROFILE_ID ? LEGACY_QUICK_CACHE_KEY : undefined
  );
}

/**
 * Marks a newly created empty profile as initialized with 0 notes so it stays empty
 * instead of re-seeding starter Welcome notes on load.
 */
export async function seedEmptyProfileVault(
  profile: VaultProfile,
  options?: { inheritOAuthFromProfileId?: string }
): Promise<void> {
  const db = await openProfileDatabase(profile.id);
  try {
    const tx = db.transaction('config', 'readwrite');
    await tx.store.put([], 'customNotebooks');
    await tx.store.put(
      {
        target: 'local',
        syncMode: 'pull',
        autoSync: true,
        syncIntervalMinutes: 10,
        e2eeEnabled: false,
        profileSlug: profile.slug,
      } satisfies SyncConfig,
      'syncConfig'
    );
    // Store sentinel flag via raw key cast (NoteNotesDB config allows flexible config keys)
    await (tx.store as unknown as { put: (val: unknown, key: string) => Promise<unknown> }).put(
      true,
      'vaultInitialized'
    );
    await tx.done;

    getOrCreateProfileE2eeSalt(profile.id);

    if (options?.inheritOAuthFromProfileId) {
      const oauthRaw = readProfileLocalStorage(
        options.inheritOAuthFromProfileId,
        'direct_oauth_tokens_v1',
        options.inheritOAuthFromProfileId === DEFAULT_PROFILE_ID ? LEGACY_OAUTH_STORAGE_KEY : undefined
      );
      if (oauthRaw) {
        writeProfileLocalStorage(profile.id, 'direct_oauth_tokens_v1', oauthRaw);
      }
    }
  } finally {
    closeProfileDatabase(db);
  }
}

/**
 * Clones an existing vault (notes, notebooks, config, version history, and images)
 * into a completely isolated IndexedDB + localStorage namespace for `targetProfile`.
 * Strips cloud file IDs (`driveFileId`, `driveBackupFileId`, `driveBackupFolderId`) so
 * the cloned vault never overwrites the source profile's remote cloud files.
 */
export async function cloneProfileVault(
  sourceProfileId: string,
  targetProfile: VaultProfile,
  existingSourceDb?: IDBPDatabase<NoteNotesDB> | null
): Promise<{ noteCount: number }> {
  const openedLocally = !existingSourceDb;
  const sourceDb = existingSourceDb || (await openProfileDatabase(sourceProfileId));
  const targetDb = await openProfileDatabase(targetProfile.id);

  let copiedActiveCount = 0;

  try {
    const [rawNotes, rawVersions, rawSyncConfig, rawNotebooks, rawPrefs, rawShortcuts, rawHotstrings, rawCustomHotstrings] =
      await Promise.all([
        sourceDb.getAll('notes'),
        sourceDb.getAll('note_versions'),
        sourceDb.get('config', 'syncConfig'),
        sourceDb.get('config', 'customNotebooks'),
        sourceDb.get('config', 'editorPrefs'),
        sourceDb.get('config', 'shortcuts'),
        sourceDb.get('config', 'hotstrings'),
        sourceDb.get('config', 'customHotstrings'),
      ]);

    const clonedNotes: Note[] = rawNotes.map(n => {
      if (!n.trash) copiedActiveCount++;
      return {
        ...n,
        driveFileId: undefined,
        driveBackupFileId: undefined,
        lastBackedUpAt: undefined,
      };
    });

    const notesTx = targetDb.transaction('notes', 'readwrite');
    await notesTx.store.clear();
    for (const note of clonedNotes) {
      await notesTx.store.put(note);
    }
    await notesTx.done;

    if (rawVersions.length > 0) {
      const verTx = targetDb.transaction('note_versions', 'readwrite');
      await verTx.store.clear();
      for (const ver of rawVersions as NoteVersion[]) {
        await verTx.store.put(ver);
      }
      await verTx.done;
    }

    const cfgTx = targetDb.transaction('config', 'readwrite');
    if (rawSyncConfig && !Array.isArray(rawSyncConfig) && 'target' in rawSyncConfig) {
      const scrubbedSync: SyncConfig = {
        ...rawSyncConfig,
        profileSlug: targetProfile.slug,
        driveBackupFolderId: undefined,
        driveBackupProfileKey: undefined,
        gdriveFolderId: undefined,
      };
      await cfgTx.store.put(scrubbedSync, 'syncConfig');
    }
    if (Array.isArray(rawNotebooks)) {
      await cfgTx.store.put(rawNotebooks as string[], 'customNotebooks');
    }
    if (rawPrefs && !Array.isArray(rawPrefs) && 'fontSize' in rawPrefs) {
      await cfgTx.store.put(rawPrefs as EditorPreferences, 'editorPrefs');
    }
    if (rawShortcuts && !Array.isArray(rawShortcuts) && 'md.bold' in rawShortcuts) {
      await cfgTx.store.put(rawShortcuts as ShortcutMap, 'shortcuts');
    }
    if (rawHotstrings && !Array.isArray(rawHotstrings) && 'md.hr' in rawHotstrings) {
      await cfgTx.store.put(rawHotstrings as HotstringMap, 'hotstrings');
    }
    if (Array.isArray(rawCustomHotstrings)) {
      await cfgTx.store.put(rawCustomHotstrings as CustomHotstring[], 'customHotstrings');
    }
    await (cfgTx.store as unknown as { put: (val: unknown, key: string) => Promise<unknown> }).put(
      true,
      'vaultInitialized'
    );
    await cfgTx.done;

    // Copy OAuth tokens so user can immediately test Sync into the clone's own subfolder,
    // while pausing automatic background sync on the new clone for safety.
    const oauthRaw = readProfileLocalStorage(
      sourceProfileId,
      'direct_oauth_tokens_v1',
      sourceProfileId === DEFAULT_PROFILE_ID ? LEGACY_OAUTH_STORAGE_KEY : undefined
    );
    if (oauthRaw) {
      writeProfileLocalStorage(targetProfile.id, 'direct_oauth_tokens_v1', oauthRaw);
    }
    getOrCreateProfileE2eeSalt(targetProfile.id);
    setBackgroundSyncPaused(true, targetProfile.id);

    // Clone images into the target profile's isolated image store
    await cloneImageStore(sourceProfileId, targetProfile.id);
  } finally {
    closeProfileDatabase(targetDb);
    if (openedLocally) {
      closeProfileDatabase(sourceDb);
    }
  }

  return { noteCount: copiedActiveCount };
}

export async function deleteProfileVaultStorage(profileId: string): Promise<void> {
  clearAllProfileLocalStorage(profileId);
  await deleteProfileImageDb(profileId);
  try {
    await deleteDB(getProfileDbName(profileId));
  } catch {
    // Ignore if DB does not exist
  }
}

export interface QuickNoteProfileVaultData {
  profileId: string;
  notes: Note[];
  customNotebooks: string[];
  notebooks: string[];
  activeNoteId?: string;
  editorPrefs?: EditorPreferences;
  hotstrings?: HotstringMap;
  customHotstrings?: CustomHotstring[];
}

function expandProfileNotebookPaths(paths: string[]): string[] {
  const set = new Set<string>();
  for (const raw of paths) {
    const parts = (raw || '')
      .split('/')
      .map(s => s.trim())
      .filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      set.add(acc);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

export async function loadProfileQuickNoteVault(profileId: string): Promise<QuickNoteProfileVaultData> {
  const cache = readProfileQuickCache(profileId);
  const db = await openProfileDatabase(profileId);
  try {
    const [allNotes, savedNbs, savedPrefs, savedHotstrings, savedCustomHotstrings] = await Promise.all([
      db.getAll('notes'),
      db.get('config', 'customNotebooks'),
      db.get('config', 'editorPrefs'),
      db.get('config', 'hotstrings'),
      db.get('config', 'customHotstrings'),
    ]);

    const notesList = Array.isArray(allNotes) ? allNotes : cache?.notes || [];
    const customNotebooks = Array.isArray(savedNbs)
      ? savedNbs.filter((x): x is string => typeof x === 'string')
      : cache?.customNotebooks || [];

    const notebookSources = [
      ...customNotebooks,
      ...notesList.filter(n => !n.trash && n.notebook).map(n => n.notebook),
    ];

    return {
      profileId,
      notes: notesList,
      customNotebooks,
      notebooks: expandProfileNotebookPaths(notebookSources),
      activeNoteId: cache?.activeNoteId,
      editorPrefs:
        savedPrefs && !Array.isArray(savedPrefs) && 'theme' in savedPrefs
          ? (savedPrefs as EditorPreferences)
          : cache?.editorPrefs,
      hotstrings:
        savedHotstrings && !Array.isArray(savedHotstrings) && 'md.hr' in savedHotstrings
          ? (savedHotstrings as HotstringMap)
          : undefined,
      customHotstrings: Array.isArray(savedCustomHotstrings)
        ? savedCustomHotstrings.filter(
            (x): x is CustomHotstring => typeof x === 'object' && x !== null && 'trigger' in x
          )
        : undefined,
    };
  } finally {
    closeProfileDatabase(db);
  }
}

export async function addNotebookToProfile(
  profileId: string,
  notebookPath: string
): Promise<string[]> {
  const normalized = notebookPath
    .split('/')
    .map(s => s.trim())
    .filter(Boolean)
    .join('/');
  if (!normalized) return [];

  const db = await openProfileDatabase(profileId);
  try {
    const existingRaw = await db.get('config', 'customNotebooks');
    const existing = Array.isArray(existingRaw)
      ? existingRaw.filter((x): x is string => typeof x === 'string')
      : [];
    const updated = expandProfileNotebookPaths([...existing, normalized]);

    const tx = db.transaction('config', 'readwrite');
    await tx.store.put(updated, 'customNotebooks');
    await tx.done;

    const cache = readProfileQuickCache(profileId);
    if (cache) {
      writeProfileQuickCache(profileId, {
        ...cache,
        customNotebooks: updated,
      });
    }
    return updated;
  } finally {
    closeProfileDatabase(db);
  }
}

export async function saveNoteToProfile(
  profileId: string,
  note: Note
): Promise<{ savedNote: Note; allNotes: Note[]; customNotebooks: string[] }> {
  const db = await openProfileDatabase(profileId);
  try {
    await db.put('notes', note);

    const existingRaw = await db.get('config', 'customNotebooks');
    let customNotebooks = Array.isArray(existingRaw)
      ? existingRaw.filter((x): x is string => typeof x === 'string')
      : [];

    if (note.notebook && !customNotebooks.includes(note.notebook)) {
      customNotebooks = expandProfileNotebookPaths([...customNotebooks, note.notebook]);
      const cfgTx = db.transaction('config', 'readwrite');
      await cfgTx.store.put(customNotebooks, 'customNotebooks');
      await cfgTx.done;
    }

    const allNotes = await db.getAll('notes');
    const existingCache = readProfileQuickCache(profileId);
    writeProfileQuickCache(profileId, {
      ...(existingCache || {}),
      notes: allNotes,
      customNotebooks,
      activeNoteId: note.id,
    });
    updateProfileNoteCount(
      profileId,
      allNotes.filter(n => !n.trash).length
    );

    return { savedNote: note, allNotes, customNotebooks };
  } finally {
    closeProfileDatabase(db);
  }
}

export async function updateNoteInProfile(
  profileId: string,
  noteId: string,
  updates: Partial<Note>
): Promise<{ savedNote: Note | null; allNotes: Note[]; customNotebooks: string[] }> {
  const db = await openProfileDatabase(profileId);
  try {
    const existing = await db.get('notes', noteId);
    if (!existing) {
      return { savedNote: null, allNotes: [], customNotebooks: [] };
    }

    const now = Date.now();
    const contentChanged =
      typeof updates.content === 'string' && updates.content !== existing.content;
    const shouldApplyAutoTitle =
      typeof updates.content === 'string' &&
      updates.title === undefined &&
      isDefaultUntitledTitle(existing.title, existing.isTodo);
    const autoDerivedTitle = shouldApplyAutoTitle
      ? resolveFallbackNoteTitle(existing.title, {
          isTodo: existing.isTodo,
          previousTitle: existing.title,
          content: updates.content,
        })
      : undefined;
    const didAutoDeriveTitle =
      typeof autoDerivedTitle === 'string' && autoDerivedTitle !== existing.title;

    const nextContent =
      typeof updates.content === 'string' ? updates.content : existing.content;
    const nextContentHash = contentChanged
      ? await computeNoteContentHash(nextContent)
      : updates.contentHash ?? existing.contentHash;

    const updated: Note = {
      ...existing,
      ...updates,
      ...(didAutoDeriveTitle ? { title: autoDerivedTitle } : {}),
      contentHash: nextContentHash,
      createdAt: existing.createdAt || existing.updatedAt,
      updatedAt: now,
      rev: (existing.rev || 1) + 1,
    };

    await db.put('notes', updated);

    const existingRaw = await db.get('config', 'customNotebooks');
    let customNotebooks = Array.isArray(existingRaw)
      ? existingRaw.filter((x): x is string => typeof x === 'string')
      : [];

    if (updated.notebook && !customNotebooks.includes(updated.notebook)) {
      customNotebooks = expandProfileNotebookPaths([...customNotebooks, updated.notebook]);
      const cfgTx = db.transaction('config', 'readwrite');
      await cfgTx.store.put(customNotebooks, 'customNotebooks');
      await cfgTx.done;
    }

    const allNotes = await db.getAll('notes');
    const existingCache = readProfileQuickCache(profileId);
    writeProfileQuickCache(profileId, {
      ...(existingCache || {}),
      notes: allNotes,
      customNotebooks,
      activeNoteId: existingCache?.activeNoteId || updated.id,
    });
    updateProfileNoteCount(
      profileId,
      allNotes.filter(n => !n.trash && !n.isTrashed && n.deletedAt == null).length
    );

    return { savedNote: updated, allNotes, customNotebooks };
  } finally {
    closeProfileDatabase(db);
  }
}

export async function resolveStartupProfileAsync(): Promise<VaultProfile> {
  return reconcileActiveProfileFromStorageAndElectron();
}

export {
  exportActiveVaultZip,
  exportAllProfilesZip,
  exportProfileVaultZip,
  exportVaultZip,
  importAllProfilesZip,
  importVaultZip,
  smartImportZip,
} from './sync/zipBackup';
export type { MultiProfileImportResult, SmartZipImportResult } from './sync/zipBackup';

