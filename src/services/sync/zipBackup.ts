import JSZip from 'jszip';
import { Note, ProfileColorValue, SyncProgress, VaultProfile } from '../../types/note';
import { parseMarkdownToNote } from './markdownParser';
import {
  buildNoteImageUri,
  getAllImagesForProfile,
  inferImageMimeType,
  isSupportedImageFile,
  saveImageBlob,
  saveImageBlobForProfile,
  SUPPORTED_IMAGE_EXT_RE,
} from '../storage/imageStore';
import {
  collectReferencedLocalImages,
  createLocalImageResolver,
  LocalImageCandidate,
  rewriteLocalImageLinks,
} from '../storage/imageLinkRewriter';
import {
  closeProfileDatabase,
  openProfileDatabase,
} from '../localVault';
import {
  createProfileRecord,
  getActiveProfile,
  getActiveProfileId,
  listProfiles,
  updateProfileNoteCount,
} from '../profileManager';
import { setBackgroundSyncPaused } from './syncGuardrails';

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
    .some(seg => seg.trim().toLowerCase() === '_resources' || seg.trim().toLowerCase() === 'images');
}

function sanitizeFilename(name: string): string {
  return (name || '').replace(/[/\\?%*:|"<>]/g, '_').trim() || 'Untitled';
}

function formatNoteFrontmatter(note: Note): string {
  const esc = (s: string) => (s || '').replace(/"/g, '\\"');
  const tagsList = (note.tags || []).map(t => `"${esc(t)}"`).join(', ');
  return [
    '---',
    `id: "${esc(note.id)}"`,
    `title: "${esc(note.title)}"`,
    `notebook: "${esc(note.notebook || '')}"`,
    `tags: [${tagsList}]`,
    `pinned: ${Boolean(note.pinned)}`,
    `trash: ${Boolean(note.trash)}`,
    `updatedAt: ${note.updatedAt || Date.now()}`,
    `rev: ${note.rev || 1}`,
    '---',
    '',
    '',
  ].join('\n');
}

// ---------------------------------------------------------------------------
// EXPORTS: Single Profile Vault & All Profiles Backup
// ---------------------------------------------------------------------------

/**
 * Exports a single profile vault to a .zip archive, including notes organized into
 * subfolders by notebook, images, and manifest.json.
 */
export async function exportProfileVaultZip(
  profile: VaultProfile,
  notesOverride?: Note[],
  options?: { onProgress?: (progress: SyncProgress) => void }
): Promise<Blob> {
  const zip = new JSZip();
  const folderSlug = profile.slug || 'vault';
  const folder = zip.folder(folderSlug) || zip;

  let notes: Note[] = notesOverride || [];
  if (!notesOverride) {
    const db = await openProfileDatabase(profile.id);
    try {
      notes = await db.getAll('notes');
    } finally {
      closeProfileDatabase(db);
    }
  }

  const activeNotes = notes.filter(n => !n.trash);

  // Write manifest.json
  const manifest = {
    profileId: profile.id,
    profileSlug: profile.slug,
    profileName: profile.name,
    color: profile.color,
    exportedAt: Date.now(),
    noteCount: activeNotes.length,
    totalNotes: notes.length,
    files: notes.map(n => ({
      id: n.id,
      title: n.title,
      notebook: n.notebook,
      updatedAt: n.updatedAt,
      rev: n.rev,
      pinned: n.pinned,
      trash: n.trash,
      tags: n.tags,
    })),
  };
  folder.file('manifest.json', JSON.stringify(manifest, null, 2));

  // Write notes organized by notebook
  for (let i = 0; i < notes.length; i++) {
    const note = notes[i];
    const cleanTitle = sanitizeFilename(note.title);
    const nbPath = note.notebook ? note.notebook.replace(/^\/+|\/+$/g, '') + '/' : '';
    const notePath = `${nbPath}${cleanTitle}.md`;
    const frontmatter = formatNoteFrontmatter(note);
    folder.file(notePath, frontmatter + (note.content || ''));

    if (i % YIELD_INTERVAL === 0 && options?.onProgress) {
      options.onProgress({
        active: true,
        phase: 'uploading',
        stage: `Packing notes (${i + 1}/${notes.length})…`,
        current: i + 1,
        total: notes.length,
        percentage: Math.round(((i + 1) / Math.max(1, notes.length)) * 70),
        message: `Packing "${note.title}" into ${folderSlug}.zip`,
      });
      await yieldToUi();
    }
  }

  // Write images for this profile
  try {
    const images = await getAllImagesForProfile(profile.id);
    if (images.length > 0) {
      const imgFolder = folder.folder('images');
      for (const img of images) {
        const ext = img.mimeType ? img.mimeType.split('/')[1] || 'png' : 'png';
        const cleanExt = ext.replace(/^jpeg$/, 'jpg').replace(/[^a-z0-9]/gi, '') || 'png';
        const filename = img.fileName || `${img.id}.${cleanExt}`;
        imgFolder?.file(filename, img.blob);
      }
    }
  } catch (err) {
    console.warn(`Could not export stored images for profile ${profile.id}:`, err);
  }

  return await zip.generateAsync(
    {
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    },
    meta => {
      options?.onProgress?.({
        active: true,
        phase: 'uploading',
        stage: 'Compressing archive…',
        current: Math.round(meta.percent),
        total: 100,
        percentage: Math.round(70 + (meta.percent * 0.3)),
        message: `Compressing ${folderSlug}.zip: ${Math.round(meta.percent)}%`,
      });
    }
  );
}

/**
 * Backward-compatible single active-vault export
 */
export async function exportVaultZip(notes: Note[]): Promise<Blob> {
  const profile = getActiveProfile();
  return exportProfileVaultZip(profile, notes);
}

/**
 * Export active profile vault (convenience alias)
 */
export async function exportActiveVaultZip(
  profile: VaultProfile,
  notes: Note[],
  options?: { onProgress?: (p: SyncProgress) => void }
): Promise<Blob> {
  return exportProfileVaultZip(profile, notes, options);
}

/**
 * Exports ALL registered vault profiles into a single NoteNotes_Backup.zip matching
 * the Google Drive cloud hierarchy:
 * - NoteNotes_Backup/profiles.json
 * - NoteNotes_Backup/<profile.slug>/manifest.json
 * - NoteNotes_Backup/<profile.slug>/<notebook>/<note>.md
 * - NoteNotes_Backup/<profile.slug>/images/<imgFile>
 */
export async function exportAllProfilesZip(
  onProgress?: (progress: SyncProgress) => void
): Promise<Blob> {
  const profiles = listProfiles();
  const zip = new JSZip();
  const rootFolder = zip.folder('NoteNotes_Backup') || zip;

  // 1. Write NoteNotes_Backup/profiles.json
  const profilesManifest = {
    version: 1,
    app: 'NoteNotes',
    exportedAt: Date.now(),
    totalProfiles: profiles.length,
    profiles: profiles.map(p => ({
      id: p.id,
      slug: p.slug,
      name: p.name,
      color: p.color,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt,
      noteCount: p.noteCount,
      pinHash: p.pinHash,
    })),
  };
  rootFolder.file('profiles.json', JSON.stringify(profilesManifest, null, 2));

  // 2. Iterate each profile
  for (let pIdx = 0; pIdx < profiles.length; pIdx++) {
    const profile = profiles[pIdx];
    const pFolder = rootFolder.folder(profile.slug) || rootFolder;

    onProgress?.({
      active: true,
      phase: 'uploading',
      stage: `Exporting vault profile "${profile.name}" (${pIdx + 1}/${profiles.length})…`,
      current: pIdx + 1,
      total: profiles.length,
      percentage: Math.round(((pIdx) / profiles.length) * 75),
      message: `Reading database for "${profile.name}" (${profile.slug})…`,
    });
    await yieldToUi();

    let notes: Note[] = [];
    let customNotebooks: string[] = [];

    const db = await openProfileDatabase(profile.id);
    try {
      const [allNotes, storedNotebooks] = await Promise.all([
        db.getAll('notes'),
        db.get('config', 'customNotebooks') as Promise<string[] | undefined>,
      ]);
      notes = allNotes || [];
      if (Array.isArray(storedNotebooks)) {
        customNotebooks = storedNotebooks;
      }
    } finally {
      closeProfileDatabase(db);
    }

    const activeNotes = notes.filter(n => !n.trash);

    // Write <profile.slug>/manifest.json
    const manifest = {
      profileId: profile.id,
      profileSlug: profile.slug,
      profileName: profile.name,
      color: profile.color,
      exportedAt: Date.now(),
      noteCount: activeNotes.length,
      totalNotes: notes.length,
      customNotebooks,
      files: notes.map(n => ({
        id: n.id,
        title: n.title,
        notebook: n.notebook,
        updatedAt: n.updatedAt,
        rev: n.rev,
        pinned: n.pinned,
        trash: n.trash,
        tags: n.tags,
      })),
    };
    pFolder.file('manifest.json', JSON.stringify(manifest, null, 2));

    // Write notes
    for (const note of notes) {
      const cleanTitle = sanitizeFilename(note.title);
      const nbPath = note.notebook ? note.notebook.replace(/^\/+|\/+$/g, '') + '/' : '';
      const notePath = `${nbPath}${cleanTitle}.md`;
      const frontmatter = formatNoteFrontmatter(note);
      pFolder.file(notePath, frontmatter + (note.content || ''));
    }

    // Write images
    try {
      const images = await getAllImagesForProfile(profile.id);
      if (images.length > 0) {
        const imgFolder = pFolder.folder('images');
        for (const img of images) {
          const ext = img.mimeType ? img.mimeType.split('/')[1] || 'png' : 'png';
          const cleanExt = ext.replace(/^jpeg$/, 'jpg').replace(/[^a-z0-9]/gi, '') || 'png';
          const filename = img.fileName || `${img.id}.${cleanExt}`;
          imgFolder?.file(filename, img.blob);
        }
      }
    } catch (err) {
      console.warn(`Could not export stored images for profile ${profile.id}:`, err);
    }
  }

  // 3. Compress into .zip
  return await zip.generateAsync(
    {
      type: 'blob',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    },
    meta => {
      onProgress?.({
        active: true,
        phase: 'uploading',
        stage: 'Compressing NoteNotes_Backup.zip…',
        current: Math.round(meta.percent),
        total: 100,
        percentage: Math.round(75 + (meta.percent * 0.25)),
        message: `Compressing all profiles: ${Math.round(meta.percent)}%`,
      });
    }
  );
}

// ---------------------------------------------------------------------------
// IMPORTS: Detection, Multi-Profile Restore & Single-Vault Import
// ---------------------------------------------------------------------------

export interface ZipBackupTypeInfo {
  isMultiProfile: boolean;
  rootPrefix: string; // e.g. "NoteNotes_Backup/" or ""
  profilesJsonEntryKey?: string;
  manifestEntries: { slug: string; path: string }[];
}

export function detectZipBackupType(loadedZip: JSZip): ZipBackupTypeInfo {
  const allKeys = Object.keys(loadedZip.files).map(k => normalizeZipPath(k));

  // Check for profiles.json
  const profilesKey = allKeys.find(k => /(?:^|\/)profiles\.json$/i.test(k));
  if (profilesKey) {
    const idx = profilesKey.lastIndexOf('profiles.json');
    const rootPrefix = idx > 0 ? profilesKey.slice(0, idx) : '';
    return {
      isMultiProfile: true,
      rootPrefix,
      profilesJsonEntryKey: profilesKey,
      manifestEntries: [],
    };
  }

  // Check for manifest.json files in subdirectories
  const manifestKeys = allKeys.filter(
    k => /(?:^|\/)manifest\.json$/i.test(k) && !isIgnoredZipPath(k)
  );

  if (manifestKeys.length > 0) {
    const manifests = manifestKeys.map(k => {
      const parts = k.split('/');
      // e.g. "NoteNotes_Backup/main/manifest.json" -> slug: "main"
      // or "main/manifest.json" -> slug: "main"
      const slug = parts.length >= 2 ? parts[parts.length - 2] : '';
      return { slug, path: k };
    }).filter(m => Boolean(m.slug));

    // If there are multiple manifests or any manifest nested under NoteNotes_Backup
    const hasNoteNotesRoot = allKeys.some(k => k.startsWith('notenotes_backup/'));
    if (manifests.length >= 2 || hasNoteNotesRoot) {
      const rootPrefix = hasNoteNotesRoot ? 'NoteNotes_Backup/' : '';
      return {
        isMultiProfile: true,
        rootPrefix,
        manifestEntries: manifests,
      };
    }
  }

  return {
    isMultiProfile: false,
    rootPrefix: '',
    manifestEntries: [],
  };
}

export interface MultiProfileImportResult {
  isMultiProfile: true;
  restoredProfiles: VaultProfile[];
  totalNotes: number;
  totalImages: number;
  summary: string;
}

export interface SmartZipImportResult {
  isMultiProfile: boolean;
  multiResult?: MultiProfileImportResult;
  singleNotes?: Note[];
  summary: string;
}

interface BackupProfileEntry {
  id?: string;
  slug: string;
  name?: string;
  color?: ProfileColorValue;
  pinHash?: string;
  noteCount?: number;
}

/**
 * Restores all profiles from a multi-profile NoteNotes_Backup.zip archive:
 * - Detects or recreates profiles in profile registry.
 * - Sets `syncPaused = true` by default on all restored profiles for absolute safety.
 * - Restores notes and images into each profile's isolated IndexedDB database.
 */
export async function importAllProfilesZip(
  fileOrZip: File | JSZip,
  onProgress?: (progress: SyncProgress) => void
): Promise<MultiProfileImportResult> {
  let loadedZip: JSZip;
  if (fileOrZip instanceof JSZip) {
    loadedZip = fileOrZip;
  } else {
    onProgress?.({
      active: true,
      phase: 'scanning',
      stage: 'Unpacking archive…',
      current: 0,
      total: 0,
      percentage: 5,
      message: `Unpacking archive "${fileOrZip.name}"…`,
    });
    await yieldToUi();

    try {
      loadedZip = await new JSZip().loadAsync(fileOrZip);
    } catch (err) {
      const reason = err instanceof Error ? err.message : 'Invalid or corrupt ZIP archive';
      throw new Error(`Could not unpack "${fileOrZip.name}": ${reason}`);
    }
  }

  const typeInfo = detectZipBackupType(loadedZip);
  const rootPrefix = typeInfo.rootPrefix.toLowerCase();

  // 1. Gather profile specifications from profiles.json or manifests
  const backupProfiles: BackupProfileEntry[] = [];

  if (typeInfo.profilesJsonEntryKey) {
    try {
      const rawText = await loadedZip.file(typeInfo.profilesJsonEntryKey)?.async('text');
      if (rawText) {
        const parsed = JSON.parse(rawText) as { profiles?: BackupProfileEntry[] };
        if (Array.isArray(parsed.profiles)) {
          backupProfiles.push(...parsed.profiles);
        }
      }
    } catch (err) {
      console.warn('Could not parse profiles.json in backup:', err);
    }
  }

  // If profiles.json wasn't present or yielded 0 profiles, discover from directories
  if (backupProfiles.length === 0) {
    const discoveredSlugs = new Set<string>();
    for (const rawKey of Object.keys(loadedZip.files)) {
      const clean = normalizeZipPath(rawKey);
      if (isIgnoredZipPath(clean)) continue;
      const stripped = rootPrefix && clean.toLowerCase().startsWith(rootPrefix)
        ? clean.slice(rootPrefix.length)
        : clean;
      const segs = stripped.split('/');
      if (segs.length >= 2) {
        discoveredSlugs.add(segs[0]);
      }
    }

    for (const slug of discoveredSlugs) {
      // Check if manifest exists
      const manifestPath = `${rootPrefix}${slug}/manifest.json`;
      const manifestEntry = Object.entries(loadedZip.files).find(
        ([k]) => normalizeZipPath(k).toLowerCase() === manifestPath.toLowerCase()
      )?.[1];

      let name = slug;
      let color: ProfileColorValue = 'cyan';
      if (manifestEntry) {
        try {
          const mText = await manifestEntry.async('text');
          const mJson = JSON.parse(mText) as { profileName?: string; color?: ProfileColorValue };
          if (mJson.profileName) name = mJson.profileName;
          if (mJson.color) color = mJson.color;
        } catch {
          // Ignore manifest parse errors
        }
      }

      backupProfiles.push({
        slug,
        name,
        color,
      });
    }
  }

  if (backupProfiles.length === 0) {
    throw new Error('No profile vaults were detected inside this backup archive.');
  }

  const existingProfiles = listProfiles();
  const restoredProfiles: VaultProfile[] = [];
  let totalNotesRestored = 0;
  let totalImagesRestored = 0;

  // 2. Restore each profile
  for (let pIdx = 0; pIdx < backupProfiles.length; pIdx++) {
    const bp = backupProfiles[pIdx];
    const cleanSlug = (bp.slug || bp.name || `vault-${pIdx}`).trim();

    onProgress?.({
      active: true,
      phase: 'importing',
      stage: `Restoring vault "${bp.name || cleanSlug}" (${pIdx + 1}/${backupProfiles.length})…`,
      current: pIdx + 1,
      total: backupProfiles.length,
      percentage: Math.round(10 + ((pIdx / backupProfiles.length) * 80)),
      message: `Restoring profile ${cleanSlug}…`,
    });
    await yieldToUi();

    // Match existing profile or create a fresh local profile record
    let targetProfile = existingProfiles.find(
      p => (bp.id && p.id === bp.id) || p.slug.toLowerCase() === cleanSlug.toLowerCase()
    );

    if (!targetProfile) {
      targetProfile = createProfileRecord({
        name: bp.name || cleanSlug,
        slug: cleanSlug,
        color: bp.color || 'emerald',
        pinHash: bp.pinHash,
      });
    }

    // Crucial safety rule: pause sync by default to prevent unwanted remote overwrites
    setBackgroundSyncPaused(true, targetProfile.id);

    // Collect all entries belonging to this profile folder
    const profileFolderPrefix = `${rootPrefix}${cleanSlug.toLowerCase()}/`;
    const profileEntries = Object.entries(loadedZip.files).filter(([rawPath, entry]) => {
      if (entry.dir) return false;
      const clean = normalizeZipPath(rawPath);
      if (isIgnoredZipPath(clean)) return false;
      const lower = clean.toLowerCase();
      return lower.startsWith(profileFolderPrefix);
    });

    // Subdivide entries into images, notes, and manifest
    interface ProfileImageCandidate extends LocalImageCandidate {
      entry: JSZip.JSZipObject;
      isInsideResources: boolean;
      lastModified: number;
    }

    const imageCandidates: ProfileImageCandidate[] = [];
    const noteEntries: { path: string; relativeSubfolder: string; fileName: string; entry: JSZip.JSZipObject }[] = [];
    let customNotebooks: string[] = [];

    for (const [rawPath, entry] of profileEntries) {
      const clean = normalizeZipPath(rawPath);
      // Strip profile folder prefix to get relative path within this vault
      const relativeInsideVault = clean.slice(profileFolderPrefix.length);
      const segs = relativeInsideVault.split('/');
      const fileName = segs.pop() || relativeInsideVault;
      const relativeSubfolder = segs.join('/');
      const lowerFile = fileName.toLowerCase();

      if (lowerFile === 'manifest.json') {
        try {
          const mText = await entry.async('text');
          const parsedM = JSON.parse(mText) as { customNotebooks?: string[] };
          if (Array.isArray(parsedM.customNotebooks)) {
            customNotebooks = parsedM.customNotebooks;
          }
        } catch {
          // Ignore
        }
        continue;
      }

      if (isSupportedImageFile(fileName)) {
        imageCandidates.push({
          key: relativeInsideVault,
          normalizedPath: relativeInsideVault,
          folderPath: relativeSubfolder,
          name: fileName,
          entry,
          isInsideResources: isResourceFolder(relativeSubfolder),
          lastModified: entry.date?.getTime() || Date.now(),
        });
      } else if (lowerFile.endsWith('.md') || lowerFile.endsWith('.markdown') || lowerFile.endsWith('.txt')) {
        noteEntries.push({
          path: relativeInsideVault,
          relativeSubfolder,
          fileName,
          entry,
        });
      }
    }

    // Process & store images for this profile
    const uriByKey = new Map<string, string>();
    const uriByName = new Map<string, string>();

    for (let i = 0; i < imageCandidates.length; i++) {
      const img = imageCandidates[i];
      try {
        const buf = await img.entry.async('arraybuffer');
        const mimeType = inferImageMimeType(img.name);
        const blob = new Blob([buf], { type: mimeType });

        // If the filename starts with img_ or gdrive_img_, preserve the exact ID
        let explicitId: string | undefined;
        const baseName = img.name.replace(SUPPORTED_IMAGE_EXT_RE, '').trim();
        if (baseName.startsWith('img_') || baseName.startsWith('gdrive_img_')) {
          explicitId = baseName;
        }

        const savedId = await saveImageBlobForProfile(targetProfile.id, blob, {
          imageId: explicitId,
          fileName: img.name,
          mimeType,
        });

        const uri = buildNoteImageUri(savedId);
        uriByKey.set(img.key, uri);
        uriByName.set(img.name.toLowerCase(), uri);
        totalImagesRestored++;
      } catch (err) {
        console.warn(`Failed to restore image ${img.name} for profile ${targetProfile.slug}:`, err);
      }
    }

    // Process notes for this profile
    const parsedNotes: Note[] = [];
    const resolver = createLocalImageResolver(imageCandidates);

    for (let i = 0; i < noteEntries.length; i++) {
      const item = noteEntries[i];
      const text = await item.entry.async('text');
      const fallbackTitle = item.fileName.replace(/\.(md|markdown|txt)$/i, '') || 'Untitled';
      const fallbackNotebook = item.relativeSubfolder || '';

      const note = parseMarkdownToNote(
        text,
        fallbackTitle,
        fallbackNotebook,
        targetProfile.slug,
        item.entry.date?.getTime() || Date.now(),
        {
          preserveNotebook: Boolean(item.relativeSubfolder),
          uniqueSeed: `${targetProfile.id}::${item.path}`,
        }
      );

      // Rewrite image links if note references images
      if (imageCandidates.length > 0) {
        const rewritten = rewriteLocalImageLinks(note.content, item.relativeSubfolder, resolver.resolve, uriByKey);
        if (rewritten !== note.content) {
          note.content = rewritten;
        }
      }

      parsedNotes.push(note);
    }

    // Write notes and config to the target profile's isolated database
    const db = await openProfileDatabase(targetProfile.id);
    try {
      const tx = db.transaction(['notes', 'config'], 'readwrite');
      const notesStore = tx.objectStore('notes');
      await notesStore.clear();
      for (const note of parsedNotes) {
        await notesStore.put(note);
      }
      if (customNotebooks.length > 0) {
        await tx.objectStore('config').put(customNotebooks, 'customNotebooks');
      }
      await (tx.objectStore('config') as unknown as { put: (v: unknown, k: string) => Promise<unknown> }).put(
        true,
        'vaultInitialized'
      );
      await tx.done;
    } finally {
      closeProfileDatabase(db);
    }

    const activeCount = parsedNotes.filter(n => !n.trash).length;
    updateProfileNoteCount(targetProfile.id, activeCount);
    totalNotesRestored += parsedNotes.length;
    restoredProfiles.push(targetProfile);
  }

  const profileNames = restoredProfiles.map(p => p.name).join(', ');
  const summary = `Restored ${restoredProfiles.length} vault profile(s) (${profileNames}) with ${totalNotesRestored} note(s) and ${totalImagesRestored} image(s). Cloud sync paused for safety.`;

  onProgress?.({
    active: false,
    phase: 'done',
    stage: 'Multi-profile restore complete',
    current: totalNotesRestored,
    total: totalNotesRestored,
    percentage: 100,
    message: summary,
  });

  return {
    isMultiProfile: true,
    restoredProfiles,
    totalNotes: totalNotesRestored,
    totalImages: totalImagesRestored,
    summary,
  };
}

/**
 * Standard single-vault import (preserves classic behavior)
 */
async function importSingleVaultZip(
  loadedZip: JSZip,
  file: File,
  onProgress?: (progress: SyncProgress) => void
): Promise<Note[]> {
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

    // Skip manifest.json and profiles.json
    if (lower === 'manifest.json' || lower === 'profiles.json') continue;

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

/**
 * Smart unified ZIP importer that automatically detects multi-profile vs single-profile archives:
 * - If multi-profile archive: restores all isolated profile vaults with sync paused.
 * - If single-profile archive: returns parsed notes for insertion into active vault.
 */
export async function smartImportZip(
  file: File,
  onProgress?: (progress: SyncProgress) => void
): Promise<SmartZipImportResult> {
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

  const detection = detectZipBackupType(loadedZip);

  if (detection.isMultiProfile) {
    const multiResult = await importAllProfilesZip(loadedZip, onProgress);
    return {
      isMultiProfile: true,
      multiResult,
      summary: multiResult.summary,
    };
  }

  const singleNotes = await importSingleVaultZip(loadedZip, file, onProgress);
  return {
    isMultiProfile: false,
    singleNotes,
    summary: `Imported ${singleNotes.length} note(s) from "${file.name}".`,
  };
}

/**
 * Primary importVaultZip: delegates through smart detection to guarantee that
 * both single-vault archives and multi-profile backups are handled seamlessly.
 */
export async function importVaultZip(
  file: File,
  onProgress?: (progress: SyncProgress) => void
): Promise<Note[]> {
  const result = await smartImportZip(file, onProgress);
  if (result.isMultiProfile) {
    // Read the active profile's notes from IndexedDB
    const activeDb = await openProfileDatabase(getActiveProfileId());
    try {
      return await activeDb.getAll('notes');
    } finally {
      closeProfileDatabase(activeDb);
    }
  }
  return result.singleNotes || [];
}
