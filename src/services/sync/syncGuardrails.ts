import { Note, SyncConfig, SyncMode } from '../../types/note';
import {
  DEFAULT_PROFILE_ID,
  getActiveProfileId,
  readProfileLocalStorage,
  removeProfileLocalStorage,
  writeProfileLocalStorage,
} from '../profileManager';

export const SYNC_PAUSED_STORAGE_KEY = 'notenotes_sync_paused_v1';
export const BULK_DELETE_THRESHOLD = 5;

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
  return 'merge';
}

export function isActiveLocalVaultEmpty(notes: Note[]): boolean {
  return !notes.some(n => !n.trash);
}

export function exceedsBulkDeleteThreshold(deleteCount: number): boolean {
  return deleteCount > BULK_DELETE_THRESHOLD;
}

export function formatSyncModeLabel(mode: SyncMode): string {
  if (mode === 'push') return 'Push Local → Drive';
  if (mode === 'pull') return 'Pull Drive → Local';
  return 'Two-Way Merge';
}
