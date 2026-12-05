import {
  DriveBackupStatus,
  SyncChannelPhase,
  SyncChannelStatus,
  SyncConfig,
  SyncTargetType,
} from '../../types/note';
import { isSpecificSyncTargetConfigured } from './syncGuardrails';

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
