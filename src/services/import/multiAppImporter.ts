import JSZip from 'jszip';
import { Note, SyncProgress } from '../../types/note';
import { parseMarkdownToNote } from '../sync/markdownParser';
import {
  buildNoteImageUri,
  inferImageMimeType,
  isSupportedImageFile,
  saveImageBlob,
  SUPPORTED_IMAGE_EXT_RE,
} from '../storage/imageStore';
import {
  collectReferencedLocalImages,
  createLocalImageResolver,
  LocalImageCandidate,
  rewriteLocalImageLinks,
} from '../storage/imageLinkRewriter';
import { resolveFallbackNoteTitle } from '../../utils/noteTitle';

export type ImportSourceApp =
  | 'auto'
  | 'obsidian'
  | 'joplin'
  | 'evernote'
  | 'notion'
  | 'keep'
  | 'simplenote'
  | 'standardnotes'
  | 'roam'
  | 'logseq'
  | 'bear'
  | 'html_txt';

export interface MultiAppImportResult {
  notes: Note[];
  folders: string[];
  detectedApp: string;
  warnings: string[];
  imagesImported: number;
  skippedCount: number;
}

export interface ImportAppsOptions {
  includeTxt?: boolean;
}

export interface RawImportEntry {
  path: string;
  name: string;
  lastModified?: number;
  readText: () => Promise<string>;
  readBuffer: () => Promise<ArrayBuffer>;
}

const YIELD_INTERVAL = 18;

async function yieldToUi(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}

function normalizeSlashPath(raw: string): string {
  return (raw || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

function isIgnoredSystemPath(rawPath: string): boolean {
  const p = normalizeSlashPath(rawPath);
  if (!p) return true;
  const segments = p.split('/');
  for (const seg of segments) {
    const lower = seg.toLowerCase();
    if (
      lower === '.obsidian' ||
      lower === '.git' ||
      lower === '.trash' ||
      lower === '__macosx' ||
      lower === '.ds_store' ||
      lower === 'thumbs.db'
    ) {
      return true;
    }
  }
  const fileName = segments[segments.length - 1] || '';
  if (fileName.startsWith('.')) return true;
  return false;
}

function isResourceAssetFolder(folderPath: string): boolean {
  const segments = normalizeSlashPath(folderPath).split('/').filter(Boolean);
  return segments.some(seg => seg.toLowerCase() === '_resources');
}

function hashId(seed: string): string {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return (h >>> 0).toString(36);
}

function cleanNotebookPath(raw: string, rootOverride?: string): string {
  const parts = raw
    .replace(/\\/g, '/')
    .split('/')
    .map(p => p.trim())
    .filter(p => p && p !== '.' && p !== '..');
  const joined = parts.join('/');
  if (rootOverride?.trim()) {
    const root = rootOverride.trim().replace(/^\/+|\/+$/g, '');
    return joined ? `${root}/${joined}` : root;
  }
  return joined || '';
}

function stripNotionUuid(segment: string): string {
  // Notion exports append a space + 32 hex chars (e.g., "Project Spec 4f9a1c...")
  return segment.replace(/\s+[0-9a-f]{32}(?=\.[^.]+$|$)/i, '').trim();
}

export function extractInlineTags(markdown: string): string[] {
  const withoutCode = markdown.replace(/```[\s\S]*?```|`[^`]*`/g, '');
  const matches = withoutCode.matchAll(/(?:^|\s)#([a-zA-Z0-9_\-/]+)/g);
  const tags = new Set<string>();
  for (const m of matches) {
    if (m[1] && !/^\d+$/.test(m[1])) {
      tags.add(m[1]);
    }
  }
  return Array.from(tags);
}

interface TarArchiveEntry {
  name: string;
  content: string;
  rawBytes: Uint8Array;
}

/**
 * Parses a POSIX TAR archive buffer (used by Joplin .jex exports), preserving binary resource bytes.
 */
function parseTarEntries(buffer: ArrayBuffer): TarArchiveEntry[] {
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('utf-8');
  const results: TarArchiveEntry[] = [];
  let offset = 0;

  while (offset + 512 <= bytes.length) {
    const header = bytes.subarray(offset, offset + 512);
    const isEmptyBlock = header.every(b => b === 0);
    if (isEmptyBlock) break;

    const rawName = decoder.decode(header.subarray(0, 100)).replace(/\0.*$/, '').trim();
    const rawSize = decoder.decode(header.subarray(124, 136)).replace(/\0.*$/, '').trim();
    const typeFlag = String.fromCharCode(header[156] || 48);
    const rawPrefix = decoder.decode(header.subarray(345, 500)).replace(/\0.*$/, '').trim();

    const fullName = rawPrefix ? `${rawPrefix}/${rawName}` : rawName;
    const size = parseInt(rawSize.replace(/[^0-7]/g, ''), 8) || 0;
    const dataStart = offset + 512;
    const dataEnd = Math.min(bytes.length, dataStart + size);

    if ((typeFlag === '0' || typeFlag === '\0' || typeFlag === ' ') && fullName && size >= 0) {
      const slice = bytes.slice(dataStart, dataEnd);
      const isTextMeta = fullName.toLowerCase().endsWith('.md') || fullName.toLowerCase().endsWith('.txt');
      results.push({
        name: fullName,
        content: isTextMeta ? decoder.decode(slice) : '',
        rawBytes: slice,
      });
    }

    const paddedBlocks = Math.ceil(size / 512) * 512;
    offset = dataStart + paddedBlocks;
  }

  return results;
}

/**
 * Converts Evernote ENML or general HTML documents into clean Markdown via DOMParser.
 */
function htmlToMarkdown(html: string): string {
  try {
    const parser = new DOMParser();
    const doc = parser.parseFromString(html, 'text/html');
    const body = doc.body || doc.documentElement;

    const walk = (node: Node, listDepth = 0): string => {
      if (node.nodeType === Node.TEXT_NODE) {
        return (node.textContent || '').replace(/\r?\n+/g, ' ');
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';

      const el = node as HTMLElement;
      const tag = el.tagName.toLowerCase();
      if (tag === 'style' || tag === 'script' || tag === 'head') return '';

      const childrenText = (depth = listDepth) =>
        Array.from(el.childNodes)
          .map(c => walk(c, depth))
          .join('');

      if (tag === 'en-todo') {
        const checked = el.getAttribute('checked') === 'true';
        return checked ? '- [x] ' : '- [ ] ';
      }
      if (tag === 'input' && (el as HTMLInputElement).type === 'checkbox') {
        return (el as HTMLInputElement).checked ? '[x] ' : '[ ] ';
      }
      if (tag === 'br') return '\n';
      if (tag === 'hr') return '\n---\n';
      if (tag === 'h1') return `\n# ${childrenText().trim()}\n\n`;
      if (tag === 'h2') return `\n## ${childrenText().trim()}\n\n`;
      if (tag === 'h3') return `\n### ${childrenText().trim()}\n\n`;
      if (tag === 'h4') return `\n#### ${childrenText().trim()}\n\n`;
      if (tag === 'h5') return `\n##### ${childrenText().trim()}\n\n`;
      if (tag === 'h6') return `\n###### ${childrenText().trim()}\n\n`;
      if (tag === 'strong' || tag === 'b') {
        const t = childrenText().trim();
        return t ? `**${t}**` : '';
      }
      if (tag === 'em' || tag === 'i') {
        const t = childrenText().trim();
        return t ? `*${t}*` : '';
      }
      if (tag === 's' || tag === 'strike' || tag === 'del') {
        const t = childrenText().trim();
        return t ? `~~${t}~~` : '';
      }
      if (tag === 'mark') {
        const t = childrenText().trim();
        return t ? `==${t}==` : '';
      }
      if (tag === 'code') {
        if (el.parentElement?.tagName.toLowerCase() === 'pre') {
          return el.textContent || '';
        }
        return `\`${(el.textContent || '').trim()}\``;
      }
      if (tag === 'pre') {
        return `\n\`\`\`\n${(el.textContent || '').trim()}\n\`\`\`\n\n`;
      }
      if (tag === 'blockquote') {
        const inner = childrenText()
          .trim()
          .split('\n')
          .map(l => `> ${l}`)
          .join('\n');
        return `\n${inner}\n\n`;
      }
      if (tag === 'a') {
        const href = el.getAttribute('href') || '';
        const text = childrenText().trim() || href;
        return href ? `[${text}](${href})` : text;
      }
      if (tag === 'img') {
        const src = el.getAttribute('src') || '';
        const alt = el.getAttribute('alt') || 'image';
        return src && !src.startsWith('data:') ? `![${alt}](${src})` : `![${alt}]()`;
      }
      if (tag === 'ul' || tag === 'ol') {
        const items = Array.from(el.children)
          .filter(c => c.tagName.toLowerCase() === 'li')
          .map((li, idx) => {
            const prefix = tag === 'ol' ? `${idx + 1}. ` : '- ';
            const indent = '  '.repeat(listDepth);
            const inner = Array.from(li.childNodes)
              .map(c => walk(c, listDepth + 1))
              .join('')
              .trim();
            return `${indent}${prefix}${inner}`;
          })
          .join('\n');
        return `\n${items}\n\n`;
      }
      if (tag === 'table') {
        const rows = Array.from(el.querySelectorAll('tr'));
        if (rows.length === 0) return '';
        const mdRows = rows.map(tr => {
          const cells = Array.from(tr.children).map(td => (td.textContent || '').trim().replace(/\|/g, '\\|'));
          return `| ${cells.join(' | ')} |`;
        });
        const cols = rows[0].children.length || 1;
        const divider = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`;
        return `\n${mdRows[0]}\n${divider}\n${mdRows.slice(1).join('\n')}\n\n`;
      }
      if (tag === 'p' || tag === 'div' || tag === 'section' || tag === 'article') {
        const t = childrenText();
        return t.trim() ? `${t.trim()}\n\n` : '\n';
      }

      return childrenText();
    };

    return walk(body)
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  } catch {
    return html.replace(/<[^>]+>/g, '').trim();
  }
}

/**
 * Parses Joplin raw export records (from .jex TAR or Joplin raw folder), persisting image resources in imageStore.
 */
async function parseJoplinRawRecords(
  records: { name: string; content: string; rawBytes?: Uint8Array }[],
  rootOverride?: string
): Promise<{ notes: Note[]; folders: string[]; imagesImported: number }> {
  interface JoplinRawItem {
    id: string;
    title: string;
    body: string;
    props: Record<string, string>;
  }
  interface JoplinResourceMeta {
    id: string;
    title: string;
    mime?: string;
    fileExtension?: string;
  }

  const foldersById = new Map<string, { id: string; title: string; parentId: string }>();
  const tagsById = new Map<string, string>();
  const noteTagIds = new Map<string, string[]>();
  const resourcesById = new Map<string, JoplinResourceMeta>();
  const binaryByBaseId = new Map<string, { name: string; rawBytes: Uint8Array }>();
  const rawNotes: JoplinRawItem[] = [];

  for (const rec of records) {
    const normalizedName = normalizeSlashPath(rec.name);
    const lowerName = normalizedName.toLowerCase();

    if (lowerName.startsWith('resources/') && rec.rawBytes && rec.rawBytes.byteLength > 0) {
      const filePart = normalizedName.slice('resources/'.length);
      const resourceId = filePart.replace(/\.[^.]+$/, '').trim();
      if (resourceId) {
        binaryByBaseId.set(resourceId, { name: filePart, rawBytes: rec.rawBytes });
      }
      continue;
    }

    if (!lowerName.endsWith('.md')) continue;
    const text = rec.content.replace(/\r\n/g, '\n');

    // Joplin raw format stores key: value metadata after the last blank line
    const lines = text.split('\n');
    let metaStart = lines.length;
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i];
      if (!line.trim()) {
        if (metaStart < lines.length) break;
        continue;
      }
      if (/^[a-z_]+:\s*/.test(line)) {
        metaStart = i;
      } else {
        break;
      }
    }

    const props: Record<string, string> = {};
    for (let i = metaStart; i < lines.length; i++) {
      const m = lines[i].match(/^([a-z_]+):\s*(.*)$/);
      if (m) props[m[1]] = m[2].trim();
    }

    const typeCode = props['type_'];
    const bodyLines = lines.slice(0, metaStart);
    const titleLine = (bodyLines[0] || '').trim();
    const body = bodyLines.slice(1).join('\n').replace(/^\n+/, '');

    if (typeCode === '2' && props['id']) {
      foldersById.set(props['id'], {
        id: props['id'],
        title: titleLine || 'Untitled Notebook',
        parentId: props['parent_id'] || '',
      });
    } else if (typeCode === '4' && props['id']) {
      resourcesById.set(props['id'], {
        id: props['id'],
        title: titleLine || props['id'],
        mime: props['mime'] || undefined,
        fileExtension: props['file_extension'] || undefined,
      });
    } else if (typeCode === '5' && props['id']) {
      tagsById.set(props['id'], titleLine || 'tag');
    } else if (typeCode === '6' && props['note_id'] && props['tag_id']) {
      const existing = noteTagIds.get(props['note_id']) || [];
      existing.push(props['tag_id']);
      noteTagIds.set(props['note_id'], existing);
    } else if (typeCode === '1' || !typeCode) {
      rawNotes.push({
        id: props['id'] || `joplin_${hashId(rec.name + titleLine)}`,
        title: titleLine || rec.name.replace(/\.md$/i, ''),
        body,
        props,
      });
    }
  }

  // Persist binary image resources from Joplin .jex into IndexedDB imageStore
  const resourceUriById = new Map<string, string>();
  let imagesImported = 0;

  for (const [resId, bin] of binaryByBaseId.entries()) {
    const meta = resourcesById.get(resId);
    const extSuffix = meta?.fileExtension ? `.${meta.fileExtension.replace(/^\./, '')}` : '';
    const candidateName =
      meta?.title && /\.[a-z0-9]+$/i.test(meta.title)
        ? meta.title
        : `${meta?.title || bin.name}${extSuffix}`;
    const isImage =
      isSupportedImageFile(candidateName, meta?.mime) ||
      (meta?.mime ? meta.mime.toLowerCase().startsWith('image/') : false);

    if (!isImage) continue;

    const mimeType = inferImageMimeType(candidateName, meta?.mime);
    const copyBytes = new Uint8Array(bin.rawBytes.byteLength);
    copyBytes.set(bin.rawBytes);
    const blob = new Blob([copyBytes.buffer], { type: mimeType });
    const imageId = await saveImageBlob(blob, {
      imageId: `joplin_res_${resId}`,
      fileName: candidateName,
      mimeType,
    });
    resourceUriById.set(resId, buildNoteImageUri(imageId));
    imagesImported++;
  }

  const rewriteJoplinResources = (bodyText: string): string => {
    if (resourceUriById.size === 0) return bodyText;
    let next = bodyText.replace(
      /(!\[[^\]]*\]\()\s*:\/([a-zA-Z0-9_-]+)([^)\n]*\))/g,
      (full, prefix: string, resId: string, suffix: string) => {
        const uri = resourceUriById.get(resId);
        return uri ? `${prefix}${uri}${suffix}` : full;
      }
    );
    next = next.replace(
      /(<img\b[^>]*\bsrc\s*=\s*["'])\s*:\/([a-zA-Z0-9_-]+)(["'][^>]*>)/gi,
      (full, prefix: string, resId: string, suffix: string) => {
        const uri = resourceUriById.get(resId);
        return uri ? `${prefix}${uri}${suffix}` : full;
      }
    );
    return next;
  };

  const resolveFolderPath = (folderId: string, seen = new Set<string>()): string => {
    if (!folderId || seen.has(folderId)) return '';
    seen.add(folderId);
    const folder = foldersById.get(folderId);
    if (!folder) return '';
    const parent = folder.parentId ? resolveFolderPath(folder.parentId, seen) : '';
    return parent ? `${parent}/${folder.title}` : folder.title;
  };

  const folderSet = new Set<string>();
  for (const [id] of foldersById) {
    const resolved = resolveFolderPath(id);
    if (resolved) folderSet.add(cleanNotebookPath(resolved, rootOverride));
  }

  const notes: Note[] = rawNotes.map(item => {
    const rawNb = item.props['parent_id'] ? resolveFolderPath(item.props['parent_id']) : 'Joplin Import';
    const notebook = cleanNotebookPath(rawNb || 'Joplin Import', rootOverride);
    folderSet.add(notebook);

    const tagIds = noteTagIds.get(item.id) || [];
    const tags = tagIds.map(tid => tagsById.get(tid)).filter((t): t is string => Boolean(t));

    const updatedMs = Number(item.props['user_updated_time'] || item.props['updated_time']) || Date.now();
    const createdMs = Number(item.props['user_created_time'] || item.props['created_time']) || updatedMs;
    const todoDueVal = Number(item.props['todo_due']);

    const rewrittenContent = rewriteJoplinResources(item.body);
    const isTodoItem = item.props['is_todo'] === '1';

    return {
      id: `joplin_${item.id}`,
      title: resolveFallbackNoteTitle(item.title, {
        isTodo: isTodoItem,
        content: rewrittenContent,
      }),
      content: rewrittenContent,
      notebook,
      tags,
      pinned: false,
      trash: false,
      updatedAt: updatedMs,
      createdAt: createdMs,
      rev: 1,
      isTodo: isTodoItem,
      todoCompleted: Boolean(Number(item.props['todo_completed'])),
      todoDue: Number.isFinite(todoDueVal) && todoDueVal > 0 ? todoDueVal : null,
      author: item.props['author'] || undefined,
      sourceUrl: item.props['source_url'] || undefined,
    };
  });

  return { notes, folders: Array.from(folderSet), imagesImported };
}

function parseEvernoteEnex(xmlText: string, fileName: string, rootOverride?: string): Note[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
  const parseErr = doc.querySelector('parsererror');
  if (parseErr) {
    throw new Error(`Invalid Evernote XML in "${fileName}": ${parseErr.textContent?.slice(0, 140) || 'Malformed XML'}`);
  }
  const noteNodes = Array.from(doc.querySelectorAll('en-export > note, note'));
  const notebook = cleanNotebookPath('Evernote Import', rootOverride);

  const parseEnexDate = (raw?: string | null): number => {
    if (!raw) return Date.now();
    const m = raw.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z?$/);
    if (!m) return Date.now();
    return Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]);
  };

  return noteNodes.map((n, idx) => {
    const title = n.querySelector('title')?.textContent?.trim() || `Evernote Note ${idx + 1}`;
    const enml = n.querySelector('content')?.textContent || '';
    const tags = Array.from(n.querySelectorAll('tag'))
      .map(t => t.textContent?.trim() || '')
      .filter(Boolean);
    const createdAt = parseEnexDate(n.querySelector('created')?.textContent);
    const updatedAt = parseEnexDate(n.querySelector('updated')?.textContent) || createdAt;
    const author = n.querySelector('note-attributes > author')?.textContent?.trim() || undefined;
    const sourceUrl = n.querySelector('note-attributes > source-url')?.textContent?.trim() || undefined;
    const markdown = htmlToMarkdown(enml);

    return {
      id: `evernote_${hashId(`${title}_${createdAt}_${idx}`)}`,
      title,
      content: markdown,
      notebook,
      tags,
      pinned: false,
      trash: false,
      createdAt,
      updatedAt,
      rev: 1,
      author,
      sourceUrl,
    };
  });
}

function parseSimplenoteJson(jsonText: string, rootOverride?: string): Note[] {
  const data = JSON.parse(jsonText);
  const active = Array.isArray(data.activeNotes) ? data.activeNotes : Array.isArray(data) ? data : [];
  const trashed = Array.isArray(data.trashedNotes) ? data.trashedNotes : [];
  const notebook = cleanNotebookPath('Simplenote Import', rootOverride);

  const mapItem = (item: any, trash: boolean, idx: number): Note => {
    const rawContent = String(item.content || '');
    const lines = rawContent.split(/\r?\n/);
    const firstLine = (lines[0] || '').replace(/^#+\s*/, '').trim();
    const title = firstLine || `Simplenote ${idx + 1}`;
    return {
      id: `simplenote_${item.id || hashId(title + idx)}`,
      title: title.slice(0, 120),
      content: rawContent,
      notebook,
      tags: Array.isArray(item.tags) ? item.tags.map(String) : [],
      pinned: Boolean(item.pinned),
      trash,
      createdAt: item.creationDate ? new Date(item.creationDate).getTime() : Date.now(),
      updatedAt: item.lastModified ? new Date(item.lastModified).getTime() : Date.now(),
      rev: 1,
    };
  };

  return [
    ...active.map((x: any, i: number) => mapItem(x, false, i)),
    ...trashed.map((x: any, i: number) => mapItem(x, true, i)),
  ];
}

function parseStandardNotesJson(jsonText: string, rootOverride?: string): Note[] {
  const data = JSON.parse(jsonText);
  const items = Array.isArray(data.items) ? data.items : [];
  const notebook = cleanNotebookPath('Standard Notes', rootOverride);

  const noteTags = new Map<string, string[]>();
  for (const item of items) {
    if (item.content_type === 'Tag' && !item.deleted && item.content?.title) {
      const refs = Array.isArray(item.content.references) ? item.content.references : [];
      for (const ref of refs) {
        if (ref.uuid) {
          const list = noteTags.get(ref.uuid) || [];
          list.push(String(item.content.title));
          noteTags.set(ref.uuid, list);
        }
      }
    }
  }

  return items
    .filter((item: any) => item.content_type === 'Note' && !item.deleted)
    .map((item: any, idx: number) => ({
      id: `sn_${item.uuid || idx}`,
      title: String(item.content?.title || `Standard Note ${idx + 1}`),
      content: String(item.content?.text || ''),
      notebook,
      tags: noteTags.get(item.uuid) || [],
      pinned: Boolean(item.content?.appData?.['org.standardnotes.sn']?.pinned),
      trash: Boolean(item.content?.trashed),
      createdAt: item.created_at ? new Date(item.created_at).getTime() : Date.now(),
      updatedAt: item.updated_at ? new Date(item.updated_at).getTime() : Date.now(),
      rev: 1,
    }));
}

function parseGoogleKeepJson(jsonText: string, fallbackName: string, rootOverride?: string): Note | null {
  const item = JSON.parse(jsonText);
  if (typeof item !== 'object' || item === null) return null;
  if (!('textContent' in item) && !('listContent' in item) && !('title' in item)) return null;

  let content = String(item.textContent || '');
  if (Array.isArray(item.listContent) && item.listContent.length > 0) {
    const checklist = item.listContent
      .map((li: any) => `- [${li.isChecked ? 'x' : ' '}] ${li.text || ''}`)
      .join('\n');
    content = content ? `${content}\n\n${checklist}` : checklist;
  }

  const labels = Array.isArray(item.labels) ? item.labels.map((l: any) => String(l.name || '')).filter(Boolean) : [];
  const title = String(item.title || '').trim() || fallbackName.replace(/\.json$/i, '') || 'Keep Note';
  const updatedUs = Number(item.userEditedTimestampUsec);
  const createdUs = Number(item.createdTimestampUsec);

  return {
    id: `keep_${hashId(title + content.slice(0, 40) + (updatedUs || ''))}`,
    title,
    content,
    notebook: cleanNotebookPath(item.isArchived ? 'Google Keep/Archive' : 'Google Keep', rootOverride),
    tags: labels,
    pinned: Boolean(item.isPinned),
    trash: Boolean(item.isTrashed),
    createdAt: Number.isFinite(createdUs) && createdUs > 0 ? Math.floor(createdUs / 1000) : Date.now(),
    updatedAt: Number.isFinite(updatedUs) && updatedUs > 0 ? Math.floor(updatedUs / 1000) : Date.now(),
    rev: 1,
    isTodo: Array.isArray(item.listContent) && item.listContent.length > 0,
  };
}

function parseRoamJson(jsonText: string, rootOverride?: string): Note[] {
  const pages = JSON.parse(jsonText);
  if (!Array.isArray(pages)) return [];
  const notebook = cleanNotebookPath('Roam Research', rootOverride);

  const renderBlocks = (children: any[], depth = 0): string => {
    if (!Array.isArray(children)) return '';
    return children
      .map(block => {
        const indent = '  '.repeat(depth);
        const text = String(block.string || '')
          .replace(/\{\{\[\[TODO\]\]\}\}/g, '[ ]')
          .replace(/\{\{\[\[DONE\]\]\}\}/g, '[x]');
        const sub = block.children ? renderBlocks(block.children, depth + 1) : '';
        return sub ? `${indent}- ${text}\n${sub}` : `${indent}- ${text}`;
      })
      .join('\n');
  };

  return pages
    .filter((p: any) => p && typeof p.title === 'string')
    .map((p: any, idx: number) => {
      const content = renderBlocks(p.children || []);
      return {
        id: `roam_${hashId(p.title + idx)}`,
        title: p.title,
        content,
        notebook,
        tags: extractInlineTags(content),
        pinned: false,
        trash: false,
        createdAt: p['create-time'] || Date.now(),
        updatedAt: p['edit-time'] || p['create-time'] || Date.now(),
        rev: 1,
      };
    });
}

function getFileRelativePath(file: File): string {
  const extended = file as File & { webkitRelativePath?: string; __relativePath?: string };
  return normalizeSlashPath(extended.webkitRelativePath || extended.__relativePath || file.name);
}

async function expandEntries(
  files: FileList | File[] | RawImportEntry[] | any[],
  onProgress?: (p: SyncProgress) => void
): Promise<{ entries: RawImportEntry[]; explicitDirs: string[]; hasZipArchive: boolean }> {
  const expanded: RawImportEntry[] = [];
  const explicitDirs: string[] = [];
  const arr = Array.from(files);
  let hasZipArchive = false;

  for (let fileIdx = 0; fileIdx < arr.length; fileIdx++) {
    const file = arr[fileIdx] as any;
    if (typeof file.readText === 'function') {
      expanded.push(file as RawImportEntry);
      continue;
    }
    const lower = file.name.toLowerCase();
    const relPath = getFileRelativePath(file);

    if (lower.endsWith('.zip') || lower.endsWith('.bear2bk')) {
      hasZipArchive = true;
      onProgress?.({
        active: true,
        phase: 'scanning',
        stage: 'Unpacking archive…',
        current: fileIdx + 1,
        total: arr.length,
        percentage: 6,
        message: `Unpacking archive "${file.name}"…`,
      });
      await yieldToUi();

      let buf: ArrayBuffer;
      let zip: JSZip;
      try {
        buf = await file.arrayBuffer();
        zip = await JSZip.loadAsync(buf);
      } catch (err) {
        const reason = err instanceof Error ? err.message : 'Invalid or corrupt ZIP stream';
        throw new Error(
          `Could not unpack "${file.name}": the archive appears corrupt, incomplete, or password-protected (${reason}).`
        );
      }

      const zipObjects = Object.values(zip.files);
      for (let z = 0; z < zipObjects.length; z++) {
        const entry = zipObjects[z];
        const cleanZipPath = normalizeSlashPath(entry.name);
        if (!cleanZipPath || isIgnoredSystemPath(cleanZipPath)) continue;

        if (entry.dir) {
          if (!isResourceAssetFolder(cleanZipPath)) {
            explicitDirs.push(cleanZipPath);
          }
          continue;
        }

        const cleanName = cleanZipPath.split('/').pop() || cleanZipPath;
        expanded.push({
          path: cleanZipPath,
          name: cleanName,
          lastModified: entry.date?.getTime() || file.lastModified,
          readText: () => entry.async('string'),
          readBuffer: () => entry.async('arraybuffer'),
        });

        if ((z + 1) % YIELD_INTERVAL === 0) {
          const pct = Math.min(18, 6 + Math.round(((z + 1) / Math.max(1, zipObjects.length)) * 12));
          onProgress?.({
            active: true,
            phase: 'scanning',
            stage: 'Unpacking archive…',
            current: z + 1,
            total: zipObjects.length,
            percentage: pct,
            message: `Unpacking archive "${file.name}" (${z + 1}/${zipObjects.length} entries)…`,
          });
          await yieldToUi();
        }
      }
    } else {
      const normalizedRel = normalizeSlashPath(relPath);
      if (normalizedRel && !isIgnoredSystemPath(normalizedRel)) {
        expanded.push({
          path: normalizedRel,
          name: file.name,
          lastModified: file.lastModified,
          readText: () => file.text(),
          readBuffer: () => file.arrayBuffer(),
        });
      }
      if ((fileIdx + 1) % YIELD_INTERVAL === 0) {
        const pct = Math.min(18, 4 + Math.round(((fileIdx + 1) / Math.max(1, arr.length)) * 14));
        onProgress?.({
          active: true,
          phase: 'scanning',
          stage: 'Scanning folders…',
          current: fileIdx + 1,
          total: arr.length,
          percentage: pct,
          message: `Scanning local folders (${fileIdx + 1}/${arr.length} files)…`,
        });
        await yieldToUi();
      }
    }
  }

  return { entries: expanded, explicitDirs, hasZipArchive };
}

interface ParsedNoteWithRawDir {
  note: Note;
  rawFolder: string;
}

interface LocalImageEntry extends LocalImageCandidate {
  entry: RawImportEntry;
  isInsideResources: boolean;
}

export async function importNotesFromOtherApps(
  files: FileList | File[] | RawImportEntry[] | any[],
  sourceApp: ImportSourceApp = 'auto',
  rootNotebook?: string,
  onProgress?: (p: SyncProgress) => void,
  options?: ImportAppsOptions
): Promise<MultiAppImportResult> {
  const includeTxt = options?.includeTxt ?? true;

  onProgress?.({
    active: true,
    phase: 'scanning',
    stage: 'Scanning folders…',
    current: 0,
    total: 0,
    percentage: 3,
    message: 'Scanning folders & detecting export format…',
  });

  const { entries: filtered, explicitDirs, hasZipArchive } = await expandEntries(files, onProgress);
  const warnings: string[] = [];
  const parsedNotesWithDir: ParsedNoteWithRawDir[] = [];
  const localImages: LocalImageEntry[] = [];
  const folderSet = new Set<string>();
  const detectedApps = new Set<string>();
  let skippedCount = 0;
  let parseFailureCount = 0;
  let imagesImportedCount = 0;

  for (const dirPath of explicitDirs) {
    folderSet.add(cleanNotebookPath(dirPath, rootNotebook));
  }

  onProgress?.({
    active: true,
    phase: 'scanning',
    stage: hasZipArchive ? 'Unpacking archive…' : 'Scanning folders…',
    current: 0,
    total: filtered.length,
    percentage: 20,
    message: `Scanned ${filtered.length} file(s). Inspecting notes and images…`,
  });

  // Collect Joplin raw files if a Joplin raw export folder/zip was uploaded
  const joplinRawCandidates: { name: string; content: string }[] = [];

  for (let i = 0; i < filtered.length; i++) {
    const entry = filtered[i];
    const normalizedPath = normalizeSlashPath(entry.path);
    const lower = entry.name.toLowerCase();
    const rawDir = normalizedPath.includes('/') ? normalizedPath.slice(0, normalizedPath.lastIndexOf('/')) : '';

    if (i % YIELD_INTERVAL === 0 || i === filtered.length - 1) {
      const pct = Math.round(20 + ((i + 1) / Math.max(1, filtered.length)) * 35);
      onProgress?.({
        active: true,
        phase: 'importing',
        stage: `Importing notes (${i + 1} / ${filtered.length})…`,
        current: i + 1,
        total: filtered.length,
        percentage: pct,
        message: `Importing notes (${i + 1}/${filtered.length}): ${entry.name}`,
      });
      if (i > 0 && i % YIELD_INTERVAL === 0) {
        await yieldToUi();
      }
    }

    try {
      // 0. Image files (.png, .jpg, .jpeg, .gif, .webp, .svg, .bmp, including _resources)
      if (isSupportedImageFile(entry.name)) {
        localImages.push({
          key: normalizedPath,
          normalizedPath,
          folderPath: rawDir,
          name: entry.name,
          entry,
          isInsideResources: isResourceAssetFolder(rawDir),
        });
        continue;
      }

      // 1. Joplin .jex TAR archive
      if (lower.endsWith('.jex')) {
        detectedApps.add('Joplin (.jex)');
        const buf = await entry.readBuffer();
        const tarItems = parseTarEntries(buf);
        if (tarItems.length === 0) {
          throw new Error(`No readable records found inside "${entry.name}".`);
        }
        const parsed = await parseJoplinRawRecords(tarItems, rootNotebook);
        imagesImportedCount += parsed.imagesImported;
        parsed.folders.forEach(f => folderSet.add(f));
        parsed.notes.forEach(n => parsedNotesWithDir.push({ note: n, rawFolder: '' }));
        continue;
      }

      // 2. Evernote .enex XML
      if (lower.endsWith('.enex')) {
        detectedApps.add('Evernote (.enex)');
        const xml = await entry.readText();
        const parsed = parseEvernoteEnex(xml, entry.name, rootNotebook);
        parsed.forEach(n => {
          folderSet.add(n.notebook);
          parsedNotesWithDir.push({ note: n, rawFolder: '' });
        });
        continue;
      }

      // 3. JSON-based exports (Simplenote, Standard Notes, Google Keep, Roam Research)
      if (lower.endsWith('.json')) {
        let parsedJson: unknown;
        const text = await entry.readText();
        try {
          parsedJson = JSON.parse(text);
        } catch (jsonErr) {
          const msg = jsonErr instanceof Error ? jsonErr.message : 'Invalid JSON syntax';
          warnings.push(`Could not parse JSON "${entry.path}": ${msg}`);
          parseFailureCount++;
          continue;
        }

        const pj = parsedJson as any;
        if (
          sourceApp === 'simplenote' ||
          (pj && (Array.isArray(pj.activeNotes) || Array.isArray(pj.trashedNotes)))
        ) {
          detectedApps.add('Simplenote');
          const res = parseSimplenoteJson(text, rootNotebook);
          res.forEach(n => {
            folderSet.add(n.notebook);
            parsedNotesWithDir.push({ note: n, rawFolder: rawDir });
          });
          continue;
        }

        if (
          sourceApp === 'standardnotes' ||
          (pj && Array.isArray(pj.items) && pj.items.some((it: any) => it.content_type))
        ) {
          detectedApps.add('Standard Notes');
          const res = parseStandardNotesJson(text, rootNotebook);
          res.forEach(n => {
            folderSet.add(n.notebook);
            parsedNotesWithDir.push({ note: n, rawFolder: rawDir });
          });
          continue;
        }

        if (
          sourceApp === 'roam' ||
          (Array.isArray(pj) && pj.some((p: any) => p && typeof p.title === 'string' && 'children' in p))
        ) {
          detectedApps.add('Roam Research');
          const res = parseRoamJson(text, rootNotebook);
          res.forEach(n => {
            folderSet.add(n.notebook);
            parsedNotesWithDir.push({ note: n, rawFolder: rawDir });
          });
          continue;
        }

        if (sourceApp === 'keep' || (pj && ('textContent' in pj || 'listContent' in pj))) {
          detectedApps.add('Google Keep');
          const keepNote = parseGoogleKeepJson(text, entry.name, rootNotebook);
          if (keepNote) {
            folderSet.add(keepNote.notebook);
            parsedNotesWithDir.push({ note: keepNote, rawFolder: rawDir });
          }
          continue;
        }

        skippedCount++;
        warnings.push(`Skipped unrecognized JSON file: ${entry.path}`);
        continue;
      }

      // 4. HTML exports (Notion HTML, Evernote HTML, Apple Notes, OneNote, Keep HTML)
      if (lower.endsWith('.html') || lower.endsWith('.htm')) {
        const html = await entry.readText();
        if (lower === 'index.html' && html.includes('notion')) continue;
        const isNotion = sourceApp === 'notion' || /\s[0-9a-f]{32}\.html$/i.test(entry.name);
        detectedApps.add(isNotion ? 'Notion (HTML)' : 'HTML / Apple Notes / OneNote');

        const cleanedDir = isNotion ? rawDir.split('/').map(stripNotionUuid).join('/') : rawDir;
        const notebook = cleanNotebookPath(cleanedDir || (isNotion ? 'Notion Import' : 'Imported Notes'), rootNotebook);
        folderSet.add(notebook);

        const rawTitle = entry.name.replace(/\.(html|htm)$/i, '');
        const title = isNotion ? stripNotionUuid(rawTitle) : rawTitle;
        const md = htmlToMarkdown(html);

        parsedNotesWithDir.push({
          rawFolder: rawDir,
          note: {
            id: `html_${hashId(normalizedPath + title)}`,
            title: resolveFallbackNoteTitle(title, { content: md }),
            content: md,
            notebook,
            tags: [],
            pinned: false,
            trash: false,
            updatedAt: entry.lastModified || Date.now(),
            rev: 1,
          },
        });
        continue;
      }

      // 5. Markdown & Plain Text (Obsidian, Joplin raw/md, Notion MD, Bear, Logseq, Typora, TXT)
      const isTxt = lower.endsWith('.txt');
      if (isTxt && !includeTxt) {
        skippedCount++;
        continue;
      }

      if (/\.(md|markdown|mdown|mkd)$/i.test(lower) || (isTxt && includeTxt)) {
        const text = await entry.readText();

        // Detect Joplin Raw format inside directory/zip
        if (!isTxt && /\ntype_:\s*[1256]\s*$/m.test(text) && /\nid:\s*[a-f0-9]{20,}/m.test(text)) {
          detectedApps.add('Joplin (Raw)');
          joplinRawCandidates.push({ name: entry.name, content: text });
          continue;
        }

        const isNotionMd = sourceApp === 'notion' || /\s[0-9a-f]{32}\.md$/i.test(entry.name);
        const isLogseq = sourceApp === 'logseq' || /(^|\/)(pages|journals)\//i.test(normalizedPath);
        const isBear = sourceApp === 'bear';

        if (isNotionMd) detectedApps.add('Notion (Markdown)');
        else if (isLogseq) detectedApps.add('Logseq');
        else if (isBear) detectedApps.add('Bear');
        else if (sourceApp === 'obsidian' || /\[\[[^\]]+\]\]/.test(text)) detectedApps.add('Obsidian');
        else detectedApps.add(isTxt ? 'Plain Text / Markdown' : 'Markdown Vault');

        const cleanedDir = isNotionMd ? rawDir.split('/').map(stripNotionUuid).join('/') : rawDir;
        const rawTitle = entry.name.replace(/\.(md|markdown|mdown|mkd|txt)$/i, '');
        const title = isNotionMd ? stripNotionUuid(rawTitle) : rawTitle;

        const inlineTags = extractInlineTags(text);
        let notebook = cleanNotebookPath(
          cleanedDir || (isNotionMd ? 'Notion Import' : 'Imported Vault'),
          rootNotebook
        );

        // Bear uses nested #tag/subtag as folder organization when flat
        if (isBear && !cleanedDir && inlineTags.length > 0 && inlineTags[0].includes('/')) {
          notebook = cleanNotebookPath(inlineTags[0], rootNotebook);
        }

        const parsed = parseMarkdownToNote(text, title, notebook, 'import', entry.lastModified, {
          preserveNotebook: Boolean(cleanedDir || rootNotebook),
          uniqueSeed: normalizedPath,
        });

        const mergedTags = Array.from(new Set([...parsed.tags, ...inlineTags]));
        const finalNote: Note = {
          ...parsed,
          notebook,
          tags: mergedTags,
        };
        folderSet.add(finalNote.notebook);
        parsedNotesWithDir.push({ note: finalNote, rawFolder: rawDir });
        continue;
      }

      skippedCount++;
    } catch (err) {
      parseFailureCount++;
      const msg = err instanceof Error ? err.message : 'Unreadable or malformed file';
      warnings.push(`Failed to import "${entry.path}": ${msg}`);
    }
  }

  if (joplinRawCandidates.length > 0) {
    try {
      const parsedJoplin = await parseJoplinRawRecords(joplinRawCandidates, rootNotebook);
      imagesImportedCount += parsedJoplin.imagesImported;
      parsedJoplin.folders.forEach(f => folderSet.add(f));
      parsedJoplin.notes.forEach(n => parsedNotesWithDir.push({ note: n, rawFolder: '' }));
    } catch (err) {
      parseFailureCount++;
      const msg = err instanceof Error ? err.message : 'Failed to parse Joplin raw records';
      warnings.push(msg);
    }
  }

  // Step 6: Extract images into imageStore, rewrite Markdown links, and import standalone photos
  let imagesImported = imagesImportedCount;
  const uriByImageKey = new Map<string, string>();
  const referencedImageKeys = new Set<string>();

  if (localImages.length > 0) {
    const resolver = createLocalImageResolver(localImages);

    for (let i = 0; i < parsedNotesWithDir.length; i++) {
      const item = parsedNotesWithDir[i];
      collectReferencedLocalImages(item.note.content, item.rawFolder, resolver.resolve, referencedImageKeys);
      if ((i + 1) % YIELD_INTERVAL === 0) await yieldToUi();
    }

    for (let i = 0; i < localImages.length; i++) {
      const img = localImages[i];
      try {
        const buffer = await img.entry.readBuffer();
        const mimeType = inferImageMimeType(img.name);
        const blob = new Blob([buffer], { type: mimeType });
        const imageId = await saveImageBlob(blob, {
          fileName: img.name,
          mimeType,
        });
        uriByImageKey.set(img.key, buildNoteImageUri(imageId));
        imagesImported++;
      } catch (err) {
        parseFailureCount++;
        const msg = err instanceof Error ? err.message : 'Failed to store image binary';
        warnings.push(`Could not import image "${img.normalizedPath}": ${msg}`);
      }

      if (i % YIELD_INTERVAL === 0 || i === localImages.length - 1) {
        const pct = Math.round(55 + ((i + 1) / Math.max(1, localImages.length)) * 25);
        onProgress?.({
          active: true,
          phase: 'importing',
          stage: `Syncing images (${i + 1} / ${localImages.length})…`,
          current: i + 1,
          total: localImages.length,
          percentage: pct,
          message: `Syncing images (${i + 1}/${localImages.length}): ${img.name}`,
        });
        if (i > 0 && i % YIELD_INTERVAL === 0) {
          await yieldToUi();
        }
      }
    }

    // Rewrite relative image links in all parsed notes
    for (let i = 0; i < parsedNotesWithDir.length; i++) {
      const item = parsedNotesWithDir[i];
      if (uriByImageKey.size > 0) {
        const rewritten = rewriteLocalImageLinks(
          item.note.content,
          item.rawFolder,
          resolver.resolve,
          uriByImageKey
        );
        if (rewritten !== item.note.content) {
          item.note = { ...item.note, content: rewritten };
        }
      }
      if ((i + 1) % YIELD_INTERVAL === 0) await yieldToUi();
    }

    // Import standalone images (not referenced inside notes and not inside _resources asset folders) as photo notes
    for (let i = 0; i < localImages.length; i++) {
      const img = localImages[i];
      if (referencedImageKeys.has(img.key) || img.isInsideResources) continue;
      const uri = uriByImageKey.get(img.key);
      if (!uri) continue;

      const notebook = cleanNotebookPath(img.folderPath || 'Imported Photos', rootNotebook);
      folderSet.add(notebook);
      const baseTitle = img.name.replace(SUPPORTED_IMAGE_EXT_RE, '').trim() || img.name;
      parsedNotesWithDir.push({
        rawFolder: img.folderPath,
        note: {
          id: `local_img_${hashId(img.normalizedPath)}`,
          title: baseTitle,
          content: `![${img.name}](${uri})\n`,
          notebook,
          tags: [],
          pinned: false,
          trash: false,
          updatedAt: img.entry.lastModified || Date.now(),
          rev: 1,
        },
      });
      if ((i + 1) % YIELD_INTERVAL === 0) await yieldToUi();
    }
  }

  const finalNotes = parsedNotesWithDir.map(item => item.note);

  if (finalNotes.length === 0 && imagesImported === 0) {
    if (parseFailureCount > 0 && warnings.length > 0) {
      throw new Error(`Import failed: ${warnings[0]}`);
    }
    throw new Error(
      `No supported notes (${includeTxt ? '.md, .txt, ' : '.md, '}.html, .json, .jex, .enex) or images were found in the selected archive or folder.`
    );
  }

  if (finalNotes.length === 0 && imagesImported > 0) {
    detectedApps.add('Images / Assets');
  }

  const detectedAppLabel =
    detectedApps.size > 0
      ? Array.from(detectedApps).join(', ')
      : sourceApp === 'auto'
      ? 'Auto-Detect'
      : sourceApp;

  onProgress?.({
    active: true,
    phase: 'importing',
    stage: 'Saving to vault…',
    current: finalNotes.length,
    total: finalNotes.length,
    percentage: 85,
    message: `Preparing ${finalNotes.length} note(s) and ${imagesImported} image(s) for vault…`,
  });

  return {
    notes: finalNotes,
    folders: Array.from(folderSet),
    detectedApp: detectedAppLabel,
    warnings,
    imagesImported,
    skippedCount,
  };
}
