import { useCallback, useEffect, useState } from 'react';

export const LOW_PERF_MODE_STORAGE_KEY = 'notenotes_low_perf_mode_v1';
const LOW_PERF_MODE_EVENT = 'notenotes:low-perf-mode-changed';

const listeners = new Set<(enabled: boolean) => void>();
let lastEditorActivityAt = 0;

export function markEditorActivity(): void {
  lastEditorActivityAt = Date.now();
}

export function getLastEditorActivityAt(): number {
  return lastEditorActivityAt;
}

export function getLowPerformanceMode(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.localStorage.getItem(LOW_PERF_MODE_STORAGE_KEY) === 'true';
  } catch {
    return false;
  }
}

export function applyLowPerformanceModeRootClass(enabled = getLowPerformanceMode()): void {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('low-perf-mode', enabled);
  if (document.body) {
    document.body.classList.toggle('low-perf-mode', enabled);
  }
}

export function setLowPerformanceMode(enabled: boolean): void {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(LOW_PERF_MODE_STORAGE_KEY, enabled ? 'true' : 'false');
    } catch {
      // Ignore storage quota errors
    }
    applyLowPerformanceModeRootClass(enabled);
    window.dispatchEvent(new CustomEvent<boolean>(LOW_PERF_MODE_EVENT, { detail: enabled }));
  }
  listeners.forEach(listener => listener(enabled));
}

export function useLowPerformanceMode(): [boolean, (enabled: boolean) => void] {
  const [enabled, setEnabled] = useState<boolean>(() => getLowPerformanceMode());

  useEffect(() => {
    applyLowPerformanceModeRootClass(enabled);
  }, [enabled]);

  useEffect(() => {
    const syncState = (next: boolean) => {
      setEnabled(next);
    };
    listeners.add(syncState);

    const onCustomEvent = (e: Event) => {
      const detail = (e as CustomEvent<boolean>).detail;
      if (typeof detail === 'boolean') {
        setEnabled(detail);
      } else {
        setEnabled(getLowPerformanceMode());
      }
    };

    const onStorage = (e: StorageEvent) => {
      if (e.key === LOW_PERF_MODE_STORAGE_KEY) {
        const next = e.newValue === 'true';
        applyLowPerformanceModeRootClass(next);
        setEnabled(next);
      }
    };

    window.addEventListener(LOW_PERF_MODE_EVENT, onCustomEvent);
    window.addEventListener('storage', onStorage);
    return () => {
      listeners.delete(syncState);
      window.removeEventListener(LOW_PERF_MODE_EVENT, onCustomEvent);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const update = useCallback((next: boolean) => {
    setLowPerformanceMode(next);
  }, []);

  return [enabled, update];
}
