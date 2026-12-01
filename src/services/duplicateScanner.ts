import { Note } from '../types/note';

export type DuplicateMatchReason = 'Same Title' | 'Identical Content (SHA-256)';

export interface DuplicateGroup {
  id: string;
  normalizedTitle: string;
  contentHash?: string;
  reasons: DuplicateMatchReason[];
  notes: Note[]; // Sorted newest first (updatedAt desc, rev desc)
  identicalBodies: boolean;
}

export interface DuplicateScanResult {
  scannedCount: number;
  ignoredCount: number;
  groups: DuplicateGroup[];
  hashesById: Record<string, string>;
}

const IGNORED_FOLDER_RE = /(^|\/)\.[^/]+(\/|$)/i;

export function isIgnoredDuplicateFolder(notebook?: string): boolean {
  if (!notebook) return false;
  return IGNORED_FOLDER_RE.test(notebook.replace(/\\/g, '/').trim());
}

export function normalizeDuplicateTitle(title: string): string {
  return (title || '').trim().toLowerCase().replace(/\s+/g, ' ');
}

export function normalizeNotebookPathKey(notebook?: string): string {
  return (notebook || '')
    .replace(/\\/g, '/')
    .split('/')
    .map(s => s.trim())
    .filter(Boolean)
    .join('/')
    .toLowerCase();
}

export async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  if (typeof crypto !== 'undefined' && crypto.subtle) {
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest))
      .map(b => b.toString(16).padStart(2, '0'))
      .join('');
  }
  // Fallback deterministic 64-bit hex if SubtleCrypto is unavailable
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < bytes.length; i++) {
    h1 ^= bytes[i];
    h1 = Math.imul(h1, 16777619);
    h2 ^= bytes[i];
    h2 = Math.imul(h2, 2654435761);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

export function cleanNoteContentForDuplicateCheck(content: string): { cleanedText: string; hasImageEmbed: boolean } {
  let text = content || '';
  if (text.startsWith('---')) {
    const endIdx = text.indexOf('---', 3);
    if (endIdx !== -1) {
      text = text.slice(endIdx + 3);
    }
  }
  const hasMarkdownImg = /!\[[^\]]*\]\([^)]+\)/.test(text);
  const hasHtmlImg = /<img\s+[^>]*\/?>/i.test(text);
  const hasImageEmbed = hasMarkdownImg || hasHtmlImg;

  const strippedText = text
    .replace(/!\[[^\]]*\]\([^)]+\)/g, '')
    .replace(/<img\s+[^>]*\/?>/gi, '')
    .trim();

  return { cleanedText: strippedText, hasImageEmbed };
}

export function shouldSkipNoteForDuplicateScan(note: Note): boolean {
  if (note.trash || isIgnoredDuplicateFolder(note.notebook)) return true;
  const { cleanedText, hasImageEmbed } = cleanNoteContentForDuplicateCheck(note.content);
  if (hasImageEmbed && cleanedText.length < 20) {
    return true;
  }
  return false;
}

export async function computeNoteContentHash(content: string): Promise<string> {
  const { cleanedText } = cleanNoteContentForDuplicateCheck(content);
  return cleanedText ? sha256Hex(cleanedText) : '';
}

async function resolveHashesFast(notes: Note[]): Promise<Record<string, string>> {
  const hashesById: Record<string, string> = {};
  const missing: Note[] = [];

  for (const note of notes) {
    if (typeof note.contentHash === 'string') {
      hashesById[note.id] = note.contentHash;
    } else {
      missing.push(note);
    }
  }

  for (let i = 0; i < missing.length; i += 40) {
    const chunk = missing.slice(i, i + 40);
    await Promise.all(
      chunk.map(async note => {
        hashesById[note.id] = await computeNoteContentHash(note.content);
      })
    );
  }

  return hashesById;
}

export async function scanVaultForDuplicates(notes: Note[], matchByHashOnly = true): Promise<DuplicateScanResult> {
  const eligible: Note[] = [];
  let ignoredCount = 0;

  for (const n of notes) {
    if (shouldSkipNoteForDuplicateScan(n)) {
      ignoredCount++;
      continue;
    }
    eligible.push(n);
  }

  const hashesById = await resolveHashesFast(eligible);

  // Union-Find over eligible note indices
  const parent = eligible.map((_, idx) => idx);
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  };

  const byTitle = new Map<string, number[]>();
  const byHash = new Map<string, number[]>();

  eligible.forEach((note, idx) => {
    if (!matchByHashOnly) {
      const normTitle = normalizeDuplicateTitle(note.title);
      if (normTitle) {
        const list = byTitle.get(normTitle) || [];
        list.push(idx);
        byTitle.set(normTitle, list);
      }
    }
    const hash = hashesById[note.id];
    if (hash) {
      const list = byHash.get(hash) || [];
      list.push(idx);
      byHash.set(hash, list);
    }
  });

  const titleMatchedRoots = new Set<number>();
  const hashMatchedRoots = new Set<number>();

  if (!matchByHashOnly) {
    for (const idxs of byTitle.values()) {
      if (idxs.length > 1) {
        for (let i = 1; i < idxs.length; i++) union(idxs[0], idxs[i]);
      }
    }
  }
  for (const idxs of byHash.values()) {
    if (idxs.length > 1) {
      for (let i = 1; i < idxs.length; i++) union(idxs[0], idxs[i]);
    }
  }

  if (!matchByHashOnly) {
    for (const idxs of byTitle.values()) {
      if (idxs.length > 1) titleMatchedRoots.add(find(idxs[0]));
    }
  }
  for (const idxs of byHash.values()) {
    if (idxs.length > 1) hashMatchedRoots.add(find(idxs[0]));
  }

  const components = new Map<number, Note[]>();
  eligible.forEach((note, idx) => {
    const root = find(idx);
    const list = components.get(root) || [];
    list.push(note);
    components.set(root, list);
  });

  const groups: DuplicateGroup[] = [];
  for (const [root, groupNotes] of components.entries()) {
    if (groupNotes.length < 2) continue;

    const sorted = [...groupNotes].sort(
      (a, b) => b.updatedAt - a.updatedAt || b.rev - a.rev
    );
    const reasons: DuplicateMatchReason[] = [];
    if (titleMatchedRoots.has(root)) reasons.push('Same Title');
    if (hashMatchedRoots.has(root)) reasons.push('Identical Content (SHA-256)');

    const nonEmptyHashes = new Set(sorted.map(n => hashesById[n.id]).filter(Boolean));
    const allEmpty = sorted.every(n => !hashesById[n.id]);
    const identicalBodies = allEmpty || (nonEmptyHashes.size === 1 && sorted.every(n => Boolean(hashesById[n.id])));

    groups.push({
      id: sorted.map(n => n.id).join('__'),
      normalizedTitle: normalizeDuplicateTitle(sorted[0].title),
      contentHash: hashesById[sorted[0].id] || undefined,
      reasons,
      notes: sorted,
      identicalBodies,
    });
  }

  groups.sort((a, b) => b.notes.length - a.notes.length || b.notes[0].updatedAt - a.notes[0].updatedAt);

  return {
    scannedCount: eligible.length,
    ignoredCount,
    groups,
    hashesById,
  };
}

export interface AutoCleanDuplicateRemoval {
  keepNote: Note;
  olderNote: Note;
}

export interface AutoCleanDuplicatePlan {
  removals: AutoCleanDuplicateRemoval[];
  hashesById: Record<string, string>;
}

/**
 * Fast in-memory duplicate resolver for automatic background / one-click vault cleanup.
 * Groups eligible active notes sharing:
 *   1. Identical non-empty SHA-256 contentHash, OR
 *   2. Identical normalized title AND normalized folder path
 * Keeps the newest copy (updatedAt desc, rev desc) in each group and marks older copies for removal.
 */
export async function findAutoCleanDuplicatePlan(notes: Note[], matchByHashOnly = true): Promise<AutoCleanDuplicatePlan> {
  const eligible = notes.filter(n => !shouldSkipNoteForDuplicateScan(n));
  const hashesById = await resolveHashesFast(eligible);

  const parent = eligible.map((_, idx) => idx);
  const componentDriveIds = eligible.map((n) => (n.driveFileId ? new Set([n.driveFileId]) : new Set<string>()));
  const find = (x: number): number => {
    while (parent[x] !== x) {
      parent[x] = parent[parent[x]];
      x = parent[x];
    }
    return x;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    const drivesA = componentDriveIds[ra];
    const drivesB = componentDriveIds[rb];
    if (drivesA.size > 0 && drivesB.size > 0) {
      for (const id of drivesB) {
        if (!drivesA.has(id)) return;
      }
    }
    parent[rb] = ra;
    for (const id of drivesB) {
      drivesA.add(id);
    }
  };

  const byHash = new Map<string, number[]>();
  const byTitleAndFolder = new Map<string, number[]>();

  eligible.forEach((note, idx) => {
    const hash = hashesById[note.id];
    if (hash) {
      const list = byHash.get(hash) || [];
      list.push(idx);
      byHash.set(hash, list);
    }

    if (!matchByHashOnly) {
      const normTitle = normalizeDuplicateTitle(note.title);
      if (normTitle) {
        const tfKey = `${normTitle}:::${normalizeNotebookPathKey(note.notebook)}`;
        const list = byTitleAndFolder.get(tfKey) || [];
        list.push(idx);
        byTitleAndFolder.set(tfKey, list);
      }
    }
  });

  for (const idxs of byHash.values()) {
    if (idxs.length > 1) {
      for (let i = 1; i < idxs.length; i++) {
        for (let j = 0; j < i; j++) union(idxs[j], idxs[i]);
      }
    }
  }
  if (!matchByHashOnly) {
    for (const idxs of byTitleAndFolder.values()) {
      if (idxs.length > 1) {
        for (let i = 1; i < idxs.length; i++) {
          for (let j = 0; j < i; j++) union(idxs[j], idxs[i]);
        }
      }
    }
  }

  const components = new Map<number, Note[]>();
  eligible.forEach((note, idx) => {
    const root = find(idx);
    const list = components.get(root) || [];
    list.push(note);
    components.set(root, list);
  });

  const removals: AutoCleanDuplicateRemoval[] = [];
  for (const groupNotes of components.values()) {
    if (groupNotes.length < 2) continue;
    const sorted = [...groupNotes].sort((a, b) => b.updatedAt - a.updatedAt || b.rev - a.rev);
    const keepNote = sorted[0];
    for (let i = 1; i < sorted.length; i++) {
      removals.push({ keepNote, olderNote: sorted[i] });
    }
  }

  return { removals, hashesById };
}

export function buildMergedNoteUpdates(primary: Note, duplicates: Note[], hashesById: Record<string, string>): Partial<Note> {
  const seenHashes = new Set<string>();
  const primaryHash = hashesById[primary.id];
  if (primaryHash) seenHashes.add(primaryHash);

  const sections: string[] = [primary.content.trimEnd()];
  const tagSet = new Set<string>(primary.tags || []);
  let pinned = primary.pinned;
  let isTodo = Boolean(primary.isTodo);
  let todoCompleted = Boolean(primary.todoCompleted);

  for (const dup of duplicates) {
    (dup.tags || []).forEach(t => tagSet.add(t));
    if (dup.pinned) pinned = true;
    if (dup.isTodo) isTodo = true;
    if (!dup.todoCompleted) todoCompleted = false;

    const dupHash = hashesById[dup.id];
    const trimmedDup = (dup.content || '').trim();
    if (!trimmedDup) continue;

    if (dupHash && seenHashes.has(dupHash)) {
      continue; // Exact body already included
    }
    if (dupHash) seenHashes.add(dupHash);

    sections.push(
      `\n\n---\n\n<!-- Merged from "${dup.title}" (${dup.notebook}) -->\n\n${trimmedDup}`
    );
  }

  return {
    content: sections.filter(Boolean).join('').trim(),
    tags: Array.from(tagSet),
    pinned,
    ...(isTodo ? { isTodo, todoCompleted } : {}),
  };
}
