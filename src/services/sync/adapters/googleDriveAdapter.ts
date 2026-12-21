import { DriveFolder, ImportSkippedItem, Note, SyncConfig, SyncProgress } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import {
  GDRIVE_EXPIRED_MESSAGE,
  getGoogleDriveAccessToken,
  isGoogleDriveTokenExpired,
  markGoogleDriveTokenExpired,
} from '../../auth/firebaseAuth';
import {
  getDefaultGoogleClientId,
  getGoogleDesktopClientSecret,
  getValidGoogleAccessToken,
  GOOGLE_DESKTOP_CLIENT_ID,
  GOOGLE_DESKTOP_CLIENT_SECRET,
  GOOGLE_WEB_CLIENT_ID,
  hasGoogleRefreshSession,
} from '../../auth/directOAuth';

export { GOOGLE_DESKTOP_CLIENT_ID, GOOGLE_DESKTOP_CLIENT_SECRET, GOOGLE_WEB_CLIENT_ID };
import { parseMarkdownToNote } from '../markdownParser';
import {
  buildNoteImageUri,
  inferImageMimeType,
  isSupportedImageFile,
  saveImageBlob,
  SUPPORTED_IMAGE_EXT_RE,
} from '../../storage/imageStore';
import {
  DEFAULT_ROOT_BACKUP_FOLDER,
  getActiveProfileId,
  listProfiles,
  resolveBackupRootFolderName,
  resolveProfileRemoteBasePath,
  resolveProfileSlugFromConfig,
} from '../../profileManager';
import { formatManifestBackupFilename, isNoteTrashed } from '../syncGuardrails';
import { isTrashedRemotePath, isTrashedRemotePayload } from '../syncManager';

interface DriveFileEntry {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
  parents?: string[];
  shortcutDetails?: {
    targetId?: string;
    targetMimeType?: string;
  };
}

export interface CloudImportResult {
  notes: Note[];
  folders: string[];
  failedCount?: number;
  scannedSubfoldersCount?: number;
  skippedItems?: ImportSkippedItem[];
}

export interface DriveBrowseFile {
  id: string;
  name: string;
  mimeType: string;
  modifiedTime?: string;
}

export interface DriveFolderContents {
  folders: DriveFolder[];
  files: DriveBrowseFile[];
}

export interface DriveFolderSearchResult {
  id: string;
  name: string;
  path: string;
  modifiedTime?: string;
}

export const DEFAULT_DRIVE_BACKUP_FOLDER = 'NoteNotes_Backup';
const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
const GDOC_MIME = 'application/vnd.google-apps.document';
const EXTRA_MARKDOWN_EXT_RE = /\.(markdown|mdown|mkd)$/i;
const FOLDER_QUERY_BATCH_SIZE = 15;
const DOWNLOAD_BATCH_SIZE = 5;
const DRIVE_BATCH_THROTTLE_MS = 80;
const MAX_SKIPPED_DETAILS = 150;

const sleep = (ms: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, ms));

export class DriveAuthExpiredError extends Error {
  readonly status = 401;
  readonly isDriveAuthExpired = true;

  constructor(message = GDRIVE_EXPIRED_MESSAGE) {
    super(message);
    this.name = 'DriveAuthExpiredError';
  }
}

export function isDriveAuthExpiredError(err: unknown): boolean {
  if (!err) return false;
  if (err instanceof DriveAuthExpiredError) return true;
  if ((err as { isDriveAuthExpired?: boolean; status?: number }).isDriveAuthExpired) return true;
  if ((err as { status?: number }).status === 401) return true;
  const msg = err instanceof Error ? err.message : String(err);
  return /session expired after 1 hour|token is invalid or expired \(401\)|Google Drive API error \(401\)|unauthorized/i.test(
    msg
  );
}

function resolveSyncProfileId(config?: SyncConfig): string {
  if (config?.profileSlug) {
    const match = listProfiles().find(p => p.slug === config.profileSlug);
    if (match) return match.id;
  }
  return getActiveProfileId();
}

async function resolveDriveTokenAsync(
  config?: SyncConfig,
  forceRefresh = false
): Promise<string | null> {
  const profileId = resolveSyncProfileId(config);
  if (hasGoogleRefreshSession(profileId)) {
    const resolvedClientId = getDefaultGoogleClientId();
    const fresh = await getValidGoogleAccessToken({
      profileId,
      forceRefresh,
      clientId: resolvedClientId,
      clientSecret: getGoogleDesktopClientSecret(resolvedClientId),
    });
    if (fresh?.trim()) {
      if (config) {
        config.gdriveAccessToken = fresh.trim();
      }
      return fresh.trim();
    }
  }

  if (!forceRefresh) {
    if (isGoogleDriveTokenExpired(profileId)) {
      return null;
    }
    const activeToken = getGoogleDriveAccessToken('backup', profileId);
    if (activeToken) {
      if (config) {
        config.gdriveAccessToken = activeToken;
      }
      return activeToken;
    }
    return config?.gdriveAccessToken?.trim() || null;
  }
  return null;
}

function isHiddenDotName(name: string): boolean {
  const trimmed = (name || '').trim();
  return trimmed.startsWith('.');
}

function isSupportedNoteEntry(name: string, mimeType: string): boolean {
  if (mimeType === FOLDER_MIME || mimeType === SHORTCUT_MIME) return false;
  const trimmed = (name || '').trim();
  // Skip hidden dot-files (e.g. .DS_Store, .obsidian files)
  if (trimmed.startsWith('.')) return false;
  const lower = trimmed.toLowerCase();
  // Match all files ending in .md (case-insensitive) regardless of mimeType
  // (covers text/markdown, text/x-markdown, text/plain, application/octet-stream, etc.)
  if (lower.endsWith('.md') || EXTRA_MARKDOWN_EXT_RE.test(trimmed)) return true;
  // Match native Google Docs
  if (mimeType === GDOC_MIME) return true;
  return false;
}

function isSupportedDriveImageEntry(name: string, mimeType: string): boolean {
  if (mimeType === FOLDER_MIME || mimeType === SHORTCUT_MIME) return false;
  if (isHiddenDotName(name)) return false;
  return isSupportedImageFile(name, mimeType);
}

async function fetchDriveWithRetry(
  url: string,
  token: string,
  buildInit?: () => RequestInit,
  attempt = 0,
  hasRetried401 = false
): Promise<Response> {
  let activeToken = token;
  if (attempt === 0 && !hasRetried401 && hasGoogleRefreshSession()) {
    const resolvedClientId = getDefaultGoogleClientId();
    const valid = await getValidGoogleAccessToken({
      fallbackToken: token,
      clientId: resolvedClientId,
      clientSecret: getGoogleDesktopClientSecret(resolvedClientId),
    }).catch(() => null);
    if (valid?.trim()) {
      activeToken = valid.trim();
    }
  }

  const customInit = buildInit ? buildInit() : {};
  const headers = new Headers(customInit.headers || {});
  headers.set('Authorization', `Bearer ${activeToken}`);

  const res = await fetch(url, {
    ...customInit,
    headers,
  });

  if (res.status === 401) {
    if (!hasRetried401 && hasGoogleRefreshSession()) {
      const resolvedClientId = getDefaultGoogleClientId();
      const refreshed = await getValidGoogleAccessToken({
        forceRefresh: true,
        clientId: resolvedClientId,
        clientSecret: getGoogleDesktopClientSecret(resolvedClientId),
      }).catch(() => null);
      if (refreshed?.trim()) {
        return fetchDriveWithRetry(url, refreshed.trim(), buildInit, attempt, true);
      }
    }
    markGoogleDriveTokenExpired();
    return res;
  }

  if ((res.status === 429 || res.status === 403 || res.status === 503) && attempt < 4) {
    // Do not sleep/retry on permanent OAuth scope insufficiency errors
    if (res.status === 403) {
      try {
        const bodyPreview = await res.clone().text();
        if (/insufficient|ACCESS_TOKEN_SCOPE_INSUFFICIENT/i.test(bodyPreview)) {
          return res;
        }
      } catch {
        // Proceed with backoff if body clone isn't readable
      }
    }
    // Exponential backoff with small jitter for Google Drive rate limits (429 / 403)
    const retryAfterHeader = res.headers.get('Retry-After');
    const retryAfterMs = retryAfterHeader && /^\d+$/.test(retryAfterHeader)
      ? parseInt(retryAfterHeader, 10) * 1000
      : 0;
    const backoffMs = Math.max(retryAfterMs, 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 200));
    await new Promise(resolve => setTimeout(resolve, backoffMs));
    return fetchDriveWithRetry(url, activeToken, buildInit, attempt + 1, hasRetried401);
  }

  return res;
}

async function downloadDriveNoteText(token: string, fileId: string, mimeType: string): Promise<string | null> {
  try {
    if (mimeType === GDOC_MIME) {
      const exportMdRes = await fetchDriveWithRetry(
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text%2Fmarkdown`,
        token
      );
      if (exportMdRes.ok) {
        return await exportMdRes.text();
      }
      // Fallback for legacy Docs formats that only allow text/plain export
      if (exportMdRes.status === 400) {
        const exportPlainRes = await fetchDriveWithRetry(
          `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}/export?mimeType=text%2Fplain`,
          token
        );
        return exportPlainRes.ok ? await exportPlainRes.text() : null;
      }
      return null;
    }

    const mediaRes = await fetchDriveWithRetry(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&acknowledgeAbuse=true&supportsAllDrives=true`,
      token
    );
    return mediaRes.ok ? await mediaRes.text() : null;
  } catch {
    return null;
  }
}

async function downloadDriveImageBlob(
  token: string,
  fileId: string,
  fileName: string,
  mimeType?: string
): Promise<Blob | null> {
  try {
    const res = await fetchDriveWithRetry(
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media&acknowledgeAbuse=true&supportsAllDrives=true`,
      token
    );
    if (!res.ok) return null;
    const rawBlob = await res.blob();
    const resolvedMime = inferImageMimeType(fileName, rawBlob.type || mimeType);
    return rawBlob.type === resolvedMime ? rawBlob : new Blob([rawBlob], { type: resolvedMime });
  } catch {
    return null;
  }
}

interface DiscoveredDriveImage {
  id: string;
  name: string;
  mimeType: string;
  notebook: string;
  modifiedTime?: string;
}

function safeDecodeURIComponent(val: string): string {
  try {
    return decodeURIComponent(val);
  } catch {
    return val;
  }
}

function stripMarkdownLinkTarget(rawTarget: string): { path: string; titleSuffix: string } {
  const trimmed = rawTarget.trim();
  if (trimmed.startsWith('<')) {
    const closeIdx = trimmed.indexOf('>');
    if (closeIdx > 1) {
      return {
        path: trimmed.slice(1, closeIdx).trim(),
        titleSuffix: trimmed.slice(closeIdx + 1),
      };
    }
  }
  const titleMatch = trimmed.match(/^(\S+)(\s+["'(].*)$/);
  if (titleMatch) {
    return { path: titleMatch[1], titleSuffix: titleMatch[2] };
  }
  return { path: trimmed, titleSuffix: '' };
}

function isExternalOrEmbeddedImageRef(ref: string): boolean {
  const lower = ref.trim().toLowerCase();
  return (
    !lower ||
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('data:') ||
    lower.startsWith('blob:') ||
    lower.startsWith('notenotes-img://') ||
    lower.startsWith('#')
  );
}

function resolveRelativeDrivePath(baseFolder: string, rawRef: string): string {
  const withoutHashQuery = rawRef.split(/[?#]/)[0].trim();
  const decoded = safeDecodeURIComponent(withoutHashQuery).replace(/\\/g, '/');
  const baseParts = decoded.startsWith('/')
    ? []
    : baseFolder
        .replace(/\\/g, '/')
        .split('/')
        .map(s => s.trim())
        .filter(Boolean);

  const refParts = decoded
    .replace(/^\/+/, '')
    .split('/')
    .map(s => s.trim())
    .filter(Boolean);

  const stack = [...baseParts];
  for (const part of refParts) {
    if (part === '.') continue;
    if (part === '..') {
      if (stack.length > 0) stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/').toLowerCase();
}

function createDriveImageResolver(images: DiscoveredDriveImage[], rootNotebookLabel: string) {
  const byFullPath = new Map<string, DiscoveredDriveImage>();
  const byFileName = new Map<string, DiscoveredDriveImage[]>();

  for (const img of images) {
    const fullKey = `${img.notebook}/${img.name}`.replace(/\\/g, '/').toLowerCase();
    if (!byFullPath.has(fullKey)) {
      byFullPath.set(fullKey, img);
    }
    const lowerName = img.name.trim().toLowerCase();
    const list = byFileName.get(lowerName);
    if (list) list.push(img);
    else byFileName.set(lowerName, [img]);
  }

  const resolve = (noteNotebook: string, rawRef: string): DiscoveredDriveImage | null => {
    if (isExternalOrEmbeddedImageRef(rawRef)) return null;
    const withoutHashQuery = rawRef.split(/[?#]/)[0].trim();
    const decoded = safeDecodeURIComponent(withoutHashQuery).replace(/\\/g, '/').trim();
    if (!decoded) return null;

    // 1. Exact path relative to the note's folder
    const relativeToNote = resolveRelativeDrivePath(noteNotebook, decoded);
    if (byFullPath.has(relativeToNote)) {
      return byFullPath.get(relativeToNote)!;
    }

    // 2. Path relative to root notebook label (for root-anchored /assets/img.png)
    if (decoded.startsWith('/')) {
      const relativeToRoot = resolveRelativeDrivePath(rootNotebookLabel, decoded.slice(1));
      if (byFullPath.has(relativeToRoot)) {
        return byFullPath.get(relativeToRoot)!;
      }
    }

    // 3. Suffix match on normalized relative path (e.g. attachments/foo.png)
    const cleanSuffix = decoded.replace(/^(?:\.?\/)+/, '').toLowerCase();
    if (cleanSuffix.includes('/')) {
      const suffixNeedle = `/${cleanSuffix}`;
      const notePrefix = `${noteNotebook.toLowerCase()}/`;
      let bestMatch: DiscoveredDriveImage | null = null;
      for (const [fullKey, img] of byFullPath.entries()) {
        if (fullKey.endsWith(suffixNeedle) || fullKey === cleanSuffix) {
          if (fullKey.startsWith(notePrefix)) return img;
          if (!bestMatch) bestMatch = img;
        }
      }
      if (bestMatch) return bestMatch;
    }

    // 4. Filename fallback (preferring same folder, then descendant folder, then tree)
    const baseName = (decoded.split('/').pop() || '').trim().toLowerCase();
    if (!baseName) return null;
    const candidates = byFileName.get(baseName);
    if (!candidates || candidates.length === 0) return null;

    const noteLower = noteNotebook.toLowerCase();
    const sameFolder = candidates.find(c => c.notebook.toLowerCase() === noteLower);
    if (sameFolder) return sameFolder;

    const descendant = candidates.find(c => c.notebook.toLowerCase().startsWith(`${noteLower}/`));
    if (descendant) return descendant;

    return candidates[0];
  };

  return { resolve };
}

const MD_IMAGE_REF_RE = /!\[([^\]]*)\]\(([^)\n]+)\)/g;
const HTML_IMG_SRC_RE = /(<img\b[^>]*\bsrc\s*=\s*)(?:"([^"]*)"|'([^']*)'|([^\s>]+))([^>]*>)/gi;
const WIKI_IMAGE_EMBED_RE = /!\[\[([^\]|\n]+)(?:\|([^\]]*))?\]\]/g;

function collectReferencedDriveImages(
  content: string,
  noteNotebook: string,
  resolveImg: (nb: string, ref: string) => DiscoveredDriveImage | null,
  referencedIds: Set<string>
): void {
  for (const match of content.matchAll(MD_IMAGE_REF_RE)) {
    const { path } = stripMarkdownLinkTarget(match[2] || '');
    const resolved = resolveImg(noteNotebook, path);
    if (resolved) referencedIds.add(resolved.id);
  }
  for (const match of content.matchAll(HTML_IMG_SRC_RE)) {
    const rawUrl = match[2] ?? match[3] ?? match[4] ?? '';
    const resolved = resolveImg(noteNotebook, rawUrl);
    if (resolved) referencedIds.add(resolved.id);
  }
  for (const match of content.matchAll(WIKI_IMAGE_EMBED_RE)) {
    const rawPath = (match[1] || '').trim();
    const resolved = resolveImg(noteNotebook, rawPath);
    if (resolved) referencedIds.add(resolved.id);
  }
}

function rewriteDriveImageLinks(
  content: string,
  noteNotebook: string,
  resolveImg: (nb: string, ref: string) => DiscoveredDriveImage | null,
  uriByDriveId: Map<string, string>
): string {
  let next = content.replace(MD_IMAGE_REF_RE, (full, alt, target) => {
    const { path, titleSuffix } = stripMarkdownLinkTarget(target);
    const resolved = resolveImg(noteNotebook, path);
    const uri = resolved ? uriByDriveId.get(resolved.id) : undefined;
    if (!uri) return full;
    return `![${alt}](${uri}${titleSuffix})`;
  });

  next = next.replace(HTML_IMG_SRC_RE, (full, prefix, dq, sq, bare, suffix) => {
    const rawUrl = dq ?? sq ?? bare ?? '';
    const resolved = resolveImg(noteNotebook, rawUrl);
    const uri = resolved ? uriByDriveId.get(resolved.id) : undefined;
    if (!uri) return full;
    const quote = dq !== undefined ? '"' : sq !== undefined ? "'" : '"';
    return `${prefix}${quote}${uri}${quote}${suffix}`;
  });

  next = next.replace(WIKI_IMAGE_EMBED_RE, (full, rawTarget, aliasOrWidth) => {
    const resolved = resolveImg(noteNotebook, (rawTarget || '').trim());
    const uri = resolved ? uriByDriveId.get(resolved.id) : undefined;
    if (!uri) return full;
    const cleanAlt =
      aliasOrWidth && !/^\d+(?:x\d+)?$/i.test(aliasOrWidth.trim())
        ? aliasOrWidth.trim()
        : resolved!.name;
    return `![${cleanAlt}](${uri})`;
  });

  return next;
}

async function fetchDriveFilesPaginated(token: string, q: string): Promise<DriveFileEntry[]> {
  const entries: DriveFileEntry[] = [];
  let pageToken: string | undefined;

  do {
    const params = new URLSearchParams({
      q,
      fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,parents,shortcutDetails)',
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const res = await fetchDriveWithRetry(
      `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
      token
    );

    if (res.status === 401) {
      markGoogleDriveTokenExpired();
      throw new DriveAuthExpiredError();
    }

    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(`Google Drive API error (${res.status}): ${errorText}`);
    }

    const data = await res.json();
    if (Array.isArray(data.files)) {
      entries.push(...data.files);
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return entries;
}

async function resolveCanonicalDriveRootId(token: string): Promise<string> {
  try {
    const res = await fetchDriveWithRetry(
      'https://www.googleapis.com/drive/v3/files/root?fields=id&supportsAllDrives=true',
      token
    );
    if (res.ok) {
      const data = await res.json();
      if (typeof data.id === 'string' && data.id.trim()) {
        return data.id;
      }
    }
  } catch {
    // Fallback to literal 'root'
  }
  return 'root';
}

export async function listDriveFolderContents(
  token: string,
  parentId = 'root'
): Promise<DriveFolderContents> {
  const isSharedRoot = parentId === '__shared__';
  const q = isSharedRoot
    ? `sharedWithMe = true and trashed = false`
    : `'${parentId.replace(/'/g, "\\'")}' in parents and trashed = false`;

  const entries = await fetchDriveFilesPaginated(token, q);

  const folders: DriveFolder[] = [];
  const files: DriveBrowseFile[] = [];
  const seenFolderIds = new Set<string>();
  const seenFileIds = new Set<string>();

  for (const entry of entries) {
    if (isHiddenDotName(entry.name)) continue;

    const effectiveId =
      entry.mimeType === SHORTCUT_MIME && entry.shortcutDetails?.targetId
        ? entry.shortcutDetails.targetId
        : entry.id;
    const effectiveMime =
      entry.mimeType === SHORTCUT_MIME && entry.shortcutDetails?.targetMimeType
        ? entry.shortcutDetails.targetMimeType
        : entry.mimeType;

    if (effectiveMime === FOLDER_MIME) {
      if (seenFolderIds.has(effectiveId)) continue;
      seenFolderIds.add(effectiveId);
      folders.push({
        id: effectiveId,
        name: entry.name,
        modifiedTime: entry.modifiedTime,
      });
    } else if (isSupportedNoteEntry(entry.name, effectiveMime) || isSupportedDriveImageEntry(entry.name, effectiveMime)) {
      if (seenFileIds.has(effectiveId)) continue;
      seenFileIds.add(effectiveId);
      files.push({
        id: effectiveId,
        name: entry.name,
        mimeType: effectiveMime,
        modifiedTime: entry.modifiedTime,
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  files.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

  return { folders, files };
}

export async function listDriveFolders(token: string, parentId = 'root'): Promise<DriveFolder[]> {
  const { folders } = await listDriveFolderContents(token, parentId);
  return folders;
}

export async function listAllDriveFolders(
  token: string,
  searchQuery = ''
): Promise<DriveFolderSearchResult[]> {
  const [canonicalRootId, allFolders] = await Promise.all([
    resolveCanonicalDriveRootId(token),
    fetchDriveFilesPaginated(token, `mimeType = '${FOLDER_MIME}' and trashed = false`),
  ]);

  const byId = new Map<string, DriveFileEntry>();
  for (const f of allFolders) {
    if (!isHiddenDotName(f.name)) {
      byId.set(f.id, f);
    }
  }

  const pathCache = new Map<string, string>();
  const buildPath = (id: string, visited = new Set<string>()): string => {
    if (pathCache.has(id)) return pathCache.get(id)!;
    if (visited.has(id)) return '';
    visited.add(id);

    const entry = byId.get(id);
    if (!entry) return '';

    const parentId = entry.parents?.[0];
    if (!parentId || parentId === canonicalRootId || parentId === 'root') {
      const p = `My Drive/${entry.name}`;
      pathCache.set(id, p);
      return p;
    }

    const parentPath = byId.has(parentId) ? buildPath(parentId, visited) : 'Shared / Other';
    const full = parentPath ? `${parentPath}/${entry.name}` : entry.name;
    pathCache.set(id, full);
    return full;
  };

  const qLower = searchQuery.trim().toLowerCase();
  const results: DriveFolderSearchResult[] = [];

  for (const f of byId.values()) {
    const fullPath = buildPath(f.id) || f.name;
    if (!qLower || f.name.toLowerCase().includes(qLower) || fullPath.toLowerCase().includes(qLower)) {
      results.push({
        id: f.id,
        name: f.name,
        path: fullPath,
        modifiedTime: f.modifiedTime,
      });
    }
  }

  results.sort((a, b) => a.path.localeCompare(b.path, undefined, { sensitivity: 'base' }));
  return results;
}

export async function ensureNoteNotesDriveFolder(
  token: string,
  folderName = DEFAULT_DRIVE_BACKUP_FOLDER
): Promise<string> {
  const cleanRoot = folderName.trim().replace(/^\/+|\/+$/g, '') || DEFAULT_DRIVE_BACKUP_FOLDER;
  const q = `name = '${cleanRoot.replace(/'/g, "\\'")}' and 'root' in parents and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,parents)',
    pageSize: '100',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });

  const searchRes = await fetchDriveWithRetry(
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
    token
  );

  if (searchRes.status === 401) {
    markGoogleDriveTokenExpired();
    throw new DriveAuthExpiredError();
  }

  if (searchRes.ok) {
    const data = await searchRes.json();
    if (data.files && data.files.length > 0) {
      return data.files[0].id;
    }
  }

  const createRes = await fetchDriveWithRetry(
    'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id',
    token,
    () => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: cleanRoot,
        mimeType: FOLDER_MIME,
        parents: ['root'],
      }),
    })
  );

  if (createRes.status === 401) {
    markGoogleDriveTokenExpired();
    throw new DriveAuthExpiredError();
  }

  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new Error(`Could not create "${cleanRoot}" folder in Google Drive: ${errText || createRes.statusText}`);
  }

  const created = await createRes.json();
  return created.id;
}

async function ensureDriveChildFolder(
  token: string,
  parentId: string,
  folderName: string,
  createIfMissing = true
): Promise<string | null> {
  const cleanName = folderName.replace(/\//g, '-').trim() || 'Folder';
  const q = `'${parentId.replace(/'/g, "\\'")}' in parents and name = '${cleanName.replace(
    /'/g,
    "\\'"
  )}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'nextPageToken,files(id,name)',
    pageSize: '10',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });

  const searchRes = await fetchDriveWithRetry(
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
    token
  );
  if (searchRes.status === 401) {
    markGoogleDriveTokenExpired();
    throw new DriveAuthExpiredError();
  }
  if (searchRes.ok) {
    const data = await searchRes.json();
    if (data.files && data.files.length > 0) {
      return data.files[0].id as string;
    }
  }

  if (!createIfMissing) return null;

  const createRes = await fetchDriveWithRetry(
    'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id',
    token,
    () => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: cleanName,
        mimeType: FOLDER_MIME,
        parents: [parentId],
      }),
    })
  );

  if (createRes.status === 401) {
    markGoogleDriveTokenExpired();
    throw new DriveAuthExpiredError();
  }
  if (!createRes.ok) {
    const errText = await createRes.text().catch(() => '');
    throw new Error(`Failed to create Drive subfolder "${cleanName}" (${createRes.status}): ${errText}`);
  }
  const created = await createRes.json();
  return created.id as string;
}

/**
 * Resolves or creates the strict profile-isolated backup subfolder `<rootFolderName>/<profileSlug>/`
 * so different local vaults never bleed into each other on Google Drive.
 */
export async function ensureProfileDriveBackupFolder(
  token: string,
  rootFolderName = DEFAULT_ROOT_BACKUP_FOLDER,
  profileSlug = 'main'
): Promise<{ rootFolderId: string; profileFolderId: string; fullPathLabel: string }> {
  const cleanRoot = (rootFolderName || DEFAULT_ROOT_BACKUP_FOLDER).trim().replace(/^\/+|\/+$/g, '') || DEFAULT_ROOT_BACKUP_FOLDER;
  const cleanSlug = (profileSlug || 'main').trim().replace(/^\/+|\/+$/g, '') || 'main';
  const rootParts = cleanRoot.split('/').map(s => s.trim()).filter(Boolean);

  let rootFolderId = await ensureNoteNotesDriveFolder(token, rootParts[0] || DEFAULT_ROOT_BACKUP_FOLDER);
  for (let i = 1; i < rootParts.length; i++) {
    rootFolderId = (await ensureDriveChildFolder(token, rootFolderId, rootParts[i], true))!;
  }

  const profileFolderId = (await ensureDriveChildFolder(token, rootFolderId, cleanSlug, true))!;
  return {
    rootFolderId,
    profileFolderId,
    fullPathLabel: `${cleanRoot}/${cleanSlug}`,
  };
}

async function resolveProfileFolderIdForConfig(
  token: string,
  config: SyncConfig
): Promise<string> {
  const expectedKey = resolveProfileRemoteBasePath(config);
  if (config.driveBackupFolderId && config.driveBackupProfileKey === expectedKey) {
    return config.driveBackupFolderId;
  }
  const resolved = await ensureProfileDriveBackupFolder(
    token,
    resolveBackupRootFolderName(config),
    resolveProfileSlugFromConfig(config)
  );
  return resolved.profileFolderId;
}

async function resolveNestedDriveFolderId(
  token: string,
  baseFolderId: string,
  segments: string[],
  createIfMissing: boolean
): Promise<string | null> {
  let currentId: string | null = baseFolderId;
  for (const seg of segments) {
    if (!seg) continue;
    currentId = await ensureDriveChildFolder(token, currentId, seg, createIfMissing);
    if (!currentId) return null;
  }
  return currentId;
}

/**
 * Captures 100% of nested .md and Google Doc files inside a Google Drive folder tree:
 * 1. Fetches all non-trashed folders (`pageSize=1000` + `nextPageToken` loop) and Drive shortcuts.
 * 2. Builds the full parent-child tree in memory from `folderId` (resolving folder shortcuts and skipping dot-folders).
 * 3. Chunks collected folder IDs into batches of 15 and queries `( 'id1' in parents or ... ) and trashed = false`.
 * 4. Downloads note bodies in throttled batches of 5 with retry backoff on HTTP 429/403 rate limits.
 * 5. Keys notes by `driveFileId` + full `folderPath + filename` so same-named files in different subfolders never collide.
 */
export async function scanDriveDirectoryForImport(
  token: string,
  folderId = 'root',
  folderName = 'Google Drive',
  onProgress?: (progress: SyncProgress) => void
): Promise<CloudImportResult> {
  onProgress?.({
    active: true,
    phase: 'scanning',
    stage: 'Scanning folders…',
    current: 0,
    total: 0,
    percentage: 5,
    message: `Scanning Google Drive folder tree for "${folderName}"…`,
  });

  const skippedItems: ImportSkippedItem[] = [];
  const pushSkipped = (item: ImportSkippedItem) => {
    if (skippedItems.length < MAX_SKIPPED_DETAILS) {
      skippedItems.push(item);
    }
  };

  // Step 1: Resolve canonical root ID (if 'root') and fetch ALL non-trashed folders & shortcuts
  const isSharedRoot = folderId === '__shared__';
  const [canonicalRootId, allFolders, allShortcuts, sharedRootContents] = await Promise.all([
    folderId === 'root' ? resolveCanonicalDriveRootId(token) : Promise.resolve(folderId),
    fetchDriveFilesPaginated(token, `mimeType = '${FOLDER_MIME}' and trashed = false`),
    fetchDriveFilesPaginated(token, `mimeType = '${SHORTCUT_MIME}' and trashed = false`),
    isSharedRoot ? listDriveFolderContents(token, '__shared__') : Promise.resolve(null),
  ]);

  // Step 2: Build full parent-child tree in memory
  const childrenByParent = new Map<string, DriveFileEntry[]>();
  const appendChild = (parentId: string, entry: DriveFileEntry) => {
    const list = childrenByParent.get(parentId);
    if (list) {
      list.push(entry);
    } else {
      childrenByParent.set(parentId, [entry]);
    }
  };

  for (const folder of allFolders) {
    if (!Array.isArray(folder.parents)) continue;
    for (const parentId of folder.parents) {
      appendChild(parentId, folder);
    }
  }

  for (const shortcut of allShortcuts) {
    if (
      shortcut.shortcutDetails?.targetMimeType !== FOLDER_MIME ||
      !shortcut.shortcutDetails.targetId ||
      !Array.isArray(shortcut.parents)
    ) {
      continue;
    }
    for (const parentId of shortcut.parents) {
      appendChild(parentId, shortcut);
    }
  }

  const discoveredFolders = new Set<string>();
  const folderPathById = new Map<string, string>();
  const visitedFolderIds = new Set<string>();
  const rootNotebookLabel =
    folderId === 'root' ? 'Google Drive' : isSharedRoot ? 'Shared with me' : folderName;
  discoveredFolders.add(rootNotebookLabel);

  const queue: { id: string; notebookPath: string }[] = isSharedRoot
    ? (sharedRootContents?.folders || []).map((f) => {
        const clean = f.name.replace(/\//g, '-').trim() || 'Shared Folder';
        const path = `${rootNotebookLabel}/${clean}`;
        discoveredFolders.add(path);
        return { id: f.id, notebookPath: path };
      })
    : [{ id: canonicalRootId, notebookPath: rootNotebookLabel }];

  if (folderId === 'root' && canonicalRootId !== 'root') {
    queue.push({ id: 'root', notebookPath: rootNotebookLabel });
  }

  while (queue.length > 0 && visitedFolderIds.size < 10000) {
    const current = queue.shift()!;
    if (visitedFolderIds.has(current.id)) continue;
    visitedFolderIds.add(current.id);
    folderPathById.set(current.id, current.notebookPath);

    const childEntries = childrenByParent.get(current.id) || [];
    for (const entry of childEntries) {
      const isFolderShortcut =
        entry.mimeType === SHORTCUT_MIME &&
        entry.shortcutDetails?.targetMimeType === FOLDER_MIME &&
        Boolean(entry.shortcutDetails.targetId);

      if (entry.mimeType !== FOLDER_MIME && !isFolderShortcut) continue;

      if (isHiddenDotName(entry.name)) {
        pushSkipped({
          name: entry.name,
          folderPath: current.notebookPath,
          reason: 'Hidden dot-folder ignored (.obsidian / .trash / .*)',
        });
        continue;
      }

      const targetFolderId = isFolderShortcut ? entry.shortcutDetails!.targetId! : entry.id;
      const cleanName = entry.name.replace(/\//g, '-').trim() || 'Subfolder';
      const subPath = `${current.notebookPath}/${cleanName}`;
      discoveredFolders.add(subPath);

      if (!visitedFolderIds.has(targetFolderId)) {
        queue.push({ id: targetFolderId, notebookPath: subPath });
      }
    }
  }

  const allTargetFolderIds = Array.from(visitedFolderIds);
  const rootIdCount = isSharedRoot ? 0 : folderId === 'root' && canonicalRootId !== 'root' ? 2 : 1;
  const scannedSubfoldersCount = Math.max(0, allTargetFolderIds.length - rootIdCount);

  onProgress?.({
    active: true,
    phase: 'scanning',
    stage: 'Scanning folders…',
    current: 0,
    total: allTargetFolderIds.length,
    percentage: 18,
    message: `Tree mapped (${scannedSubfoldersCount} nested subfolder(s)). Scanning files across folder batches…`,
  });

  // Step 3: Chunk collected folder IDs into batches of 15 and query files.list with nextPageToken loop
  interface DiscoveredDriveNote {
    id: string;
    name: string;
    mimeType: string;
    notebook: string;
    modifiedTime?: string;
  }

  const discovered: DiscoveredDriveNote[] = [];
  const discoveredImages: DiscoveredDriveImage[] = [];
  const seenNoteKeys = new Set<string>();
  const seenImageKeys = new Set<string>();

  if (isSharedRoot && sharedRootContents?.files?.length) {
    for (const f of sharedRootContents.files) {
      if (isHiddenDotName(f.name)) {
        pushSkipped({
          name: f.name,
          folderPath: rootNotebookLabel,
          reason: 'Hidden dot-file ignored',
        });
        continue;
      }

      if (isSupportedDriveImageEntry(f.name, f.mimeType)) {
        const imgKey = `${f.id}:::${rootNotebookLabel}`;
        if (seenImageKeys.has(imgKey)) continue;
        seenImageKeys.add(imgKey);
        discoveredImages.push({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          notebook: rootNotebookLabel,
          modifiedTime: f.modifiedTime,
        });
        continue;
      }

      if (isSupportedNoteEntry(f.name, f.mimeType)) {
        const dedupeKey = `${f.id}:::${rootNotebookLabel}`;
        if (seenNoteKeys.has(dedupeKey)) continue;
        seenNoteKeys.add(dedupeKey);
        discovered.push({
          id: f.id,
          name: f.name,
          mimeType: f.mimeType,
          notebook: rootNotebookLabel,
          modifiedTime: f.modifiedTime,
        });
        continue;
      }

      pushSkipped({
        name: f.name,
        folderPath: rootNotebookLabel,
        reason: `Unsupported file format (${f.mimeType || 'non-Markdown'})`,
      });
    }
  }

  const totalChunks = Math.max(1, Math.ceil(allTargetFolderIds.length / FOLDER_QUERY_BATCH_SIZE));

  for (let start = 0; start < allTargetFolderIds.length; start += FOLDER_QUERY_BATCH_SIZE) {
    const chunkIndex = Math.floor(start / FOLDER_QUERY_BATCH_SIZE) + 1;
    const chunk = allTargetFolderIds.slice(start, start + FOLDER_QUERY_BATCH_SIZE);
    const parentClause = chunk
      .map(id => `'${id.replace(/'/g, "\\'")}' in parents`)
      .join(' or ');
    const q = `( ${parentClause} ) and trashed = false`;

    const entries = await fetchDriveFilesPaginated(token, q);

    for (const entry of entries) {
      // Skip folders and folder shortcuts (already traversed in Step 2)
      if (
        entry.mimeType === FOLDER_MIME ||
        (entry.mimeType === SHORTCUT_MIME && entry.shortcutDetails?.targetMimeType === FOLDER_MIME)
      ) {
        continue;
      }

      const matchingParents = (entry.parents || []).filter(p => folderPathById.has(p));
      const parentNotebooks =
        matchingParents.length > 0
          ? Array.from(new Set(matchingParents.map(p => folderPathById.get(p)!)))
          : [rootNotebookLabel];

      const effectiveId =
        entry.mimeType === SHORTCUT_MIME && entry.shortcutDetails?.targetId
          ? entry.shortcutDetails.targetId
          : entry.id;
      const effectiveMime =
        entry.mimeType === SHORTCUT_MIME && entry.shortcutDetails?.targetMimeType
          ? entry.shortcutDetails.targetMimeType
          : entry.mimeType;

      for (const notebookPath of parentNotebooks) {
        if (isHiddenDotName(entry.name)) {
          pushSkipped({
            name: entry.name,
            folderPath: notebookPath,
            reason: 'Hidden dot-file ignored',
          });
          continue;
        }

        if (isSupportedNoteEntry(entry.name, effectiveMime)) {
          const dedupeKey = `${effectiveId}:::${notebookPath}`;
          if (seenNoteKeys.has(dedupeKey)) continue;
          seenNoteKeys.add(dedupeKey);

          discovered.push({
            id: effectiveId,
            name: entry.name,
            mimeType: effectiveMime,
            notebook: notebookPath,
            modifiedTime: entry.modifiedTime,
          });
          continue;
        }

        if (isSupportedDriveImageEntry(entry.name, effectiveMime)) {
          const imgKey = `${effectiveId}:::${notebookPath}`;
          if (seenImageKeys.has(imgKey)) continue;
          seenImageKeys.add(imgKey);
          discoveredFolders.add(notebookPath);
          discoveredImages.push({
            id: effectiveId,
            name: entry.name,
            mimeType: effectiveMime,
            notebook: notebookPath,
            modifiedTime: entry.modifiedTime,
          });
          continue;
        }

        pushSkipped({
          name: entry.name,
          folderPath: notebookPath,
          reason: `Unsupported file format (${effectiveMime || 'non-Markdown'})`,
        });
      }
    }

    onProgress?.({
      active: true,
      phase: 'scanning',
      stage: 'Scanning folders…',
      current: discovered.length + discoveredImages.length,
      total: discovered.length + discoveredImages.length,
      percentage: Math.min(35, 18 + Math.round((chunkIndex / totalChunks) * 17)),
      message: `Scanning folders (${chunkIndex}/${totalChunks}): ${discovered.length} note(s), ${discoveredImages.length} image(s)…`,
    });

    if (start + FOLDER_QUERY_BATCH_SIZE < allTargetFolderIds.length) {
      await sleep(DRIVE_BATCH_THROTTLE_MS);
    }
  }

  if (discovered.length === 0 && discoveredImages.length === 0) {
    onProgress?.({
      active: false,
      phase: 'done',
      current: 0,
      total: 0,
      percentage: 100,
      message: `Scanned "${folderName}": ${scannedSubfoldersCount} subfolder(s), 0 Markdown/Google Doc notes or images found.`,
    });
    return {
      notes: [],
      folders: Array.from(discoveredFolders),
      failedCount: 0,
      scannedSubfoldersCount,
      skippedItems,
    };
  }

  const parsedMdNotes: Note[] = [];
  const totalDownloads = discovered.length + discoveredImages.length;
  let completed = 0;
  let failedDownloads = 0;

  // Step 4a: Download .md note contents in throttled batches of 5 files at a time
  for (let start = 0; start < discovered.length; start += DOWNLOAD_BATCH_SIZE) {
    const batch = discovered.slice(start, start + DOWNLOAD_BATCH_SIZE);
    await Promise.all(
      batch.map(async (item) => {
        const text = await downloadDriveNoteText(token, item.id, item.mimeType);
        completed++;

        if (text !== null) {
          const fallbackTitle = item.name.replace(/\.(md|markdown|mdown|mkd)$/i, '').trim() || 'Untitled Note';
          const parsed = parseMarkdownToNote(text, fallbackTitle, item.notebook, 'gdrive', item.modifiedTime, {
            preserveNotebook: true,
            explicitId: `gdrive_${item.id}`,
            uniqueSeed: `gdrive_${item.id}`,
          });
          parsed.driveFileId = item.id;
          parsed.notebook = item.notebook;
          discoveredFolders.add(parsed.notebook);
          parsedMdNotes.push(parsed);
        } else {
          failedDownloads++;
          pushSkipped({
            name: item.name,
            folderPath: item.notebook,
            reason: 'Failed to download note content from Google Drive (rate limit or permissions)',
          });
        }

        const pct = Math.round(35 + (completed / Math.max(1, totalDownloads)) * 60);
        onProgress?.({
          active: true,
          phase: 'downloading',
          stage: `Importing notes (${completed} / ${totalDownloads})…`,
          current: completed,
          total: totalDownloads,
          percentage: pct,
          message: `Importing notes (${completed}/${totalDownloads}): ${item.notebook}/${item.name}`,
        });
      })
    );
    if (start + DOWNLOAD_BATCH_SIZE < discovered.length) {
      await sleep(DRIVE_BATCH_THROTTLE_MS);
    } else {
      await sleep(0);
    }
  }

  // Step 4b: Identify which Drive images are referenced by .md notes vs standalone photos
  const imageResolver = createDriveImageResolver(discoveredImages, rootNotebookLabel);
  const referencedImageIds = new Set<string>();
  for (let i = 0; i < parsedMdNotes.length; i++) {
    const note = parsedMdNotes[i];
    collectReferencedDriveImages(note.content, note.notebook, imageResolver.resolve, referencedImageIds);
    if ((i + 1) % 20 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  // Deduplicate unique Drive image downloads by image file.id
  const uniqueImagesById = new Map<string, DiscoveredDriveImage>();
  for (const img of discoveredImages) {
    if (!uniqueImagesById.has(img.id)) {
      uniqueImagesById.set(img.id, img);
    }
  }
  const uniqueImagesToDownload = Array.from(uniqueImagesById.values());
  const uriByDriveImageId = new Map<string, string>();

  // Step 4c: Download all Drive images in throttled batches of 5 and persist into IndexedDB imageStore
  for (let start = 0; start < uniqueImagesToDownload.length; start += DOWNLOAD_BATCH_SIZE) {
    const batch = uniqueImagesToDownload.slice(start, start + DOWNLOAD_BATCH_SIZE);
    await Promise.all(
      batch.map(async (img) => {
        const blob = await downloadDriveImageBlob(token, img.id, img.name, img.mimeType);
        completed++;

        if (blob) {
          const imageId = await saveImageBlob(blob, {
            fileName: img.name,
            driveFileId: img.id,
            mimeType: blob.type || img.mimeType,
          });
          uriByDriveImageId.set(img.id, buildNoteImageUri(imageId));
        } else {
          failedDownloads++;
          pushSkipped({
            name: img.name,
            folderPath: img.notebook,
            reason: 'Failed to download image from Google Drive (rate limit or permissions)',
          });
        }

        const pct = Math.min(95, Math.round(35 + (completed / Math.max(1, totalDownloads)) * 60));
        onProgress?.({
          active: true,
          phase: 'downloading',
          stage: `Syncing images (${Math.min(completed, totalDownloads)} / ${totalDownloads})…`,
          current: Math.min(completed, totalDownloads),
          total: totalDownloads,
          percentage: pct,
          message: `Syncing images (${Math.min(completed, totalDownloads)}/${totalDownloads}): ${img.notebook}/${img.name}`,
        });
      })
    );
    if (start + DOWNLOAD_BATCH_SIZE < uniqueImagesToDownload.length) {
      await sleep(DRIVE_BATCH_THROTTLE_MS);
    } else {
      await sleep(0);
    }
  }

  // Step 4d: Rewrite relative image references in .md notes to notenotes-img://<imageId>
  const importedNotes: Note[] = [];
  for (let i = 0; i < parsedMdNotes.length; i++) {
    const note = parsedMdNotes[i];
    if (uriByDriveImageId.size === 0) {
      importedNotes.push(note);
    } else {
      const rewrittenContent = rewriteDriveImageLinks(
        note.content,
        note.notebook,
        imageResolver.resolve,
        uriByDriveImageId
      );
      importedNotes.push(rewrittenContent === note.content ? note : { ...note, content: rewrittenContent });
    }
    if ((i + 1) % 20 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  // Step 4e: Import standalone photos (not referenced inside any .md file) as photo notes keyed by driveFileId
  for (let i = 0; i < discoveredImages.length; i++) {
    const img = discoveredImages[i];
    if (referencedImageIds.has(img.id)) continue;
    const uri = uriByDriveImageId.get(img.id);
    if (!uri) continue;

    const baseTitle = img.name.replace(SUPPORTED_IMAGE_EXT_RE, '').trim() || img.name;
    const modMs = img.modifiedTime ? new Date(img.modifiedTime).getTime() : Date.now();
    discoveredFolders.add(img.notebook);
    importedNotes.push({
      id: `gdrive_${img.id}`,
      driveFileId: img.id,
      title: baseTitle,
      content: `![${img.name}](${uri})\n`,
      notebook: img.notebook,
      tags: [],
      pinned: false,
      trash: false,
      updatedAt: Number.isFinite(modMs) ? modMs : Date.now(),
      rev: 1,
    });
    if ((i + 1) % 20 === 0) await new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  if (importedNotes.length === 0 && failedDownloads > 0) {
    throw new Error(
      `Found ${totalDownloads} file(s) across ${scannedSubfoldersCount} subfolder(s), but Google Drive denied download access or rate-limited all requests. Sign out and sign in with Google again to refresh Drive read permissions.`
    );
  }

  return {
    notes: importedNotes,
    folders: Array.from(discoveredFolders),
    failedCount: failedDownloads,
    scannedSubfoldersCount,
    skippedItems,
  };
}

export async function importSpecificDriveFiles(
  token: string,
  files: DriveBrowseFile[],
  notebookName = 'Google Drive',
  onProgress?: (progress: SyncProgress) => void
): Promise<CloudImportResult> {
  if (files.length === 0) {
    return { notes: [], folders: [], failedCount: 0, scannedSubfoldersCount: 0, skippedItems: [] };
  }

  const targetNotebook = notebookName.trim() || 'Google Drive';
  const noteItems: DriveBrowseFile[] = [];
  const imageItems: DiscoveredDriveImage[] = [];
  const skippedItems: ImportSkippedItem[] = [];

  for (const item of files) {
    if (isSupportedDriveImageEntry(item.name, item.mimeType)) {
      imageItems.push({
        id: item.id,
        name: item.name,
        mimeType: item.mimeType,
        notebook: targetNotebook,
        modifiedTime: item.modifiedTime,
      });
    } else if (isSupportedNoteEntry(item.name, item.mimeType)) {
      noteItems.push(item);
    } else {
      skippedItems.push({
        name: item.name,
        folderPath: targetNotebook,
        reason: `Unsupported file format (${item.mimeType || 'non-Markdown'})`,
      });
    }
  }

  const totalItems = noteItems.length + imageItems.length;
  const parsedMdNotes: Note[] = [];
  const uriByDriveImageId = new Map<string, string>();
  let completed = 0;
  let failedCount = 0;

  for (let start = 0; start < noteItems.length; start += DOWNLOAD_BATCH_SIZE) {
    const batch = noteItems.slice(start, start + DOWNLOAD_BATCH_SIZE);
    await Promise.all(
      batch.map(async (item) => {
        const text = await downloadDriveNoteText(token, item.id, item.mimeType);
        completed++;

        if (text !== null) {
          const fallbackTitle = item.name.replace(/\.(md|markdown|mdown|mkd)$/i, '').trim() || 'Untitled Note';
          const parsed = parseMarkdownToNote(text, fallbackTitle, targetNotebook, 'gdrive', item.modifiedTime, {
            preserveNotebook: true,
            explicitId: `gdrive_${item.id}`,
            uniqueSeed: `gdrive_${item.id}`,
          });
          parsed.driveFileId = item.id;
          parsed.notebook = targetNotebook;
          parsedMdNotes.push(parsed);
        } else {
          failedCount++;
          skippedItems.push({
            name: item.name,
            folderPath: targetNotebook,
            reason: 'Failed to download note content from Google Drive (rate limit or permissions)',
          });
        }

        onProgress?.({
          active: true,
          phase: 'downloading',
          stage: `Importing notes (${completed} / ${Math.max(1, totalItems)})…`,
          current: completed,
          total: totalItems,
          percentage: Math.round((completed / Math.max(1, totalItems)) * 95),
          message: `Downloading (${completed}/${totalItems}): ${item.name}`,
        });
      })
    );
    if (start + DOWNLOAD_BATCH_SIZE < noteItems.length) {
      await sleep(DRIVE_BATCH_THROTTLE_MS);
    }
  }

  const imageResolver = createDriveImageResolver(imageItems, targetNotebook);
  const referencedImageIds = new Set<string>();
  for (const note of parsedMdNotes) {
    collectReferencedDriveImages(note.content, note.notebook, imageResolver.resolve, referencedImageIds);
  }

  for (let start = 0; start < imageItems.length; start += DOWNLOAD_BATCH_SIZE) {
    const batch = imageItems.slice(start, start + DOWNLOAD_BATCH_SIZE);
    await Promise.all(
      batch.map(async (img) => {
        const blob = await downloadDriveImageBlob(token, img.id, img.name, img.mimeType);
        completed++;

        if (blob) {
          const imageId = await saveImageBlob(blob, {
            fileName: img.name,
            driveFileId: img.id,
            mimeType: blob.type || img.mimeType,
          });
          uriByDriveImageId.set(img.id, buildNoteImageUri(imageId));
        } else {
          failedCount++;
          skippedItems.push({
            name: img.name,
            folderPath: targetNotebook,
            reason: 'Failed to download image from Google Drive (rate limit or permissions)',
          });
        }

        onProgress?.({
          active: true,
          phase: 'downloading',
          stage: `Syncing images (${completed} / ${Math.max(1, totalItems)})…`,
          current: completed,
          total: totalItems,
          percentage: Math.round((completed / Math.max(1, totalItems)) * 95),
          message: `Downloading (${completed}/${totalItems}): ${img.name}`,
        });
      })
    );
    if (start + DOWNLOAD_BATCH_SIZE < imageItems.length) {
      await sleep(DRIVE_BATCH_THROTTLE_MS);
    }
  }

  const importedNotes: Note[] = parsedMdNotes.map(note => {
    if (uriByDriveImageId.size === 0) return note;
    const rewritten = rewriteDriveImageLinks(
      note.content,
      note.notebook,
      imageResolver.resolve,
      uriByDriveImageId
    );
    return rewritten === note.content ? note : { ...note, content: rewritten };
  });

  for (const img of imageItems) {
    if (referencedImageIds.has(img.id)) continue;
    const uri = uriByDriveImageId.get(img.id);
    if (!uri) continue;
    const baseTitle = img.name.replace(SUPPORTED_IMAGE_EXT_RE, '').trim() || img.name;
    const modMs = img.modifiedTime ? new Date(img.modifiedTime).getTime() : Date.now();
    importedNotes.push({
      id: `gdrive_${img.id}`,
      driveFileId: img.id,
      title: baseTitle,
      content: `![${img.name}](${uri})\n`,
      notebook: targetNotebook,
      tags: [],
      pinned: false,
      trash: false,
      updatedAt: Number.isFinite(modMs) ? modMs : Date.now(),
      rev: 1,
    });
  }

  return {
    notes: importedNotes,
    folders: [targetNotebook],
    failedCount,
    scannedSubfoldersCount: 0,
    skippedItems,
  };
}

export async function scanDriveFolderForMarkdown(
  token: string,
  folderId = 'root',
  folderName = 'Google Drive',
  onProgress?: (progress: SyncProgress) => void
): Promise<Note[]> {
  const result = await scanDriveDirectoryForImport(token, folderId, folderName, onProgress);
  return result.notes;
}

export function serializeNoteToDriveMarkdown(note: Note): string {
  const escapeYaml = (val: string) => (val || '').replace(/"/g, '\\"');
  const fmLines = [
    '---',
    `noteId: "${escapeYaml(note.id)}"`,
    `title: "${escapeYaml(note.title || 'Untitled Note')}"`,
    `notebook: "${escapeYaml(note.notebook || 'Inbox')}"`,
    `tags: [${(note.tags || []).map(t => `"${escapeYaml(t)}"`).join(', ')}]`,
    `pinned: ${Boolean(note.pinned)}`,
    ...(note.isTodo ? [`is_todo: true`, `todo_completed: ${Boolean(note.todoCompleted)}`] : []),
    ...(note.author ? [`author: "${escapeYaml(note.author)}"`] : []),
    ...(note.sourceUrl ? [`source_url: "${escapeYaml(note.sourceUrl)}"`] : []),
    `updatedAt: ${note.updatedAt}`,
    ...(note.createdAt ? [`createdAt: ${note.createdAt}`] : []),
    `rev: ${note.rev}`,
    '---',
    '',
  ];
  return fmLines.join('\n') + (note.content || '');
}

function sanitizeDriveFileName(title: string): string {
  const cleaned = (title || 'Untitled Note').replace(/[\\/:*?"<>|]/g, '_').trim();
  const base = cleaned || 'Untitled Note';
  return base.toLowerCase().endsWith('.md') ? base : `${base}.md`;
}

function isHiddenNotebookPath(notebook?: string): boolean {
  if (!notebook) return false;
  return /(^|\/)\.[^/]+(\/|$)/i.test(notebook.replace(/\\/g, '/').trim());
}

function resolveRelativeNotebookSegments(notebook: string, rootFolderName: string): string[] {
  const rawParts = (notebook || 'Inbox')
    .replace(/\\/g, '/')
    .split('/')
    .map(s => s.trim())
    .filter(Boolean);

  if (rawParts.length === 0) return [];

  const cleanRoot = (rootFolderName || DEFAULT_DRIVE_BACKUP_FOLDER).trim().replace(/^\/+|\/+$/g, '');
  const rootParts = cleanRoot.split('/').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (
    rootParts.length > 0 &&
    rawParts.length >= rootParts.length &&
    rootParts.every((rp, idx) => rawParts[idx].toLowerCase() === rp)
  ) {
    return rawParts.slice(rootParts.length);
  }

  const firstLower = rawParts[0].toLowerCase();
  if (firstLower === (rootParts[0] || '') || firstLower === 'notenotes_backup' || firstLower === 'google drive') {
    const rest = rawParts.slice(1);
    if (rootParts.length > 1 && rest[0]?.toLowerCase() === rootParts[1]) {
      return rest.slice(1);
    }
    return rest;
  }
  return rawParts;
}

export interface DriveBackupUpdate {
  noteId: string;
  driveBackupFileId: string;
  lastBackedUpAt: number;
}

export interface DriveBackupResult {
  backedUpNotes: DriveBackupUpdate[];
  failedCount: number;
}

/**
 * Safely uploads new or locally modified .md notes one-way into `NoteNotes_Backup`
 * in batches of 5 with retry backoff on 429/403 rate limits.
 * - Recreates the note's notebook folder tree inside `rootFolderId` (`application/vnd.google-apps.folder`).
 * - Uses POST ?uploadType=multipart when `driveBackupFileId` is missing and stores the returned `id`.
 * - Uses PATCH /{driveBackupFileId}?uploadType=multipart in-place when `driveBackupFileId` already exists.
 */
export interface RemoteDriveManifestFileEntry {
  id: string;
  title: string;
  notebook: string;
  updatedAt: number;
  rev: number;
  driveBackupFileId?: string;
}

export interface RemoteDriveManifest {
  profileId?: string;
  profileSlug?: string;
  rootBackupFolder?: string;
  updatedAt: number;
  noteCount: number;
  files: RemoteDriveManifestFileEntry[];
}

export async function backupNotesToGoogleDrive(
  token: string,
  notes: Note[],
  rootFolderId: string,
  rootFolderName = DEFAULT_DRIVE_BACKUP_FOLDER,
  onProgress?: (progress: SyncProgress) => void,
  remoteManifest?: RemoteDriveManifest | null
): Promise<DriveBackupResult> {
  const manifestById = new Map<string, RemoteDriveManifestFileEntry>();
  const manifestByDriveId = new Map<string, RemoteDriveManifestFileEntry>();
  if (remoteManifest?.files) {
    for (const entry of remoteManifest.files) {
      if (entry.id) manifestById.set(entry.id, entry);
      if (entry.driveBackupFileId) manifestByDriveId.set(entry.driveBackupFileId, entry);
    }
  }

  const dirtyNotes = notes.filter(n => {
    if (isNoteTrashed(n) || isHiddenNotebookPath(n.notebook)) return false;
    if (!n.driveBackupFileId || !n.lastBackedUpAt) return true;
    const manifestEntry =
      (n.driveBackupFileId ? manifestByDriveId.get(n.driveBackupFileId) : undefined) ||
      manifestById.get(n.id);
    if (manifestEntry) {
      const localRev = n.rev || 1;
      const remoteRev = manifestEntry.rev || 1;
      if (localRev <= remoteRev && n.updatedAt <= Math.max(n.lastBackedUpAt, manifestEntry.updatedAt) + 1000) {
        return false;
      }
      return true;
    }
    return n.updatedAt > n.lastBackedUpAt + 1000;
  });

  if (dirtyNotes.length === 0) {
    return { backedUpNotes: [], failedCount: 0 };
  }

  const folderPromiseCache = new Map<string, Promise<string>>();

  const ensureChildFolder = (parentId: string, name: string): Promise<string> => {
    const cleanName = name.replace(/\//g, '-').trim() || 'Folder';
    const cacheKey = `${parentId}:::${cleanName.toLowerCase()}`;
    const cached = folderPromiseCache.get(cacheKey);
    if (cached) return cached;

    const promise = (async () => {
      const q = `'${parentId.replace(/'/g, "\\'")}' in parents and name = '${cleanName.replace(/'/g, "\\'")}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
      const params = new URLSearchParams({
        q,
        fields: 'nextPageToken,files(id,name)',
        pageSize: '10',
        supportsAllDrives: 'true',
        includeItemsFromAllDrives: 'true',
      });
      const searchRes = await fetchDriveWithRetry(
        `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
        token
      );
      if (searchRes.status === 401) {
        markGoogleDriveTokenExpired();
        throw new DriveAuthExpiredError();
      }
      if (searchRes.ok) {
        const searchData = await searchRes.json();
        if (searchData.files && searchData.files.length > 0) {
          return searchData.files[0].id as string;
        }
      }

      const createRes = await fetchDriveWithRetry(
        'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id',
        token,
        () => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: cleanName,
            mimeType: FOLDER_MIME,
            parents: [parentId],
          }),
        })
      );
      if (!createRes.ok) {
        const errText = await createRes.text();
        if (createRes.status === 401) {
          markGoogleDriveTokenExpired();
          throw new DriveAuthExpiredError();
        }
        if (createRes.status === 403) {
          throw new Error(
            'Google Drive write permission denied. Click Refresh Session or sign in with Google again to authorize Drive backup access.'
          );
        }
        throw new Error(`Failed to create Drive subfolder "${cleanName}" (${createRes.status}): ${errText}`);
      }
      const created = await createRes.json();
      return created.id as string;
    })();

    folderPromiseCache.set(cacheKey, promise);
    return promise;
  };

  const resolveNotebookFolderId = async (notebook: string): Promise<string> => {
    const segments = resolveRelativeNotebookSegments(notebook, rootFolderName);
    let currentParentId = rootFolderId;
    for (const seg of segments) {
      currentParentId = await ensureChildFolder(currentParentId, seg);
    }
    return currentParentId;
  };

  const buildMultipartForm = (metadata: Record<string, unknown>, markdownContent: string): FormData => {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', new Blob([markdownContent], { type: 'text/markdown' }));
    return form;
  };

  const uploadOrUpdateSingle = async (note: Note): Promise<DriveBackupUpdate> => {
    const parentId = await resolveNotebookFolderId(note.notebook);
    const fileName = sanitizeDriveFileName(note.title);
    const markdownContent = serializeNoteToDriveMarkdown(note);

    if (note.driveBackupFileId) {
      const patchRes = await fetchDriveWithRetry(
        `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
          note.driveBackupFileId
        )}?uploadType=multipart&supportsAllDrives=true&fields=id,modifiedTime`,
        token,
        () => ({
          method: 'PATCH',
          body: buildMultipartForm(
            { name: fileName, mimeType: 'text/markdown', trashed: false },
            markdownContent
          ),
        })
      );

      if (patchRes.ok) {
        const data = await patchRes.json();
        const modMs = data.modifiedTime ? new Date(data.modifiedTime).getTime() : Date.now();
        return {
          noteId: note.id,
          driveBackupFileId: (data.id as string) || note.driveBackupFileId,
          lastBackedUpAt: Math.max(note.updatedAt, Number.isFinite(modMs) ? modMs : Date.now()),
        };
      }

      if (patchRes.status !== 404) {
        const errText = await patchRes.text();
        if (patchRes.status === 401) {
          markGoogleDriveTokenExpired();
          throw new DriveAuthExpiredError();
        }
        if (patchRes.status === 403) {
          throw new Error(
            'Google Drive write permission denied. Click Refresh Session or sign in with Google again to authorize Drive backup access.'
          );
        }
        throw new Error(`Drive backup update failed for "${note.title}" (${patchRes.status}): ${errText}`);
      }
      // If 404 (backup file was deleted in Drive), fall through to POST a fresh backup file
    }

    const postRes = await fetchDriveWithRetry(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id,modifiedTime',
      token,
      () => ({
        method: 'POST',
        body: buildMultipartForm(
          { name: fileName, mimeType: 'text/markdown', parents: [parentId] },
          markdownContent
        ),
      })
    );

    if (!postRes.ok) {
      const errText = await postRes.text();
      if (postRes.status === 401) {
        markGoogleDriveTokenExpired();
        throw new DriveAuthExpiredError();
      }
      if (postRes.status === 403) {
        throw new Error(
          'Google Drive write permission denied. Click Refresh Session or sign in with Google again to authorize Drive backup access.'
        );
      }
      throw new Error(`Drive backup upload failed for "${note.title}" (${postRes.status}): ${errText}`);
    }

    const created = await postRes.json();
    const modMs = created.modifiedTime ? new Date(created.modifiedTime).getTime() : Date.now();
    return {
      noteId: note.id,
      driveBackupFileId: created.id as string,
      lastBackedUpAt: Math.max(note.updatedAt, Number.isFinite(modMs) ? modMs : Date.now()),
    };
  };

  const backedUpNotes: DriveBackupUpdate[] = [];
  let failedCount = 0;
  let processed = 0;
  let authFatalError: Error | null = null;
  let loggedErrors = 0;

  for (let i = 0; i < dirtyNotes.length; i += DOWNLOAD_BATCH_SIZE) {
    const batch = dirtyNotes.slice(i, i + DOWNLOAD_BATCH_SIZE);
    let batchSuccess = 0;
    let firstBatchErr: Error | null = null;

    await Promise.all(
      batch.map(async note => {
        try {
          const updatedMeta = await uploadOrUpdateSingle(note);
          backedUpNotes.push(updatedMeta);
          batchSuccess++;
        } catch (err) {
          failedCount++;
          const normalizedErr = err instanceof Error ? err : new Error(String(err));
          if (!firstBatchErr) firstBatchErr = normalizedErr;
          if (/permission denied|401|403|unauthorized|invalid.*token|expired/i.test(normalizedErr.message)) {
            authFatalError = normalizedErr;
          }
          if (loggedErrors < 2) {
            loggedErrors++;
            console.warn(`Failed backing up "${note.title}" to Google Drive:`, normalizedErr.message);
          }
        } finally {
          processed++;
          const pct = Math.round((processed / dirtyNotes.length) * 100);
          onProgress?.({
            active: true,
            phase: 'uploading',
            stage: `Backing up notes (${processed} / ${dirtyNotes.length})…`,
            current: processed,
            total: dirtyNotes.length,
            percentage: pct,
            message: `Backing up to NoteNotes_Backup (${processed}/${dirtyNotes.length}): ${note.title}`,
          });
        }
      })
    );

    if (authFatalError) {
      throw authFatalError;
    }
    if (batchSuccess === 0 && firstBatchErr) {
      throw firstBatchErr;
    }
  }

  return { backedUpNotes, failedCount };
}

export async function backupDatedSnapshotToGoogleDrive(
  token: string,
  notes: Note[],
  rootFolderId: string,
  onProgress?: (progress: SyncProgress) => void
): Promise<{ snapshotFolderName: string; backedUpCount: number; failedCount: number }> {
  const activeNotes = notes.filter(n => !isNoteTrashed(n) && !isHiddenNotebookPath(n.notebook));
  if (activeNotes.length === 0) {
    throw new Error('No active notes to snapshot.');
  }

  const now = new Date();
  const pad = (n: number) => n.toString().padStart(2, '0');
  const snapshotFolderName = `Backup_${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}_${pad(now.getHours())}${pad(now.getMinutes())}`;

  onProgress?.({
    active: true,
    phase: 'uploading',
    current: 0,
    total: activeNotes.length,
    percentage: 5,
    message: `Creating dated snapshot folder "${snapshotFolderName}" inside NoteNotes_Backup...`,
  });

  const createFolderRes = await fetchDriveWithRetry(
    'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id',
    token,
    () => ({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: snapshotFolderName,
        mimeType: FOLDER_MIME,
        parents: [rootFolderId],
      }),
    })
  );

  if (!createFolderRes.ok) {
    const errText = await createFolderRes.text();
    throw new Error(`Failed to create dated snapshot folder "${snapshotFolderName}" (${createFolderRes.status}): ${errText}`);
  }

  const snapshotFolderData = await createFolderRes.json();
  const snapshotFolderId = snapshotFolderData.id as string;

  const folderPromiseCache = new Map<string, Promise<string>>();

  const ensureChildFolder = (parentId: string, name: string): Promise<string> => {
    const cleanName = name.replace(/\//g, '-').trim() || 'Folder';
    const cacheKey = `${parentId}:::${cleanName.toLowerCase()}`;
    const cached = folderPromiseCache.get(cacheKey);
    if (cached) return cached;

    const promise = (async () => {
      const createRes = await fetchDriveWithRetry(
        'https://www.googleapis.com/drive/v3/files?supportsAllDrives=true&fields=id',
        token,
        () => ({
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            name: cleanName,
            mimeType: FOLDER_MIME,
            parents: [parentId],
          }),
        })
      );
      if (!createRes.ok) {
        const errText = await createRes.text();
        throw new Error(`Failed to create Drive subfolder "${cleanName}" (${createRes.status}): ${errText}`);
      }
      const created = await createRes.json();
      return created.id as string;
    })();

    folderPromiseCache.set(cacheKey, promise);
    return promise;
  };

  const resolveNotebookFolderId = async (notebook: string): Promise<string> => {
    const segments = resolveRelativeNotebookSegments(notebook, DEFAULT_DRIVE_BACKUP_FOLDER);
    let currentParentId = snapshotFolderId;
    for (const seg of segments) {
      currentParentId = await ensureChildFolder(currentParentId, seg);
    }
    return currentParentId;
  };

  const buildMultipartForm = (metadata: Record<string, unknown>, markdownContent: string): FormData => {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', new Blob([markdownContent], { type: 'text/markdown' }));
    return form;
  };

  let backedUpCount = 0;
  let failedCount = 0;
  let processed = 0;

  for (let i = 0; i < activeNotes.length; i += DOWNLOAD_BATCH_SIZE) {
    const batch = activeNotes.slice(i, i + DOWNLOAD_BATCH_SIZE);
    await Promise.all(
      batch.map(async note => {
        try {
          const parentId = await resolveNotebookFolderId(note.notebook);
          const fileName = sanitizeDriveFileName(note.title);
          const markdownContent = serializeNoteToDriveMarkdown(note);

          const postRes = await fetchDriveWithRetry(
            'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id',
            token,
            () => ({
              method: 'POST',
              body: buildMultipartForm(
                { name: fileName, mimeType: 'text/markdown', parents: [parentId] },
                markdownContent
              ),
            })
          );

          if (!postRes.ok) {
            throw new Error(`Failed to upload "${note.title}" to snapshot folder`);
          }
          backedUpCount++;
        } catch (err) {
          failedCount++;
          console.error(`Failed uploading note to dated snapshot folder:`, err);
        } finally {
          processed++;
          const pct = Math.round((processed / activeNotes.length) * 100);
          onProgress?.({
            active: true,
            phase: 'uploading',
            stage: `Uploading snapshot (${processed} / ${activeNotes.length})…`,
            current: processed,
            total: activeNotes.length,
            percentage: pct,
            message: `Uploading snapshot (${processed}/${activeNotes.length}): ${note.title}`,
          });
        }
      })
    );
  }

  return { snapshotFolderName, backedUpCount, failedCount };
}

export interface RemoteDriveBackupEntry {
  id: string;
  name: string;
  mimeType: string;
  notebook: string;
  modifiedTime?: string;
}

const DATED_SNAPSHOT_FOLDER_RE = /^Backup_\d{4}-\d{2}-\d{2}_\d{4}$/i;

/**
 * Lists all active .md notes inside `NoteNotes_Backup` (`backupRootId`),
 * automatically skipping hidden dot-folders and dated `Backup_YYYY-MM-DD_HHMM` snapshot folders.
 */
export async function listDriveBackupFolderFiles(
  token: string,
  backupRootId: string
): Promise<RemoteDriveBackupEntry[]> {
  const allFolders = await fetchDriveFilesPaginated(
    token,
    `mimeType = '${FOLDER_MIME}' and trashed = false`
  );

  const childrenByParent = new Map<string, DriveFileEntry[]>();
  for (const folder of allFolders) {
    if (isHiddenDotName(folder.name) || !Array.isArray(folder.parents)) continue;
    for (const parentId of folder.parents) {
      const list = childrenByParent.get(parentId);
      if (list) list.push(folder);
      else childrenByParent.set(parentId, [folder]);
    }
  }

  const folderPathById = new Map<string, string>();
  const visitedFolderIds = new Set<string>();
  const queue: { id: string; relPath: string }[] = [{ id: backupRootId, relPath: '' }];

  while (queue.length > 0 && visitedFolderIds.size < 10000) {
    const current = queue.shift()!;
    if (visitedFolderIds.has(current.id)) continue;
    visitedFolderIds.add(current.id);
    folderPathById.set(current.id, current.relPath);

    for (const child of childrenByParent.get(current.id) || []) {
      if (current.id === backupRootId && DATED_SNAPSHOT_FOLDER_RE.test(child.name.trim())) {
        continue;
      }
      if (!visitedFolderIds.has(child.id)) {
        const cleanName = child.name.replace(/\//g, '-').trim() || 'Folder';
        const nextPath = current.relPath ? `${current.relPath}/${cleanName}` : cleanName;
        queue.push({ id: child.id, relPath: nextPath });
      }
    }
  }

  const folderIds = Array.from(visitedFolderIds);
  const entries: RemoteDriveBackupEntry[] = [];
  const seenIds = new Set<string>();

  for (let start = 0; start < folderIds.length; start += FOLDER_QUERY_BATCH_SIZE) {
    const chunk = folderIds.slice(start, start + FOLDER_QUERY_BATCH_SIZE);
    const parentClause = chunk
      .map(id => `'${id.replace(/'/g, "\\'")}' in parents`)
      .join(' or ');
    const q = `( ${parentClause} ) and mimeType != '${FOLDER_MIME}' and trashed = false`;
    const batchFiles = await fetchDriveFilesPaginated(token, q);

    for (const f of batchFiles) {
      if (isHiddenDotName(f.name) || !isSupportedNoteEntry(f.name, f.mimeType)) continue;
      if (seenIds.has(f.id)) continue;
      seenIds.add(f.id);

      const matchedParent = (f.parents || []).find(p => folderPathById.has(p));
      const relPath = matchedParent ? folderPathById.get(matchedParent) || '' : '';
      entries.push({
        id: f.id,
        name: f.name,
        mimeType: f.mimeType,
        notebook: relPath,
        modifiedTime: f.modifiedTime,
      });
    }
  }

  return entries;
}

export async function downloadRemoteDriveBackupNotes(
  token: string,
  entries: RemoteDriveBackupEntry[],
  onProgress?: (progress: SyncProgress) => void
): Promise<Note[]> {
  if (entries.length === 0) return [];
  const downloaded: Note[] = [];
  let completed = 0;

  for (let start = 0; start < entries.length; start += DOWNLOAD_BATCH_SIZE) {
    const batch = entries.slice(start, start + DOWNLOAD_BATCH_SIZE);
    await Promise.all(
      batch.map(async entry => {
        const text = await downloadDriveNoteText(token, entry.id, entry.mimeType);
        completed++;
        if (text !== null) {
          const fallbackTitle = entry.name.replace(/\.(md|markdown|mdown|mkd)$/i, '').trim() || 'Untitled Note';
          let frontmatterNoteId: string | undefined;
          if (text.startsWith('---')) {
            const endIdx = text.indexOf('\n---', 3);
            if (endIdx > 0) {
              const fm = text.substring(3, endIdx);
              const idMatch = fm.match(/^noteId:\s*"?([^"\n]+)"?/m);
              if (idMatch?.[1]?.trim()) {
                frontmatterNoteId = idMatch[1].trim();
              }
            }
          }
          const parsed = parseMarkdownToNote(text, fallbackTitle, entry.notebook, 'gdrive', entry.modifiedTime, {
            preserveNotebook: true,
            explicitId: frontmatterNoteId || `gdrive_${entry.id}`,
            uniqueSeed: `gdrive_${entry.id}`,
          });
          const modMs = entry.modifiedTime ? new Date(entry.modifiedTime).getTime() : Date.now();
          parsed.driveBackupFileId = entry.id;
          parsed.lastBackedUpAt = Math.max(parsed.updatedAt, Number.isFinite(modMs) ? modMs : Date.now());
          parsed.notebook = entry.notebook;
          downloaded.push(parsed);
        }

        onProgress?.({
          active: true,
          phase: 'downloading',
          stage: `Downloading from NoteNotes_Backup (${completed}/${entries.length})…`,
          current: completed,
          total: entries.length,
          percentage: Math.min(95, Math.round((completed / Math.max(1, entries.length)) * 85)),
          message: `Downloading (${completed}/${entries.length}): ${entry.notebook ? `${entry.notebook}/` : ''}${entry.name}`,
        });
      })
    );
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  return downloaded;
}

export async function trashDriveFilesBatch(
  token: string,
  fileIds: string[],
  onProgress?: (progress: SyncProgress) => void
): Promise<{ trashedCount: number; failedCount: number }> {
  let trashedCount = 0;
  let failedCount = 0;

  for (let start = 0; start < fileIds.length; start += DOWNLOAD_BATCH_SIZE) {
    const batch = fileIds.slice(start, start + DOWNLOAD_BATCH_SIZE);
    await Promise.all(
      batch.map(async id => {
        try {
          const res = await fetchDriveWithRetry(
            `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(id)}?supportsAllDrives=true`,
            token,
            () => ({
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ trashed: true }),
            })
          );
          if (res.ok || res.status === 404) {
            trashedCount++;
          } else {
            failedCount++;
          }
        } catch {
          failedCount++;
        }
      })
    );
    const done = Math.min(fileIds.length, start + batch.length);
    onProgress?.({
      active: true,
      phase: 'uploading',
      stage: `Cleaning stale Drive files (${done}/${fileIds.length})…`,
      current: done,
      total: fileIds.length,
      percentage: Math.min(98, Math.round((done / Math.max(1, fileIds.length)) * 100)),
      message: `Moving stale Drive backups to Trash (${done}/${fileIds.length})…`,
    });
    await new Promise<void>(resolve => setTimeout(resolve, 0));
  }

  return { trashedCount, failedCount };
}

async function findDriveFileInFolderByName(
  token: string,
  parentFolderId: string,
  fileName: string
): Promise<string | null> {
  const q = encodeURIComponent(
    `name = '${fileName.replace(/'/g, "\\'")}' and '${parentFolderId.replace(
      /'/g,
      "\\'"
    )}' in parents and trashed = false`
  );
  const res = await fetchDriveWithRetry(
    `https://www.googleapis.com/drive/v3/files?q=${q}&fields=files(id)&pageSize=5&supportsAllDrives=true&includeItemsFromAllDrives=true`,
    token
  );
  if (res.status === 401) {
    markGoogleDriveTokenExpired();
    throw new DriveAuthExpiredError();
  }
  if (!res.ok) return null;
  const data = await res.json();
  return data.files?.[0]?.id || null;
}

async function upsertDriveJsonFile(
  token: string,
  parentFolderId: string,
  fileName: string,
  jsonContent: string,
  existingFileId?: string | null
): Promise<string> {
  const targetId =
    existingFileId !== undefined
      ? existingFileId
      : await findDriveFileInFolderByName(token, parentFolderId, fileName);

  const buildForm = (metadata: Record<string, unknown>) => {
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', new Blob([jsonContent], { type: 'application/json' }));
    return form;
  };

  if (targetId) {
    const patchRes = await fetchDriveWithRetry(
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(
        targetId
      )}?uploadType=multipart&supportsAllDrives=true&fields=id`,
      token,
      () => ({
        method: 'PATCH',
        body: buildForm({ name: fileName, mimeType: 'application/json' }),
      })
    );
    if (patchRes.status === 401) {
      markGoogleDriveTokenExpired();
      throw new DriveAuthExpiredError();
    }
    if (patchRes.ok) {
      const data = await patchRes.json();
      return (data.id as string) || targetId;
    }
    if (patchRes.status !== 404) {
      const errText = await patchRes.text();
      throw new Error(`Failed updating "${fileName}" on Google Drive (${patchRes.status}): ${errText}`);
    }
  }

  const postRes = await fetchDriveWithRetry(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true&fields=id',
    token,
    () => ({
      method: 'POST',
      body: buildForm({ name: fileName, mimeType: 'application/json', parents: [parentFolderId] }),
    })
  );
  if (postRes.status === 401) {
    markGoogleDriveTokenExpired();
    throw new DriveAuthExpiredError();
  }
  if (!postRes.ok) {
    const errText = await postRes.text();
    throw new Error(`Failed creating "${fileName}" on Google Drive (${postRes.status}): ${errText}`);
  }
  const created = await postRes.json();
  return created.id as string;
}

export async function readDriveProfileManifest(
  token: string,
  backupRootId: string
): Promise<{ fileId: string; rawContent: string; parsed: RemoteDriveManifest | null } | null> {
  const manifestId = await findDriveFileInFolderByName(token, backupRootId, 'manifest.json');
  if (!manifestId) return null;
  const res = await fetchDriveWithRetry(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      manifestId
    )}?alt=media&acknowledgeAbuse=true&supportsAllDrives=true`,
    token
  );
  if (res.status === 401) {
    markGoogleDriveTokenExpired();
    throw new DriveAuthExpiredError();
  }
  if (!res.ok) return null;
  const rawContent = await res.text();
  let parsed: RemoteDriveManifest | null = null;
  try {
    parsed = JSON.parse(rawContent) as RemoteDriveManifest;
  } catch {
    parsed = null;
  }
  return { fileId: manifestId, rawContent, parsed };
}

/**
 * Pre-Push Safeguard: Saves a dated remote backup copy of `manifest.json`
 * (`manifest.backup-<YYYYMMDD-HHMM>.json`) inside the profile's Drive backup root
 * before any Push or Merge operation modifies or deletes remote files.
 */
export async function snapshotRemoteDriveManifestBeforePush(
  token: string,
  backupRootId: string,
  existingRemoteEntries?: RemoteDriveBackupEntry[],
  profileMeta?: { profileId?: string; profileSlug?: string; rootBackupFolder?: string }
): Promise<string | null> {
  const existingManifest = await readDriveProfileManifest(token, backupRootId);
  let snapshotJson = existingManifest?.rawContent;

  if (!snapshotJson) {
    if (!existingRemoteEntries || existingRemoteEntries.length === 0) {
      return null;
    }
    const synthesized: RemoteDriveManifest = {
      profileId: profileMeta?.profileId,
      profileSlug: profileMeta?.profileSlug,
      rootBackupFolder: profileMeta?.rootBackupFolder,
      updatedAt: Date.now(),
      noteCount: existingRemoteEntries.length,
      files: existingRemoteEntries.map(e => ({
        id: e.id,
        title: e.name.replace(/\.(md|markdown|mdown|mkd)$/i, ''),
        notebook: e.notebook,
        updatedAt: e.modifiedTime ? new Date(e.modifiedTime).getTime() : Date.now(),
        rev: 1,
        driveBackupFileId: e.id,
      })),
    };
    snapshotJson = JSON.stringify(synthesized, null, 2);
  }

  const backupName = formatManifestBackupFilename();
  await upsertDriveJsonFile(token, backupRootId, backupName, snapshotJson);
  return backupName;
}

export async function writeDriveProfileManifest(
  token: string,
  backupRootId: string,
  payload: RemoteDriveManifest
): Promise<void> {
  await upsertDriveJsonFile(
    token,
    backupRootId,
    'manifest.json',
    JSON.stringify(payload, null, 2)
  );
}

export const googleDriveAdapter: SyncTargetAdapter = {
  name: 'Google Drive',

  async testConnection(config: SyncConfig): Promise<boolean> {
    const token = await resolveDriveTokenAsync(config, false);
    if (!token) return false;
    try {
      const res = await fetchDriveWithRetry(
        'https://www.googleapis.com/drive/v3/about?fields=user',
        token
      );
      return res.ok;
    } catch {
      return false;
    }
  },

  async listFiles(config: SyncConfig): Promise<RemoteFile[]> {
    const token = await resolveDriveTokenAsync(config, false);
    if (!token) return [];
    try {
      const candidateEntries: { entry: DriveFileEntry; relativeFolder: string }[] = [];
      const targetRootId = config.gdriveFolderId || (await resolveProfileFolderIdForConfig(token, config));

      // Fetch all non-trashed folders with pageSize=1000 & nextPageToken loop to build nested tree strictly from targetRootId
      const [canonicalRootId, allFolders] = await Promise.all([
        targetRootId === 'root'
          ? resolveCanonicalDriveRootId(token)
          : Promise.resolve(targetRootId),
        fetchDriveFilesPaginated(token, `mimeType = '${FOLDER_MIME}' and trashed = false`),
      ]);

      const childrenByParent = new Map<string, DriveFileEntry[]>();
      for (const folder of allFolders) {
        if (isHiddenDotName(folder.name) || !Array.isArray(folder.parents)) continue;
        for (const parentId of folder.parents) {
          const list = childrenByParent.get(parentId);
          if (list) list.push(folder);
          else childrenByParent.set(parentId, [folder]);
        }
      }

      const folderPathById = new Map<string, string>();
      const visitedFolderIds = new Set<string>();
      const queue: { id: string; relPath: string }[] = [{ id: canonicalRootId, relPath: '' }];
      if (targetRootId === 'root' && canonicalRootId !== 'root') {
        queue.push({ id: 'root', relPath: '' });
      }

      while (queue.length > 0 && visitedFolderIds.size < 10000) {
        const current = queue.shift()!;
        if (visitedFolderIds.has(current.id)) continue;
        visitedFolderIds.add(current.id);
        folderPathById.set(current.id, current.relPath);

        for (const child of childrenByParent.get(current.id) || []) {
          if (current.id === canonicalRootId && DATED_SNAPSHOT_FOLDER_RE.test(child.name.trim())) {
            continue;
          }
          if (!visitedFolderIds.has(child.id)) {
            const cleanName = child.name.replace(/\//g, '-').trim() || 'Folder';
            const nextPath = current.relPath ? `${current.relPath}/${cleanName}` : cleanName;
            queue.push({ id: child.id, relPath: nextPath });
          }
        }
      }

      // Batch subfolder IDs into chunks of 15 and paginate each batch strictly with '<id>' in parents
      const folderIds = Array.from(visitedFolderIds);
      for (let start = 0; start < folderIds.length; start += FOLDER_QUERY_BATCH_SIZE) {
        const chunk = folderIds.slice(start, start + FOLDER_QUERY_BATCH_SIZE);
        const parentClause = chunk
          .map(id => `'${id.replace(/'/g, "\\'")}' in parents`)
          .join(' or ');
        const q = `( ${parentClause} ) and trashed = false`;

        let pageToken: string | undefined;
        do {
          const params = new URLSearchParams({
            q,
            fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,parents,shortcutDetails)',
            pageSize: '1000',
            supportsAllDrives: 'true',
            includeItemsFromAllDrives: 'true',
          });
          if (pageToken) params.set('pageToken', pageToken);

          const res = await fetchDriveWithRetry(
            `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
            token
          );
          if (res.status === 401) {
            markGoogleDriveTokenExpired();
            throw new DriveAuthExpiredError();
          }
          if (!res.ok) break;
          const data = await res.json();
          if (Array.isArray(data.files)) {
            for (const entry of data.files as DriveFileEntry[]) {
              const matchedParent = (entry.parents || []).find(p => folderPathById.has(p));
              const relativeFolder = matchedParent ? folderPathById.get(matchedParent) || '' : '';
              candidateEntries.push({ entry, relativeFolder });
            }
          }
          pageToken = data.nextPageToken;
        } while (pageToken);
      }

      const matchedItems: { id: string; path: string; mimeType: string; modifiedTime?: string }[] = [];
      const seenKeys = new Set<string>();

      for (const { entry, relativeFolder } of candidateEntries) {
        if (isHiddenDotName(entry.name)) continue;

        const effectiveId =
          entry.mimeType === SHORTCUT_MIME && entry.shortcutDetails?.targetId
            ? entry.shortcutDetails.targetId
            : entry.id;
        const effectiveMime =
          entry.mimeType === SHORTCUT_MIME && entry.shortcutDetails?.targetMimeType
            ? entry.shortcutDetails.targetMimeType
            : entry.mimeType;

        if (effectiveMime === FOLDER_MIME || effectiveMime === SHORTCUT_MIME) continue;

        const lowerName = (entry.name || '').trim().toLowerCase();
        const isMarkdownOrEncryptedOrManifest =
          lowerName.endsWith('.md') ||
          lowerName.endsWith('.enc') ||
          lowerName === 'manifest.json' ||
          EXTRA_MARKDOWN_EXT_RE.test(lowerName) ||
          effectiveMime === GDOC_MIME;
        if (!isMarkdownOrEncryptedOrManifest) continue;

        const fullPath = relativeFolder ? `${relativeFolder}/${entry.name}` : entry.name;
        if (isTrashedRemotePath(fullPath)) continue;
        const dedupeKey = `${effectiveId}:::${fullPath}`;
        if (seenKeys.has(dedupeKey)) continue;
        seenKeys.add(dedupeKey);

        matchedItems.push({
          id: effectiveId,
          path: fullPath,
          mimeType: effectiveMime || 'text/markdown',
          modifiedTime: entry.modifiedTime,
        });
      }

      const files: RemoteFile[] = [];
      for (let i = 0; i < matchedItems.length; i += DOWNLOAD_BATCH_SIZE) {
        const batch = matchedItems.slice(i, i + DOWNLOAD_BATCH_SIZE);
        const downloaded = await Promise.all(
          batch.map(async (f) => {
            const content = await downloadDriveNoteText(token, f.id, f.mimeType);
            return {
              path: f.path,
              content: content ?? '',
              updatedAt: f.modifiedTime ? new Date(f.modifiedTime).getTime() : Date.now(),
              rev: f.id,
            };
          })
        );
        files.push(...downloaded);
      }
      return files;
    } catch (err) {
      if (isDriveAuthExpiredError(err)) {
        throw err;
      }
      return [];
    }
  },

  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    if (isTrashedRemotePayload(file)) return;
    const token = await resolveDriveTokenAsync(config, false);
    if (!token) {
      if (isGoogleDriveTokenExpired(resolveSyncProfileId(config))) {
        throw new DriveAuthExpiredError();
      }
      throw new Error('Missing Google Drive access token. Sign in with Google first.');
    }

    const profileFolderId = await resolveProfileFolderIdForConfig(token, config);
    const cleanRelPath = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = cleanRelPath.split('/').filter(Boolean);
    const fileName = parts.pop() || cleanRelPath;
    const parentFolderId =
      (await resolveNestedDriveFolderId(token, profileFolderId, parts, true)) || profileFolderId;
    const mimeType = fileName.toLowerCase().endsWith('.json')
      ? 'application/json'
      : 'text/markdown';

    const q = encodeURIComponent(
      `name = '${fileName.replace(/'/g, "\\'")}' and '${parentFolderId.replace(
        /'/g,
        "\\'"
      )}' in parents and trashed = false`
    );
    const existingRes = await fetchDriveWithRetry(
      `https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
      token
    );

    let existingId: string | null = null;
    if (existingRes.ok) {
      const existingData = await existingRes.json();
      if (existingData.files && existingData.files.length > 0) {
        existingId = existingData.files[0].id;
      }
    }

    if (existingId) {
      const patchRes = await fetchDriveWithRetry(
        `https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=multipart&supportsAllDrives=true`,
        token,
        () => {
          const patchForm = new FormData();
          patchForm.append(
            'metadata',
            new Blob([JSON.stringify({ name: fileName, mimeType })], {
              type: 'application/json',
            })
          );
          patchForm.append('file', new Blob([file.content], { type: mimeType }));
          return { method: 'PATCH', body: patchForm };
        }
      );
      if (!patchRes.ok) {
        if (patchRes.status === 401) {
          markGoogleDriveTokenExpired();
          throw new DriveAuthExpiredError();
        }
        const errText = await patchRes.text();
        throw new Error(`Google Drive update failed (${patchRes.status}): ${errText}`);
      }
      return;
    }

    const metadata = {
      name: fileName,
      mimeType,
      parents: [parentFolderId],
    };

    const uploadRes = await fetchDriveWithRetry(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&supportsAllDrives=true',
      token,
      () => {
        const form = new FormData();
        form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
        form.append('file', new Blob([file.content], { type: mimeType }));
        return { method: 'POST', body: form };
      }
    );

    if (!uploadRes.ok) {
      if (uploadRes.status === 401) {
        markGoogleDriveTokenExpired();
        throw new DriveAuthExpiredError();
      }
      const errText = await uploadRes.text();
      throw new Error(`Google Drive upload failed: ${errText}`);
    }
  },

  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    const token = await resolveDriveTokenAsync(config, false);
    if (!token) {
      if (isGoogleDriveTokenExpired(resolveSyncProfileId(config))) {
        throw new DriveAuthExpiredError();
      }
      return;
    }
    const profileFolderId = await resolveProfileFolderIdForConfig(token, config);
    const cleanRelPath = path.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = cleanRelPath.split('/').filter(Boolean);
    const fileName = parts.pop() || cleanRelPath;
    const parentFolderId = await resolveNestedDriveFolderId(token, profileFolderId, parts, false);
    if (!parentFolderId) return;

    const query = encodeURIComponent(
      `name = '${fileName.replace(/'/g, "\\'")}' and '${parentFolderId.replace(
        /'/g,
        "\\'"
      )}' in parents and trashed = false`
    );
    const res = await fetchDriveWithRetry(
      `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id)&supportsAllDrives=true&includeItemsFromAllDrives=true`,
      token
    );
    if (!res.ok) return;
    const data = await res.json();
    if (data.files && data.files.length > 0) {
      const fileId = data.files[0].id;
      await fetchDriveWithRetry(
        `https://www.googleapis.com/drive/v3/files/${fileId}?supportsAllDrives=true`,
        token,
        () => ({ method: 'DELETE' })
      );
    }
  },
};
