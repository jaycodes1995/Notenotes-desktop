import { Note, SyncConfig, SyncProgress } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import { parseMarkdownToNote } from '../markdownParser';
import { CloudImportResult } from './googleDriveAdapter';

interface GraphDriveItem {
  id: string;
  name: string;
  folder?: Record<string, unknown>;
  lastModifiedDateTime?: string;
  '@microsoft.graph.downloadUrl'?: string;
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
      const res = await fetch('https://graph.microsoft.com/v1.0/me/drive/root:/NoteNotes:/children', {
        headers: { Authorization: `Bearer ${config.oneDriveAccessToken}` },
      });
      if (!res.ok) return [];
      const data = await res.json();
      return (data.value || []).map((item: GraphDriveItem) => ({
        path: item.name,
        content: '',
        updatedAt: new Date(item.lastModifiedDateTime || Date.now()).getTime(),
        rev: item.id,
      }));
    } catch {
      return [];
    }
  },
  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    if (!config.oneDriveAccessToken) return;
    await fetch(`https://graph.microsoft.com/v1.0/me/drive/root:/NoteNotes/${file.path}:/content`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${config.oneDriveAccessToken}`,
        'Content-Type': 'text/markdown',
      },
      body: file.content,
    });
  },
  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    if (!config.oneDriveAccessToken) return;
    await fetch(`https://graph.microsoft.com/v1.0/me/drive/root:/NoteNotes/${path}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${config.oneDriveAccessToken}` },
    });
  },
};
