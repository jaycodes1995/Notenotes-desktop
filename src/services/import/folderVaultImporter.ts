import { Note, ProfileColorValue, SyncConfig, VaultProfile } from '../../types/note';
import { parseMarkdownToNote } from '../sync/markdownParser';
import { setBackgroundSyncPaused } from '../sync/syncGuardrails';
import {
  buildNoteImageUri,
  getAllImagesForProfile,
  inferImageMimeType,
  isSupportedImageFile,
  saveImageBlobForProfile,
} from '../storage/imageStore';
import {
  collectReferencedLocalImages,
  createLocalImageResolver,
  LocalImageCandidate,
  rewriteLocalImageLinks,
} from '../storage/imageLinkRewriter';
import {
  closeProfileDatabase,
  getProfileDbName,
  openProfileDatabase,
  writeProfileQuickCache,
} from '../localVault';
import {
  createProfileRecord,
  getOrCreateProfileE2eeSalt,
  hashProfilePin,
  listProfiles,
  resolveBackupRootFolderName,
  updateProfileNoteCount,
  updateProfileRecord,
} from '../profileManager';
import {
  cleanNoteContentForDuplicateCheck,
  normalizeDuplicateTitle,
  normalizeNotebookPathKey,
  sha256Hex,
} from '../duplicateScanner';
import { extractInlineTags } from './multiAppImporter';

const YIELD_INTERVAL = 16;

async function yieldToUi(): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, 0));
}

export interface FolderImportEntry {
  relativePath: string;
  name: string;
  size?: number;
  lastModified?: number;
  sourceFileId?: string;
  sourceProvider?: 'gdrive' | 'dropbox';
  readText: () => Promise<string>;
  readBlob: () => Promise<Blob>;
}

export interface PickedFolderPayload {
  folderName: string;
  entries: FolderImportEntry[];
  skippedSystemCount: number;
  source?: 'local' | 'gdrive' | 'dropbox';
  sourcePath?: string;
}

export interface FolderImportProgress {
  stage: string;
  message: string;
  current: number;
  total: number;
  percentage: number;
}

export interface FolderVaultImportResult {
  profile: VaultProfile;
  isReimport: boolean;
  notesImported: number;
  foldersImported: number;
  mediaImported: number;
  photoNotesCreated: number;
  deduplicatedCount: number;
  skippedCount: number;
  warnings: string[];
  dbName: string;
  backupPath: string;
}

export interface ImportFolderAsVaultOptions {
  payload: PickedFolderPayload;
  vaultName: string;
  slug?: string;
  color?: ProfileColorValue;
  pin?: string;
  targetExistingProfileId?: string;
  onProgress?: (progress: FolderImportProgress) => void;
}

function fnv1aHex(input: string): string {
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + (i & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return `${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
}

function normalizePath(raw: string): string {
  return (raw || '').replace(/\\/g, '/').replace(/^\/+/, '').replace(/\/+$/, '');
}

export function isIgnoredFolderImportPath(rawPath: string): boolean {
  const norm = normalizePath(rawPath);
  if (!norm) return true;
  const segs = norm.split('/').filter(Boolean);
  for (const seg of segs) {
    const lower = seg.toLowerCase();
    if (
      lower === '.obsidian' ||
      lower === '.git' ||
      lower === '.trash' ||
      lower === '__macosx' ||
      lower === '.ds_store' ||
      lower === 'thumbs.db' ||
      lower === 'desktop.ini' ||
      lower === 'node_modules'
    ) {
      return true;
    }
    if (seg.startsWith('.')) return true;
  }
  return false;
}

function isMarkdownFileName(name: string): boolean {
  return /\.(md|markdown|mdown|mkd)$/i.test(name || '');
}

function stripExtension(name: string): string {
  return (name || '').replace(/\.[^.]+$/, '').trim() || 'Untitled';
}

function isResourceAssetFolder(folderPath: string): boolean {
  return folderPath
    .split('/')
    .some(seg => seg.trim().toLowerCase() === '_resources');
}

function getFolderPath(normalizedRelPath: string): string {
  const idx = normalizedRelPath.lastIndexOf('/');
  return idx === -1 ? '' : normalizedRelPath.slice(0, idx);
}

function collectAncestorFolders(folderPath: string, out: Set<string>): void {
  const segs = normalizePath(folderPath)
    .split('/')
    .map(s => s.trim())
    .filter(Boolean);
  let cur = '';
  for (const seg of segs) {
    cur = cur ? `${cur}/${seg}` : seg;
    out.add(cur);
  }
}

function base64ToBlob(base64: string, fileName: string): Blob {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: inferImageMimeType(fileName) });
}

function inferRootFolderNameFromPaths(paths: string[]): string {
  if (paths.length === 0) return 'Imported Vault';
  const firstSegs = paths.map(p => normalizePath(p).split('/')[0] || '').filter(Boolean);
  if (firstSegs.length === 0) return 'Imported Vault';
  const first = firstSegs[0];
  const allMatch =
    firstSegs.length === paths.length &&
    firstSegs.every(s => s === first) &&
    paths.every(p => normalizePath(p).includes('/'));
  return allMatch ? first : 'Imported Vault';
}

function stripCommonRootPrefix(paths: string[], rootName: string): boolean {
  if (!rootName || paths.length === 0) return false;
  const prefix = `${rootName}/`;
  return paths.every(p => normalizePath(p).startsWith(prefix));
}

export function readEntriesFromElectronResult(res: {
  rootName: string;
  entries: Array<{
    relativePath: string;
    name: string;
    content?: string;
    base64?: string;
    size?: number;
    lastModified?: number;
  }>;
}): PickedFolderPayload {
  const rawPaths = res.entries.map(e => normalizePath(e.relativePath || e.name));
  const shouldStrip = stripCommonRootPrefix(rawPaths, res.rootName);
  const entries: FolderImportEntry[] = [];
  let skippedSystemCount = 0;

  for (const raw of res.entries) {
    let rel = normalizePath(raw.relativePath || raw.name);
    if (shouldStrip && rel.startsWith(`${res.rootName}/`)) {
      rel = rel.slice(res.rootName.length + 1);
    }
    if (!rel || isIgnoredFolderImportPath(rel)) {
      skippedSystemCount++;
      continue;
    }
    const fileName = raw.name || rel.split('/').pop() || 'file';
    entries.push({
      relativePath: rel,
      name: fileName,
      size: raw.size,
      lastModified: raw.lastModified,
      readText: async () => raw.content ?? '',
      readBlob: async () => {
        if (raw.base64) {
          return base64ToBlob(raw.base64, fileName);
        }
        return new Blob([raw.content ?? ''], { type: inferImageMimeType(fileName, 'text/plain') });
      },
    });
  }

  return {
    folderName: res.rootName || inferRootFolderNameFromPaths(rawPaths),
    entries,
    skippedSystemCount,
  };
}

export function readEntriesFromFileList(fileList: FileList | File[]): PickedFolderPayload {
  const files = Array.from(fileList || []);
  const rawPaths = files.map(f =>
    normalizePath((f as File & { webkitRelativePath?: string }).webkitRelativePath || f.name)
  );
  const folderName = inferRootFolderNameFromPaths(rawPaths);
  const shouldStrip =
    files.length > 0 &&
    rawPaths.every(p => p.includes('/')) &&
    rawPaths.every(p => p.split('/')[0] === folderName);

  const entries: FolderImportEntry[] = [];
  let skippedSystemCount = 0;

  for (let i = 0; i < files.length; i++) {
    const file = files[i];
    let rel = rawPaths[i];
    if (shouldStrip && rel.startsWith(`${folderName}/`)) {
      rel = rel.slice(folderName.length + 1);
    }
    if (!rel || isIgnoredFolderImportPath(rel)) {
      skippedSystemCount++;
      continue;
    }
    entries.push({
      relativePath: rel,
      name: file.name,
      size: file.size,
      lastModified: file.lastModified,
      readText: () => file.text(),
      readBlob: async () => file,
    });
  }

  return {
    folderName,
    entries,
    skippedSystemCount,
  };
}

export async function readEntriesFromDirectoryHandle(
  dirHandle: any
): Promise<PickedFolderPayload> {
  const entries: FolderImportEntry[] = [];
  let skippedSystemCount = 0;

  async function walk(handle: any, prefix: string): Promise<void> {
    for await (const item of handle.values()) {
      const subPath = prefix ? `${prefix}/${item.name}` : item.name;
      if (isIgnoredFolderImportPath(subPath)) {
        skippedSystemCount++;
        continue;
      }
      if (item.kind === 'file') {
        const file: File = await item.getFile();
        entries.push({
          relativePath: subPath,
          name: item.name,
          size: file.size,
          lastModified: file.lastModified,
          readText: () => file.text(),
          readBlob: async () => file,
        });
      } else if (item.kind === 'directory') {
        await walk(item, subPath);
      }
    }
  }

  await walk(dirHandle, '');
  return {
    folderName: dirHandle?.name || 'Imported Vault',
    entries,
    skippedSystemCount,
  };
}

/**
 * Picks a local folder using Electron IPC if available, or the File System Access API.
 * Returns `{ unsupported: true }` if the environment requires a `<input webkitdirectory>` fallback.
 */
export async function pickLocalFolderForVaultImport(): Promise<
  | { status: 'picked'; payload: PickedFolderPayload }
  | { status: 'cancelled' }
  | { status: 'unsupported' }
> {
  const electronAPI = (
    window as Window & {
      electronAPI?: {
        importLocalFolder?: () => Promise<{ rootName: string; entries: any[] } | null>;
      };
    }
  ).electronAPI;

  if (electronAPI?.importLocalFolder) {
    const res = await electronAPI.importLocalFolder();
    if (!res) return { status: 'cancelled' };
    return { status: 'picked', payload: readEntriesFromElectronResult(res) };
  }

  if (typeof window !== 'undefined' && 'showDirectoryPicker' in window) {
    try {
      const dirHandle = await (window as any).showDirectoryPicker({ mode: 'read' });
      const payload = await readEntriesFromDirectoryHandle(dirHandle);
      return { status: 'picked', payload };
    } catch (err: any) {
      if (err?.name === 'AbortError') return { status: 'cancelled' };
      throw err;
    }
  }

  return { status: 'unsupported' };
}

export function summarizePickedFolder(payload: PickedFolderPayload): {
  markdownCount: number;
  imageCount: number;
  otherCount: number;
  folderCount: number;
} {
  const folders = new Set<string>();
  let markdownCount = 0;
  let imageCount = 0;
  let otherCount = 0;

  for (const entry of payload.entries) {
    const folder = getFolderPath(entry.relativePath);
    if (folder) collectAncestorFolders(folder, folders);
    if (isMarkdownFileName(entry.name)) markdownCount++;
    else if (isSupportedImageFile(entry.name)) imageCount++;
    else otherCount++;
  }

  return {
    markdownCount,
    imageCount,
    otherCount,
    folderCount: folders.size,
  };
}

export async function importFolderAsVault(
  opts: ImportFolderAsVaultOptions
): Promise<FolderVaultImportResult> {
  const { payload, vaultName, slug, color, pin, targetExistingProfileId, onProgress } = opts;
  const warnings: string[] = [];

  const report = (
    stage: string,
    message: string,
    current: number,
    total: number,
    percentage: number
  ) => {
    onProgress?.({
      stage,
      message,
      current,
      total,
      percentage: Math.max(0, Math.min(100, Math.round(percentage))),
    });
  };

  report('Scanning folder…', `Categorizing ${payload.entries.length} file(s)…`, 0, payload.entries.length, 3);

  const markdownEntries: FolderImportEntry[] = [];
  const imageEntries: FolderImportEntry[] = [];
  const otherExtCounts = new Map<string, number>();
  let otherFileCount = 0;

  for (const entry of payload.entries) {
    if (isMarkdownFileName(entry.name)) {
      markdownEntries.push(entry);
    } else if (isSupportedImageFile(entry.name)) {
      imageEntries.push(entry);
    } else {
      otherFileCount++;
      const dot = entry.name.lastIndexOf('.');
      const ext = dot !== -1 ? entry.name.slice(dot).toLowerCase() : '(no ext)';
      otherExtCounts.set(ext, (otherExtCounts.get(ext) || 0) + 1);
    }
  }

  let skippedCount = otherFileCount;
  if (otherFileCount > 0) {
    const topExts = Array.from(otherExtCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([ext, count]) => `${ext} (${count})`)
      .join(', ');
    warnings.push(`Skipped ${otherFileCount} unsupported file(s): ${topExts}.`);
  }

  // Resolve target profile (either create a brand-new isolated vault or re-import into existing)
  let profile: VaultProfile;
  const isReimport = Boolean(targetExistingProfileId);

  if (targetExistingProfileId) {
    const existing = listProfiles().find(p => p.id === targetExistingProfileId);
    if (!existing) {
      throw new Error('Selected target vault profile could not be found.');
    }
    profile = existing;
  } else {
    profile = createProfileRecord({
      name: vaultName.trim() || payload.folderName || 'Imported Vault',
      slug: slug?.trim() || vaultName.trim() || payload.folderName,
      color: color || 'emerald',
    });

    if (pin?.trim()) {
      const pinHash = await hashProfilePin(profile.id, pin.trim());
      if (pinHash) {
        profile = updateProfileRecord(profile.id, { pinHash }) || { ...profile, pinHash };
      }
    }
  }

  // Index image candidates for relative/wikilink/HTML image resolution
  const imageEntryByKey = new Map<string, FolderImportEntry>();
  const imageCandidates: LocalImageCandidate[] = imageEntries.map(entry => {
    const normPath = normalizePath(entry.relativePath);
    const key = normPath.toLowerCase();
    imageEntryByKey.set(key, entry);
    return {
      key,
      normalizedPath: normPath,
      folderPath: getFolderPath(normPath),
      name: entry.name,
    };
  });
  const imageResolver = createLocalImageResolver(imageCandidates);

  // Load existing notes and images for deduplication (especially on re-import)
  const db = await openProfileDatabase(profile.id);
  let mediaImported = 0;
  let notesImported = 0;
  let photoNotesCreated = 0;
  let deduplicatedCount = 0;
  const discoveredFolders = new Set<string>();

  try {
    const existingNotes: Note[] = await db.getAll('notes');
    const existingNotebooksRaw = await db.get('config', 'customNotebooks');
    const existingNotebooks = Array.isArray(existingNotebooksRaw)
      ? (existingNotebooksRaw as string[])
      : [];
    const existingNotebookSet = new Set(existingNotebooks.map(n => normalizeNotebookPathKey(n)));

    const existingIds = new Set(existingNotes.map(n => n.id));
    const existingDriveFileIds = new Set<string>();
    const existingTitleNbKeys = new Set(
      existingNotes
        .filter(n => !n.trash)
        .map(n => `${normalizeNotebookPathKey(n.notebook)}::${normalizeDuplicateTitle(n.title)}`)
    );
    const existingContentNbKeys = new Set<string>();
    for (const n of existingNotes) {
      if (n.driveFileId?.trim()) {
        existingDriveFileIds.add(n.driveFileId.trim());
      }
      if (n.trash) continue;
      if (n.contentHash) {
        existingContentNbKeys.add(`${normalizeNotebookPathKey(n.notebook)}::${n.contentHash}`);
      }
    }

    const existingImages = await getAllImagesForProfile(profile.id);
    const existingImageIds = new Set(existingImages.map(img => img.id));
    const existingImageIdByDriveFileId = new Map<string, string>();
    for (const img of existingImages) {
      if (img.driveFileId?.trim()) {
        existingImageIdByDriveFileId.set(img.driveFileId.trim(), img.id);
      }
    }

    // Pass 1: Read markdown files and collect referenced image keys
    interface ParsedCandidate {
      entry: FolderImportEntry;
      folderPath: string;
      note: Note;
    }

    const parsedCandidates: ParsedCandidate[] = [];
    const referencedImageKeys = new Set<string>();

    for (let i = 0; i < markdownEntries.length; i++) {
      const entry = markdownEntries[i];
      const folderPath = getFolderPath(normalizePath(entry.relativePath));
      if (folderPath) collectAncestorFolders(folderPath, discoveredFolders);

      const cleanSourceId = entry.sourceFileId?.trim();
      const explicitId = cleanSourceId
        ? `cld_${fnv1aHex(`${entry.sourceProvider || 'cloud'}:${cleanSourceId}`)}`
        : `fld_${fnv1aHex(`folder-note:${entry.relativePath.toLowerCase()}`)}`;

      if (
        cleanSourceId &&
        (existingDriveFileIds.has(cleanSourceId) || existingIds.has(explicitId))
      ) {
        deduplicatedCount++;
        continue;
      }

      let rawText = '';
      try {
        rawText = await entry.readText();
      } catch {
        skippedCount++;
        warnings.push(`Could not read "${entry.relativePath}".`);
        continue;
      }

      const fallbackTitle = stripExtension(entry.name);
      const note = parseMarkdownToNote(
        rawText,
        fallbackTitle,
        folderPath,
        entry.sourceProvider || 'folder',
        entry.lastModified,
        { preserveNotebook: true, explicitId }
      );

      const inlineTags = extractInlineTags(note.content);
      if (inlineTags.length > 0) {
        note.tags = Array.from(new Set([...(note.tags || []), ...inlineTags]));
      }

      collectReferencedLocalImages(
        note.content,
        folderPath,
        imageResolver.resolve,
        referencedImageKeys
      );
      parsedCandidates.push({ entry, folderPath, note });

      if (i % YIELD_INTERVAL === 0) {
        report(
          `Scanning notes (${i + 1}/${markdownEntries.length})…`,
          `Reading "${entry.name}"`,
          i + 1,
          markdownEntries.length,
          5 + (i / Math.max(1, markdownEntries.length)) * 25
        );
        await yieldToUi();
      }
    }

    // Pass 2: Store referenced images + standalone images (outside _resources) in isolated profile image DB
    const uriByImageKey = new Map<string, string>();
    const standaloneImageKeys: string[] = [];
    const keysToStore: string[] = [];

    for (const candidate of imageCandidates) {
      const isReferenced = referencedImageKeys.has(candidate.key);
      const inResourceDir = isResourceAssetFolder(candidate.folderPath);
      if (isReferenced) {
        keysToStore.push(candidate.key);
      } else if (!inResourceDir) {
        keysToStore.push(candidate.key);
        standaloneImageKeys.push(candidate.key);
      } else {
        skippedCount++;
      }
    }

    for (let i = 0; i < keysToStore.length; i++) {
      const imgKey = keysToStore[i];
      const entry = imageEntryByKey.get(imgKey);
      if (!entry) continue;

      const cleanImgSourceId = entry.sourceFileId?.trim();
      const deterministicImgId = cleanImgSourceId
        ? `img_${fnv1aHex(`${entry.sourceProvider || 'cloud'}-img:${cleanImgSourceId}`)}`
        : `img_${fnv1aHex(`folder-img:${imgKey}`)}`;
      const folderPath = getFolderPath(normalizePath(entry.relativePath));
      if (folderPath && !isResourceAssetFolder(folderPath) && standaloneImageKeys.includes(imgKey)) {
        collectAncestorFolders(folderPath, discoveredFolders);
      }

      const matchedExistingImgId =
        (cleanImgSourceId ? existingImageIdByDriveFileId.get(cleanImgSourceId) : undefined) ||
        (existingImageIds.has(deterministicImgId) ? deterministicImgId : undefined);

      if (matchedExistingImgId) {
        uriByImageKey.set(imgKey, buildNoteImageUri(matchedExistingImgId));
        deduplicatedCount++;
      } else {
        try {
          const blob = await entry.readBlob();
          const storedId = await saveImageBlobForProfile(profile.id, blob, {
            imageId: deterministicImgId,
            fileName: entry.name,
            mimeType: inferImageMimeType(entry.name, blob.type),
            ...(cleanImgSourceId ? { driveFileId: cleanImgSourceId } : {}),
          });
          existingImageIds.add(storedId);
          if (cleanImgSourceId) {
            existingImageIdByDriveFileId.set(cleanImgSourceId, storedId);
          }
          uriByImageKey.set(imgKey, buildNoteImageUri(storedId));
          mediaImported++;
        } catch {
          skippedCount++;
          warnings.push(`Could not import image "${entry.relativePath}".`);
        }
      }

      if (i % 8 === 0) {
        report(
          `Importing media (${i + 1}/${keysToStore.length})…`,
          `Storing "${entry.name}"`,
          i + 1,
          keysToStore.length,
          30 + (i / Math.max(1, keysToStore.length)) * 35
        );
        await yieldToUi();
      }
    }

    // Pass 3: Rewrite image links, deduplicate, and collect notes to write
    const notesToPut: Note[] = [];
    const seenBatchContentNbKeys = new Set<string>();

    for (let i = 0; i < parsedCandidates.length; i++) {
      const { entry, folderPath, note } = parsedCandidates[i];
      const rewrittenContent =
        uriByImageKey.size > 0
          ? rewriteLocalImageLinks(note.content, folderPath, imageResolver.resolve, uriByImageKey)
          : note.content;

      const { cleanedText } = cleanNoteContentForDuplicateCheck(rewrittenContent);
      const contentHash = await sha256Hex(cleanedText || rewrittenContent);
      const nbKey = normalizeNotebookPathKey(note.notebook);
      const titleNbKey = `${nbKey}::${normalizeDuplicateTitle(note.title)}`;
      const contentNbKey = `${nbKey}::${contentHash}`;

      const cleanSourceId = entry.sourceFileId?.trim();
      const matchedBySourceId =
        Boolean(cleanSourceId) &&
        (existingDriveFileIds.has(cleanSourceId!) || existingIds.has(note.id));

      const alreadyExists = cleanSourceId
        ? matchedBySourceId
        : existingIds.has(note.id) ||
          (cleanedText.length > 0 &&
            (existingContentNbKeys.has(contentNbKey) || seenBatchContentNbKeys.has(contentNbKey))) ||
          (isReimport && existingTitleNbKeys.has(titleNbKey));

      if (alreadyExists) {
        deduplicatedCount++;
      } else {
        const finalNote: Note = {
          ...note,
          content: rewrittenContent,
          contentHash,
          driveFileId:
            cleanSourceId && entry.sourceProvider === 'gdrive' ? cleanSourceId : undefined,
          driveBackupFileId: undefined,
          lastBackedUpAt: undefined,
        };
        notesToPut.push(finalNote);
        existingIds.add(finalNote.id);
        if (cleanSourceId) {
          existingDriveFileIds.add(cleanSourceId);
        }
        existingTitleNbKeys.add(titleNbKey);
        if (cleanedText.length > 0) {
          existingContentNbKeys.add(contentNbKey);
          seenBatchContentNbKeys.add(contentNbKey);
        }
        notesImported++;
      }

      if (i % YIELD_INTERVAL === 0) {
        report(
          `Saving notes (${i + 1}/${parsedCandidates.length})…`,
          `Processing "${entry.name}"`,
          i + 1,
          parsedCandidates.length,
          65 + (i / Math.max(1, parsedCandidates.length)) * 20
        );
        await yieldToUi();
      }
    }

    // Pass 4: Create photo notes for unreferenced standalone images so nothing is silently dropped
    for (const imgKey of standaloneImageKeys) {
      const uri = uriByImageKey.get(imgKey);
      const entry = imageEntryByKey.get(imgKey);
      if (!uri || !entry) continue;

      const folderPath = getFolderPath(normalizePath(entry.relativePath));
      const cleanImgSourceId = entry.sourceFileId?.trim();
      const photoNoteId = cleanImgSourceId
        ? `cld_img_${fnv1aHex(`${entry.sourceProvider || 'cloud'}-photonote:${cleanImgSourceId}`)}`
        : `fld_img_${fnv1aHex(`folder-photonote:${imgKey}`)}`;
      if (
        existingIds.has(photoNoteId) ||
        (cleanImgSourceId && existingDriveFileIds.has(cleanImgSourceId))
      ) {
        deduplicatedCount++;
        continue;
      }

      const photoTitle = stripExtension(entry.name);
      const photoContent = `![${entry.name}](${uri})`;
      const contentHash = await sha256Hex(photoContent);
      const nbKey = normalizeNotebookPathKey(folderPath);
      const titleNbKey = `${nbKey}::${normalizeDuplicateTitle(photoTitle)}`;

      if (!cleanImgSourceId && isReimport && existingTitleNbKeys.has(titleNbKey)) {
        deduplicatedCount++;
        continue;
      }

      const now = entry.lastModified || Date.now();
      const photoNote: Note = {
        id: photoNoteId,
        title: photoTitle,
        content: photoContent,
        notebook: folderPath,
        tags: ['photo'],
        pinned: false,
        trash: false,
        updatedAt: now,
        createdAt: now,
        rev: 1,
        contentHash,
        ...(cleanImgSourceId && entry.sourceProvider === 'gdrive'
          ? { driveFileId: cleanImgSourceId }
          : {}),
      };
      notesToPut.push(photoNote);
      existingIds.add(photoNoteId);
      if (cleanImgSourceId) existingDriveFileIds.add(cleanImgSourceId);
      existingTitleNbKeys.add(titleNbKey);
      photoNotesCreated++;
      notesImported++;
    }

    // Write notes into target vault IndexedDB in chunks
    if (notesToPut.length > 0) {
      const CHUNK = 50;
      for (let i = 0; i < notesToPut.length; i += CHUNK) {
        const slice = notesToPut.slice(i, i + CHUNK);
        const tx = db.transaction('notes', 'readwrite');
        for (const n of slice) {
          await tx.store.put(n);
        }
        await tx.done;
      }
    }

    // Merge notebooks preserving subfolder hierarchy
    const mergedNotebooks = [...existingNotebooks];
    let foldersImported = 0;
    const sortedDiscovered = Array.from(discoveredFolders).sort((a, b) => a.localeCompare(b));
    for (const folder of sortedDiscovered) {
      const key = normalizeNotebookPathKey(folder);
      if (!existingNotebookSet.has(key)) {
        existingNotebookSet.add(key);
        mergedNotebooks.push(folder);
        foldersImported++;
      }
    }

    const cfgTx = db.transaction('config', 'readwrite');
    await cfgTx.store.put(mergedNotebooks, 'customNotebooks');
    if (!isReimport) {
      await cfgTx.store.put(
        {
          target: 'local',
          syncMode: 'pull',
          autoSync: true,
          syncIntervalMinutes: 10,
          e2eeEnabled: false,
          profileSlug: profile.slug,
        } satisfies SyncConfig,
        'syncConfig'
      );
      await (
        cfgTx.store as unknown as { put: (val: unknown, key: string) => Promise<unknown> }
      ).put(true, 'vaultInitialized');
    }
    await cfgTx.done;

    if (!isReimport) {
      getOrCreateProfileE2eeSalt(profile.id);
      setBackgroundSyncPaused(true, profile.id);
    }

    const allFinalNotes = await db.getAll('notes');
    const activeNotes = allFinalNotes.filter(n => !n.trash);
    updateProfileNoteCount(profile.id, activeNotes.length);

    writeProfileQuickCache(profile.id, {
      notes: allFinalNotes,
      customNotebooks: mergedNotebooks,
      activeNoteId: activeNotes[0]?.id,
      openTabs: activeNotes[0]?.id ? [activeNotes[0].id] : [],
    });

    report(
      'Import complete',
      `Imported ${notesImported} note(s), ${foldersImported} folder(s), ${mediaImported} media file(s).`,
      notesToPut.length,
      notesToPut.length,
      100
    );

    return {
      profile,
      isReimport,
      notesImported,
      foldersImported,
      mediaImported,
      photoNotesCreated,
      deduplicatedCount,
      skippedCount,
      warnings,
      dbName: getProfileDbName(profile.id),
      backupPath: `${resolveBackupRootFolderName()}/${profile.slug}/`,
    };
  } finally {
    closeProfileDatabase(db);
  }
}
