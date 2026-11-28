import { DBSchema, IDBPDatabase } from 'idb';
import {
  collection,
  doc,
  getDocs,
  orderBy,
  query,
  where,
  writeBatch,
  deleteDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  CustomHotstring,
  EditorPreferences,
  HotstringMap,
  Note,
  NoteVersion,
  NoteVersionTriggerType,
  ShortcutMap,
  SyncConfig,
} from '../types/note';
import {
  auth,
  getFirestoreDb,
  handleFirestoreError,
  OperationType,
} from './auth/firebaseAuth';

export const MAX_UNPINNED_AUTO_VERSIONS = 20;

export interface NoteNotesDB extends DBSchema {
  notes: {
    key: string;
    value: Note;
  };
  config: {
    key: string;
    value: SyncConfig | string[] | EditorPreferences | ShortcutMap | HotstringMap | CustomHotstring[];
  };
  note_versions: {
    key: string;
    value: NoteVersion;
    indexes: { by_noteId: string };
  };
}

/**
 * Computes changed characters between two strings using common prefix + suffix
 * stripping so insertions, deletions, and replacements >= 30 chars are detected fast.
 */
export function countChangedChars(prevText: string, nextText: string): number {
  if (prevText === nextText) return 0;
  const a = prevText || '';
  const b = nextText || '';
  const minLen = Math.min(a.length, b.length);

  let prefix = 0;
  while (prefix < minLen && a.charCodeAt(prefix) === b.charCodeAt(prefix)) {
    prefix++;
  }

  let suffix = 0;
  while (
    suffix < minLen - prefix &&
    a.charCodeAt(a.length - 1 - suffix) === b.charCodeAt(b.length - 1 - suffix)
  ) {
    suffix++;
  }

  const removed = a.length - prefix - suffix;
  const added = b.length - prefix - suffix;
  return Math.max(removed, added);
}

function sanitizeFirestoreId(raw: string): string {
  const cleaned = raw.replace(/[^a-zA-Z0-9_\-]/g, '_');
  return (cleaned || 'note').slice(0, 128);
}

function buildVersionId(noteId: string, savedAt: number): string {
  const rand = Math.random().toString(36).slice(2, 7);
  return sanitizeFirestoreId(`ver_${noteId.slice(0, 24)}_${savedAt}_${rand}`);
}

function normalizeVersionRecord(raw: Partial<NoteVersion> & { source?: string }, fallbackNoteId: string): NoteVersion {
  const rawTrigger = (raw.triggerType || (raw.source === 'sync' ? 'pre-sync' : raw.source) || 'auto') as NoteVersionTriggerType;
  const validTrigger: NoteVersionTriggerType =
    rawTrigger === 'manual' || rawTrigger === 'pre-sync' || rawTrigger === 'restore' ? rawTrigger : 'auto';
  return {
    id: String(raw.id || ''),
    noteId: String(raw.noteId || fallbackNoteId),
    title: String(raw.title || 'Untitled Note'),
    body: String(raw.body || ''),
    savedAt: Number(raw.savedAt || Date.now()),
    triggerType: validTrigger,
    isPinned: Boolean(raw.isPinned),
    ...(raw.userId ? { userId: String(raw.userId) } : {}),
  };
}

/**
 * Finds IDs of unpinned `auto` snapshots older than the 20 most recent versions per note.
 * Pinned milestones (`isPinned: true`) are never pruned.
 */
function findStaleUnpinnedAutoIds(versions: NoteVersion[]): string[] {
  const sorted = [...versions].sort((a, b) => b.savedAt - a.savedAt);
  let unpinnedAutoCount = 0;
  const staleIds: string[] = [];
  for (const ver of sorted) {
    if (!ver.isPinned && ver.triggerType === 'auto') {
      unpinnedAutoCount++;
      if (unpinnedAutoCount > MAX_UNPINNED_AUTO_VERSIONS) {
        staleIds.push(ver.id);
      }
    }
  }
  return staleIds;
}

/**
 * Stores a full note snapshot in the `note_versions` IndexedDB store and mirrors it
 * asynchronously to Firestore `notes/{noteId}/versions`.
 * Automatically prunes unpinned `auto` snapshots beyond the 20 most recent versions per note.
 */
export async function saveNoteVersionSnapshot(
  idb: IDBPDatabase<NoteNotesDB> | null,
  note: Note,
  triggerType: NoteVersionTriggerType,
  isPinned = false,
  savedAt = Date.now()
): Promise<NoteVersion> {
  const safeNoteId = sanitizeFirestoreId(note.id);
  const version: NoteVersion = {
    id: buildVersionId(safeNoteId, savedAt),
    noteId: note.id,
    title: note.title || 'Untitled Note',
    body: note.content || '',
    savedAt,
    triggerType,
    isPinned,
    ...(auth.currentUser?.uid ? { userId: auth.currentUser.uid } : {}),
  };

  if (idb) {
    const tx = idb.transaction('note_versions', 'readwrite');
    await tx.store.put(version);
    const rawForNote = await tx.store.index('by_noteId').getAll(note.id);
    const normalized = rawForNote.map(v => normalizeVersionRecord(v, note.id));
    const staleIds = findStaleUnpinnedAutoIds(normalized);
    for (const staleId of staleIds) {
      await tx.store.delete(staleId);
    }
    await tx.done;
  }

  // Mirror snapshot to Firestore subcollection `notes/{noteId}/versions` in background
  if (auth.currentUser) {
    void syncVersionToFirestore(note, version).catch((err) => {
      console.warn('Note version cloud sync deferred:', err);
    });
  }

  return version;
}

async function syncVersionToFirestore(note: Note, version: NoteVersion): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;

  const noteDocId = sanitizeFirestoreId(note.id);
  const versionDocId = sanitizeFirestoreId(version.id);
  const subcollectionPath = `notes/${noteDocId}/versions`;

  try {
    const fsDb = await getFirestoreDb();
    const batch = writeBatch(fsDb);

    // Ensure parent note document exists atomically in the same batch
    batch.set(
      doc(fsDb, 'notes', noteDocId),
      {
        id: noteDocId,
        title: (note.title || 'Untitled Note').slice(0, 256),
        content: (note.content || '').slice(0, 1048576),
        notebook: (note.notebook || 'Inbox').slice(0, 128),
        tags: (note.tags || []).slice(0, 50),
        pinned: Boolean(note.pinned),
        trash: Boolean(note.trash),
        updatedAt: note.updatedAt || Date.now(),
        rev: note.rev || 1,
        userId: user.uid,
      },
      { merge: true }
    );

    batch.set(doc(fsDb, subcollectionPath, versionDocId), {
      id: versionDocId,
      noteId: noteDocId,
      title: (version.title || 'Untitled Note').slice(0, 256),
      body: (version.body || '').slice(0, 1048576),
      savedAt: version.savedAt,
      triggerType: version.triggerType,
      isPinned: Boolean(version.isPinned),
      userId: user.uid,
    });

    await batch.commit();

    // Enforce pruning of unpinned auto snapshots beyond 20 in Firestore subcollection
    const q = query(
      collection(fsDb, subcollectionPath),
      where('userId', '==', user.uid),
      where('noteId', '==', noteDocId),
      orderBy('savedAt', 'desc')
    );
    const snap = await getDocs(q);
    const docsAsVersions = snap.docs.map(d => normalizeVersionRecord(d.data() as Partial<NoteVersion>, noteDocId));
    const staleSet = new Set(findStaleUnpinnedAutoIds(docsAsVersions));
    if (staleSet.size > 0) {
      await Promise.all(
        snap.docs
          .filter(d => staleSet.has(d.id))
          .map(d => deleteDoc(d.ref))
      );
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
      handleFirestoreError(err, OperationType.WRITE, `${subcollectionPath}/${versionDocId}`);
    }
  }
}

/**
 * Toggles `isPinned` on a milestone snapshot in IndexedDB and Firestore.
 */
export async function toggleVersionMilestonePin(
  idb: IDBPDatabase<NoteNotesDB> | null,
  noteId: string,
  versionId: string,
  isPinned: boolean
): Promise<void> {
  if (idb) {
    const existing = await idb.get('note_versions', versionId);
    if (existing) {
      await idb.put('note_versions', {
        ...normalizeVersionRecord(existing, noteId),
        isPinned,
      });
    }
  }

  const user = auth.currentUser;
  if (user && (typeof navigator === 'undefined' || navigator.onLine)) {
    const noteDocId = sanitizeFirestoreId(noteId);
    const versionDocId = sanitizeFirestoreId(versionId);
    const docPath = `notes/${noteDocId}/versions/${versionDocId}`;
    try {
      const fsDb = await getFirestoreDb();
      await updateDoc(doc(fsDb, `notes/${noteDocId}/versions`, versionDocId), {
        isPinned,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
        handleFirestoreError(err, OperationType.UPDATE, docPath);
      }
    }
  }
}

/**
 * Loads version snapshots for a single note lazily (only when Version History opens).
 */
export async function listNoteVersions(
  idb: IDBPDatabase<NoteNotesDB> | null,
  noteId: string
): Promise<NoteVersion[]> {
  const localMap = new Map<string, NoteVersion>();

  if (idb) {
    const items = await idb.getAllFromIndex('note_versions', 'by_noteId', noteId);
    for (const item of items) {
      const normalized = normalizeVersionRecord(item, noteId);
      localMap.set(normalized.id, normalized);
    }
  }

  const user = auth.currentUser;
  if (user && (typeof navigator === 'undefined' || navigator.onLine)) {
    const noteDocId = sanitizeFirestoreId(noteId);
    const subcollectionPath = `notes/${noteDocId}/versions`;
    try {
      const fsDb = await getFirestoreDb();
      const q = query(
        collection(fsDb, subcollectionPath),
        where('userId', '==', user.uid),
        where('noteId', '==', noteDocId),
        orderBy('savedAt', 'desc')
      );
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        const cloudVer = normalizeVersionRecord(
          { ...(d.data() as Partial<NoteVersion>), id: String(d.data().id || d.id), noteId },
          noteId
        );
        if (!localMap.has(cloudVer.id)) {
          localMap.set(cloudVer.id, cloudVer);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (msg.toLowerCase().includes('permission') || msg.toLowerCase().includes('insufficient')) {
        handleFirestoreError(err, OperationType.LIST, subcollectionPath);
      }
    }
  }

  return Array.from(localMap.values()).sort((a, b) => b.savedAt - a.savedAt);
}

export interface DiffLine {
  type: 'same' | 'added' | 'removed';
  text: string;
}

export interface SideBySideRow {
  leftNum: number | null;
  leftText: string;
  leftType: 'same' | 'removed' | 'empty';
  rightNum: number | null;
  rightText: string;
  rightType: 'same' | 'added' | 'empty';
}

/**
 * Computes a clean LCS line diff between snapshot body (old) and current note body (new).
 */
export function computeLineDiff(snapshotText: string, currentText: string): DiffLine[] {
  const oldLines = (snapshotText || '').split('\n');
  const newLines = (currentText || '').split('\n');

  if (oldLines.length * newLines.length > 250_000) {
    const out: DiffLine[] = [];
    oldLines.forEach((line) => out.push({ type: 'removed', text: line }));
    newLines.forEach((line) => out.push({ type: 'added', text: line }));
    return out;
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: Uint16Array[] = Array.from({ length: m + 1 }, () => new Uint16Array(n + 1));

  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      if (oldLines[i] === newLines[j]) {
        dp[i][j] = dp[i + 1][j + 1] + 1;
      } else {
        dp[i][j] = dp[i + 1][j] >= dp[i][j + 1] ? dp[i + 1][j] : dp[i][j + 1];
      }
    }
  }

  const result: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (oldLines[i] === newLines[j]) {
      result.push({ type: 'same', text: oldLines[i] });
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      result.push({ type: 'removed', text: oldLines[i] });
      i++;
    } else {
      result.push({ type: 'added', text: newLines[j] });
      j++;
    }
  }
  while (i < m) {
    result.push({ type: 'removed', text: oldLines[i++] });
  }
  while (j < n) {
    result.push({ type: 'added', text: newLines[j++] });
  }

  return result;
}

/**
 * Pairs inline diff lines into aligned side-by-side rows for split comparison.
 */
export function buildSideBySideRows(diffLines: DiffLine[]): SideBySideRow[] {
  const rows: SideBySideRow[] = [];
  let leftLine = 1;
  let rightLine = 1;
  let idx = 0;

  while (idx < diffLines.length) {
    const cur = diffLines[idx];
    if (cur.type === 'same') {
      rows.push({
        leftNum: leftLine++,
        leftText: cur.text,
        leftType: 'same',
        rightNum: rightLine++,
        rightText: cur.text,
        rightType: 'same',
      });
      idx++;
      continue;
    }

    const removedBatch: string[] = [];
    const addedBatch: string[] = [];
    while (idx < diffLines.length && diffLines[idx].type === 'removed') {
      removedBatch.push(diffLines[idx].text);
      idx++;
    }
    while (idx < diffLines.length && diffLines[idx].type === 'added') {
      addedBatch.push(diffLines[idx].text);
      idx++;
    }

    const pairCount = Math.max(removedBatch.length, addedBatch.length);
    for (let k = 0; k < pairCount; k++) {
      const hasLeft = k < removedBatch.length;
      const hasRight = k < addedBatch.length;
      rows.push({
        leftNum: hasLeft ? leftLine++ : null,
        leftText: hasLeft ? removedBatch[k] : '',
        leftType: hasLeft ? 'removed' : 'empty',
        rightNum: hasRight ? rightLine++ : null,
        rightText: hasRight ? addedBatch[k] : '',
        rightType: hasRight ? 'added' : 'empty',
      });
    }
  }

  return rows;
}
