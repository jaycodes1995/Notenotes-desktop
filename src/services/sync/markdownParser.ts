import { Note } from '../../types/note';
import { isDefaultUntitledTitle, resolveFallbackNoteTitle } from '../../utils/noteTitle';

function hashString(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    hash = (hash << 5) - hash + str.charCodeAt(i);
    hash |= 0;
  }
  return hash;
}

export interface ParseMarkdownOptions {
  preserveNotebook?: boolean;
  uniqueSeed?: string;
  explicitId?: string;
}

export function parseMarkdownToNote(
  rawText: string,
  fallbackTitle: string,
  fallbackNotebook: string,
  sourcePrefix = 'cloud',
  modifiedTime?: string | number,
  options?: ParseMarkdownOptions
): Note {
  let title = fallbackTitle;
  let notebook = fallbackNotebook || '';
  let tags: string[] = [];
  let pinned = false;
  let explicitFmId: string | undefined;
  let isTrash = false;
  let isTodo = false;
  let todoCompleted = false;
  let updatedAt =
    typeof modifiedTime === 'number'
      ? modifiedTime
      : modifiedTime
      ? new Date(modifiedTime).getTime()
      : Date.now();
  let createdAt: number | undefined;
  let rev = 1;
  let content = rawText;

  if (rawText.startsWith('---')) {
    const endIdx = rawText.indexOf('\n---', 3);
    if (endIdx > 0) {
      const fm = rawText.substring(3, endIdx);
      content = rawText.substring(endIdx + 4).replace(/^\r?\n+/, '');

      const titleMatch = fm.match(/^title:\s*"?([^"\n]+)"?/m);
      if (titleMatch) title = titleMatch[1].trim();

      const nbMatch = fm.match(/^notebook:\s*"?([^"\n]+)"?/m);
      if (nbMatch && !options?.preserveNotebook) {
        notebook = nbMatch[1].trim();
      }

      const tagsInlineMatch = fm.match(/^tags:\s*\[([^\]]*)\]/m);
      if (tagsInlineMatch && tagsInlineMatch[1].trim()) {
        tags = tagsInlineMatch[1]
          .split(',')
          .map(t => t.trim().replace(/^["']|["']$/g, ''))
          .filter(Boolean);
      } else {
        const multiTagsBlock = fm.match(/^tags:\s*\r?\n((?:\s*-\s*.+\r?\n?)+)/m);
        if (multiTagsBlock) {
          tags = multiTagsBlock[1]
            .split(/\r?\n/)
            .map(l => l.replace(/^\s*-\s*/, '').trim().replace(/^["']|["']$/g, ''))
            .filter(Boolean);
        }
      }

      const idMatch = fm.match(/^id:\s*"?([^"\n]+)"?/m);
      if (idMatch && !options?.explicitId) explicitFmId = idMatch[1].trim();

      const trashMatch = fm.match(/^(?:trash|isTrashed):\s*(true|false)/m);
      if (trashMatch) isTrash = trashMatch[1] === 'true';

      let deletedAt: number | undefined;
      const deletedMatch = fm.match(/^deletedAt:\s*(\d+)/m);
      if (deletedMatch) {
        deletedAt = parseInt(deletedMatch[1], 10);
        if (deletedAt > 0) isTrash = true;
      }

      const pinnedMatch = fm.match(/^pinned:\s*(true|false)/m);
      if (pinnedMatch) pinned = pinnedMatch[1] === 'true';

      const todoMatch = fm.match(/^is_todo:\s*(true|false)/m);
      if (todoMatch) isTodo = todoMatch[1] === 'true';

      const todoDoneMatch = fm.match(/^todo_completed:\s*(true|false)/m);
      if (todoDoneMatch) todoCompleted = todoDoneMatch[1] === 'true';

      const updatedMatch = fm.match(/^updatedAt:\s*(\d+)/m);
      if (updatedMatch) updatedAt = parseInt(updatedMatch[1], 10);

      const createdMatch = fm.match(/^createdAt:\s*(\d+)/m);
      if (createdMatch) createdAt = parseInt(createdMatch[1], 10);

      const revMatch = fm.match(/^rev:\s*(\d+)/m);
      if (revMatch) rev = parseInt(revMatch[1], 10);
    }
  }

  const resolvedTitle = isDefaultUntitledTitle(title, isTodo)
    ? resolveFallbackNoteTitle(title, { isTodo, content })
    : title;

  const seed = options?.uniqueSeed || `${fallbackTitle}::${notebook}`;
  const hashSuffix = Math.abs(hashString(seed)).toString(36);
  const maxSlugLen = Math.max(8, 62 - sourcePrefix.length - hashSuffix.length);
  const safeIdBase = `${notebook}_${resolvedTitle}`
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .slice(0, maxSlugLen);
  const id = options?.explicitId || explicitFmId || `${sourcePrefix}_${safeIdBase}_${hashSuffix}`;

  return {
    id,
    title: resolvedTitle,
    content,
    notebook,
    tags,
    pinned,
    trash: isTrash,
    ...(isTrash ? { isTrashed: true, deletedAt: updatedAt } : {}),
    updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
    ...(createdAt && Number.isFinite(createdAt) ? { createdAt } : {}),
    ...(isTodo ? { isTodo, todoCompleted } : {}),
    rev: Number.isFinite(rev) ? rev : 1,
  };
}
