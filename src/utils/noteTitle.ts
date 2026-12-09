export const DEFAULT_UNTITLED_NOTE_TITLE = 'Untitled Note';
export const DEFAULT_UNTITLED_TODO_TITLE = 'Untitled To-do';

export function isDefaultUntitledTitle(
  title: string | null | undefined,
  isTodo?: boolean
): boolean {
  const norm = (title || '').trim().toLowerCase();
  if (norm === '' || norm === 'untitled note') return true;
  if (isTodo && norm === 'untitled to-do') return true;
  return false;
}

export function toEditableTitleInputValue(
  title: string | null | undefined,
  isTodo?: boolean
): string {
  if (isDefaultUntitledTitle(title, isTodo)) return '';
  return title || '';
}

export function resolveFallbackNoteTitle(
  draftTitle: string | null | undefined,
  options?: { isTodo?: boolean; previousTitle?: string | null }
): string {
  const trimmed = (draftTitle || '').trim();
  if (trimmed.length > 0 && trimmed.toLowerCase() !== 'untitled note') {
    if (options?.isTodo && trimmed.toLowerCase() === 'untitled to-do') {
      return DEFAULT_UNTITLED_TODO_TITLE;
    }
    return trimmed;
  }
  if (
    options?.isTodo &&
    (options.previousTitle || '').trim().toLowerCase() === 'untitled to-do' &&
    trimmed.toLowerCase() !== 'untitled note'
  ) {
    return DEFAULT_UNTITLED_TODO_TITLE;
  }
  return DEFAULT_UNTITLED_NOTE_TITLE;
}
