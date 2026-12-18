import { DriveFolder, Note, SyncConfig, SyncProgress } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import { parseMarkdownToNote } from '../markdownParser';
import { isTrashedRemotePath, isTrashedRemotePayload } from '../syncManager';
import {
  CloudImportResult,
  DriveBrowseFile,
  DriveFolderSearchResult,
} from './googleDriveAdapter';
import {
  getActiveProfileId,
  listProfiles,
  resolveProfileRemoteBasePath,
} from '../../profileManager';
import {
  DEFAULT_DROPBOX_APP_KEY,
  ensureFreshDropboxAccessToken,
  getValidDropboxAccessToken,
} from '../../auth/directOAuth';

interface DropboxEntry {
  '.tag': 'file' | 'folder' | 'deleted';
  name: string;
  path_display?: string;
  path_lower?: string;
  server_modified?: string;
  rev?: string;
}

const ILLEGAL_DROPBOX_PATH_CHARS_RE = /[\\:*?"<>|\x00-\x1f\x7f]/g;

/**
 * Normalizes Dropbox API v2 paths:
 * - Joins segments
 * - Strips illegal Dropbox characters (\, :, *, ?, ", <, >, |)
 * - Collapses duplicate slashes (// -> /)
 * - Trims leading/trailing slashes and segment whitespace
 * - Returns "" for root (never "/") and "/..." for any non-root path
 */
export function normalizeDropboxPath(...segments: string[]): string {
  const joined = segments
    .filter((seg): seg is string => typeof seg === 'string' && seg.length > 0)
    .join('/');

  const sanitizedParts = joined
    .replace(ILLEGAL_DROPBOX_PATH_CHARS_RE, '')
    .replace(/\/+/g, '/')
    .split('/')
    .map(part => part.trim())
    .filter(part => part.length > 0 && part !== '.' && part !== '..');

  if (sanitizedParts.length === 0) {
    return '';
  }

  return `/${sanitizedParts.join('/')}`;
}

function encodeDropboxApiArg(arg: Record<string, unknown>): string {
  return JSON.stringify(arg).replace(/[\u007f-\uffff]/g, ch =>
    '\\u' + ('0000' + ch.charCodeAt(0).toString(16)).slice(-4)
  );
}

function isDropboxNotFound409(status: number, errBody: string): boolean {
  return status === 409 && errBody.includes('not_found');
}

function resolveSyncProfileId(config?: SyncConfig): string {
  if (config?.profileSlug) {
    const match = listProfiles().find(p => p.slug === config.profileSlug);
    if (match) return match.id;
  }
  return getActiveProfileId();
}

async function resolveDropboxToken(config: SyncConfig, forceRefresh = false): Promise<string> {
  const profileId = resolveSyncProfileId(config);
  const clientId = config.dropboxClientId?.trim() || DEFAULT_DROPBOX_APP_KEY;
  try {
    const fresh = await getValidDropboxAccessToken({
      profileId,
      clientId,
      forceRefresh,
      fallbackToken: config.dropboxAccessToken,
    });
    if (fresh?.trim()) {
      config.dropboxAccessToken = fresh.trim();
      return fresh.trim();
    }
  } catch (err) {
    if (forceRefresh || !config.dropboxAccessToken?.trim()) {
      throw err;
    }
  }
  return forceRefresh ? '' : config.dropboxAccessToken?.trim() || '';
}

async function fetchDropboxWithAutoRefresh(
  config: SyncConfig,
  url: string,
  makeInit: (token: string) => RequestInit
): Promise<Response> {
  const token = await resolveDropboxToken(config, false);
  if (!token) {
    throw new Error(
      'Dropbox access token is missing. Use "Sign in with Dropbox" in Options → Sync & Backup.'
    );
  }
  let res = await fetch(url, makeInit(token));
  if (res.status === 401) {
    const refreshed = await resolveDropboxToken(config, true);
    if (refreshed) {
      res = await fetch(url, makeInit(refreshed));
    }
  }
  return res;
}

async function createFolder(config: SyncConfig, folderPath: string): Promise<void> {
  const normalizedPath = normalizeDropboxPath(folderPath);
  if (!normalizedPath) return;

  const res = await fetchDropboxWithAutoRefresh(
    config,
    'https://api.dropboxapi.com/2/files/create_folder_v2',
    tok => ({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: normalizedPath, autorename: false }),
    })
  );

  if (res.status === 409) {
    const errBody = await res.text().catch(() => '');
    if (errBody.includes('conflict/folder') || errBody.includes('conflict')) {
      return;
    }
    throw new Error(`Dropbox create_folder_v2 error (409): ${errBody}`);
  }
  if (!res.ok) {
    throw new Error(
      `Dropbox create_folder_v2 failed (${res.status}): ${await res.text().catch(() => '')}`
    );
  }
}

async function downloadFile(config: SyncConfig, filePath: string): Promise<string | null> {
  const normalizedPath = normalizeDropboxPath(filePath);
  if (!normalizedPath) return null;

  const res = await fetchDropboxWithAutoRefresh(
    config,
    'https://content.dropboxapi.com/2/files/download',
    tok => ({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'Dropbox-API-Arg': encodeDropboxApiArg({ path: normalizedPath }),
      },
    })
  );

  if (res.status === 409) {
    const errBody = await res.text().catch(() => '');
    if (isDropboxNotFound409(res.status, errBody)) {
      return null;
    }
    throw new Error(`Dropbox download error (409): ${errBody}`);
  }
  if (!res.ok) {
    return null;
  }
  return res.text();
}

async function listFolder(config: SyncConfig, folderPath: string): Promise<DropboxEntry[]> {
  const normalizedPath = normalizeDropboxPath(folderPath);
  const entries: DropboxEntry[] = [];

  let res = await fetchDropboxWithAutoRefresh(
    config,
    'https://api.dropboxapi.com/2/files/list_folder',
    tok => ({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: normalizedPath, recursive: true }),
    })
  );

  if (res.status === 409) {
    const errBody = await res.text().catch(() => '');
    if (isDropboxNotFound409(res.status, errBody)) {
      if (normalizedPath) {
        await createFolder(config, normalizedPath).catch(() => {
          // Ignore folder bootstrap failure on read
        });
      }
      return [];
    }
    throw new Error(`Dropbox list_folder error (409): ${errBody}`);
  }
  if (!res.ok) {
    throw new Error(
      `Dropbox list_folder failed (${res.status}): ${await res.text().catch(() => '')}`
    );
  }

  let data = await res.json();
  entries.push(...(data.entries || []));

  while (data.has_more && data.cursor) {
    res = await fetchDropboxWithAutoRefresh(
      config,
      'https://api.dropboxapi.com/2/files/list_folder/continue',
      tok => ({
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ cursor: data.cursor }),
      })
    );
    if (!res.ok) {
      throw new Error(`Dropbox list_folder/continue failed (${res.status})`);
    }
    data = await res.json();
    entries.push(...(data.entries || []));
  }

  return entries;
}

export async function listDropboxFolderContents(
  token: string,
  folderPath = '',
  refreshOptions?: { profileId?: string; clientId?: string }
): Promise<{ folders: DriveFolder[]; files: DriveBrowseFile[] }> {
  const normalizedPath = normalizeDropboxPath(folderPath);
  let activeToken = token.trim();
  const profileId = refreshOptions?.profileId || getActiveProfileId();
  const clientId = refreshOptions?.clientId?.trim() || DEFAULT_DROPBOX_APP_KEY;

  const dropboxFetch = async (
    url: string,
    makeInit: (tok: string) => RequestInit
  ): Promise<Response> => {
    if (!activeToken) {
      const fresh = await ensureFreshDropboxAccessToken(profileId, clientId, false);
      if (fresh) activeToken = fresh;
    }
    let res = await fetch(url, makeInit(activeToken));
    if (res.status === 401) {
      const refreshed = await ensureFreshDropboxAccessToken(profileId, clientId, true).catch(
        () => null
      );
      if (refreshed) {
        activeToken = refreshed;
        res = await fetch(url, makeInit(activeToken));
      }
    }
    return res;
  };

  const entries: DropboxEntry[] = [];
  let res = await dropboxFetch('https://api.dropboxapi.com/2/files/list_folder', tok => ({
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tok}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ path: normalizedPath, recursive: false }),
  }));

  if (res.status === 409) {
    const errBody = await res.text().catch(() => '');
    if (isDropboxNotFound409(res.status, errBody)) {
      return { folders: [], files: [] };
    }
    throw new Error(`Dropbox folder lookup failed (409): ${errBody}`);
  }
  if (!res.ok) {
    throw new Error(`Dropbox API error (${res.status}): ${await res.text().catch(() => '')}`);
  }

  let data = await res.json();
  entries.push(...(data.entries || []));

  while (data.has_more && data.cursor) {
    res = await dropboxFetch('https://api.dropboxapi.com/2/files/list_folder/continue', tok => ({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ cursor: data.cursor }),
    }));
    if (!res.ok) {
      throw new Error(`Dropbox list_folder/continue failed (${res.status})`);
    }
    data = await res.json();
    entries.push(...(data.entries || []));
  }

  const folders: DriveFolder[] = [];
  const files: DriveBrowseFile[] = [];

  for (const entry of entries) {
    if (entry['.tag'] === 'folder') {
      const displayPath = entry.path_display || entry.path_lower || `/${entry.name}`;
      folders.push({ id: displayPath, name: entry.name });
    } else if (entry['.tag'] === 'file' && entry.name.toLowerCase().endsWith('.md')) {
      const displayPath = entry.path_display || entry.path_lower || `/${entry.name}`;
      files.push({
        id: displayPath,
        name: entry.name,
        mimeType: 'text/markdown',
        modifiedTime: entry.server_modified,
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));
  return { folders, files };
}

export async function listAllDropboxFolders(
  token: string,
  refreshOptions?: { profileId?: string; clientId?: string }
): Promise<DriveFolderSearchResult[]> {
  let activeToken = token.trim();
  const profileId = refreshOptions?.profileId || getActiveProfileId();
  const clientId = refreshOptions?.clientId?.trim() || DEFAULT_DROPBOX_APP_KEY;

  const dropboxFetch = async (
    url: string,
    makeInit: (tok: string) => RequestInit
  ): Promise<Response> => {
    if (!activeToken) {
      const fresh = await ensureFreshDropboxAccessToken(profileId, clientId, false);
      if (fresh) activeToken = fresh;
    }
    let res = await fetch(url, makeInit(activeToken));
    if (res.status === 401) {
      const refreshed = await ensureFreshDropboxAccessToken(profileId, clientId, true).catch(
        () => null
      );
      if (refreshed) {
        activeToken = refreshed;
        res = await fetch(url, makeInit(activeToken));
      }
    }
    return res;
  };

  const results: DriveFolderSearchResult[] = [];
  let res = await dropboxFetch('https://api.dropboxapi.com/2/files/list_folder', tok => ({
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tok}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ path: '', recursive: true, limit: 1000 }),
  }));
  if (!res.ok) {
    throw new Error(`Dropbox folder search failed (${res.status})`);
  }

  let data = await res.json();
  const processEntries = (list: DropboxEntry[]) => {
    for (const entry of list) {
      if (entry['.tag'] === 'folder') {
        const displayPath = entry.path_display || entry.path_lower || `/${entry.name}`;
        results.push({
          id: displayPath,
          name: entry.name,
          path: `Dropbox${displayPath.replace(/\//g, ' / ')}`,
        });
      }
    }
  };
  processEntries(data.entries || []);

  let pages = 0;
  while (data.has_more && data.cursor && pages < 5) {
    pages++;
    res = await dropboxFetch('https://api.dropboxapi.com/2/files/list_folder/continue', tok => ({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ cursor: data.cursor }),
    }));
    if (!res.ok) break;
    data = await res.json();
    processEntries(data.entries || []);
  }

  return results.sort((a, b) => a.path.localeCompare(b.path));
}

export async function scanDropboxFolderForImport(
  token: string,
  folderPath = '',
  onProgress?: (progress: SyncProgress) => void,
  refreshOptions?: { profileId?: string; clientId?: string }
): Promise<CloudImportResult> {
  // Blank or "/" resolves strictly to "" for Dropbox root list_folder; non-root starts with a single "/"
  const normalizedPath = normalizeDropboxPath(folderPath);
  const rootLabel = normalizedPath ? normalizedPath.replace(/^\/+/, '') : 'Dropbox';

  let activeToken = token.trim();
  const profileId = refreshOptions?.profileId || getActiveProfileId();
  const clientId = refreshOptions?.clientId?.trim() || DEFAULT_DROPBOX_APP_KEY;

  const dropboxFetch = async (
    url: string,
    makeInit: (tok: string) => RequestInit
  ): Promise<Response> => {
    if (!activeToken) {
      const fresh = await ensureFreshDropboxAccessToken(profileId, clientId, false);
      if (fresh) activeToken = fresh;
    }
    let res = await fetch(url, makeInit(activeToken));
    if (res.status === 401) {
      const refreshed = await ensureFreshDropboxAccessToken(profileId, clientId, true).catch(
        () => null
      );
      if (refreshed) {
        activeToken = refreshed;
        res = await fetch(url, makeInit(activeToken));
      }
    }
    return res;
  };

  onProgress?.({
    active: true,
    phase: 'scanning',
    current: 0,
    total: 0,
    percentage: 5,
    message: `Scanning Dropbox folder "${rootLabel}"...`,
  });

  const entries: DropboxEntry[] = [];
  let res = await dropboxFetch('https://api.dropboxapi.com/2/files/list_folder', tok => ({
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tok}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ path: normalizedPath, recursive: true }),
  }));

  if (res.status === 409) {
    const errBody = await res.text().catch(() => '');
    if (isDropboxNotFound409(res.status, errBody)) {
      onProgress?.({
        active: false,
        phase: 'done',
        current: 0,
        total: 0,
        percentage: 100,
        message: `Dropbox folder "${rootLabel}" does not exist yet (0 notes found).`,
      });
      return { notes: [], folders: [] };
    }
    throw new Error(`Dropbox API error (409): ${errBody}`);
  }
  if (!res.ok) {
    throw new Error(`Dropbox API error (${res.status}): ${await res.text()}`);
  }

  let data = await res.json();
  entries.push(...(data.entries || []));

  while (data.has_more && data.cursor) {
    res = await dropboxFetch('https://api.dropboxapi.com/2/files/list_folder/continue', tok => ({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ cursor: data.cursor }),
    }));
    if (!res.ok) break;
    data = await res.json();
    entries.push(...(data.entries || []));
  }

  const discoveredFolders = new Set<string>([rootLabel]);
  const mdFiles: { pathDisplay: string; name: string; notebook: string; modified?: string }[] = [];

  for (const entry of entries) {
    const rawRel = (entry.path_display || entry.name).replace(/^\/+/, '');
    const rel = rawRel.replace(/\/+/g, '/');
    if (entry['.tag'] === 'folder') {
      if (rel) discoveredFolders.add(rel);
    } else if (entry['.tag'] === 'file' && entry.name.toLowerCase().endsWith('.md')) {
      const lastSlash = rel.lastIndexOf('/');
      const notebook = lastSlash > 0 ? rel.slice(0, lastSlash) : rootLabel;
      discoveredFolders.add(notebook);
      const safeDownloadPath = entry.path_display
        ? normalizeDropboxPath(entry.path_display)
        : normalizeDropboxPath(normalizedPath, entry.name);
      if (safeDownloadPath) {
        mdFiles.push({
          pathDisplay: safeDownloadPath,
          name: entry.name,
          notebook,
          modified: entry.server_modified,
        });
      }
    }
  }

  const importedNotes: Note[] = [];
  for (let i = 0; i < mdFiles.length; i++) {
    const file = mdFiles[i];
    const pct = Math.round(25 + ((i + 1) / Math.max(1, mdFiles.length)) * 75);
    onProgress?.({
      active: true,
      phase: 'downloading',
      current: i + 1,
      total: mdFiles.length,
      percentage: pct,
      message: `Importing (${i + 1}/${mdFiles.length}): ${file.name}`,
    });

    const dlRes = await dropboxFetch('https://content.dropboxapi.com/2/files/download', tok => ({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'Dropbox-API-Arg': encodeDropboxApiArg({ path: normalizeDropboxPath(file.pathDisplay) }),
      },
    }));
    if (!dlRes.ok) continue;
    const text = await dlRes.text();
    const parsed = parseMarkdownToNote(
      text,
      file.name.replace(/\.md$/i, ''),
      file.notebook,
      'dropbox',
      file.modified
    );
    discoveredFolders.add(parsed.notebook);
    importedNotes.push(parsed);
  }

  onProgress?.({
    active: false,
    phase: 'done',
    current: importedNotes.length,
    total: mdFiles.length,
    percentage: 100,
    message: `Imported ${importedNotes.length} note(s) across ${discoveredFolders.size} Dropbox folder(s).`,
  });

  return { notes: importedNotes, folders: Array.from(discoveredFolders) };
}

function buildDropboxProfileRoot(config: SyncConfig): string {
  const normalized = normalizeDropboxPath(resolveProfileRemoteBasePath(config));
  return normalized || '/NoteNotes_Backup/main';
}

function sanitizeRelativeUploadPath(relPath: string): string {
  const normalized = normalizeDropboxPath(relPath).replace(/^\/+/, '');
  if (!normalized || normalized === '.md' || normalized === '.enc') {
    const ext = normalized.endsWith('.enc') ? '.enc' : '.md';
    return `Untitled Note${ext}`;
  }
  return normalized;
}

function shouldDownloadDropboxPayload(relPath: string): boolean {
  const lower = relPath.replace(/\\/g, '/').toLowerCase();
  if (lower === 'manifest.json') return true;
  if (/^manifest\.backup-.*\.json$/.test(lower)) return false;
  return lower.endsWith('.md') || lower.endsWith('.enc');
}

export const dropboxAdapter: SyncTargetAdapter = {
  name: 'Dropbox',
  async testConnection(config: SyncConfig): Promise<boolean> {
    try {
      const token = await resolveDropboxToken(config, false);
      if (!token) return false;
      const res = await fetchDropboxWithAutoRefresh(
        config,
        'https://api.dropboxapi.com/2/users/get_current_account',
        tok => ({
          method: 'POST',
          headers: { Authorization: `Bearer ${tok}` },
        })
      );
      return res.ok;
    } catch {
      return false;
    }
  },
  async listFiles(config: SyncConfig): Promise<RemoteFile[]> {
    const profileRoot = buildDropboxProfileRoot(config);
    const rootLowerPrefix = `${profileRoot.toLowerCase()}/`;
    const entries = await listFolder(config, profileRoot);

    const mapped = entries
      .filter((entry: DropboxEntry) => entry['.tag'] === 'file')
      .map((entry: DropboxEntry) => {
        const display = normalizeDropboxPath(
          entry.path_display || normalizeDropboxPath(profileRoot, entry.name)
        );
        const relPath = display.toLowerCase().startsWith(rootLowerPrefix)
          ? display.slice(rootLowerPrefix.length)
          : entry.name;
        return {
          displayPath: display,
          remoteFile: {
            path: relPath,
            content: '',
            updatedAt: new Date(entry.server_modified || Date.now()).getTime(),
            rev: entry.rev,
          } as RemoteFile,
        };
      });

    // Filter out hidden .trash folders and download manifest.json / active note payloads
    const activeMapped = mapped.filter(item => !isTrashedRemotePath(item.remoteFile.path));
    const toDownload = activeMapped.filter(item =>
      shouldDownloadDropboxPayload(item.remoteFile.path)
    );
    const BATCH_SIZE = 5;
    for (let i = 0; i < toDownload.length; i += BATCH_SIZE) {
      const batch = toDownload.slice(i, i + BATCH_SIZE);
      await Promise.all(
        batch.map(async item => {
          const text = await downloadFile(config, item.displayPath);
          if (text !== null) {
            item.remoteFile.content = text;
          }
        })
      );
    }

    return activeMapped.map(item => item.remoteFile);
  },
  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    if (isTrashedRemotePayload(file)) return;
    const profileRoot = buildDropboxProfileRoot(config);
    const safeRel = sanitizeRelativeUploadPath(file.path);
    const targetPath = normalizeDropboxPath(profileRoot, safeRel);
    if (!targetPath) {
      throw new Error('Cannot upload to Dropbox root without a filename.');
    }
    const res = await fetchDropboxWithAutoRefresh(
      config,
      'https://content.dropboxapi.com/2/files/upload',
      tok => ({
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Dropbox-API-Arg': encodeDropboxApiArg({
            path: targetPath,
            mode: 'overwrite',
            autorename: false,
          }),
          'Content-Type': 'application/octet-stream',
        },
        body: file.content,
      })
    );
    if (!res.ok) {
      throw new Error(`Dropbox upload failed (${res.status}): ${await res.text().catch(() => '')}`);
    }
  },
  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    const profileRoot = buildDropboxProfileRoot(config);
    const targetPath = normalizeDropboxPath(profileRoot, path);
    if (!targetPath) return;

    const res = await fetchDropboxWithAutoRefresh(
      config,
      'https://api.dropboxapi.com/2/files/delete_v2',
      tok => ({
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ path: targetPath }),
      })
    );
    if (res.status === 409) {
      const body = await res.text().catch(() => '');
      if (isDropboxNotFound409(res.status, body)) return;
      throw new Error(`Dropbox delete failed (409): ${body}`);
    }
    if (!res.ok) {
      throw new Error(`Dropbox delete failed (${res.status}): ${await res.text().catch(() => '')}`);
    }
  },
};
