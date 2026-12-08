import { SyncConfig } from '../../../types/note';
import { RemoteFile, SyncTargetAdapter } from '../types';
import {
  DEFAULT_PROFILE_ID,
  getActiveProfileId,
  readProfileLocalStorage,
  resolveProfileRemoteBasePath,
  writeProfileLocalStorage,
} from '../../profileManager';
import { isTrashedRemotePath, isTrashedRemotePayload } from '../syncManager';

const LEGACY_LOCAL_FOLDER_CACHE_KEY = 'notenotes_local_folder_cache';

function readScopedFolderFiles(profileId: string): RemoteFile[] {
  const stored = readProfileLocalStorage(
    profileId,
    'local_folder_cache',
    profileId === DEFAULT_PROFILE_ID ? LEGACY_LOCAL_FOLDER_CACHE_KEY : undefined
  );
  if (!stored) return [];
  try {
    const parsed = JSON.parse(stored);
    return Array.isArray(parsed) ? (parsed as RemoteFile[]) : [];
  } catch {
    return [];
  }
}

function writeScopedFolderFiles(profileId: string, files: RemoteFile[]): void {
  writeProfileLocalStorage(
    profileId,
    'local_folder_cache',
    JSON.stringify(files),
    profileId === DEFAULT_PROFILE_ID ? LEGACY_LOCAL_FOLDER_CACHE_KEY : undefined
  );
}

function resolveProfileStorageId(config: SyncConfig): string {
  const activeId = getActiveProfileId();
  if (!config.profileSlug) return activeId;
  return activeId;
}

export const localFolderAdapter: SyncTargetAdapter = {
  name: 'Local Folder / FS Access',

  async testConnection(_config: SyncConfig): Promise<boolean> {
    return true;
  },

  async listFiles(config: SyncConfig): Promise<RemoteFile[]> {
    const profileId = resolveProfileStorageId(config);
    const basePrefix = `${resolveProfileRemoteBasePath(config)}/`;
    const all = readScopedFolderFiles(profileId);
    return all
      .map(f => ({
        ...f,
        path: f.path.startsWith(basePrefix) ? f.path.slice(basePrefix.length) : f.path,
      }))
      .filter(f => !isTrashedRemotePath(f.path));
  },

  async uploadFile(config: SyncConfig, file: RemoteFile): Promise<void> {
    if (isTrashedRemotePayload(file)) return;
    const profileId = resolveProfileStorageId(config);
    const basePrefix = `${resolveProfileRemoteBasePath(config)}/`;
    const cleanRel = file.path.replace(/\\/g, '/').replace(/^\/+/, '');
    const scopedPath = cleanRel.startsWith(basePrefix) ? cleanRel : `${basePrefix}${cleanRel}`;

    const files = readScopedFolderFiles(profileId);
    const nextFile: RemoteFile = { ...file, path: scopedPath };
    const index = files.findIndex(f => f.path === scopedPath || f.path === cleanRel);
    if (index >= 0) {
      files[index] = nextFile;
    } else {
      files.push(nextFile);
    }
    writeScopedFolderFiles(profileId, files);
  },

  async deleteFile(config: SyncConfig, path: string): Promise<void> {
    const profileId = resolveProfileStorageId(config);
    const basePrefix = `${resolveProfileRemoteBasePath(config)}/`;
    const cleanRel = path.replace(/\\/g, '/').replace(/^\/+/, '');
    const scopedPath = cleanRel.startsWith(basePrefix) ? cleanRel : `${basePrefix}${cleanRel}`;

    const files = readScopedFolderFiles(profileId);
    const filtered = files.filter(f => f.path !== scopedPath && f.path !== cleanRel);
    writeScopedFolderFiles(profileId, filtered);
  },
};
