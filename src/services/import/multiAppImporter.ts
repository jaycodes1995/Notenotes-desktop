import JSZip from 'jszip';
import { Note, SyncProgress } from '../../types/note';
import { parseMarkdownToNote } from '../sync/markdownParser';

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
}

export interface RawImportEntry {
  path: string;
  name: string;
  lastModified?: number;
  readText: () => Promise<string>;
  readBuffer: () => Promise<ArrayBuffer>;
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
  return joined || 'Inbox';
}

function stripNotionUuid(segment: string): string {
  // Notion exports append a space + 32 hex chars (e.g., "Project Spec 4f9a1c...")
  return segment.replace(/\s+[0-9a-f]{32}(?=\.[^.]+$|$)/i, '').trim();
}

function extractInlineTags(markdown: string): string[] {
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

/**
 * Parses a POSIX TAR archive buffer (used by Joplin .jex exports).
 */
function parseTarEntries(buffer: ArrayBuffer): { name: string; content: string }[] {
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('utf-8');
  const results: { name: string; content: string }[] = [];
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
      results.push({
        name: fullName,
        content: decoder.decode(bytes.subarray(dataStart, dataEnd)),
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
 * Parses Joplin raw export records (from .jex TAR or Joplin raw folder).
 */
function parseJoplinRawRecords(
  records: { name: string; content: string }[],
  rootOverride?: string
): { notes: Note[]; folders: string[] } {
  interface JoplinRawItem {
    id: string;
    title: string;
    body: string;
    props: Record<string, string>;
  }

  const foldersById = new Map<string, { id: string; title: string; parentId: string }>();
  const tagsById = new Map<string, string>();
  const noteTagIds = new Map<string, string[]>();
  const rawNotes: JoplinRawItem[] = [];

  for (const rec of records) {
    if (!rec.name.toLowerCase().endsWith('.md')) continue;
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

    return {
      id: `joplin_${item.id}`,
      title: item.title || 'Untitled Note',
      content: item.body,
      notebook,
      tags,
      pinned: false,
      trash: false,
      updatedAt: updatedMs,
      createdAt: createdMs,
      rev: 1,
      isTodo: item.props['is_todo'] === '1',
      todoCompleted: Boolean(Number(item.props['todo_completed'])),
      todoDue: Number.isFinite(todoDueVal) && todoDueVal > 0 ? todoDueVal : null,
      author: item.props['author'] || undefined,
      sourceUrl: item.props['source_url'] || undefined,
    };
  });

  return { notes, folders: Array.from(folderSet) };
}

function parseEvernoteEnex(xmlText: string, rootOverride?: string): Note[] {
  const parser = new DOMParser();
  const doc = parser.parseFromString(xmlText, 'application/xml');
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
        const text = String(block.string || '').replace(/\{\{\[\[TODO\]\]\}\}/g, '[ ]').replace(/\{\{\[\[DONE\]\]\}\}/g, '[x]');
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

async function expandEntries(files: FileList | File[]): Promise<RawImportEntry[]> {
  const expanded: RawImportEntry[] = [];
  const arr = Array.from(files);

  for (const file of arr) {
    const lower = file.name.toLowerCase();
    const relPath = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;

    if (lower.endsWith('.zip') || lower.endsWith('.bear2bk')) {
      const buf = await file.arrayBuffer();
      const zip = await JSZip.loadAsync(buf);
      const entries = Object.values(zip.files).filter(f => !f.dir);
      for (const entry of entries) {
        const cleanName = entry.name.split('/').pop() || entry.name;
        expanded.push({
          path: entry.name,
          name: cleanName,
          lastModified: entry.date?.getTime() || file.lastModified,
          readText: () => entry.async('string'),
          readBuffer: () => entry.async('arraybuffer'),
        });
      }
    } else {
      expanded.push({
        path: relPath,
        name: file.name,
        lastModified: file.lastModified,
        readText: () => file.text(),
        readBuffer: () => file.arrayBuffer(),
      });
    }
  }

  return expanded;
}

export async function importNotesFromOtherApps(
  files: FileList | File[],
  sourceApp: ImportSourceApp = 'auto',
  rootNotebook?: string,
  onProgress?: (p: SyncProgress) => void
): Promise<MultiAppImportResult> {
  onProgress?.({
    active: true,
    phase: 'scanning',
    current: 0,
    total: 0,
    percentage: 10,
    message: 'Unpacking files & detecting note application format...',
  });

  const entries = await expandEntries(files);
  const warnings: string[] = [];
  const notes: Note[] = [];
  const folderSet = new Set<string>();
  const detectedApps = new Set<string>();

  const filtered = entries.filter(e => {
    const p = e.path.replace(/\\/g, '/');
    return (
      !p.includes('/.obsidian/') &&
      !p.startsWith('.obsidian/') &&
      !p.includes('/.git/') &&
      !p.includes('/.trash/') &&
      !p.includes('__MACOSX/')
    );
  });

  // Collect Joplin raw files if a Joplin raw export folder/zip was uploaded
  const joplinRawCandidates: { name: string; content: string }[] = [];

  for (let i = 0; i < filtered.length; i++) {
    const entry = filtered[i];
    const lower = entry.name.toLowerCase();
    const pct = Math.round(15 + ((i + 1) / Math.max(1, filtered.length)) * 80);

    onProgress?.({
      active: true,
      phase: 'importing',
      current: i + 1,
      total: filtered.length,
      percentage: pct,
      message: `Processing (${i + 1}/${filtered.length}): ${entry.name}`,
    });

    // 1. Joplin .jex TAR archive
    if (lower.endsWith('.jex')) {
      detectedApps.add('Joplin (.jex)');
      const buf = await entry.readBuffer();
      const tarItems = parseTarEntries(buf);
      const parsed = parseJoplinRawRecords(tarItems, rootNotebook);
      parsed.folders.forEach(f => folderSet.add(f));
      notes.push(...parsed.notes);
      continue;
    }

    // 2. Evernote .enex XML
    if (lower.endsWith('.enex')) {
      detectedApps.add('Evernote (.enex)');
      const xml = await entry.readText();
      const parsed = parseEvernoteEnex(xml, rootNotebook);
      parsed.forEach(n => folderSet.add(n.notebook));
      notes.push(...parsed);
      continue;
    }

    // 3. JSON-based exports (Simplenote, Standard Notes, Google Keep, Roam Research)
    if (lower.endsWith('.json')) {
      try {
        const text = await entry.readText();
        const parsedJson = JSON.parse(text);

        if (
          sourceApp === 'simplenote' ||
          (parsedJson && (Array.isArray(parsedJson.activeNotes) || Array.isArray(parsedJson.trashedNotes)))
        ) {
          detectedApps.add('Simplenote');
          const res = parseSimplenoteJson(text, rootNotebook);
          res.forEach(n => folderSet.add(n.notebook));
          notes.push(...res);
          continue;
        }

        if (
          sourceApp === 'standardnotes' ||
          (parsedJson && Array.isArray(parsedJson.items) && parsedJson.items.some((it: any) => it.content_type))
        ) {
          detectedApps.add('Standard Notes');
          const res = parseStandardNotesJson(text, rootNotebook);
          res.forEach(n => folderSet.add(n.notebook));
          notes.push(...res);
          continue;
        }

        if (
          sourceApp === 'roam' ||
          (Array.isArray(parsedJson) && parsedJson.some((p: any) => p && typeof p.title === 'string' && 'children' in p))
        ) {
          detectedApps.add('Roam Research');
          const res = parseRoamJson(text, rootNotebook);
          res.forEach(n => folderSet.add(n.notebook));
          notes.push(...res);
          continue;
        }

        if (
          sourceApp === 'keep' ||
          (parsedJson && ('textContent' in parsedJson || 'listContent' in parsedJson))
        ) {
          detectedApps.add('Google Keep');
          const keepNote = parseGoogleKeepJson(text, entry.name, rootNotebook);
          if (keepNote) {
            folderSet.add(keepNote.notebook);
            notes.push(keepNote);
          }
          continue;
        }
      } catch {
        warnings.push(`Skipped unrecognized JSON file: ${entry.name}`);
      }
      continue;
    }

    // 4. HTML exports (Notion HTML, Evernote HTML, Apple Notes, OneNote, Keep HTML)
    if (lower.endsWith('.html') || lower.endsWith('.htm')) {
      const html = await entry.readText();
      if (lower === 'index.html' && html.includes('notion')) continue;
      const isNotion = sourceApp === 'notion' || /\s[0-9a-f]{32}\.html$/i.test(entry.name);
      detectedApps.add(isNotion ? 'Notion (HTML)' : 'HTML / Apple Notes / OneNote');

      const relDir = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
      const cleanedDir = isNotion
        ? relDir.split('/').map(stripNotionUuid).join('/')
        : relDir;
      const notebook = cleanNotebookPath(cleanedDir || (isNotion ? 'Notion Import' : 'Imported Notes'), rootNotebook);
      folderSet.add(notebook);

      const rawTitle = entry.name.replace(/\.(html|htm)$/i, '');
      const title = isNotion ? stripNotionUuid(rawTitle) : rawTitle;
      const md = htmlToMarkdown(html);

      notes.push({
        id: `html_${hashId(entry.path + title)}`,
        title: title || 'Untitled Note',
        content: md,
        notebook,
        tags: [],
        pinned: false,
        trash: false,
        updatedAt: entry.lastModified || Date.now(),
        rev: 1,
      });
      continue;
    }

    // 5. Markdown & Plain Text (Obsidian, Joplin raw/md, Notion MD, Bear, Logseq, Typora, TXT)
    if (/\.(md|markdown|mdown|mkd|txt)$/i.test(lower)) {
      const text = await entry.readText();

      // Detect Joplin Raw format inside directory/zip
      if (/\ntype_:\s*[1256]\s*$/m.test(text) && /\nid:\s*[a-f0-9]{20,}/m.test(text)) {
        detectedApps.add('Joplin (Raw)');
        joplinRawCandidates.push({ name: entry.name, content: text });
        continue;
      }

      const relDir = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
      const isNotionMd = sourceApp === 'notion' || /\s[0-9a-f]{32}\.md$/i.test(entry.name);
      const isLogseq = sourceApp === 'logseq' || /(^|\/)(pages|journals)\//i.test(entry.path);
      const isBear = sourceApp === 'bear';

      if (isNotionMd) detectedApps.add('Notion (Markdown)');
      else if (isLogseq) detectedApps.add('Logseq');
      else if (isBear) detectedApps.add('Bear');
      else if (sourceApp === 'obsidian' || /\[\[[^\]]+\]\]/.test(text)) detectedApps.add('Obsidian');
      else detectedApps.add('Markdown Vault');

      const cleanedDir = isNotionMd
        ? relDir.split('/').map(stripNotionUuid).join('/')
        : relDir;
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
        uniqueSeed: entry.path,
      });

      const mergedTags = Array.from(new Set([...parsed.tags, ...inlineTags]));
      const finalNote: Note = {
        ...parsed,
        notebook,
        tags: mergedTags,
      };
      folderSet.add(finalNote.notebook);
      notes.push(finalNote);
    }
  }

  if (joplinRawCandidates.length > 0) {
    const parsedJoplin = parseJoplinRawRecords(joplinRawCandidates, rootNotebook);
    parsedJoplin.folders.forEach(f => folderSet.add(f));
    notes.push(...parsedJoplin.notes);
  }

  const detectedAppLabel =
    detectedApps.size > 0
      ? Array.from(detectedApps).join(', ')
      : sourceApp === 'auto'
      ? 'Auto-Detect'
      : sourceApp;

  onProgress?.({
    active: false,
    phase: 'done',
    current: notes.length,
    total: notes.length,
    percentage: 100,
    message: `Imported ${notes.length} note(s) across ${folderSet.size} folder(s) (${detectedAppLabel}).`,
  });

  return {
    notes,
    folders: Array.from(folderSet),
    detectedApp: detectedAppLabel,
    warnings,
  };
}
