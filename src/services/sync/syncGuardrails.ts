import { Note, SyncConfig, SyncMode } from '../../types/note';
import {
  DEFAULT_PROFILE_ID,
  getActiveProfileId,
  readProfileLocalStorage,
  removeProfileLocalStorage,
  writeProfileLocalStorage,
} from '../profileManager';
import { getGoogleDriveAccessToken } from '../auth/firebaseAuth';
import { getPersistedOAuthToken } from '../auth/directOAuth';

export const SYNC_PAUSED_STORAGE_KEY = 'notenotes_sync_paused_v1';
export const BULK_DELETE_THRESHOLD = 5;
export const DEFAULT_AUTO_SYNC_INTERVAL_MINUTES = 10;
export const ALLOWED_AUTO_SYNC_INTERVALS = [0, 5, 10, 15] as const;
export type AutoSyncIntervalMinutes = (typeof ALLOWED_AUTO_SYNC_INTERVALS)[number];

export function isBackgroundSyncPaused(profileId?: string): boolean {
  const id = profileId || getActiveProfileId();
  const raw = readProfileLocalStorage(
    id,
    'sync_paused_v1',
    id === DEFAULT_PROFILE_ID ? SYNC_PAUSED_STORAGE_KEY : undefined
  );
  return raw === 'true';
}

export function setBackgroundSyncPaused(paused: boolean, profileId?: string): void {
  const id = profileId || getActiveProfileId();
  const legacyKey = id === DEFAULT_PROFILE_ID ? SYNC_PAUSED_STORAGE_KEY : undefined;
  if (paused) {
    writeProfileLocalStorage(id, 'sync_paused_v1', 'true', legacyKey);
  } else {
    removeProfileLocalStorage(id, 'sync_paused_v1', legacyKey);
  }
}

export function getEffectiveSyncMode(config?: SyncConfig | null): SyncMode {
  const mode = config?.syncMode;
  if (mode === 'merge' || mode === 'push' || mode === 'pull') {
    return mode;
  }
  // Safe Pull-First default so newly connected accounts never overwrite remote Drive files
  return 'pull';
}

export function normalizeSyncIntervalMinutes(
  minutes?: number,
  autoSync?: boolean
): AutoSyncIntervalMinutes {
  if (autoSync === false || minutes === 0) return 0;
  if (minutes === 5 || minutes === 10 || minutes === 15) return minutes;
  return DEFAULT_AUTO_SYNC_INTERVAL_MINUTES;
}

export function isSyncTargetConfigured(
  config?: SyncConfig | null,
  profileId?: string
): boolean {
  if (!config || config.target === 'none') return false;
  const pid = profileId || getActiveProfileId();
  if (config.target === 'gdrive') {
    return Boolean(
      config.gdriveAccessToken?.trim() || getGoogleDriveAccessToken('backup', pid)
    );
  }
  if (config.target === 'onedrive') {
    return Boolean(
      config.oneDriveAccessToken?.trim() || getPersistedOAuthToken('onedrive', pid)
    );
  }
  if (config.target === 'dropbox') {
    return Boolean(
      config.dropboxAccessToken?.trim() || getPersistedOAuthToken('dropbox', pid)
    );
  }
  if (config.target === 'webdav') {
    return Boolean(config.webdavUrl?.trim());
  }
  if (config.target === 's3') {
    return Boolean(config.s3Endpoint?.trim() && config.s3Bucket?.trim());
  }
  if (config.target === 'local') {
    return Boolean(config.localFolderPath?.trim());
  }
  if (config.target === 'firebase') {
    return true;
  }
  return false;
}

export function formatManifestBackupFilename(date = new Date()): string {
  const pad = (n: number) => n.toString().padStart(2, '0');
  const yyyymmdd = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}`;
  const hhmm = `${pad(date.getHours())}${pad(date.getMinutes())}`;
  return `manifest.backup-${yyyymmdd}-${hhmm}.json`;
}

export function isActiveLocalVaultEmpty(notes: Note[]): boolean {
  return !notes.some(n => !n.trash);
}

export function exceedsBulkDeleteThreshold(deleteCount: number): boolean {
  return deleteCount > BULK_DELETE_THRESHOLD;
}

export function formatSyncModeLabel(mode: SyncMode): string {
  if (mode === 'push') return 'Push Local → Drive';
  if (mode === 'pull') return 'Pull Drive → Local (Safe Restore)';
  return 'Two-Way Merge';
}
