import React from 'react';
import {
  AlertCircle,
  ArrowDownLeft,
  ArrowUpRight,
  CheckCircle2,
  Cloud,
  Database,
  FolderOpen,
  HardDrive,
  PauseCircle,
  PlayCircle,
  RefreshCw,
} from 'lucide-react';
import {
  AppThemePreset,
  ProfileColorValue,
  SyncChannelStatus,
  SyncConfig,
  SyncTargetType,
} from '../types/note';
import {
  formatSyncStatusBadgeLabel,
  getEffectiveSyncMode,
  isSpecificSyncTargetConfigured,
  normalizeSyncIntervalMinutes,
} from '../services/sync/syncGuardrails';
import { resolveProfileColorStyles } from '../services/profileManager';
import { AutoSyncCountdown } from './AutoSyncCountdown';

interface DualSyncStatusBarProps {
  profileId?: string;
  activeProfileName: string;
  activeProfileColor?: ProfileColorValue;
  activeTheme?: AppThemePreset;
  primarySync: SyncChannelStatus;
  secondarySync: SyncChannelStatus | null;
  syncConfig?: SyncConfig;
  nextAutoSyncAt?: number | null;
  isSyncing?: boolean;
  onPushPrimary: () => void;
  onPushSecondary: () => void;
  onTogglePrimaryPaused: () => void;
  onToggleSecondaryPaused: () => void;
  onOpenSyncSettings: () => void;
}

const DropboxGlyph: React.FC<{ className?: string }> = ({ className = 'w-3 h-3' }) => (
  <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden="true">
    <path d="M7.5 3L2 6.6l5.5 3.6L13 6.6 7.5 3zm9 0L11 6.6l5.5 3.6L22 6.6 16.5 3zM2 13.8l5.5 3.6L13 13.8l-5.5-3.6L2 13.8zm14.5-3.6L11 13.8l5.5 3.6 5.5-3.6-5.5-3.6zM7.5 18.6l4.5 2.9 4.5-2.9-4.5-3-4.5 3z" />
  </svg>
);

const SyncProviderIcon: React.FC<{ target: SyncTargetType; status: SyncChannelStatus['status'] }> = ({
  target,
  status,
}) => {
  const colorClass =
    status === 'syncing'
      ? 'text-cyan-400'
      : status === 'paused'
      ? 'text-amber-400'
      : status === 'error'
      ? 'text-red-400'
      : status === 'up-to-date'
      ? 'text-emerald-400'
      : target === 'dropbox'
      ? 'text-sky-400'
      : 'text-zinc-400';

  if (status === 'syncing') {
    return <RefreshCw size={11} className={`animate-spin shrink-0 ${colorClass}`} />;
  }
  if (target === 'dropbox') {
    return <DropboxGlyph className={`w-3 h-3 shrink-0 ${colorClass}`} />;
  }
  if (target === 'local') {
    return <FolderOpen size={11} className={`shrink-0 ${colorClass}`} />;
  }
  if (target === 'webdav' || target === 's3') {
    return <HardDrive size={11} className={`shrink-0 ${colorClass}`} />;
  }
  if (target === 'firebase') {
    return <Database size={11} className={`shrink-0 ${colorClass}`} />;
  }
  return <Cloud size={11} className={`shrink-0 ${colorClass}`} />;
};

const ChannelProgressTrack: React.FC<{ progress: number }> = ({ progress }) => {
  const clamped = Math.max(4, Math.min(100, Math.round(progress)));
  return (
    <svg
      className="w-10 h-1.5 shrink-0 overflow-hidden rounded"
      viewBox="0 0 100 6"
      role="progressbar"
      aria-valuenow={clamped}
      aria-valuemin={0}
      aria-valuemax={100}
    >
      <rect x="0" y="0" width="100" height="6" rx="3" className="fill-zinc-800" />
      <rect x="0" y="0" width={clamped} height="6" rx="3" className="fill-cyan-400 transition-all duration-300" />
    </svg>
  );
};

const StatusBadgeIcon: React.FC<{ status: SyncChannelStatus['status'] }> = ({ status }) => {
  if (status === 'paused') return <PauseCircle size={10} className="text-amber-400 shrink-0" />;
  if (status === 'error') return <AlertCircle size={10} className="text-red-400 shrink-0" />;
  if (status === 'up-to-date') return <CheckCircle2 size={10} className="text-emerald-400 shrink-0" />;
  return null;
};

export const DualSyncStatusBar: React.FC<DualSyncStatusBarProps> = ({
  profileId = 'default',
  activeProfileName,
  activeProfileColor = 'cyan',
  activeTheme = 'dark',
  primarySync,
  secondarySync,
  syncConfig,
  nextAutoSyncAt = null,
  isSyncing = false,
  onPushPrimary,
  onPushSecondary,
  onTogglePrimaryPaused,
  onToggleSecondaryPaused,
  onOpenSyncSettings,
}) => {
  const profileColorStyles = resolveProfileColorStyles(activeProfileColor, activeTheme);
  const effectiveMode = syncConfig ? getEffectiveSyncMode(syncConfig) : 'pull';
  const intervalMinutes = syncConfig
    ? normalizeSyncIntervalMinutes(syncConfig.syncIntervalMinutes, syncConfig.autoSync)
    : 0;
  const primaryConfigured = syncConfig
    ? isSpecificSyncTargetConfigured(primarySync.target, syncConfig, profileId)
    : false;

  const getToneClass = (status: SyncChannelStatus['status']) => {
    if (status === 'syncing') return 'text-cyan-300';
    if (status === 'paused') return 'text-amber-300';
    if (status === 'error') return 'text-red-300';
    if (status === 'up-to-date') return 'text-emerald-300';
    return 'text-zinc-300';
  };

  const directionLabel = formatSyncStatusBadgeLabel(syncConfig, primarySync.isPaused);
  const directionPillClass = primarySync.isPaused
    ? 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25'
    : effectiveMode === 'pull'
    ? 'bg-sky-500/15 border-sky-500/35 text-sky-300 hover:bg-sky-500/25'
    : intervalMinutes > 0
    ? 'bg-emerald-500/15 border-emerald-500/40 text-emerald-300 hover:bg-emerald-500/25'
    : 'bg-cyan-500/15 border-cyan-500/35 text-cyan-300 hover:bg-cyan-500/25';

  return (
    <div className="flex items-center gap-2 shrink-0">
      {/* Persistent Color-Coded Sync Direction Pill */}
      <button
        type="button"
        onClick={onOpenSyncSettings}
        className={`flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-semibold tracking-tight transition ${directionPillClass}`}
        title={`Sync Mode: ${directionLabel} — Click to configure in Options → Sync & Backup`}
      >
        {primarySync.isPaused ? (
          <PauseCircle size={10} className="shrink-0" />
        ) : effectiveMode === 'pull' ? (
          <ArrowDownLeft size={10} className="shrink-0" />
        ) : (
          <ArrowUpRight size={10} className="shrink-0" />
        )}
        <span>{directionLabel}</span>
      </button>

      {/* Sync Bar 1 — Primary Target */}
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={onOpenSyncSettings}
          style={{ borderColor: profileColorStyles.badgeStyle.borderColor }}
          className="flex items-center gap-1.5 px-1.5 py-0.5 rounded bg-zinc-800/70 hover:bg-zinc-800 border border-zinc-700/70 text-[10px] transition"
          title={
            primarySync.error
              ? `${primarySync.label} (${activeProfileName}): ${primarySync.error}`
              : `Primary Sync: ${primarySync.label} (${activeProfileName}) · ${primarySync.statusText} — Click to configure`
          }
        >
          <SyncProviderIcon target={primarySync.target} status={primarySync.status} />
          <span className="font-medium text-zinc-200 hidden md:inline">{primarySync.label}</span>
          <span
            style={profileColorStyles.badgeStyle}
            className="inline-flex items-center gap-1 px-1.5 py-px rounded border font-mono text-[9px] max-w-[82px] truncate"
            title={`Active profile: ${activeProfileName}`}
          >
            <span className="w-1.5 h-1.5 rounded-full shrink-0" style={profileColorStyles.dotStyle} />
            <span className="truncate">{activeProfileName}</span>
          </span>
          <StatusBadgeIcon status={primarySync.status} />
          <span className={`font-medium ${getToneClass(primarySync.status)}`}>
            {primarySync.statusText}
          </span>
          {primarySync.status === 'syncing' && (
            <ChannelProgressTrack progress={primarySync.progress} />
          )}
          {syncConfig && effectiveMode === 'push' && !primarySync.isPaused && (
            <AutoSyncCountdown
              compact
              nextAutoSyncAt={nextAutoSyncAt}
              intervalMinutes={intervalMinutes}
              syncPaused={primarySync.isPaused}
              isConfigured={primaryConfigured}
              syncMode={effectiveMode}
            />
          )}
        </button>

        <button
          type="button"
          onClick={onPushPrimary}
          disabled={isSyncing || primarySync.status === 'syncing' || primarySync.target === 'none'}
          className="flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-zinc-700/80 bg-zinc-800/80 hover:bg-cyan-600/20 hover:border-cyan-500/40 hover:text-cyan-200 disabled:opacity-40 disabled:pointer-events-none text-zinc-300 text-[10px] font-medium transition"
          title={`Push local notes to ${primarySync.label} (${activeProfileName})`}
        >
          <ArrowUpRight size={10} />
          <span>Push</span>
        </button>

        <button
          type="button"
          onClick={onTogglePrimaryPaused}
          className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium transition ${
            primarySync.isPaused
              ? 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25'
              : 'bg-zinc-800/80 border-zinc-700/80 text-zinc-300 hover:text-white hover:bg-zinc-700/80'
          }`}
          title={
            primarySync.isPaused
              ? `Resume ${primarySync.label} background sync`
              : `Pause ${primarySync.label} background sync`
          }
        >
          {primarySync.isPaused ? <PlayCircle size={10} /> : <PauseCircle size={10} />}
          <span className="hidden lg:inline">{primarySync.isPaused ? 'Resume' : 'Pause'}</span>
        </button>
      </div>

      {/* Sync Bar 2 — Secondary Mirror Target */}
      {secondarySync && (
        <div className="flex items-center gap-1.5 border-l border-zinc-800 pl-2">
          <button
            type="button"
            onClick={onOpenSyncSettings}
            className="flex items-center gap-1.5 px-1.5 py-0.5 rounded bg-zinc-800/70 hover:bg-zinc-800 border border-zinc-700/70 text-[10px] transition"
            title={
              secondarySync.error
                ? `${secondarySync.label} mirror: ${secondarySync.error}`
                : `Secondary Mirror: ${secondarySync.label} (${activeProfileName}) · ${secondarySync.statusText} — Click to configure`
            }
          >
            <SyncProviderIcon target={secondarySync.target} status={secondarySync.status} />
            <span className="font-medium text-zinc-200 hidden md:inline">{secondarySync.label}</span>
            <StatusBadgeIcon status={secondarySync.status} />
            <span className={`font-medium ${getToneClass(secondarySync.status)}`}>
              {secondarySync.statusText}
            </span>
            {secondarySync.status === 'syncing' && (
              <ChannelProgressTrack progress={secondarySync.progress} />
            )}
          </button>

          <button
            type="button"
            onClick={onPushSecondary}
            disabled={isSyncing || secondarySync.status === 'syncing'}
            className="flex items-center gap-0.5 px-1.5 py-0.5 rounded border border-zinc-700/80 bg-zinc-800/80 hover:bg-sky-500/20 hover:border-sky-500/40 hover:text-sky-200 disabled:opacity-40 disabled:pointer-events-none text-zinc-300 text-[10px] font-medium transition"
            title={`Push local notes to ${secondarySync.label} mirror (${activeProfileName})`}
          >
            <ArrowUpRight size={10} />
            <span>Push</span>
          </button>

          <button
            type="button"
            onClick={onToggleSecondaryPaused}
            className={`flex items-center gap-1 px-1.5 py-0.5 rounded border text-[10px] font-medium transition ${
              secondarySync.isPaused
                ? 'bg-amber-500/15 border-amber-500/40 text-amber-300 hover:bg-amber-500/25'
                : 'bg-zinc-800/80 border-zinc-700/80 text-zinc-300 hover:text-white hover:bg-zinc-700/80'
            }`}
            title={
              secondarySync.isPaused
                ? `Resume ${secondarySync.label} mirror sync`
                : `Pause ${secondarySync.label} mirror sync`
            }
          >
            {secondarySync.isPaused ? <PlayCircle size={10} /> : <PauseCircle size={10} />}
            <span className="hidden lg:inline">{secondarySync.isPaused ? 'Resume' : 'Pause'}</span>
          </button>
        </div>
      )}
    </div>
  );
};
