import JSZip from 'jszip';
import { Note, SyncProgress } from '../../types/note';
import { parseMarkdownToNote } from './markdownParser';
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

const YIELD_INTERVAL = 18;

async function yieldToUi(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}

function normalizeZipPath(raw: string): string {
  return (raw || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

function isIgnoredZipPath(path: string): boolean {
  const segs = path.split('/');
  for (const s of segs) {
    const l = s.toLowerCase();
    if (l === '.obsidian' || l === '.git' || l === '.trash' || l === '__macosx' || l === '.ds_store') {
      return true;
    }
  }
  const last = segs[segs.length - 1] || '';
  return last.startsWith('.');
}

function isResourceFolder(folderPath: string): boolean {
  return folderPath
    .split('/')
    .some(seg => seg.trim().toLowerCase() === '_resources');
}

export async function exportVaultZip(notes: Note[]): Promise<Blob> {
  const zip = new JSZip();
  const folder = zip.folder('NoteNotes_Vault');
  for (const note of notes) {
    const filename = `${note.notebook ? note.notebook + '/' : ''}${note.title.replace(/[/\\?%*:|"<>]/g, '_')}.md`;
    const frontmatter = `---\ntitle: "${note.title}"\nnotebook: "${note.notebook}"\ntags: [${note.tags.map((t: string) => `"${t}"`).join(', ')}]\npinned: ${note.pinned}\nupdatedAt: ${note.updatedAt}\nrev: ${note.rev}\n---\n\n`;
    folder?.file(filename, frontmatter + note.content);
  }
  return await zip.generateAsync({ type: 'blob' });
}

export async function importVaultZip(
  file: File,
  onProgress?: (progress: SyncProgress) => void
): Promise<Note[]> {
  onProgress?.({
    active: true,
    phase: 'scanning',
    stage: 'Unpacking archive…',
    current: 0,
    total: 0,
    percentage: 5,
    message: `Unpacking archive "${file.name}"…`,
  });
  await yieldToUi();

  const zip = new JSZip();
  let loadedZip: JSZip;
  try {
    loadedZip = await zip.loadAsync(file);
  } catch (err) {
    const reason = err instanceof Error ? err.message : 'Invalid or corrupt ZIP archive';
    throw new Error(`Could not unpack "${file.name}": ${reason}`);
  }

  const allEntries = Object.entries(loadedZip.files).filter(
    ([rawPath, entry]) => !entry.dir && !isIgnoredZipPath(normalizeZipPath(rawPath))
  );

  interface ParsedZipNote {
    note: Note;
    rawFolder: string;
  }
  interface ZipImageItem extends LocalImageCandidate {
    entry: JSZip.JSZipObject;
    lastModified: number;
    isInsideResources: boolean;
  }

  const parsedNotes: ParsedZipNote[] = [];
  const imageItems: ZipImageItem[] = [];

  for (let i = 0; i < allEntries.length; i++) {
    const [rawPath, zipEntry] = allEntries[i];
    const cleanPath = normalizeZipPath(rawPath);
    const fileName = cleanPath.split('/').pop() || cleanPath;
    const rawFolder = cleanPath.includes('/') ? cleanPath.slice(0, cleanPath.lastIndexOf('/')) : '';
    const lower = fileName.toLowerCase();

    if (isSupportedImageFile(fileName)) {
      imageItems.push({
        key: cleanPath,
        normalizedPath: cleanPath,
        folderPath: rawFolder,
        name: fileName,
        entry: zipEntry,
        lastModified: zipEntry.date?.getTime() || file.lastModified,
        isInsideResources: isResourceFolder(rawFolder),
      });
    } else if (lower.endsWith('.md') || lower.endsWith('.markdown') || lower.endsWith('.txt')) {
      const text = await zipEntry.async('text');
      const fallbackTitle = fileName.replace(/\.(md|markdown|txt)$/i, '') || 'Untitled';
      const fallbackNotebook = rawFolder || '';
      const note = parseMarkdownToNote(
        text,
        fallbackTitle,
        fallbackNotebook,
        'zip',
        zipEntry.date?.getTime() || file.lastModified,
        {
          preserveNotebook: Boolean(rawFolder),
          uniqueSeed: cleanPath,
        }
      );
      parsedNotes.push({ note, rawFolder });
    }

    if (i % YIELD_INTERVAL === 0 || i === allEntries.length - 1) {
      const pct = Math.round(10 + ((i + 1) / Math.max(1, allEntries.length)) * 45);
      onProgress?.({
        active: true,
        phase: 'importing',
        stage: `Importing notes (${i + 1} / ${allEntries.length})…`,
        current: i + 1,
        total: allEntries.length,
        percentage: pct,
        message: `Reading archive (${i + 1}/${allEntries.length}): ${fileName}`,
      });
      if (i > 0 && i % YIELD_INTERVAL === 0) await yieldToUi();
    }
  }

  if (imageItems.length > 0) {
    const resolver = createLocalImageResolver(imageItems);
    const referencedKeys = new Set<string>();
    for (let i = 0; i < parsedNotes.length; i++) {
      collectReferencedLocalImages(
        parsedNotes[i].note.content,
        parsedNotes[i].rawFolder,
        resolver.resolve,
        referencedKeys
      );
      if ((i + 1) % YIELD_INTERVAL === 0) await yieldToUi();
    }

    const uriByKey = new Map<string, string>();
    for (let i = 0; i < imageItems.length; i++) {
      const img = imageItems[i];
      const buf = await img.entry.async('arraybuffer');
      const mimeType = inferImageMimeType(img.name);
      const imageId = await saveImageBlob(new Blob([buf], { type: mimeType }), {
        fileName: img.name,
        mimeType,
      });
      uriByKey.set(img.key, buildNoteImageUri(imageId));

      if (i % YIELD_INTERVAL === 0 || i === imageItems.length - 1) {
        const pct = Math.round(55 + ((i + 1) / Math.max(1, imageItems.length)) * 30);
        onProgress?.({
          active: true,
          phase: 'importing',
          stage: `Syncing images (${i + 1} / ${imageItems.length})…`,
          current: i + 1,
          total: imageItems.length,
          percentage: pct,
          message: `Syncing images (${i + 1}/${imageItems.length}): ${img.name}`,
        });
        if (i > 0 && i % YIELD_INTERVAL === 0) await yieldToUi();
      }
    }

    for (let i = 0; i < parsedNotes.length; i++) {
      const item = parsedNotes[i];
      const rewritten = rewriteLocalImageLinks(item.note.content, item.rawFolder, resolver.resolve, uriByKey);
      if (rewritten !== item.note.content) {
        item.note = { ...item.note, content: rewritten };
      }
      if ((i + 1) % YIELD_INTERVAL === 0) await yieldToUi();
    }

    for (let i = 0; i < imageItems.length; i++) {
      const img = imageItems[i];
      if (referencedKeys.has(img.key) || img.isInsideResources) continue;
      const uri = uriByKey.get(img.key);
      if (!uri) continue;
      parsedNotes.push({
        rawFolder: img.folderPath,
        note: {
          id: `zip_img_${Math.random().toString(36).slice(2, 10)}`,
          title: img.name.replace(SUPPORTED_IMAGE_EXT_RE, '').trim() || img.name,
          content: `![${img.name}](${uri})\n`,
          notebook: img.folderPath || 'Imported Photos',
          tags: [],
          pinned: false,
          trash: false,
          updatedAt: img.lastModified,
          rev: 1,
        },
      });
    }
  }

  if (parsedNotes.length === 0) {
    throw new Error(`No .md notes or images were found inside "${file.name}".`);
  }

  return parsedNotes.map(p => p.note);
}
