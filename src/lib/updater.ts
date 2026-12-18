declare const __APP_VERSION__: string | undefined;

export interface ReleaseAssetLink {
  name: string;
  url: string;
  sizeBytes: number;
}

export type UpdaterStatusKind =
  | 'idle'
  | 'checking'
  | 'available'
  | 'not-available'
  | 'downloading'
  | 'downloaded'
  | 'error'
  | 'preview';

export interface UpdaterStatusPayload {
  status: UpdaterStatusKind;
  version?: string;
  releaseDate?: string;
  releaseNotes?: string;
  percent?: number;
  transferred?: number;
  total?: number;
  message?: string;
}

export interface AvailableAppUpdate {
  mode: 'electron-updater' | 'github-release';
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
  releaseUrl?: string;
  installerAssets?: ReleaseAssetLink[];
  downloadAndInstall: (onProgress?: (percent: number | null) => void) => Promise<void>;
  relaunchApp: () => Promise<void>;
  close: () => Promise<void>;
}

export type UpdateCheckResult =
  | { status: 'preview'; message: string }
  | { status: 'unconfigured'; message: string }
  | { status: 'up-to-date'; message: string }
  | { status: 'available'; update: AvailableAppUpdate }
  | { status: 'error'; message: string };

export const DEFAULT_GITHUB_REPO = 'jaycodes1995/Notenotes-desktop';
export const PREVIEW_MODE_MESSAGE = 'Preview mode — updates disabled';
const GITHUB_REPO_STORAGE_KEY = 'notenotes_github_repo';
const AUTO_CHECK_STORAGE_KEY = 'notenotes_auto_check_updates';

interface ElectronUpdaterCheckResponse {
  supported?: boolean;
  status?: string;
  updateInfo?: { version: string; releaseDate?: string; releaseNotes?: string } | null;
  error?: string;
  message?: string;
}

interface ElectronUpdaterApi {
  check?: () => Promise<ElectronUpdaterCheckResponse>;
  download?: () => Promise<{ ok: boolean; error?: string }>;
  install?: () => Promise<{ ok: boolean; error?: string }>;
  onStatus?: (callback: (payload: UpdaterStatusPayload) => void) => () => void;
}

interface ElectronUpdaterBridge {
  isElectron?: boolean;
  openExternal?: (url: string) => Promise<void>;
  getAppVersion?: () => Promise<string>;
  updater?: ElectronUpdaterApi;
  checkDesktopUpdate?: () => Promise<ElectronUpdaterCheckResponse>;
  downloadDesktopUpdate?: () => Promise<{ ok: boolean; error?: string }>;
  quitAndInstallUpdate?: () => Promise<{ ok: boolean; error?: string }>;
  onUpdaterEvent?: (callback: (payload: UpdaterStatusPayload) => void) => () => void;
}

function getElectronBridge(): ElectronUpdaterBridge | undefined {
  return typeof window !== 'undefined'
    ? (window as Window & { electronAPI?: ElectronUpdaterBridge }).electronAPI
    : undefined;
}

export function isElectronEnvironment(): boolean {
  return Boolean(getElectronBridge()?.isElectron);
}

export function isNativeUpdaterAvailable(): boolean {
  return Boolean(getElectronBridge()?.updater?.check || getElectronBridge()?.checkDesktopUpdate);
}

export function getCurrentAppVersion(): string {
  if (typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__) {
    return __APP_VERSION__.replace(/^v/i, '');
  }
  return '2.1.0';
}

export async function resolveAppVersion(): Promise<string> {
  const bridge = getElectronBridge();
  if (bridge?.getAppVersion) {
    try {
      const electronVer = await bridge.getAppVersion();
      if (electronVer) return electronVer.replace(/^v/i, '');
    } catch {
      // Keep Vite build version fallback
    }
  }
  return getCurrentAppVersion();
}

export async function openExternalUrl(url: string): Promise<void> {
  const bridge = getElectronBridge();
  if (bridge?.openExternal) {
    await bridge.openExternal(url);
    return;
  }
  const link = document.createElement('a');
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  link.click();
}

export function formatUpdaterBytes(bytes?: number): string {
  if (typeof bytes !== 'number' || !Number.isFinite(bytes) || bytes <= 0) {
    return '0 MB';
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function stripHtmlReleaseNotes(raw?: string): string {
  if (!raw || typeof raw !== 'string') return '';
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|li|h[1-6]|div)>/gi, '\n')
    .replace(/<li[^>]*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function subscribeToUpdaterStatus(
  callback: (payload: UpdaterStatusPayload) => void
): () => void {
  const onStatus = getElectronBridge()?.updater?.onStatus || getElectronBridge()?.onUpdaterEvent;
  if (!onStatus) {
    return () => {};
  }
  try {
    return onStatus(callback);
  } catch {
    return () => {};
  }
}

export async function startDesktopUpdateDownload(): Promise<{ ok: boolean; error?: string }> {
  const downloadFn =
    getElectronBridge()?.updater?.download || getElectronBridge()?.downloadDesktopUpdate;
  if (!downloadFn) {
    return { ok: false, error: PREVIEW_MODE_MESSAGE };
  }
  try {
    const res = await downloadFn();
    return res ?? { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to download update.',
    };
  }
}

export async function installDesktopUpdateAndRestart(): Promise<{ ok: boolean; error?: string }> {
  const installFn =
    getElectronBridge()?.updater?.install || getElectronBridge()?.quitAndInstallUpdate;
  if (!installFn) {
    return { ok: false, error: PREVIEW_MODE_MESSAGE };
  }
  try {
    const res = await installFn();
    return res ?? { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Failed to install update and restart.',
    };
  }
}

export function normalizeGithubRepo(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const cleaned = trimmed
    .replace(/^https?:\/\/(www\.)?github\.com\//i, '')
    .replace(/^git@github\.com:/i, '')
    .replace(/\.git$/i, '')
    .replace(/^\/+|\/+$/g, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length < 2) return '';
  const candidate = `${parts[0]}/${parts[1]}`;
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(candidate)) return '';
  if (candidate.toUpperCase() === 'OWNER/REPO') return '';
  return candidate;
}

export function getConfiguredGithubRepo(): string {
  try {
    const saved =
      typeof window !== 'undefined' ? window.localStorage.getItem(GITHUB_REPO_STORAGE_KEY) : null;
    if (saved) {
      const normalized = normalizeGithubRepo(saved);
      if (normalized) return normalized;
    }
  } catch {
    // Ignore storage read failures
  }
  const envRepo = (import.meta.env?.VITE_GITHUB_REPO as string | undefined) || '';
  return normalizeGithubRepo(envRepo) || DEFAULT_GITHUB_REPO;
}

export function setConfiguredGithubRepo(repo: string): string {
  const normalized = normalizeGithubRepo(repo);
  try {
    if (typeof window !== 'undefined') {
      if (normalized) {
        window.localStorage.setItem(GITHUB_REPO_STORAGE_KEY, normalized);
      } else {
        window.localStorage.removeItem(GITHUB_REPO_STORAGE_KEY);
      }
    }
  } catch {
    // Ignore storage write failures
  }
  return normalized || DEFAULT_GITHUB_REPO;
}

export function isAutoUpdateCheckEnabled(): boolean {
  try {
    if (typeof window === 'undefined') return true;
    const raw = window.localStorage.getItem(AUTO_CHECK_STORAGE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function setAutoUpdateCheckEnabled(enabled: boolean): void {
  try {
    if (typeof window !== 'undefined') {
      window.localStorage.setItem(AUTO_CHECK_STORAGE_KEY, enabled ? 'true' : 'false');
    }
  } catch {
    // Ignore storage write failures
  }
}

/**
 * Returns > 0 if `remote` is strictly newer than `current`, 0 if equal, < 0 if older.
 */
export function compareSemver(remote: string, current: string): number {
  const parse = (v: string) =>
    v
      .trim()
      .replace(/^v/i, '')
      .split('-')[0]
      .split('.')
      .map((n) => {
        const parsed = parseInt(n, 10);
        return Number.isFinite(parsed) ? parsed : 0;
      });

  const a = parse(remote);
  const b = parse(current);
  const len = Math.max(a.length, b.length, 3);
  for (let i = 0; i < len; i++) {
    const av = a[i] ?? 0;
    const bv = b[i] ?? 0;
    if (av !== bv) return av - bv;
  }
  return 0;
}

/**
 * Checks for updates via the packaged Electron auto-updater bridge.
 * In browser / AI Studio preview or unpackaged dev mode, safely returns a preview status.
 */
export async function checkForUpdates(options?: { githubRepo?: string }): Promise<UpdateCheckResult> {
  const configuredRepo =
    options?.githubRepo !== undefined
      ? normalizeGithubRepo(options.githubRepo)
      : getConfiguredGithubRepo();
  const currentVersion = await resolveAppVersion();
  const checkFn = getElectronBridge()?.updater?.check || getElectronBridge()?.checkDesktopUpdate;

  if (!checkFn) {
    return {
      status: 'preview',
      message: PREVIEW_MODE_MESSAGE,
    };
  }

  try {
    const desktopRes = await checkFn();
    if (!desktopRes || desktopRes.supported === false || desktopRes.status === 'preview') {
      return {
        status: 'preview',
        message: desktopRes?.message || PREVIEW_MODE_MESSAGE,
      };
    }

    if (desktopRes.error || desktopRes.status === 'error') {
      return {
        status: 'error',
        message: desktopRes.error || desktopRes.message || 'Unable to check for updates right now.',
      };
    }

    if (
      desktopRes.updateInfo?.version &&
      compareSemver(desktopRes.updateInfo.version, currentVersion) > 0
    ) {
      const remoteVersion = desktopRes.updateInfo.version.replace(/^v/i, '').trim();
      const releaseUrl = `https://github.com/${configuredRepo || DEFAULT_GITHUB_REPO}/releases/latest`;
      return {
        status: 'available',
        update: {
          mode: 'electron-updater',
          version: remoteVersion,
          currentVersion,
          date: desktopRes.updateInfo.releaseDate,
          body: desktopRes.updateInfo.releaseNotes,
          releaseUrl,
          downloadAndInstall: async (onProgress) => {
            const unsub = subscribeToUpdaterStatus((evt) => {
              if (evt.status === 'downloading') {
                onProgress?.(typeof evt.percent === 'number' ? evt.percent : null);
              } else if (evt.status === 'downloaded') {
                onProgress?.(100);
              }
            });
            try {
              const dl = await startDesktopUpdateDownload();
              if (!dl.ok) {
                throw new Error(dl.error || 'Failed to download desktop update.');
              }
              onProgress?.(100);
            } finally {
              unsub();
            }
          },
          relaunchApp: async () => {
            const res = await installDesktopUpdateAndRestart();
            if (!res.ok) {
              throw new Error(res.error || 'Failed to restart and install update.');
            }
          },
          close: async () => {},
        },
      };
    }

    return {
      status: 'up-to-date',
      message: `You are running the latest version (v${currentVersion}).`,
    };
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : 'Unable to check for updates right now.',
    };
  }
}

/**
 * Silent background helper kept for callers that invoke it on mount.
 * Packaged Electron performs the authoritative startup check ~5s after ready.
 */
export async function checkForUpdatesSilent(): Promise<AvailableAppUpdate | null> {
  if (!isAutoUpdateCheckEnabled()) return null;
  if (!isNativeUpdaterAvailable()) return null;
  try {
    const res = await checkForUpdates();
    return res.status === 'available' ? res.update : null;
  } catch {
    return null;
  }
}
