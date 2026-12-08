import {
  DriveBackupStatus,
  Note,
  SyncChannelPhase,
  SyncChannelStatus,
  SyncConfig,
  SyncTargetType,
} from '../../types/note';
import {
  exceedsBulkDeleteThreshold,
  isNoteTrashed,
  isSpecificSyncTargetConfigured,
} from './syncGuardrails';

export { isNoteTrashed };

export function isHiddenSyncNotebook(notebook?: string): boolean {
  if (!notebook) return false;
  return /(^|\/)\.[^/]+(\/|$)/i.test(notebook.replace(/\\/g, '/').trim());
}

export function filterActiveSyncNotes(notes: Note[]): Note[] {
  return notes.filter(n => !isNoteTrashed(n) && !isHiddenSyncNotebook(n.notebook));
}

export function isTrashedRemotePath(path: string): boolean {
  const clean = (path || '').replace(/\\/g, '/').trim();
  return /(^|\/)\.trash(\/|$)/i.test(clean);
}

export function isTrashedRemotePayload(file: { path: string; content?: string }): boolean {
  if (isTrashedRemotePath(file.path)) return true;
  const lowerPath = (file.path || '').replace(/\\/g, '/').trim().toLowerCase();
  if (
    !lowerPath ||
    lowerPath === 'manifest.json' ||
    lowerPath.endsWith('.json') ||
    lowerPath.endsWith('.enc')
  ) {
    return false;
  }
  const raw = file.content || '';
  if (!raw.startsWith('---')) return false;
  const endIdx = raw.indexOf('\n---', 3);
  if (endIdx <= 0) return false;
  const fm = raw.substring(3, endIdx);
  if (/^trash:\s*true\b/im.test(fm)) return true;
  if (/^isTrashed:\s*true\b/im.test(fm)) return true;
  const deletedAtMatch = fm.match(/^deletedAt:\s*(\d+)\b/im);
  if (deletedAtMatch && Number(deletedAtMatch[1]) > 0) return true;
  return false;
}

export function normalizeSyncNotePathKey(
  notebook: string,
  title: string,
  stripPrefixes?: { rootBackupFolder?: string; profileSlug?: string }
): string {
  const parts = (notebook || '')
    .replace(/\\/g, '/')
    .split('/')
    .map(s => s.trim())
    .filter(Boolean);
  if (stripPrefixes?.rootBackupFolder || stripPrefixes?.profileSlug) {
    const rootLower = (stripPrefixes.rootBackupFolder || '').toLowerCase();
    if (
      parts.length > 0 &&
      ['notenotes_backup', rootLower, 'google drive'].filter(Boolean).includes(parts[0].toLowerCase())
    ) {
      parts.shift();
    }
    if (
      stripPrefixes.profileSlug &&
      parts.length > 0 &&
      parts[0].toLowerCase() === stripPrefixes.profileSlug.toLowerCase()
    ) {
      parts.shift();
    }
  }
  const cleanTitle = (title || 'Untitled Note')
    .replace(/[\\/:*?"<>|]/g, '_')
    .trim()
    .replace(/\.(md|markdown|mdown|mkd|enc)$/i, '')
    .toLowerCase();
  return `${parts.join('/').toLowerCase()}:::${cleanTitle}`;
}

export interface PushStaleClassification<TRemote> {
  softTrashedRemote: TRemote[];
  unaccountedRemoteDeletes: TRemote[];
  allStaleRemote: TRemote[];
  matchedTrashedNoteIds: string[];
  requiresBulkDeleteConfirmation: boolean;
}

/**
 * Classifies remote files missing from active local notes during Push:
 * - Remote files matching notes present in local Trash (`softTrashedRemote`) are
 *   deleted/trashed on the remote target automatically without tripping the >5
 *   bulk-delete circuit breaker.
 * - Remote files that vanished without matching any active or trashed local note
 *   (`unaccountedRemoteDeletes`) still enforce the >5 bulk-delete confirmation.
 */
export function classifyStaleRemoteFilesForPush<TRemote>(params: {
  remoteEntries: TRemote[];
  activeLocalNotes: Note[];
  trashedLocalNotes: Note[];
  getRemoteDriveId?: (entry: TRemote) => string | undefined;
  getRemoteNoteId?: (entry: TRemote) => string | undefined;
  getRemoteNotebook: (entry: TRemote) => string;
  getRemoteTitle: (entry: TRemote) => string;
  stripPrefixes?: { rootBackupFolder?: string; profileSlug?: string };
}): PushStaleClassification<TRemote> {
  const {
    remoteEntries,
    activeLocalNotes,
    trashedLocalNotes,
    getRemoteDriveId,
    getRemoteNoteId,
    getRemoteNotebook,
    getRemoteTitle,
    stripPrefixes,
  } = params;

  const makeKey = (nb: string, title: string) =>
    normalizeSyncNotePathKey(nb, title, stripPrefixes);

  const activeById = new Map<string, Note>();
  const activeByDriveId = new Map<string, Note>();
  const activeByPathKey = new Map<string, Note>();
  for (const n of activeLocalNotes) {
    activeById.set(n.id, n);
    if (n.driveBackupFileId) activeByDriveId.set(n.driveBackupFileId, n);
    activeByPathKey.set(makeKey(n.notebook, n.title), n);
  }

  const trashedById = new Map<string, Note>();
  const trashedByDriveId = new Map<string, Note>();
  const trashedByPathKey = new Map<string, Note>();
  for (const n of trashedLocalNotes) {
    trashedById.set(n.id, n);
    if (n.driveBackupFileId) trashedByDriveId.set(n.driveBackupFileId, n);
    trashedByPathKey.set(makeKey(n.notebook, n.title), n);
  }

  const matchInMaps = (
    entry: TRemote,
    byDriveId: Map<string, Note>,
    byId: Map<string, Note>,
    byPathKey: Map<string, Note>
  ): Note | undefined => {
    const driveId = getRemoteDriveId?.(entry);
    if (driveId && byDriveId.has(driveId)) return byDriveId.get(driveId);
    const noteId = getRemoteNoteId?.(entry);
    if (noteId && byId.has(noteId)) return byId.get(noteId);
    const key = makeKey(getRemoteNotebook(entry), getRemoteTitle(entry));
    return byPathKey.get(key);
  };

  const softTrashedRemote: TRemote[] = [];
  const unaccountedRemoteDeletes: TRemote[] = [];
  const allStaleRemote: TRemote[] = [];
  const matchedTrashedIdsSet = new Set<string>();

  for (const entry of remoteEntries) {
    if (matchInMaps(entry, activeByDriveId, activeById, activeByPathKey)) {
      continue;
    }
    allStaleRemote.push(entry);
    const trashedMatch = matchInMaps(entry, trashedByDriveId, trashedById, trashedByPathKey);
    if (trashedMatch) {
      softTrashedRemote.push(entry);
      matchedTrashedIdsSet.add(trashedMatch.id);
    } else {
      unaccountedRemoteDeletes.push(entry);
    }
  }

  return {
    softTrashedRemote,
    unaccountedRemoteDeletes,
    allStaleRemote,
    matchedTrashedNoteIds: Array.from(matchedTrashedIdsSet),
    requiresBulkDeleteConfirmation: exceedsBulkDeleteThreshold(unaccountedRemoteDeletes.length),
  };
}

export interface SyncChannelRuntimeState {
  status: SyncChannelPhase;
  progress: number;
  current: number;
  total: number;
  lastSyncAt?: number;
  error?: string;
}

export const INITIAL_SYNC_CHANNEL_RUNTIME: SyncChannelRuntimeState = {
  status: 'idle',
  progress: 0,
  current: 0,
  total: 0,
};

export function getSyncTargetDisplayName(target?: SyncTargetType): string {
  switch (target) {
    case 'gdrive':
      return 'Google Drive';
    case 'dropbox':
      return 'Dropbox';
    case 'onedrive':
      return 'OneDrive';
    case 'local':
      return 'Local Folder';
    case 'webdav':
      return 'WebDAV';
    case 's3':
      return 'S3';
    case 'firebase':
      return 'Firebase';
    default:
      return 'None';
  }
}

export function isSecondaryMirrorEnabled(config?: SyncConfig | null): boolean {
  return Boolean(
    config?.secondaryMirrorEnabled &&
      config.secondaryTarget &&
      config.secondaryTarget !== 'none' &&
      config.secondaryTarget !== config.target
  );
}

export function formatChannelSyncText(
  status: SyncChannelPhase,
  current: number,
  total: number,
  idleLabel: 'Idle' | 'Ready' = 'Idle'
): string {
  if (status === 'syncing') {
    return total > 0 ? `Syncing ${current}/${total}` : 'Syncing…';
  }
  if (status === 'paused') return 'Paused';
  if (status === 'error') return 'Error';
  if (status === 'up-to-date') return 'Up to date';
  return idleLabel;
}

export function resolvePrimarySyncStatus(params: {
  syncConfig: SyncConfig;
  profileId?: string;
  runtime: SyncChannelRuntimeState;
  isPaused: boolean;
  isBackingUpDrive?: boolean;
  driveBackupStatus?: DriveBackupStatus;
  driveSessionExpired?: boolean;
  driveBackupError?: string | null;
}): SyncChannelStatus {
  const {
    syncConfig,
    profileId,
    runtime,
    isPaused,
    isBackingUpDrive = false,
    driveBackupStatus,
    driveSessionExpired = false,
    driveBackupError = null,
  } = params;

  const target = syncConfig.target;
  const label = getSyncTargetDisplayName(target);
  const configured = isSpecificSyncTargetConfigured(target, syncConfig, profileId);

  if (runtime.status === 'syncing' || (target === 'gdrive' && isBackingUpDrive)) {
    const current = runtime.current;
    const total = runtime.total;
    const progress =
      runtime.status === 'syncing'
        ? Math.max(4, Math.min(100, runtime.progress))
        : 35;
    return {
      target,
      label,
      status: 'syncing',
      statusText: formatChannelSyncText('syncing', current, total),
      progress,
      current,
      total,
      isPaused,
      lastSyncAt: runtime.lastSyncAt,
    };
  }

  if (isPaused) {
    return {
      target,
      label,
      status: 'paused',
      statusText: 'Paused',
      progress: 0,
      current: 0,
      total: 0,
      isPaused: true,
      lastSyncAt: runtime.lastSyncAt,
    };
  }

  if (
    runtime.status === 'error' ||
    (target === 'gdrive' && (driveSessionExpired || Boolean(driveBackupError)))
  ) {
    return {
      target,
      label,
      status: 'error',
      statusText: 'Error',
      progress: 0,
      current: 0,
      total: 0,
      isPaused: false,
      lastSyncAt: runtime.lastSyncAt,
      error:
        runtime.error ||
        (driveSessionExpired ? 'Drive session expired — reconnect' : driveBackupError || undefined),
    };
  }

  if (
    runtime.status === 'up-to-date' ||
    (target === 'gdrive' && driveBackupStatus?.state === 'up-to-date')
  ) {
    return {
      target,
      label,
      status: 'up-to-date',
      statusText: 'Up to date',
      progress: 100,
      current: 0,
      total: 0,
      isPaused: false,
      lastSyncAt: runtime.lastSyncAt ?? driveBackupStatus?.lastRunAt,
    };
  }

  return {
    target,
    label,
    status: 'idle',
    statusText: configured ? 'Ready' : 'Idle',
    progress: 0,
    current: 0,
    total: 0,
    isPaused: false,
    lastSyncAt: runtime.lastSyncAt ?? driveBackupStatus?.lastRunAt,
  };
}

export function resolveSecondarySyncStatus(params: {
  syncConfig: SyncConfig;
  profileId?: string;
  runtime: SyncChannelRuntimeState;
  isPaused: boolean;
}): SyncChannelStatus | null {
  const { syncConfig, profileId, runtime, isPaused } = params;
  if (!isSecondaryMirrorEnabled(syncConfig)) return null;

  const target = syncConfig.secondaryTarget!;
  const label = getSyncTargetDisplayName(target);
  const configured = isSpecificSyncTargetConfigured(target, syncConfig, profileId);

  if (runtime.status === 'syncing') {
    return {
      target,
      label,
      status: 'syncing',
      statusText: formatChannelSyncText('syncing', runtime.current, runtime.total, 'Ready'),
      progress: Math.max(4, Math.min(100, runtime.progress)),
      current: runtime.current,
      total: runtime.total,
      isPaused,
      lastSyncAt: runtime.lastSyncAt,
    };
  }

  if (isPaused) {
    return {
      target,
      label,
      status: 'paused',
      statusText: 'Paused',
      progress: 0,
      current: 0,
      total: 0,
      isPaused: true,
      lastSyncAt: runtime.lastSyncAt,
    };
  }

  if (runtime.status === 'error') {
    return {
      target,
      label,
      status: 'error',
      statusText: 'Error',
      progress: 0,
      current: 0,
      total: 0,
      isPaused: false,
      lastSyncAt: runtime.lastSyncAt,
      error: runtime.error,
    };
  }

  if (runtime.status === 'up-to-date') {
    return {
      target,
      label,
      status: 'up-to-date',
      statusText: 'Up to date',
      progress: 100,
      current: 0,
      total: 0,
      isPaused: false,
      lastSyncAt: runtime.lastSyncAt,
    };
  }

  return {
    target,
    label,
    status: 'idle',
    statusText: configured ? 'Ready' : 'Idle',
    progress: 0,
    current: 0,
    total: 0,
    isPaused: false,
    lastSyncAt: runtime.lastSyncAt,
  };
}
