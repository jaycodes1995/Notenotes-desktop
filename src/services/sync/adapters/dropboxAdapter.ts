import { Note, SyncConfig, SyncProgress } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import { parseMarkdownToNote } from '../markdownParser';
import { CloudImportResult } from './googleDriveAdapter';
import { resolveProfileRemoteBasePath } from '../../profileManager';

interface DropboxEntry {
  '.tag': 'file' | 'folder' | 'deleted';
  name: string;
  path_display?: string;
  path_lower?: string;
  server_modified?: string;
  rev?: string;
}

export async function scanDropboxFolderForImport(
  token: string,
  folderPath = '',
  onProgress?: (progress: SyncProgress) => void
): Promise<CloudImportResult> {
  const normalizedPath = folderPath.trim() ? (folderPath.trim().startsWith('/') ? folderPath.trim() : `/${folderPath.trim()}`) : '';
  const rootLabel = normalizedPath ? normalizedPath.replace(/^\/+/, '') : 'Dropbox';

  onProgress?.({
    active: true,
    phase: 'scanning',
    current: 0,
    total: 0,
    percentage: 5,
    message: `Scanning Dropbox folder "${rootLabel}"...`,
  });

  const entries: DropboxEntry[] = [];
  let res = await fetch('https://api.dropboxapi.com/2/files/list_folder', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ path: normalizedPath, recursive: true }),
  });

  if (!res.ok) {
    throw new Error(`Dropbox API error (${res.status}): ${await res.text()}`);
  }

  let data = await res.json();
  entries.push(...(data.entries || []));

  while (data.has_more && data.cursor) {
    res = await fetch('https://api.dropboxapi.com/2/files/list_folder/continue', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ cursor: data.cursor }),
    });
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

    const dlRes = await fetch('https://content.dropboxapi.com/2/files/download', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Dropbox-API-Arg': JSON.stringify({ path: file.pathDisplay }),
      },
    });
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

export const dropboxAdapter: SyncTargetAdapter = {
  name: 'Dropbox',
  async testConnection(config: SyncConfig): Promise<boolean> {
    if (!config.dropboxAccessToken) return false;
    try {
      const res = await fetch('https://api.dropboxapi.com/2/users/get_current_account', {
        method: 'POST',
        headers: { Authorization: `Bearer ${config.dropboxAccessToken}` },
      });
      return res.ok;
    } catch {
      return false;
    }
  },
  async listFiles(config: SyncConfig): Promise<RemoteFile[]> {
    if (!config.dropboxAccessToken) return [];
    const profileRoot = buildDropboxProfileRoot(config);
    const rootLowerPrefix = `${profileRoot.toLowerCase()}/`;
    try {
      const entries: DropboxEntry[] = [];
      let res = await fetch('https://api.dropboxapi.com/2/files/list_folder', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${config.dropboxAccessToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ path: profileRoot, recursive: true }),
      });
      if (!res.ok) return [];
      let data = await res.json();
      entries.push(...(data.entries || []));

      while (data.has_more && data.cursor) {
        res = await fetch('https://api.dropboxapi.com/2/files/list_folder/continue', {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${config.dropboxAccessToken}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({ cursor: data.cursor }),
        });
        if (!res.ok) break;
        data = await res.json();
        entries.push(...(data.entries || []));
      }

      return entries
        .filter((entry: DropboxEntry) => entry['.tag'] === 'file')
        .map((entry: DropboxEntry) => {
          const display = entry.path_display || '';
          const relPath = display.toLowerCase().startsWith(rootLowerPrefix)
            ? display.slice(rootLowerPrefix.length)
            : entry.name;
          return {
            path: relPath,
            content: '',
            updatedAt: new Date(entry.server_modified || Date.now()).getTime(),
            rev: entry.rev,
          };
        });
    } catch {
      return [];
    }
  },
  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    if (!config.dropboxAccessToken) return;
    const profileRoot = buildDropboxProfileRoot(config);
    const targetPath = joinDropboxPath(profileRoot, file.path);
    await fetch('https://content.dropboxapi.com/2/files/upload', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.dropboxAccessToken}`,
        'Dropbox-API-Arg': JSON.stringify({ path: targetPath, mode: 'overwrite', autorename: false }),
        'Content-Type': 'application/octet-stream',
      },
      body: file.content,
    });
  },
  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    if (!config.dropboxAccessToken) return;
    const profileRoot = buildDropboxProfileRoot(config);
    const targetPath = joinDropboxPath(profileRoot, path);
    await fetch('https://api.dropboxapi.com/2/files/delete_v2', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${config.dropboxAccessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: targetPath }),
    });
  },
};

