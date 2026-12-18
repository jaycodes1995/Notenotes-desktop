import { Note } from '../types/note';
import { deriveTitleFromNoteBody, isDefaultUntitledTitle } from './noteTitle';

export type QuickNoteSearchScope = 'folder' | 'profile';

export interface QuickNoteFilterOptions {
  selectedFolder: string;
  scope: QuickNoteSearchScope;
  query: string;
  limit?: number;
}

export function isQuickNoteTrashed(note: Pick<Note, 'trash' | 'isTrashed' | 'deletedAt'>): boolean {
  return Boolean(note.trash || note.isTrashed || note.deletedAt != null);
}

export function getQuickNoteDisplayTitle(
  note: Pick<Note, 'title' | 'content' | 'isTodo'>
): string {
  if (!isDefaultUntitledTitle(note.title, note.isTodo)) {
    return note.title.trim();
  }
  const derived = deriveTitleFromNoteBody(note.content);
  if (derived) return derived;
  return note.isTodo ? 'Untitled To-do' : 'Untitled Note';
}

export function matchesQuickNoteFolder(noteNotebook: string, selectedFolder: string): boolean {
  const folder = (selectedFolder || '').trim();
  const nb = (noteNotebook || '').trim();
  if (!folder) {
    return nb === '';
  }
  return nb === folder || nb.startsWith(`${folder}/`);
}

export function filterQuickNoteCandidates(
  notes: Note[],
  options: QuickNoteFilterOptions
): Note[] {
  const { selectedFolder, scope, query, limit = 60 } = options;
  const cleanFolder = (selectedFolder || '').trim();
  const normalizedQuery = (query || '').trim().toLowerCase();

  const pool = notes.filter(note => {
    if (isQuickNoteTrashed(note)) return false;
    if (scope === 'folder') {
      return matchesQuickNoteFolder(note.notebook || '', cleanFolder);
    }
    return true;
  });

  if (!normalizedQuery) {
    return [...pool]
      .sort((a, b) => {
        if (scope === 'folder' && cleanFolder) {
          const aExact = (a.notebook || '') === cleanFolder ? 1 : 0;
          const bExact = (b.notebook || '') === cleanFolder ? 1 : 0;
          if (aExact !== bExact) return bExact - aExact;
        }
        return (b.updatedAt || 0) - (a.updatedAt || 0);
      })
      .slice(0, limit);
  }

  const scored: { note: Note; score: number }[] = [];
  for (const note of pool) {
    const displayTitle = getQuickNoteDisplayTitle(note).toLowerCase();
    const rawTitle = (note.title || '').toLowerCase();
    const notebook = (note.notebook || '').toLowerCase();
    const tags = Array.isArray(note.tags) ? note.tags.join(' ').toLowerCase() : '';
    const content = (note.content || '').toLowerCase();

    let score = 0;
    if (displayTitle.startsWith(normalizedQuery) || rawTitle.startsWith(normalizedQuery)) {
      score = 4;
    } else if (displayTitle.includes(normalizedQuery) || rawTitle.includes(normalizedQuery)) {
      score = 3;
    } else if (notebook.includes(normalizedQuery) || tags.includes(normalizedQuery)) {
      score = 2;
    } else if (content.includes(normalizedQuery)) {
      score = 1;
    }

    if (score > 0) {
      scored.push({ note, score });
    }
  }

  scored.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return (b.note.updatedAt || 0) - (a.note.updatedAt || 0);
  });

  return scored.slice(0, limit).map(entry => entry.note);
}

export function formatQuickNoteRelativeTime(ts: number): string {
  if (!ts || !Number.isFinite(ts)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  if (diffSec < 60) return 'Just now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const d = new Date(ts);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function expandQuickNoteFolders(notebooks: string[], notes: Note[]): string[] {
  const set = new Set<string>();
  const addPath = (raw: string) => {
    const parts = (raw || '')
      .split('/')
      .map(s => s.trim())
      .filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      set.add(acc);
    }
  };
  for (const nb of notebooks) {
    addPath(nb);
  }
  for (const note of notes) {
    if (!isQuickNoteTrashed(note) && note.notebook) {
      addPath(note.notebook);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
}

export interface QuickNoteFolderEntry {
  path: string;
  name: string;
  directNoteCount: number;
  recursiveNoteCount: number;
  subfolderCount: number;
}

export function getQuickNoteFolderHierarchy(
  notes: Note[],
  allExpandedFolders: string[],
  currentPath: string | null
): {
  rootNoteCount: number;
  subfolders: QuickNoteFolderEntry[];
  directNotes: Note[];
} {
  const activeNotes = notes.filter(n => !isQuickNoteTrashed(n));
  const normalizedTarget = currentPath === null ? null : (currentPath || '').trim();

  let rootNoteCount = 0;
  const directCountMap = new Map<string, number>();
  for (const note of activeNotes) {
    const nb = (note.notebook || '').trim();
    if (!nb) {
      rootNoteCount += 1;
    } else {
      directCountMap.set(nb, (directCountMap.get(nb) ?? 0) + 1);
    }
  }

  // Root level ('') has no child subfolders listed underneath it when explicitly viewing Root/Inbox notes;
  // Top-level overview (currentPath === null) lists all top-level parent folders.
  const childFolderPaths =
    normalizedTarget === ''
      ? []
      : allExpandedFolders.filter(folderPath => {
          if (normalizedTarget === null) {
            return !folderPath.includes('/');
          }
          const prefix = `${normalizedTarget}/`;
          if (!folderPath.startsWith(prefix)) return false;
          return !folderPath.slice(prefix.length).includes('/');
        });

  const subfolders: QuickNoteFolderEntry[] = childFolderPaths.map(folderPath => {
    const prefix = `${folderPath}/`;
    let subfolderCount = 0;
    for (const candidate of allExpandedFolders) {
      if (candidate.startsWith(prefix) && !candidate.slice(prefix.length).includes('/')) {
        subfolderCount += 1;
      }
    }
    let recursiveNoteCount = directCountMap.get(folderPath) ?? 0;
    for (const [nb, cnt] of directCountMap.entries()) {
      if (nb.startsWith(prefix)) {
        recursiveNoteCount += cnt;
      }
    }
    return {
      path: folderPath,
      name: folderPath.split('/').pop() || folderPath,
      directNoteCount: directCountMap.get(folderPath) ?? 0,
      recursiveNoteCount,
      subfolderCount,
    };
  });

  const directNotes =
    normalizedTarget === null
      ? []
      : activeNotes
          .filter(n => (n.notebook || '').trim() === normalizedTarget)
          .sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));

  return {
    rootNoteCount,
    subfolders,
    directNotes,
  };
}

export function formatFolderBreadcrumb(notebookPath?: string): string {
  const clean = (notebookPath || '').trim();
  if (!clean) return 'Root / Inbox';
  const parts = clean.split('/').filter(Boolean);
  return `Root › ${parts.join(' › ')}`;
}

