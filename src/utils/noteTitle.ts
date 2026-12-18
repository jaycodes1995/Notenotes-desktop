export const DEFAULT_UNTITLED_NOTE_TITLE = 'Untitled Note';
export const DEFAULT_UNTITLED_TODO_TITLE = 'Untitled To-do';
export const MAX_AUTO_TITLE_LENGTH = 80;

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

function clampAutoTitle(text: string, maxLen = MAX_AUTO_TITLE_LENGTH): string {
  const trimmed = text.trim();
  if (trimmed.length <= maxLen) return trimmed;
  const slice = trimmed.slice(0, maxLen - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cutoff = lastSpace >= Math.floor(maxLen * 0.55) ? slice.slice(0, lastSpace) : slice;
  return `${cutoff.trimEnd()}…`;
}

function cleanMarkdownLineForTitle(rawLine: string): string {
  let line = rawLine.trim();
  if (!line) return '';

  // Skip structural non-title lines
  if (
    /^```|^~~~/.test(line) ||
    /^(?:-{3,}|\*{3,}|_{3,})$/.test(line) ||
    /^\[toc\]$/i.test(line) ||
    /^<!--.*-->$/.test(line) ||
    /^\|(?:\s*:?-{2,}:?\s*\|)+\s*$/.test(line)
  ) {
    return '';
  }

  // Strip leading block/list Markdown prefixes (including combined e.g. `> - [ ] text`)
  let prev = '';
  while (line !== prev) {
    prev = line;
    line = line
      .replace(/^\s*(?:>\s*)+/, '')
      .replace(/^\s*#{1,6}\s+/, '')
      .replace(/^\s*[-*+]\s+\[[ xX]\]\s*/, '')
      .replace(/^\s*[-*+]\s+/, '')
      .replace(/^\s*\d+[.)]\s+/, '')
      .trimStart();
  }

  // Strip inline Markdown formatting while preserving readable words
  line = line
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, (_, alt: string) => {
      const a = (alt || '').trim();
      return a && a.toLowerCase() !== 'image' ? a : '';
    })
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, '$2')
    .replace(/\[\[([^\]]+)\]\]/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__|~~|==)(.*?)\1/g, '$2')
    .replace(/(^|\s)\*([^*\n]+)\*(?=\s|$|[.,!?;:])/g, '$1$2')
    .replace(/(^|\s)_([^_\n]+)_(?=\s|$|[.,!?;:])/g, '$1$2')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  return line;
}

/**
 * Derives a clean single-line title (~80 chars max) from a Markdown note body:
 * prefers an explicit `# ` heading if present, otherwise uses the first
 * non-empty readable line with leading Markdown syntax stripped.
 */
export function deriveTitleFromNoteBody(
  content: string | null | undefined,
  maxLen = MAX_AUTO_TITLE_LENGTH
): string {
  if (!content || typeof content !== 'string') return '';

  let body = content.replace(/\r\n?/g, '\n');
  if (body.startsWith('---')) {
    const fmEnd = body.indexOf('\n---', 3);
    if (fmEnd > 0) {
      body = body.slice(fmEnd + 4);
    }
  }

  const lines = body.split('\n');
  let inFence = false;
  let firstMeaningfulLine = '';

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (/^(?:```|~~~)/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed) continue;

    // Prefer an explicit `# ` H1 heading outside code fences if present
    if (/^\s*#\s+\S/.test(rawLine)) {
      const cleanedHeading = cleanMarkdownLineForTitle(rawLine);
      if (cleanedHeading) {
        return clampAutoTitle(cleanedHeading, maxLen);
      }
    }

    if (!firstMeaningfulLine) {
      const cleaned = cleanMarkdownLineForTitle(rawLine);
      if (cleaned) {
        firstMeaningfulLine = cleaned;
      }
    }
  }

  return firstMeaningfulLine ? clampAutoTitle(firstMeaningfulLine, maxLen) : '';
}

export function resolveFallbackNoteTitle(
  draftTitle: string | null | undefined,
  options?: { isTodo?: boolean; previousTitle?: string | null; content?: string | null }
): string {
  const trimmed = (draftTitle || '').trim();
  if (trimmed.length > 0 && trimmed.toLowerCase() !== 'untitled note') {
    if (options?.isTodo && trimmed.toLowerCase() === 'untitled to-do') {
      const derived = deriveTitleFromNoteBody(options.content);
      return derived || DEFAULT_UNTITLED_TODO_TITLE;
    }
    return trimmed;
  }
  const derived = deriveTitleFromNoteBody(options?.content);
  if (derived) return derived;
  if (
    options?.isTodo &&
    (options.previousTitle || '').trim().toLowerCase() === 'untitled to-do' &&
    trimmed.toLowerCase() !== 'untitled note'
  ) {
    return DEFAULT_UNTITLED_TODO_TITLE;
  }
  return DEFAULT_UNTITLED_NOTE_TITLE;
}
