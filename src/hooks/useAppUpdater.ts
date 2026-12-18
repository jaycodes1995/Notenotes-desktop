import { useCallback, useEffect, useState } from 'react';
import {
  PREVIEW_MODE_MESSAGE,
  UpdaterStatusKind,
  checkForUpdates,
  getCurrentAppVersion,
  installDesktopUpdateAndRestart,
  isNativeUpdaterAvailable,
  resolveAppVersion,
  startDesktopUpdateDownload,
  stripHtmlReleaseNotes,
  subscribeToUpdaterStatus,
} from '../lib/updater';

export interface AppUpdaterState {
  status: UpdaterStatusKind;
  currentVersion: string;
  availableVersion: string | null;
  releaseDate: string | null;
  releaseNotes: string;
  percent: number;
  transferred: number;
  total: number;
  message: string | null;
  isSupported: boolean;
  isPromptVisible: boolean;
  lastCheckedAt: number | null;
  checkNow: () => Promise<void>;
  downloadUpdate: () => Promise<void>;
  installAndRestart: () => Promise<void>;
  dismissPrompt: () => void;
  showPrompt: () => void;
}

export function useAppUpdater(): AppUpdaterState {
  const [isSupported] = useState<boolean>(() => isNativeUpdaterAvailable());
  const [status, setStatus] = useState<UpdaterStatusKind>(() =>
    isNativeUpdaterAvailable() ? 'idle' : 'preview'
  );
  const [currentVersion, setCurrentVersion] = useState<string>(() => getCurrentAppVersion());
  const [availableVersion, setAvailableVersion] = useState<string | null>(null);
  const [releaseDate, setReleaseDate] = useState<string | null>(null);
  const [releaseNotes, setReleaseNotes] = useState<string>('');
  const [percent, setPercent] = useState<number>(0);
  const [transferred, setTransferred] = useState<number>(0);
  const [total, setTotal] = useState<number>(0);
  const [message, setMessage] = useState<string | null>(() =>
    isNativeUpdaterAvailable() ? null : PREVIEW_MODE_MESSAGE
  );
  const [isPromptVisible, setIsPromptVisible] = useState<boolean>(false);
  const [lastCheckedAt, setLastCheckedAt] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    void resolveAppVersion().then((ver) => {
      if (active && ver) {
        setCurrentVersion(ver);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  useEffect(() => {
    const unsubscribe = subscribeToUpdaterStatus((payload) => {
      if (!payload || !payload.status) return;

      switch (payload.status) {
        case 'checking':
          setStatus('checking');
          setMessage('Checking GitHub Releases for updates...');
          break;

        case 'available': {
          const nextVer = (payload.version || '').replace(/^v/i, '').trim();
          setStatus('available');
          setAvailableVersion(nextVer || null);
          setReleaseDate(payload.releaseDate || null);
          setReleaseNotes(stripHtmlReleaseNotes(payload.releaseNotes));
          setPercent(0);
          setTransferred(0);
          setTotal(0);
          setMessage(
            nextVer ? `NoteNotes v${nextVer} is available!` : 'A new update is available!'
          );
          setLastCheckedAt(Date.now());
          setIsPromptVisible(true);
          break;
        }

        case 'not-available':
          setStatus('not-available');
          setAvailableVersion(null);
          setReleaseDate(null);
          setReleaseNotes('');
          setPercent(0);
          setTransferred(0);
          setTotal(0);
          setMessage('Up to date');
          setLastCheckedAt(Date.now());
          setIsPromptVisible(false);
          break;

        case 'downloading': {
          const pct =
            typeof payload.percent === 'number'
              ? Math.max(0, Math.min(100, Math.round(payload.percent)))
              : 0;
          setStatus('downloading');
          setPercent(pct);
          setTransferred(typeof payload.transferred === 'number' ? payload.transferred : 0);
          setTotal(typeof payload.total === 'number' ? payload.total : 0);
          setMessage(`Downloading update... ${pct}%`);
          setIsPromptVisible(true);
          break;
        }

        case 'downloaded': {
          const nextVer = (payload.version || '').replace(/^v/i, '').trim();
          setStatus('downloaded');
          if (nextVer) setAvailableVersion(nextVer);
          setPercent(100);
          setMessage('Update ready — Restart now to install?');
          setIsPromptVisible(true);
          break;
        }

        case 'preview':
          setStatus('preview');
          setMessage(payload.message || PREVIEW_MODE_MESSAGE);
          setIsPromptVisible(false);
          break;

        case 'error':
          setStatus('error');
          setMessage(payload.message || 'Unable to check for updates right now.');
          setLastCheckedAt(Date.now());
          break;

        default:
          break;
      }
    });

    return () => {
      unsubscribe();
    };
  }, []);

  const checkNow = useCallback(async () => {
    if (!isNativeUpdaterAvailable()) {
      setStatus('preview');
      setMessage(PREVIEW_MODE_MESSAGE);
      setLastCheckedAt(Date.now());
      return;
    }

    setStatus('checking');
    setMessage('Checking GitHub Releases for updates...');
    const res = await checkForUpdates();
    setLastCheckedAt(Date.now());

    if (res.status === 'preview') {
      setStatus('preview');
      setMessage(res.message || PREVIEW_MODE_MESSAGE);
      setIsPromptVisible(false);
    } else if (res.status === 'available') {
      setStatus('available');
      setAvailableVersion(res.update.version);
      setReleaseDate(res.update.date || null);
      setReleaseNotes(stripHtmlReleaseNotes(res.update.body));
      setMessage(`NoteNotes v${res.update.version} is available!`);
      setIsPromptVisible(true);
    } else if (res.status === 'up-to-date') {
      setStatus('not-available');
      setAvailableVersion(null);
      setReleaseNotes('');
      setMessage('Up to date');
      setIsPromptVisible(false);
    } else if (res.status === 'error') {
      setStatus('error');
      setMessage(res.message);
    }
  }, []);

  const downloadUpdate = useCallback(async () => {
    setStatus('downloading');
    setPercent(0);
    setMessage('Downloading update... 0%');
    setIsPromptVisible(true);

    const res = await startDesktopUpdateDownload();
    if (!res.ok) {
      setStatus('error');
      setMessage(res.error || 'Failed to download update.');
    }
  }, []);

  const installAndRestart = useCallback(async () => {
    const res = await installDesktopUpdateAndRestart();
    if (!res.ok) {
      setStatus('error');
      setMessage(res.error || 'Failed to restart and install update.');
    }
  }, []);

  const dismissPrompt = useCallback(() => {
    setIsPromptVisible(false);
  }, []);

  const showPrompt = useCallback(() => {
    if (availableVersion || status === 'available' || status === 'downloading' || status === 'downloaded') {
      setIsPromptVisible(true);
    }
  }, [availableVersion, status]);

  return {
    status,
    currentVersion,
    availableVersion,
    releaseDate,
    releaseNotes,
    percent,
    transferred,
    total,
    message,
    isSupported,
    isPromptVisible,
    lastCheckedAt,
    checkNow,
    downloadUpdate,
    installAndRestart,
    dismissPrompt,
    showPrompt,
  };
}
