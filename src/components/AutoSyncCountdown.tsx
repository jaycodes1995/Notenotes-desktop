import React, { useEffect, useState } from 'react';
import { Clock } from 'lucide-react';

interface AutoSyncCountdownProps {
  nextAutoSyncAt: number | null;
  intervalMinutes: number;
  syncPaused: boolean;
  isConfigured: boolean;
  compact?: boolean;
}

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
  compact = false,
}) => {
  const [now, setNow] = useState(() => Date.now());
  const isCounting = Boolean(
    nextAutoSyncAt && !syncPaused && intervalMinutes > 0 && isConfigured
  );

  useEffect(() => {
    if (!isCounting) return;
    setNow(Date.now());
    const id = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [isCounting, nextAutoSyncAt]);

  if (syncPaused) {
    return compact ? null : (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-300">
        <Clock size={12} className="shrink-0" />
        Auto-sync paused
      </span>
    );
  }

  if (intervalMinutes <= 0) {
    return compact ? null : (
      <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-zinc-400">
        <Clock size={12} className="shrink-0" />
        Manual only (scheduled sync off)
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

  if (compact) {
    return (
      <span
        className="font-mono text-[10px] text-cyan-300/90 tabular-nums"
        title={`Next scheduled auto-sync in ${remaining} (every ${intervalMinutes} min)`}
      >
        {remaining}
      </span>
    );
  }

  return (
    <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-cyan-300 tabular-nums">
      <Clock size={12} className="shrink-0 text-cyan-400" />
      <span>
        Next sync in <strong className="font-mono text-white">{remaining}</strong>
      </span>
    </span>
  );
};
