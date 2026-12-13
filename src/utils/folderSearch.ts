import { Note } from '../types/note';

const RECENT_MOVE_FOLDERS_KEY_PREFIX = 'notenotes_recent_move_folders_v1_';
const MAX_RECENT_MOVE_FOLDERS = 5;

export function normalizeFolderPath(raw: string): string {
  return (raw || '')
    .split('/')
    .map(seg => seg.trim())
    .filter(Boolean)
    .join('/');
}

export function formatFolderBreadcrumb(folderPath: string): string {
  const clean = normalizeFolderPath(folderPath);
  if (!clean) return 'All Notes (Root)';
  return clean.split('/').join(' / ');
}

export function getFolderLeafName(folderPath: string): string {
  const clean = normalizeFolderPath(folderPath);
  if (!clean) return 'All Notes (Root)';
  const parts = clean.split('/');
  return parts[parts.length - 1] || clean;
}

export function getParentFolderPath(folderPath: string): string {
  const clean = normalizeFolderPath(folderPath);
  if (!clean || !clean.includes('/')) return '';
  return clean.slice(0, clean.lastIndexOf('/'));
}

/**
 * Returns true if `targetParentId` is the folder itself or any nested descendant of `folderId`,
 * preventing circular parent trees during folder moves.
 */
export function isDescendantOrSelf(
  folderId: string,
  targetParentId: string | null | undefined
): boolean {
  const cleanSource = normalizeFolderPath(folderId);
  if (!cleanSource) return false;
  const cleanTarget = targetParentId ? normalizeFolderPath(targetParentId) : '';
  if (!cleanTarget) return false;
  return cleanTarget === cleanSource || cleanTarget.startsWith(`${cleanSource}/`);
}

export function computeDirectFolderCounts(notes: Note[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const n of notes) {
    if (n.trash || n.isTrashed) continue;
    const key = normalizeFolderPath(n.notebook || '');
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return counts;
}

export function readRecentTargetFolders(profileId: string): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(
      `${RECENT_MOVE_FOLDERS_KEY_PREFIX}${profileId || 'default'}`
    );
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const deduped: string[] = [];
    const seen = new Set<string>();
    for (const item of parsed) {
      if (typeof item !== 'string') continue;
      const clean = normalizeFolderPath(item);
      if (!seen.has(clean)) {
        seen.add(clean);
        deduped.push(clean);
      }
      if (deduped.length >= MAX_RECENT_MOVE_FOLDERS) break;
    }
    return deduped;
  } catch {
    return [];
  }
}

export function recordRecentTargetFolder(profileId: string, folderPath: string): string[] {
  const clean = normalizeFolderPath(folderPath);
  const existing = readRecentTargetFolders(profileId).filter(p => p !== clean);
  const next = [clean, ...existing].slice(0, MAX_RECENT_MOVE_FOLDERS);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        `${RECENT_MOVE_FOLDERS_KEY_PREFIX}${profileId || 'default'}`,
        JSON.stringify(next)
      );
    } catch {
      // Ignore localStorage quota failure
    }
  }
  return next;
}

export interface FuzzyFolderMatch {
  matched: boolean;
  score: number;
  breadcrumbIndices: number[];
}

/**
 * Fuzzy-matches a user query against a formatted breadcrumb path ("Education / Computer Science / Algorithms").
 * Prioritizes exact leaf matches, leaf substrings, full-path substrings, word-boundary hits, and fuzzy subsequences.
 */
export function fuzzyMatchFolder(folderPath: string, rawQuery: string): FuzzyFolderMatch {
  const breadcrumb = formatFolderBreadcrumb(folderPath);
  const q = rawQuery.trim().toLowerCase();
  if (!q) {
    return { matched: true, score: 0, breadcrumbIndices: [] };
  }

  const lowerBreadcrumb = breadcrumb.toLowerCase();
  const leaf = getFolderLeafName(folderPath).toLowerCase();

  // Compact query (ignoring spaces around /) also supported, e.g. "cs alg" or "edu/cs"
  const normalizedQuery = q.replace(/\s*\/\s*/g, ' / ');

  // 1. Substring match inside breadcrumb
  const subIdx = lowerBreadcrumb.indexOf(normalizedQuery);
  if (subIdx !== -1) {
    const indices: number[] = [];
    for (let i = 0; i < normalizedQuery.length; i++) {
      indices.push(subIdx + i);
    }
    let score = 500 - subIdx * 2 - breadcrumb.length * 0.1;
    if (leaf === q) score += 400;
    else if (leaf.startsWith(q)) score += 250;
    else if (leaf.includes(q)) score += 120;
    return { matched: true, score, breadcrumbIndices: indices };
  }

  // 2. Multi-token match (all space-separated tokens appear anywhere in breadcrumb)
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length > 1 && tokens.every(tok => lowerBreadcrumb.includes(tok))) {
    const indexSet = new Set<number>();
    let score = 360 - breadcrumb.length * 0.1;
    for (const tok of tokens) {
      const idx = lowerBreadcrumb.indexOf(tok);
      if (idx !== -1) {
        for (let k = 0; k < tok.length; k++) indexSet.add(idx + k);
        if (leaf.includes(tok)) score += 50;
      }
    }
    return {
      matched: true,
      score,
      breadcrumbIndices: Array.from(indexSet).sort((a, b) => a - b),
    };
  }

  // 3. Ordered character subsequence across breadcrumb (ignoring spaces in query)
  const compactQ = q.replace(/\s+/g, '');
  const matchedIndices: number[] = [];
  let qi = 0;
  let consecutiveBonus = 0;
  let boundaryBonus = 0;

  for (let bi = 0; bi < lowerBreadcrumb.length && qi < compactQ.length; bi++) {
    const ch = lowerBreadcrumb[bi];
    if (ch === compactQ[qi]) {
      const prevMatched = matchedIndices[matchedIndices.length - 1];
      if (prevMatched !== undefined && prevMatched === bi - 1) {
        consecutiveBonus += 18;
      }
      if (
        bi === 0 ||
        lowerBreadcrumb[bi - 1] === ' ' ||
        lowerBreadcrumb[bi - 1] === '/' ||
        lowerBreadcrumb[bi - 1] === '-' ||
        lowerBreadcrumb[bi - 1] === '_'
      ) {
        boundaryBonus += 14;
      }
      matchedIndices.push(bi);
      qi++;
    }
  }

  if (qi < compactQ.length) {
    return { matched: false, score: -1, breadcrumbIndices: [] };
  }

  const score = 120 + consecutiveBonus + boundaryBonus - breadcrumb.length * 0.2;
  return { matched: true, score, breadcrumbIndices: matchedIndices };
}
