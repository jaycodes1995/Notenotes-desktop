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

export async function scanVaultForDuplicates(notes: Note[]): Promise<DuplicateScanResult> {
  const eligible: Note[] = [];
  let ignoredCount = 0;

  for (const n of notes) {
    if (n.trash || isIgnoredDuplicateFolder(n.notebook)) {
      ignoredCount++;
      continue;
    }
    eligible.push(n);
  }

  const hashesById: Record<string, string> = {};
  await Promise.all(
    eligible.map(async note => {
      const trimmedBody = (note.content || '').trim();
      hashesById[note.id] = trimmedBody ? await sha256Hex(trimmedBody) : '';
    })
  );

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
    const normTitle = normalizeDuplicateTitle(note.title);
    if (normTitle) {
      const list = byTitle.get(normTitle) || [];
      list.push(idx);
      byTitle.set(normTitle, list);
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

  for (const idxs of byTitle.values()) {
    if (idxs.length > 1) {
      for (let i = 1; i < idxs.length; i++) union(idxs[0], idxs[i]);
    }
  }
  for (const idxs of byHash.values()) {
    if (idxs.length > 1) {
      for (let i = 1; i < idxs.length; i++) union(idxs[0], idxs[i]);
    }
  }

  for (const idxs of byTitle.values()) {
    if (idxs.length > 1) titleMatchedRoots.add(find(idxs[0]));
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
