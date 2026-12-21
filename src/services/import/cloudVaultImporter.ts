import {
  DEFAULT_DROPBOX_APP_KEY,
  getPersistedOAuthRecord,
  getValidDropboxAccessToken,
  getValidGoogleAccessToken,
  launchDirectOAuthFlow,
  signInWithDropbox,
} from '../auth/directOAuth';
import { getActiveProfileId } from '../profileManager';
import { inferImageMimeType, isSupportedImageFile } from '../storage/imageStore';
import { normalizeDropboxPath } from '../sync/adapters/dropboxAdapter';
import {
  FolderImportEntry,
  FolderImportProgress,
  isIgnoredFolderImportPath,
  PickedFolderPayload,
} from './folderVaultImporter';

export type CloudProviderId = 'gdrive' | 'dropbox';

export interface CloudProviderStatus {
  provider: CloudProviderId;
  label: string;
  connected: boolean;
  accountName?: string;
  accountEmail?: string;
  scopeMode?: 'backup' | 'full';
}

export interface CloudBrowseFolderItem {
  id: string;
  name: string;
  path: string;
  modifiedTime?: string;
}

export interface CloudBrowseResult {
  folders: CloudBrowseFolderItem[];
  markdownCount: number;
  imageCount: number;
}

const DRIVE_FOLDER_MIME = 'application/vnd.google-apps.folder';
const DRIVE_SHORTCUT_MIME = 'application/vnd.google-apps.shortcut';
const DRIVE_GDOC_MIME = 'application/vnd.google-apps.document';
const MARKDOWN_EXT_RE = /\.(md|markdown|mdown|mkd)$/i;

interface DriveRawEntry {
  id: string;
  name: string;
  mimeType: string;
  size?: string;
  modifiedTime?: string;
  shortcutDetails?: { targetId?: string; targetMimeType?: string };
}

interface DropboxRawEntry {
  '.tag': 'file' | 'folder' | 'deleted';
  id?: string;
  name: string;
  path_display?: string;
  path_lower?: string;
  size?: number;
  server_modified?: string;
}

function encodeDropboxApiArg(arg: Record<string, unknown>): string {
  return JSON.stringify(arg).replace(/[\u007f-\uffff]/g, ch =>
    '\\u' + ('0000' + ch.charCodeAt(0).toString(16)).slice(-4)
  );
}

function isMarkdownFilename(name: string): boolean {
  return MARKDOWN_EXT_RE.test((name || '').trim());
}

async function sleep(ms: number): Promise<void> {
  await new Promise<void>(resolve => setTimeout(resolve, ms));
}

async function fetchDriveWithAutoRefresh(
  url: string,
  tokenRef: { token: string },
  profileId?: string,
  attempt = 0,
  retried401 = false
): Promise<Response> {
  const res = await fetch(url, {
    headers: { Authorization: `Bearer ${tokenRef.token}` },
  });
  if (res.status === 401 && !retried401) {
    const fresh = await getValidGoogleAccessToken({
      profileId,
      forceRefresh: true,
    }).catch(() => null);
    if (fresh) {
      tokenRef.token = fresh;
      return fetchDriveWithAutoRefresh(url, tokenRef, profileId, attempt, true);
    }
  }
  if ((res.status === 429 || res.status >= 500) && attempt < 3) {
    await sleep(300 * Math.pow(2, attempt));
    return fetchDriveWithAutoRefresh(url, tokenRef, profileId, attempt + 1, retried401);
  }
  return res;
}

async function fetchDriveChildrenPaginated(
  tokenRef: { token: string },
  parentId: string,
  profileId?: string
): Promise<DriveRawEntry[]> {
  const out: DriveRawEntry[] = [];
  let pageToken: string | undefined;
  const escapedId = parentId.replace(/'/g, "\\'");
  const q =
    parentId === '__shared__'
      ? 'sharedWithMe = true and trashed = false'
      : `'${escapedId}' in parents and trashed = false`;

  do {
    const params = new URLSearchParams({
      q,
      fields: 'nextPageToken,files(id,name,mimeType,size,modifiedTime,shortcutDetails)',
      pageSize: '1000',
      supportsAllDrives: 'true',
      includeItemsFromAllDrives: 'true',
    });
    if (pageToken) params.set('pageToken', pageToken);

    const res = await fetchDriveWithAutoRefresh(
      `https://www.googleapis.com/drive/v3/files?${params.toString()}`,
      tokenRef,
      profileId
    );
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(`Google Drive folder listing failed (${res.status}): ${errText}`);
    }
    const data = await res.json();
    if (Array.isArray(data.files)) {
      out.push(...(data.files as DriveRawEntry[]));
    }
    pageToken = data.nextPageToken;
  } while (pageToken);

  return out;
}

async function fetchDropboxWithAutoRefresh(
  url: string,
  tokenRef: { token: string },
  makeInit: (token: string) => RequestInit,
  profileId?: string,
  retried401 = false
): Promise<Response> {
  const res = await fetch(url, makeInit(tokenRef.token));
  if (res.status === 401 && !retried401) {
    const fresh = await getValidDropboxAccessToken({
      profileId,
      clientId: DEFAULT_DROPBOX_APP_KEY,
      forceRefresh: true,
    }).catch(() => null);
    if (fresh) {
      tokenRef.token = fresh;
      return fetchDropboxWithAutoRefresh(url, tokenRef, makeInit, profileId, true);
    }
  }
  return res;
}

async function listDropboxEntriesPaginated(
  tokenRef: { token: string },
  folderPath: string,
  recursive: boolean,
  profileId?: string
): Promise<DropboxRawEntry[]> {
  const norm = normalizeDropboxPath(folderPath);
  const out: DropboxRawEntry[] = [];

  let res = await fetchDropboxWithAutoRefresh(
    'https://api.dropboxapi.com/2/files/list_folder',
    tokenRef,
    tok => ({
      method: 'POST',
      headers: {
        Authorization: `Bearer ${tok}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ path: norm, recursive, limit: 2000 }),
    }),
    profileId
  );

  if (res.status === 409) {
    const errText = await res.text().catch(() => '');
    if (errText.includes('not_found')) return [];
    throw new Error(`Dropbox folder listing failed (409): ${errText}`);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(`Dropbox API error (${res.status}): ${errText}`);
  }

  let data = await res.json();
  if (Array.isArray(data.entries)) {
    out.push(...(data.entries as DropboxRawEntry[]));
  }

  while (data.has_more && data.cursor) {
    const cursor = data.cursor;
    res = await fetchDropboxWithAutoRefresh(
      'https://api.dropboxapi.com/2/files/list_folder/continue',
      tokenRef,
      tok => ({
        method: 'POST',
        headers: {
          Authorization: `Bearer ${tok}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ cursor }),
      }),
      profileId
    );
    if (!res.ok) {
      throw new Error(`Dropbox pagination failed (${res.status})`);
    }
    data = await res.json();
    if (Array.isArray(data.entries)) {
      out.push(...(data.entries as DropboxRawEntry[]));
    }
  }

  return out;
}

export async function detectConnectedCloudProviders(
  profileId?: string
): Promise<CloudProviderStatus[]> {
  const pid = profileId || getActiveProfileId();

  const checkGoogle = async (): Promise<CloudProviderStatus> => {
    const rec = getPersistedOAuthRecord('gdrive', pid);
    if (!rec || (!rec.accessToken?.trim() && !rec.refreshToken && !rec.hasRefreshToken)) {
      return { provider: 'gdrive', label: 'Google Drive', connected: false };
    }
    try {
      const token = await getValidGoogleAccessToken({ profileId: pid });
      const freshRec = getPersistedOAuthRecord('gdrive', pid) || rec;
      return {
        provider: 'gdrive',
        label: 'Google Drive',
        connected: Boolean(token?.trim()),
        accountName: freshRec.accountName,
        accountEmail: freshRec.accountEmail,
        scopeMode: freshRec.scopeMode,
      };
    } catch {
      return { provider: 'gdrive', label: 'Google Drive', connected: false };
    }
  };

  const checkDropbox = async (): Promise<CloudProviderStatus> => {
    const rec = getPersistedOAuthRecord('dropbox', pid);
    if (!rec || (!rec.accessToken?.trim() && !rec.refreshToken && !rec.hasRefreshToken)) {
      return { provider: 'dropbox', label: 'Dropbox', connected: false };
    }
    try {
      const token = await getValidDropboxAccessToken({
        profileId: pid,
        clientId: DEFAULT_DROPBOX_APP_KEY,
      });
      const freshRec = getPersistedOAuthRecord('dropbox', pid) || rec;
      return {
        provider: 'dropbox',
        label: 'Dropbox',
        connected: Boolean(token?.trim()),
        accountName: freshRec.accountName,
        accountEmail: freshRec.accountEmail,
      };
    } catch {
      return { provider: 'dropbox', label: 'Dropbox', connected: false };
    }
  };

  return Promise.all([checkGoogle(), checkDropbox()]);
}

export async function signInCloudProviderForImport(
  provider: CloudProviderId,
  profileId?: string
): Promise<void> {
  const pid = profileId || getActiveProfileId();
  if (provider === 'dropbox') {
    await signInWithDropbox({ profileId: pid, clientId: DEFAULT_DROPBOX_APP_KEY });
  } else {
    await launchDirectOAuthFlow({
      provider: 'gdrive',
      driveScopeMode: 'full',
      profileId: pid,
    });
  }
}

export async function browseCloudFolderLevel(
  provider: CloudProviderId,
  folderIdOrPath: string,
  profileId?: string
): Promise<CloudBrowseResult> {
  const pid = profileId || getActiveProfileId();

  if (provider === 'gdrive') {
    const token = await getValidGoogleAccessToken({ profileId: pid });
    if (!token) throw new Error('Google Drive is not signed in. Connect it in Options → Sync & Backup.');
    const tokenRef = { token };
    const entries = await fetchDriveChildrenPaginated(tokenRef, folderIdOrPath || 'root', pid);
    const folders: CloudBrowseFolderItem[] = [];
    const seenFolderIds = new Set<string>();
    let markdownCount = 0;
    let imageCount = 0;

    for (const entry of entries) {
      if (!entry.name || entry.name.startsWith('.') || isIgnoredFolderImportPath(entry.name)) continue;
      const effectiveId =
        entry.mimeType === DRIVE_SHORTCUT_MIME && entry.shortcutDetails?.targetId
          ? entry.shortcutDetails.targetId
          : entry.id;
      const effectiveMime =
        entry.mimeType === DRIVE_SHORTCUT_MIME && entry.shortcutDetails?.targetMimeType
          ? entry.shortcutDetails.targetMimeType
          : entry.mimeType;

      if (effectiveMime === DRIVE_FOLDER_MIME) {
        if (seenFolderIds.has(effectiveId)) continue;
        seenFolderIds.add(effectiveId);
        folders.push({
          id: effectiveId,
          name: entry.name,
          path: entry.name,
          modifiedTime: entry.modifiedTime,
        });
      } else if (isMarkdownFilename(entry.name) || effectiveMime === DRIVE_GDOC_MIME) {
        markdownCount++;
      } else if (isSupportedImageFile(entry.name, effectiveMime)) {
        imageCount++;
      }
    }

    folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    return { folders, markdownCount, imageCount };
  }

  const token = await getValidDropboxAccessToken({
    profileId: pid,
    clientId: DEFAULT_DROPBOX_APP_KEY,
  });
  if (!token) throw new Error('Dropbox is not signed in. Connect it in Options → Sync & Backup.');
  const tokenRef = { token };
  const entries = await listDropboxEntriesPaginated(tokenRef, folderIdOrPath || '', false, pid);
  const folders: CloudBrowseFolderItem[] = [];
  let markdownCount = 0;
  let imageCount = 0;

  for (const entry of entries) {
    if (!entry.name || entry.name.startsWith('.') || isIgnoredFolderImportPath(entry.name)) continue;
    if (entry['.tag'] === 'folder') {
      const displayPath = entry.path_display || entry.path_lower || `/${entry.name}`;
      folders.push({
        id: displayPath,
        name: entry.name,
        path: displayPath,
        modifiedTime: entry.server_modified,
      });
    } else if (entry['.tag'] === 'file') {
      if (isMarkdownFilename(entry.name)) markdownCount++;
      else if (isSupportedImageFile(entry.name)) imageCount++;
    }
  }

  folders.sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
  return { folders, markdownCount, imageCount };
}

export async function scanCloudFolderTree(
  provider: CloudProviderId,
  rootFolderIdOrPath: string,
  rootFolderName: string,
  options?: {
    profileId?: string;
    onProgress?: (progress: FolderImportProgress) => void;
  }
): Promise<PickedFolderPayload> {
  const pid = options?.profileId || getActiveProfileId();
  const report = (stage: string, message: string, current: number, total: number, percentage: number) => {
    options?.onProgress?.({
      stage,
      message,
      current,
      total,
      percentage: Math.max(0, Math.min(100, Math.round(percentage))),
    });
  };

  if (provider === 'gdrive') {
    const token = await getValidGoogleAccessToken({ profileId: pid });
    if (!token) throw new Error('Google Drive is not signed in. Connect it in Options → Sync & Backup.');
    const tokenRef = { token };
    const entries: FolderImportEntry[] = [];
    let skippedSystemCount = 0;

    const queue: Array<{ id: string; relPrefix: string }> = [
      { id: rootFolderIdOrPath || 'root', relPrefix: '' },
    ];
    const visitedFolderIds = new Set<string>();
    const seenFileIds = new Set<string>();
    let scannedFolders = 0;

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visitedFolderIds.has(current.id)) continue;
      visitedFolderIds.add(current.id);
      scannedFolders++;

      report(
        `Scanning Google Drive (${scannedFolders} folder${scannedFolders === 1 ? '' : 's'})…`,
        current.relPrefix || rootFolderName || 'Root',
        scannedFolders,
        scannedFolders + queue.length,
        Math.min(92, Math.round((scannedFolders / Math.max(1, scannedFolders + queue.length)) * 90))
      );

      const children = await fetchDriveChildrenPaginated(tokenRef, current.id, pid);
      for (const item of children) {
        const effectiveId =
          item.mimeType === DRIVE_SHORTCUT_MIME && item.shortcutDetails?.targetId
            ? item.shortcutDetails.targetId
            : item.id;
        const effectiveMime =
          item.mimeType === DRIVE_SHORTCUT_MIME && item.shortcutDetails?.targetMimeType
            ? item.shortcutDetails.targetMimeType
            : item.mimeType;

        const relPath = current.relPrefix ? `${current.relPrefix}/${item.name}` : item.name;
        if (!item.name || isIgnoredFolderImportPath(relPath)) {
          skippedSystemCount++;
          continue;
        }

        if (effectiveMime === DRIVE_FOLDER_MIME) {
          if (!visitedFolderIds.has(effectiveId)) {
            queue.push({ id: effectiveId, relPrefix: relPath });
          }
          continue;
        }

        if (seenFileIds.has(effectiveId)) continue;
        const isMd = isMarkdownFilename(item.name);
        const isGdoc = effectiveMime === DRIVE_GDOC_MIME;
        const isImg = isSupportedImageFile(item.name, effectiveMime);
        if (!isMd && !isGdoc && !isImg) continue;
        seenFileIds.add(effectiveId);

        const normalizedName = isGdoc && !isMd ? `${item.name}.md` : item.name;
        const normalizedRelPath = isGdoc && !isMd ? `${relPath}.md` : relPath;
        const lastModified = item.modifiedTime ? new Date(item.modifiedTime).getTime() : undefined;

        entries.push({
          relativePath: normalizedRelPath,
          name: normalizedName,
          size: item.size ? Number(item.size) : undefined,
          lastModified,
          sourceFileId: effectiveId,
          sourceProvider: 'gdrive',
          readText: async () => {
            if (isGdoc) {
              const mdRes = await fetchDriveWithAutoRefresh(
                `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(effectiveId)}/export?mimeType=text%2Fmarkdown`,
                tokenRef,
                pid
              );
              if (mdRes.ok) return mdRes.text();
              if (mdRes.status === 400) {
                const txtRes = await fetchDriveWithAutoRefresh(
                  `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(effectiveId)}/export?mimeType=text%2Fplain`,
                  tokenRef,
                  pid
                );
                if (txtRes.ok) return txtRes.text();
              }
              throw new Error(`Could not export Google Doc "${item.name}".`);
            }
            const mediaRes = await fetchDriveWithAutoRefresh(
              `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(effectiveId)}?alt=media&acknowledgeAbuse=true&supportsAllDrives=true`,
              tokenRef,
              pid
            );
            if (!mediaRes.ok) {
              throw new Error(`Could not download "${item.name}" (${mediaRes.status}).`);
            }
            return mediaRes.text();
          },
          readBlob: async () => {
            const mediaRes = await fetchDriveWithAutoRefresh(
              `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(effectiveId)}?alt=media&acknowledgeAbuse=true&supportsAllDrives=true`,
              tokenRef,
              pid
            );
            if (!mediaRes.ok) {
              throw new Error(`Could not download "${item.name}" (${mediaRes.status}).`);
            }
            const rawBlob = await mediaRes.blob();
            const resolvedMime = inferImageMimeType(normalizedName, rawBlob.type || effectiveMime);
            return rawBlob.type === resolvedMime
              ? rawBlob
              : new Blob([rawBlob], { type: resolvedMime });
          },
        });
      }
    }

    report('Scan complete', `Found ${entries.length} supported file(s).`, scannedFolders, scannedFolders, 100);
    return {
      folderName: rootFolderName || 'Google Drive Vault',
      entries,
      skippedSystemCount,
      source: 'gdrive',
      sourcePath: rootFolderName || 'My Drive',
    };
  }

  // Dropbox recursive paginated scan
  const token = await getValidDropboxAccessToken({
    profileId: pid,
    clientId: DEFAULT_DROPBOX_APP_KEY,
  });
  if (!token) throw new Error('Dropbox is not signed in. Connect it in Options → Sync & Backup.');
  const tokenRef = { token };
  const basePath = normalizeDropboxPath(rootFolderIdOrPath || '');
  const baseLower = basePath.toLowerCase();

  report('Scanning Dropbox folder tree…', basePath || '/', 0, 1, 20);
  const rawEntries = await listDropboxEntriesPaginated(tokenRef, basePath, true, pid);

  const entries: FolderImportEntry[] = [];
  const seenIds = new Set<string>();
  let skippedSystemCount = 0;

  for (const item of rawEntries) {
    if (item['.tag'] !== 'file') continue;
    const displayPath = item.path_display || item.path_lower || `/${item.name}`;
    let relPath = displayPath;
    if (baseLower && displayPath.toLowerCase().startsWith(`${baseLower}/`)) {
      relPath = displayPath.slice(basePath.length + 1);
    } else if (displayPath.startsWith('/')) {
      relPath = displayPath.slice(1);
    }

    if (!relPath || isIgnoredFolderImportPath(relPath)) {
      skippedSystemCount++;
      continue;
    }

    const isMd = isMarkdownFilename(item.name);
    const isImg = isSupportedImageFile(item.name);
    if (!isMd && !isImg) continue;

    const uniqueSourceId = (item.id || item.path_lower || displayPath).trim();
    if (seenIds.has(uniqueSourceId)) continue;
    seenIds.add(uniqueSourceId);

    const downloadPath = normalizeDropboxPath(displayPath);
    const lastModified = item.server_modified ? new Date(item.server_modified).getTime() : undefined;

    entries.push({
      relativePath: relPath,
      name: item.name,
      size: item.size,
      lastModified,
      sourceFileId: uniqueSourceId,
      sourceProvider: 'dropbox',
      readText: async () => {
        const res = await fetchDropboxWithAutoRefresh(
          'https://content.dropboxapi.com/2/files/download',
          tokenRef,
          tok => ({
            method: 'POST',
            headers: {
              Authorization: `Bearer ${tok}`,
              'Dropbox-API-Arg': encodeDropboxApiArg({ path: downloadPath }),
            },
          }),
          pid
        );
        if (!res.ok) {
          throw new Error(`Could not download "${item.name}" from Dropbox (${res.status}).`);
        }
        return res.text();
      },
      readBlob: async () => {
        const res = await fetchDropboxWithAutoRefresh(
          'https://content.dropboxapi.com/2/files/download',
          tokenRef,
          tok => ({
            method: 'POST',
            headers: {
              Authorization: `Bearer ${tok}`,
              'Dropbox-API-Arg': encodeDropboxApiArg({ path: downloadPath }),
            },
          }),
          pid
        );
        if (!res.ok) {
          throw new Error(`Could not download "${item.name}" from Dropbox (${res.status}).`);
        }
        const rawBlob = await res.blob();
        const resolvedMime = inferImageMimeType(item.name, rawBlob.type);
        return rawBlob.type === resolvedMime
          ? rawBlob
          : new Blob([rawBlob], { type: resolvedMime });
      },
    });
  }

  report('Scan complete', `Found ${entries.length} supported file(s).`, rawEntries.length, rawEntries.length, 100);
  return {
    folderName: rootFolderName || basePath.split('/').pop() || 'Dropbox Vault',
    entries,
    skippedSystemCount,
    source: 'dropbox',
    sourcePath: basePath || '/',
  };
}
