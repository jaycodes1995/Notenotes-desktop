import React, { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';
import { SyncMode } from '../types/note';
import { getLastEditorActivityAt, useLowPerformanceMode } from '../services/performanceMode';

interface AutoSyncCountdownProps {
  nextAutoSyncAt: number | null;
  intervalMinutes: number;
  syncPaused: boolean;
  isConfigured: boolean;
  syncMode?: SyncMode;
  compact?: boolean;
  lowPerformanceMode?: boolean;
}

const LOW_PERF_IDLE_PAUSE_MS = 15000;

function formatRemainingMmSs(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

export const AutoSyncCountdown: React.FC<AutoSyncCountdownProps> = ({
  nextAutoSyncAt,
  intervalMinutes,
  syncPaused,
  isConfigured,
  syncMode = 'push',
  compact = false,
  lowPerformanceMode: lowPerfProp,
}) => {
  const [globalLowPerf] = useLowPerformanceMode();
  const isLowPerf = lowPerfProp ?? globalLowPerf;
  const [now, setNow] = useState(() => Date.now());
  const [isDocHidden, setIsDocHidden] = useState<boolean>(() =>
    typeof document !== 'undefined' ? document.hidden : false
  );
  const [lastInteractionAt, setLastInteractionAt] = useState<number>(() => Date.now());

  const isCounting = Boolean(
    syncMode === 'push' && nextAutoSyncAt && !syncPaused && intervalMinutes > 0 && isConfigured
  );

  useEffect(() => {
    if (!isCounting || typeof document === 'undefined') return;
    const onVisibility = () => {
      const hidden = document.hidden;
      setIsDocHidden(hidden);
      if (!hidden) {
        const ts = Date.now();
        setLastInteractionAt(ts);
        setNow(ts);
      }
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [isCounting]);

  useEffect(() => {
    if (!isCounting || !isLowPerf || typeof window === 'undefined') return;
    const markActive = () => {
      const ts = Date.now();
      setLastInteractionAt(ts);
      setNow(ts);
    };
    window.addEventListener('pointerdown', markActive, { passive: true });
    window.addEventListener('keydown', markActive, { passive: true });
    window.addEventListener('focus', markActive, { passive: true });
    return () => {
      window.removeEventListener('pointerdown', markActive);
      window.removeEventListener('keydown', markActive);
      window.removeEventListener('focus', markActive);
    };
  }, [isCounting, isLowPerf]);

  useEffect(() => {
    if (!isCounting || isDocHidden) return;
    setNow(Date.now());
    const id = window.setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      if (isLowPerf) {
        const latestActivity = Math.max(lastInteractionAt, getLastEditorActivityAt());
        if (Date.now() - latestActivity > LOW_PERF_IDLE_PAUSE_MS) {
          // Skip UI countdown re-renders while idle in Low-Performance Mode
          return;
        }
      }
      setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [isCounting, nextAutoSyncAt, isDocHidden, isLowPerf, lastInteractionAt]);

  if (syncPaused) {
    return compact ? null : (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-300">
        <Clock size={12} className="shrink-0" />
        Auto-push paused
      </span>
    );
  }

  if (syncMode === 'pull') {
    return compact ? null : (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
        <Clock size={12} className="shrink-0" />
        Pull mode is manual only (no auto-timer)
      </span>
    );
  }

  if (intervalMinutes <= 0) {
    return compact ? null : (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
        <Clock size={12} className="shrink-0" />
        Manual only (scheduled push off)
      </span>
    );
  }

  if (!isConfigured || !nextAutoSyncAt) {
    return compact ? null : (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
        <Clock size={12} className="shrink-0" />
        Every {intervalMinutes} min once connected
      </span>
    );
  }

  const remaining = formatRemainingMmSs(nextAutoSyncAt - now);
  const pausedTitleSuffix = isLowPerf
    ? ' · ticks pause while hidden or idle in Low-Performance Mode'
    : '';

  if (compact) {
    return (
      <span
        className="font-mono text-[10px] text-cyan-300/90 tabular-nums"
        title={`Next scheduled auto-push in ${remaining} (every ${intervalMinutes} min)${pausedTitleSuffix}`}
      >
        {remaining}
      </span>
    );
  }

  return (
    <span
      className="inline-flex items-center gap-1.5 text-[11px] font-medium text-cyan-300 tabular-nums"
      title={`Next scheduled auto-push in ${remaining}${pausedTitleSuffix}`}
    >
      <Clock size={12} className="shrink-0 text-cyan-400" />
      <span>
        Next push in <strong className="font-mono text-white">{remaining}</strong>
      </span>
    </span>
  );
};
