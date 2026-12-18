import { DriveFolder, Note, SyncConfig, SyncProgress } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import { parseMarkdownToNote } from '../markdownParser';
import { CloudImportResult, DriveBrowseFile } from './googleDriveAdapter';
import { resolveProfileRemoteBasePath } from '../../profileManager';
import { isTrashedRemotePath, isTrashedRemotePayload } from '../syncManager';

interface GraphDriveItem {
  id: string;
  name: string;
  folder?: Record<string, unknown>;
  lastModifiedDateTime?: string;
  '@microsoft.graph.downloadUrl'?: string;
}

export async function listOneDriveFolderContents(
  token: string,
  folderPathOrId = 'root'
): Promise<{ folders: DriveFolder[]; files: DriveBrowseFile[] }> {
  const cleanTarget = folderPathOrId.trim();
  const url =
    !cleanTarget || cleanTarget === 'root'
      ? 'https://graph.microsoft.com/v1.0/me/drive/root/children?$select=id,name,folder,lastModifiedDateTime,parentReference'
      : cleanTarget === '__shared__'
      ? 'https://graph.microsoft.com/v1.0/me/drive/sharedWithMe?$select=id,name,folder,lastModifiedDateTime,remoteItem'
      : `https://graph.microsoft.com/v1.0/me/drive/root:/${encodeGraphPath(cleanTarget)}:/children?$select=id,name,folder,lastModifiedDateTime,parentReference`;

  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    throw new Error(`OneDrive API error (${res.status}): ${await res.text().catch(() => '')}`);
  }

  const data = (await res.json()) as {
    value?: Array<
      GraphDriveItem & {
        parentReference?: { path?: string };
        remoteItem?: { id: string; name: string; folder?: Record<string, unknown> };
      }
    >;
  };
  const items = data.value || [];
  const folders: DriveFolder[] = [];
  const files: DriveBrowseFile[] = [];

  for (const item of items) {
    const isSharedFolder = Boolean(item.remoteItem?.folder);
    if (item.folder || isSharedFolder) {
      const parentPath = (item.parentReference?.path || '').replace(/^\/drive\/root:?/, '').replace(/^\/+/, '');
      const fullPath =
        cleanTarget === '__shared__'
          ? item.name
          : parentPath
          ? `${parentPath}/${item.name}`
          : cleanTarget && cleanTarget !== 'root'
          ? `${cleanTarget}/${item.name}`
          : item.name;
      folders.push({ id: fullPath, name: item.name });
    } else if (item.name.toLowerCase().endsWith('.md')) {
      files.push({
        id: item.id,
        name: item.name,
        mimeType: 'text/markdown',
        modifiedTime: item.lastModifiedDateTime,
      });
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name));
  files.sort((a, b) => a.name.localeCompare(b.name));
  return { folders, files };
}

export async function scanOneDriveFolderForImport(
  token: string,
  folderPath = 'NoteNotes',
  onProgress?: (progress: SyncProgress) => void
): Promise<CloudImportResult> {
  const cleanRoot = folderPath.replace(/^\/+|\/+$/g, '');
  const rootLabel = cleanRoot || 'OneDrive';

  onProgress?.({
    active: true,
    phase: 'scanning',
    current: 0,
    total: 0,
    percentage: 5,
    message: `Scanning OneDrive folder "${rootLabel}"...`,
  });

  const discoveredFolders = new Set<string>([rootLabel]);
  const discoveredFiles: { item: GraphDriveItem; notebook: string }[] = [];
  const queue: { apiUrl: string; notebookPath: string }[] = [
    {
      apiUrl: cleanRoot
        ? `https://graph.microsoft.com/v1.0/me/drive/root:/${encodeURIComponent(cleanRoot).replace(/%2F/g, '/')}:/children`
        : 'https://graph.microsoft.com/v1.0/me/drive/root/children',
      notebookPath: rootLabel,
    },
  ];

  let visited = 0;
  while (queue.length > 0 && visited < 150) {
    const current = queue.shift()!;
    visited++;

    let nextUrl: string | undefined = current.apiUrl;
    while (nextUrl) {
      const res: Response = await fetch(nextUrl, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (!res.ok) {
        throw new Error(`OneDrive API error (${res.status}): ${await res.text()}`);
      }
      const data: { value?: GraphDriveItem[]; '@odata.nextLink'?: string } = await res.json();
      const items: GraphDriveItem[] = data.value || [];

      for (const item of items) {
        if (item.folder) {
          const subPath = `${current.notebookPath}/${item.name}`;
          discoveredFolders.add(subPath);
          queue.push({
            apiUrl: `https://graph.microsoft.com/v1.0/me/drive/items/${item.id}/children`,
            notebookPath: subPath,
          });
        } else if (item.name.toLowerCase().endsWith('.md')) {
          discoveredFiles.push({ item, notebook: current.notebookPath });
        }
      }
      nextUrl = data['@odata.nextLink'];
    }

    onProgress?.({
      active: true,
      phase: 'scanning',
      current: discoveredFiles.length,
      total: discoveredFiles.length,
      percentage: Math.min(25, 5 + visited * 2),
      message: `Found ${discoveredFiles.length} .md file(s) in OneDrive...`,
    });
  }

  const importedNotes: Note[] = [];
  for (let i = 0; i < discoveredFiles.length; i++) {
    const { item, notebook } = discoveredFiles[i];
    const pct = Math.round(25 + ((i + 1) / Math.max(1, discoveredFiles.length)) * 75);
    onProgress?.({
      active: true,
      phase: 'downloading',
      current: i + 1,
      total: discoveredFiles.length,
      percentage: pct,
      message: `Importing (${i + 1}/${discoveredFiles.length}): ${item.name}`,
    });

    const downloadUrl =
      item['@microsoft.graph.downloadUrl'] ||
      `https://graph.microsoft.com/v1.0/me/drive/items/${item.id}/content`;
    const fileRes = await fetch(downloadUrl, {
      headers: item['@microsoft.graph.downloadUrl'] ? undefined : { Authorization: `Bearer ${token}` },
    });
    if (!fileRes.ok) continue;
    const text = await fileRes.text();
    const parsed = parseMarkdownToNote(
      text,
      item.name.replace(/\.md$/i, ''),
      notebook,
      'onedrive',
      item.lastModifiedDateTime
    );
    discoveredFolders.add(parsed.notebook);
    importedNotes.push(parsed);
  }

  onProgress?.({
    active: false,
    phase: 'done',
    current: importedNotes.length,
    total: discoveredFiles.length,
    percentage: 100,
    message: `Imported ${importedNotes.length} note(s) across ${discoveredFolders.size} OneDrive folder(s).`,
  });

  return { notes: importedNotes, folders: Array.from(discoveredFolders) };
}

function encodeGraphPath(pathStr: string): string {
  return pathStr
    .replace(/\\/g, '/')
    .split('/')
    .map(s => s.trim())
    .filter(Boolean)
    .map(s => encodeURIComponent(s))
    .join('/');
}

async function ensureOneDriveFolderChain(
  token: string,
  segments: string[]
): Promise<string> {
  let currentParentId = 'root';
  for (const seg of segments) {
    const cleanName = seg.trim();
    if (!cleanName) continue;
    const listUrl =
      currentParentId === 'root'
        ? 'https://graph.microsoft.com/v1.0/me/drive/root/children?$select=id,name,folder'
        : `https://graph.microsoft.com/v1.0/me/drive/items/${currentParentId}/children?$select=id,name,folder`;
    const listRes = await fetch(listUrl, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!listRes.ok) {
      throw new Error(`OneDrive folder lookup failed (${listRes.status})`);
    }
    const listData = (await listRes.json()) as { value?: GraphDriveItem[] };
    const existing = (listData.value || []).find(
      item => item.folder && item.name.toLowerCase() === cleanName.toLowerCase()
    );
    if (existing) {
      currentParentId = existing.id;
      continue;
    }

    const createUrl =
      currentParentId === 'root'
        ? 'https://graph.microsoft.com/v1.0/me/drive/root/children'
        : `https://graph.microsoft.com/v1.0/me/drive/items/${currentParentId}/children`;
    const createRes = await fetch(createUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        name: cleanName,
        folder: {},
        '@microsoft.graph.conflictBehavior': 'rename',
      }),
    });
    if (!createRes.ok) {
      throw new Error(`OneDrive folder creation failed (${createRes.status})`);
    }
    const created = (await createRes.json()) as GraphDriveItem;
    currentParentId = created.id;
  }
  return currentParentId;
}

export const oneDriveAdapter: SyncTargetAdapter = {
  name: 'OneDrive',
  async testConnection(config: SyncConfig): Promise<boolean> {
    if (!config.oneDriveAccessToken) return false;
    try {
      const res = await fetch('https://graph.microsoft.com/v1.0/me/drive', {
        headers: { Authorization: `Bearer ${config.oneDriveAccessToken}` },
      });
      return res.ok;
    } catch {
      return false;
    }
  },
  async listFiles(config: SyncConfig): Promise<RemoteFile[]> {
    if (!config.oneDriveAccessToken) return [];
    try {
      const basePath = resolveProfileRemoteBasePath(config);
      const rootRes = await fetch(
        `https://graph.microsoft.com/v1.0/me/drive/root:/${encodeGraphPath(basePath)}`,
        {
          headers: { Authorization: `Bearer ${config.oneDriveAccessToken}` },
        }
      );
      if (!rootRes.ok) return [];
      const rootFolder = (await rootRes.json()) as GraphDriveItem;
      if (!rootFolder?.id) return [];

      const files: RemoteFile[] = [];
      const queue: { itemId: string; relPath: string }[] = [
        { itemId: rootFolder.id, relPath: '' },
      ];
      let visited = 0;

      while (queue.length > 0 && visited < 200) {
        const current = queue.shift()!;
        visited++;
        let nextUrl: string | undefined =
          `https://graph.microsoft.com/v1.0/me/drive/items/${current.itemId}/children`;
        while (nextUrl) {
          const res: Response = await fetch(nextUrl, {
            headers: { Authorization: `Bearer ${config.oneDriveAccessToken}` },
          });
          if (!res.ok) break;
          const data: { value?: GraphDriveItem[]; '@odata.nextLink'?: string } = await res.json();
          for (const item of data.value || []) {
            const rel = current.relPath ? `${current.relPath}/${item.name}` : item.name;
            if (isTrashedRemotePath(rel)) continue;
            if (item.folder) {
              queue.push({ itemId: item.id, relPath: rel });
            } else {
              files.push({
                path: rel,
                content: '',
                updatedAt: new Date(item.lastModifiedDateTime || Date.now()).getTime(),
                rev: item.id,
              });
            }
          }
          nextUrl = data['@odata.nextLink'];
        }
      }
      return files;
    } catch {
      return [];
    }
  },
  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    if (!config.oneDriveAccessToken || isTrashedRemotePayload(file)) return;
    const basePath = resolveProfileRemoteBasePath(config);
    const cleanRel = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const parts = cleanRel.split('/').filter(Boolean);
    const fileName = parts.pop() || cleanRel;
    const folderSegments = [
      ...basePath.split('/').filter(Boolean),
      ...parts,
    ];
    const parentId = await ensureOneDriveFolderChain(config.oneDriveAccessToken, folderSegments);
    const contentType = fileName.toLowerCase().endsWith('.json')
      ? 'application/json'
      : 'text/markdown';

    await fetch(
      `https://graph.microsoft.com/v1.0/me/drive/items/${encodeURIComponent(
        parentId
      )}:/${encodeURIComponent(fileName)}:/content`,
      {
        method: 'PUT',
        headers: {
          Authorization: `Bearer ${config.oneDriveAccessToken}`,
          'Content-Type': contentType,
        },
        body: file.content,
      }
    );
  },
  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    if (!config.oneDriveAccessToken) return;
    const basePath = resolveProfileRemoteBasePath(config);
    const encodedFull = encodeGraphPath(`${basePath}/${path}`);
    await fetch(`https://graph.microsoft.com/v1.0/me/drive/root:/${encodedFull}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${config.oneDriveAccessToken}` },
    });
  },
};

