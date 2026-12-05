import { Note, SyncConfig, SyncProgress } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import { parseMarkdownToNote } from '../markdownParser';
import { CloudImportResult } from './googleDriveAdapter';
import {
  getActiveProfileId,
  listProfiles,
  resolveProfileRemoteBasePath,
} from '../../profileManager';
import {
  DEFAULT_DROPBOX_APP_KEY,
  ensureFreshDropboxAccessToken,
} from '../../auth/directOAuth';

interface DropboxEntry {
  '.tag': 'file' | 'folder' | 'deleted';
  name: string;
  path_display?: string;
  path_lower?: string;
  server_modified?: string;
  rev?: string;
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
    const fresh = await ensureFreshDropboxAccessToken(profileId, clientId, forceRefresh);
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
      'Dropbox access token is missing. Use "Sign In & Grab OAuth Token" in Options → Sync & Backup.'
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

export async function scanDropboxFolderForImport(
  token: string,
  folderPath = '',
  onProgress?: (progress: SyncProgress) => void,
  refreshOptions?: { profileId?: string; clientId?: string }
): Promise<CloudImportResult> {
  const normalizedPath = folderPath.trim()
    ? folderPath.trim().startsWith('/')
      ? folderPath.trim()
      : `/${folderPath.trim()}`
    : '';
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
    const rel = (entry.path_display || entry.name).replace(/^\/+/, '');
    if (entry['.tag'] === 'folder') {
      if (rel) discoveredFolders.add(rel);
    } else if (entry['.tag'] === 'file' && entry.name.toLowerCase().endsWith('.md')) {
      const lastSlash = rel.lastIndexOf('/');
      const notebook = lastSlash > 0 ? rel.slice(0, lastSlash) : rootLabel;
      discoveredFolders.add(notebook);
      mdFiles.push({
        pathDisplay: entry.path_display || `/${entry.name}`,
        name: entry.name,
        notebook,
        modified: entry.server_modified,
      });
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
        'Dropbox-API-Arg': JSON.stringify({ path: file.pathDisplay }),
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
  const base = resolveProfileRemoteBasePath(config).replace(/^\/+|\/+$/g, '');
  return `/${base}`;
}

function joinDropboxPath(root: string, relPath: string): string {
  const cleanRel = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  return cleanRel ? `${root}/${cleanRel}` : root;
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
        body: JSON.stringify({ path: profileRoot, recursive: true }),
      })
    );

    if (res.status === 409) {
      const errBody = await res.text().catch(() => '');
      if (errBody.includes('not_found')) {
        return [];
      }
      throw new Error(`Dropbox list_folder error (409): ${errBody}`);
    }
    if (!res.ok) {
      throw new Error(`Dropbox list_folder failed (${res.status}): ${await res.text().catch(() => '')}`);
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

    const mapped = entries
      .filter((entry: DropboxEntry) => entry['.tag'] === 'file')
      .map((entry: DropboxEntry) => {
        const display = entry.path_display || joinDropboxPath(profileRoot, entry.name);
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

    // Download manifest.json and note payloads in bounded concurrent batches
    const toDownload = mapped.filter(item => shouldDownloadDropboxPayload(item.remoteFile.path));
    const BATCH_SIZE = 5;
    for (let i = 0; i < toDownload.length; i += BATCH_SIZE) {
      const batch = toDownload.slice(i, i + BATCH_SIZE);
      await Promise.all(
        batch.map(async item => {
          const dlRes = await fetchDropboxWithAutoRefresh(
            config,
            'https://content.dropboxapi.com/2/files/download',
            tok => ({
              method: 'POST',
              headers: {
                Authorization: `Bearer ${tok}`,
                'Dropbox-API-Arg': JSON.stringify({ path: item.displayPath }),
              },
            })
          );
          if (dlRes.ok) {
            item.remoteFile.content = await dlRes.text();
          }
        })
      );
    }

    return mapped.map(item => item.remoteFile);
  },
  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    const profileRoot = buildDropboxProfileRoot(config);
    const targetPath = joinDropboxPath(profileRoot, file.path);
    const res = await fetchDropboxWithAutoRefresh(
      config,
      'https://content.dropboxapi.com/2/files/upload',
      tok => ({
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Dropbox-API-Arg': JSON.stringify({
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
    const targetPath = joinDropboxPath(profileRoot, path);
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
      if (body.includes('not_found')) return;
      throw new Error(`Dropbox delete failed (409): ${body}`);
    }
    if (!res.ok) {
      throw new Error(`Dropbox delete failed (${res.status}): ${await res.text().catch(() => '')}`);
    }
  },
};
