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
