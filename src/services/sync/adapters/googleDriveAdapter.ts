import { DriveFolder, Note, SyncConfig, SyncProgress } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import { getGoogleDriveAccessToken } from '../../auth/firebaseAuth';
import { parseMarkdownToNote } from '../markdownParser';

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
}

const FOLDER_MIME = 'application/vnd.google-apps.folder';
const SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
const GDOC_MIME = 'application/vnd.google-apps.document';
const MARKDOWN_EXT_RE = /\.md$/i;
const EXTRA_MARKDOWN_EXT_RE = /\.(md|markdown|mdown|mkd)$/i;
const DOWNLOAD_BATCH_SIZE = 5;

function resolveDriveToken(config?: SyncConfig): string | null {
  return config?.gdriveAccessToken?.trim() || getGoogleDriveAccessToken();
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
  // Match all files ending in .md (case-insensitive) regardless of mimeType
  // (covers text/markdown, text/x-markdown, text/plain, application/octet-stream, etc.)
  if (MARKDOWN_EXT_RE.test(trimmed) || EXTRA_MARKDOWN_EXT_RE.test(trimmed)) return true;
  // Match native Google Docs
  if (mimeType === GDOC_MIME) return true;
  return false;
}

async function fetchDriveWithRetry(url: string, token: string, attempt = 0): Promise<Response> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if ((res.status === 429 || res.status === 403 || res.status === 503) && attempt < 4) {
    // Exponential backoff with small jitter for Google Drive rate limits (429 / 403)
    const retryAfterHeader = res.headers.get('Retry-After');
    const retryAfterMs = retryAfterHeader && /^\d+$/.test(retryAfterHeader)
      ? parseInt(retryAfterHeader, 10) * 1000
      : 0;
    const backoffMs = Math.max(retryAfterMs, 500 * Math.pow(2, attempt) + Math.floor(Math.random() * 200));
    await new Promise(resolve => setTimeout(resolve, backoffMs));
    return fetchDriveWithRetry(url, token, attempt + 1);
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

async function fetchDriveFolderChildren(token: string, folderId: string): Promise<DriveFileEntry[]> {
  const entries: DriveFileEntry[] = [];
  let pageToken: string | undefined;

  do {
    const q = `'${folderId.replace(/'/g, "\\'")}' in parents and trashed = false`;
    const params = new URLSearchParams({
      q,
      fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,parents,shortcutDetails(targetId,targetMimeType))',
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

export async function listDriveFolders(token: string, parentId = 'root'): Promise<DriveFolder[]> {
  const folders: DriveFolder[] = [];
  let pageToken: string | undefined;

  do {
    const q = `'${parentId.replace(/'/g, "\\'")}' in parents and (mimeType = '${FOLDER_MIME}' or mimeType = '${SHORTCUT_MIME}') and trashed = false`;
    const params = new URLSearchParams({
      q,
      fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,parents,shortcutDetails(targetId,targetMimeType))',
      pageSize: '1000',
      orderBy: 'name',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) {
      params.set('pageToken', pageToken);
    }

    const res = await fetchDriveWithRetry(`https://www.googleapis.com/drive/v3/files?${params.toString()}`, token);
    if (!res.ok) {
      const errorText = await res.text();
      throw new Error(`Failed to list Google Drive folders (${res.status}): ${errorText}`);
    }

    const data = await res.json();
    for (const f of (data.files || []) as DriveFileEntry[]) {
      const isFolder = f.mimeType === FOLDER_MIME || f.shortcutDetails?.targetMimeType === FOLDER_MIME;
      if (!isFolder || isHiddenDotName(f.name)) continue;
      folders.push({
        id: f.mimeType === SHORTCUT_MIME && f.shortcutDetails?.targetId ? f.shortcutDetails.targetId : f.id,
        name: f.name,
        modifiedTime: f.modifiedTime,
      });
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return folders;
}

export async function ensureNoteNotesDriveFolder(token: string, folderName = 'NoteNotes'): Promise<string> {
  const q = `name = '${folderName.replace(/'/g, "\\'")}' and mimeType = '${FOLDER_MIME}' and trashed = false`;
  const params = new URLSearchParams({
    q,
    fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,parents)',
    pageSize: '1000',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });

  const searchRes = await fetchDriveWithRetry(
    `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
    token
  );

  if (searchRes.ok) {
    const data = await searchRes.json();
    if (data.files && data.files.length > 0) {
      return data.files[0].id;
    }
  }

  const createRes = await fetch('https://www.googleapis.com/drive/v3/files', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      name: folderName,
      mimeType: FOLDER_MIME,
    }),
  });

  if (!createRes.ok) {
    throw new Error('Could not create NoteNotes folder in Google Drive');
  }

  const created = await createRes.json();
  return created.id;
}

/**
 * Recursively scans a Google Drive directory (and all nested subfolders & Drive shortcuts)
 * for folders and Markdown/Google Doc files, ignoring hidden dot-folders (.*, .obsidian, .trash).
 * Downloads note bodies in throttled batches of 5 with retry backoff on 429/403 rate limits.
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
    current: 0,
    total: 0,
    percentage: 5,
    message: `Scanning "${folderName}" folder tree...`,
  });

  interface DiscoveredDriveNote {
    id: string;
    name: string;
    mimeType: string;
    notebook: string;
    modifiedTime?: string;
  }

  const discovered: DiscoveredDriveNote[] = [];
  const discoveredFolders = new Set<string>();
  const visitedFolderIds = new Set<string>();
  const rootNotebookLabel = folderId === 'root' ? 'Google Drive' : folderName;
  discoveredFolders.add(rootNotebookLabel);

  const queue: { id: string; notebookPath: string }[] = [
    { id: folderId, notebookPath: rootNotebookLabel },
  ];

  let visitedFolders = 0;
  while (queue.length > 0 && visitedFolders < 5000) {
    const currentFolder = queue.shift()!;
    if (visitedFolderIds.has(currentFolder.id)) continue;
    visitedFolderIds.add(currentFolder.id);
    visitedFolders++;

    const children = await fetchDriveFolderChildren(token, currentFolder.id);

    for (const entry of children) {
      const targetId =
        entry.mimeType === SHORTCUT_MIME && entry.shortcutDetails?.targetId
          ? entry.shortcutDetails.targetId
          : entry.id;
      const effectiveMime =
        entry.mimeType === SHORTCUT_MIME && entry.shortcutDetails?.targetMimeType
          ? entry.shortcutDetails.targetMimeType
          : entry.mimeType;

      if (effectiveMime === FOLDER_MIME) {
        // Ignore hidden dot-folders (.obsidian, .trash, or any folder starting with '.')
        if (isHiddenDotName(entry.name)) {
          continue;
        }
        const cleanName = entry.name.replace(/\//g, '-').trim() || 'Subfolder';
        const subPath = `${currentFolder.notebookPath}/${cleanName}`;
        discoveredFolders.add(subPath);
        if (!visitedFolderIds.has(targetId)) {
          queue.push({ id: targetId, notebookPath: subPath });
        }
      } else if (isSupportedNoteEntry(entry.name, effectiveMime)) {
        discovered.push({
          id: targetId,
          name: entry.name,
          mimeType: effectiveMime,
          notebook: currentFolder.notebookPath,
          modifiedTime: entry.modifiedTime,
        });
      }
    }

    onProgress?.({
      active: true,
      phase: 'scanning',
      current: discovered.length,
      total: discovered.length,
      percentage: Math.min(25, 5 + Math.round((visitedFolders / Math.max(1, visitedFolders + queue.length)) * 20)),
      message: `Scanned ${visitedFolders} folder(s), found ${discovered.length} note(s)...`,
    });
  }

  if (discovered.length === 0) {
    onProgress?.({
      active: false,
      phase: 'done',
      current: 0,
      total: 0,
      percentage: 100,
      message: `Scanned "${folderName}": ${discoveredFolders.size} folder(s), 0 Markdown/Google Doc notes found.`,
    });
    return { notes: [], folders: Array.from(discoveredFolders), failedCount: 0 };
  }

  const importedNotes: Note[] = [];
  let completed = 0;
  let failedDownloads = 0;

  // Download note contents in throttled batches of 5 files at a time
  for (let start = 0; start < discovered.length; start += DOWNLOAD_BATCH_SIZE) {
    const batch = discovered.slice(start, start + DOWNLOAD_BATCH_SIZE);
    await Promise.all(
      batch.map(async (item) => {
        const text = await downloadDriveNoteText(token, item.id, item.mimeType);
        completed++;

        if (text !== null) {
          const fallbackTitle = item.name.replace(EXTRA_MARKDOWN_EXT_RE, '').trim() || 'Untitled Note';
          const parsed = parseMarkdownToNote(text, fallbackTitle, item.notebook, 'gdrive', item.modifiedTime, {
            preserveNotebook: true,
            uniqueSeed: `gdrive_${item.id}`,
          });
          discoveredFolders.add(parsed.notebook);
          importedNotes.push(parsed);
        } else {
          failedDownloads++;
        }

        const pct = Math.round(25 + (completed / discovered.length) * 75);
        onProgress?.({
          active: true,
          phase: 'downloading',
          current: completed,
          total: discovered.length,
          percentage: pct,
          message: `Downloading (${completed}/${discovered.length}): ${item.notebook}/${item.name}`,
        });
      })
    );
  }

  if (importedNotes.length === 0 && failedDownloads > 0) {
    throw new Error(
      `Found ${discovered.length} note file(s) in subfolders, but Google Drive denied download access or rate-limited all requests. Sign out and sign in with Google again to refresh Drive read permissions.`
    );
  }

  return {
    notes: importedNotes,
    folders: Array.from(discoveredFolders),
    failedCount: failedDownloads,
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

export const googleDriveAdapter: SyncTargetAdapter = {
  name: 'Google Drive',

  async testConnection(config: SyncConfig): Promise<boolean> {
    const token = resolveDriveToken(config);
    if (!token) return false;
    try {
      const res = await fetch('https://www.googleapis.com/drive/v3/about?fields=user', {
        headers: { Authorization: `Bearer ${token}` },
      });
      return res.ok;
    } catch {
      return false;
    }
  },

  async listFiles(config: SyncConfig): Promise<RemoteFile[]> {
    const token = resolveDriveToken(config);
    if (!token) return [];
    try {
      const folderFilter = config.gdriveFolderId ? `'${config.gdriveFolderId}' in parents and ` : '';
      const q = `${folderFilter}(name contains '.md' or name contains '.enc') and trashed = false`;
      const allEntries: DriveFileEntry[] = [];
      let pageToken: string | undefined;

      do {
        const params = new URLSearchParams({
          q,
          fields: 'nextPageToken,files(id,name,mimeType,modifiedTime,parents)',
          pageSize: '1000',
          supportsAllDrives: 'true',
          includeItemsFromAllDrives: 'true',
        });
        if (pageToken) params.set('pageToken', pageToken);
        const res = await fetchDriveWithRetry(
          `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
          token
        );
        if (!res.ok) break;
        const data = await res.json();
        if (Array.isArray(data.files)) allEntries.push(...data.files);
        pageToken = data.nextPageToken;
      } while (pageToken);

      const files: RemoteFile[] = [];
      for (let i = 0; i < allEntries.length; i += DOWNLOAD_BATCH_SIZE) {
        const batch = allEntries.slice(i, i + DOWNLOAD_BATCH_SIZE);
        const downloaded = await Promise.all(
          batch.map(async (f) => {
            const content = await downloadDriveNoteText(token, f.id, f.mimeType || 'text/markdown');
            return {
              path: f.name,
              content: content ?? '',
              updatedAt: f.modifiedTime ? new Date(f.modifiedTime).getTime() : Date.now(),
              rev: f.id,
            };
          })
        );
        files.push(...downloaded);
      }
      return files;
    } catch {
      return [];
    }
  },

  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    const token = resolveDriveToken(config);
    if (!token) {
      throw new Error('Missing Google Drive access token. Sign in with Google first.');
    }

    const parentFolderId = config.gdriveFolderId || (await ensureNoteNotesDriveFolder(token, 'NoteNotes'));
    const fileName = file.path.split('/').pop() || file.path;

    const q = encodeURIComponent(`name = '${fileName.replace(/'/g, "\\'")}' and '${parentFolderId}' in parents and trashed = false`);
    const existingRes = await fetchDriveWithRetry(`https://www.googleapis.com/drive/v3/files?q=${q}&fields=nextPageToken,files(id)`, token);

    let existingId: string | null = null;
    if (existingRes.ok) {
      const existingData = await existingRes.json();
      if (existingData.files && existingData.files.length > 0) {
        existingId = existingData.files[0].id;
      }
    }

    if (existingId) {
      await fetch(`https://www.googleapis.com/upload/drive/v3/files/${existingId}?uploadType=media`, {
        method: 'PATCH',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'text/markdown',
        },
        body: file.content,
      });
      return;
    }

    const metadata = {
      name: fileName,
      mimeType: 'text/markdown',
      parents: [parentFolderId],
    };
    const form = new FormData();
    form.append('metadata', new Blob([JSON.stringify(metadata)], { type: 'application/json' }));
    form.append('file', new Blob([file.content], { type: 'text/markdown' }));

    const uploadRes = await fetch('https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart', {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });

    if (!uploadRes.ok) {
      const errText = await uploadRes.text();
      throw new Error(`Google Drive upload failed: ${errText}`);
    }
  },

  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    const token = resolveDriveToken(config);
    if (!token) return;
    const fileName = path.split('/').pop() || path;
    const query = encodeURIComponent(`name = '${fileName.replace(/'/g, "\\'")}' and trashed = false`);
    const res = await fetchDriveWithRetry(`https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id)`, token);
    if (!res.ok) return;
    const data = await res.json();
    if (data.files && data.files.length > 0) {
      const fileId = data.files[0].id;
      await fetch(`https://www.googleapis.com/drive/v3/files/${fileId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  },
};
