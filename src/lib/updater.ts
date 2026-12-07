declare const __APP_VERSION__: string | undefined;

export interface ReleaseAssetLink {
  name: string;
  url: string;
  sizeBytes: number;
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
  | { status: 'unconfigured'; message: string }
  | { status: 'up-to-date'; message: string }
  | { status: 'available'; update: AvailableAppUpdate }
  | { status: 'error'; message: string };

const DEFAULT_GITHUB_REPO = 'jaycodes1995/Notenotes-desktop';
const GITHUB_REPO_STORAGE_KEY = 'notenotes_github_repo';
const AUTO_CHECK_STORAGE_KEY = 'notenotes_auto_check_updates';

interface ElectronUpdaterBridge {
  isElectron?: boolean;
  openExternal?: (url: string) => Promise<void>;
  getAppVersion?: () => Promise<string>;
  checkDesktopUpdate?: () => Promise<{
    supported: boolean;
    updateInfo?: { version: string; releaseDate?: string; releaseNotes?: string } | null;
    error?: string;
  }>;
  downloadDesktopUpdate?: () => Promise<{ ok: boolean; error?: string }>;
  quitAndInstallUpdate?: () => Promise<{ ok: boolean; error?: string }>;
  onUpdaterEvent?: (
    callback: (payload: { type: string; version?: string; percent?: number; message?: string }) => void
  ) => () => void;
}

function getElectronBridge(): ElectronUpdaterBridge | undefined {
  return typeof window !== 'undefined'
    ? (window as Window & { electronAPI?: ElectronUpdaterBridge }).electronAPI
    : undefined;
}

export function isElectronEnvironment(): boolean {
  return Boolean(getElectronBridge()?.isElectron);
}

export function getCurrentAppVersion(): string {
  if (typeof __APP_VERSION__ !== 'undefined' && __APP_VERSION__) {
    return __APP_VERSION__.replace(/^v/i, '');
  }
  return '1.0.1';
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
    const saved = typeof window !== 'undefined' ? window.localStorage.getItem(GITHUB_REPO_STORAGE_KEY) : null;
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

async function checkGithubReleaseApi(repo: string, currentVersion: string): Promise<UpdateCheckResult> {
  const normalized = normalizeGithubRepo(repo);
  if (!normalized) {
    return {
      status: 'unconfigured',
      message: 'Enter your GitHub repository (owner/repo) below to check GitHub Releases for updates.',
    };
  }

  const res = await fetch(`https://api.github.com/repos/${normalized}/releases/latest`, {
    headers: {
      Accept: 'application/vnd.github+json',
    },
  });

  if (res.status === 404) {
    return {
      status: 'up-to-date',
      message: `No published GitHub releases found yet for ${normalized}. Push an update to main or tag v1.0.2 to publish a release.`,
    };
  }

  if (res.status === 403 || res.status === 429) {
    return {
      status: 'error',
      message: 'GitHub API rate limit reached. Please try again in a few minutes.',
    };
  }

  if (!res.ok) {
    return {
      status: 'error',
      message: `GitHub returned HTTP ${res.status} while checking ${normalized} releases.`,
    };
  }

  const data = (await res.json()) as {
    tag_name?: string;
    name?: string;
    published_at?: string;
    body?: string;
    html_url?: string;
    assets?: Array<{
      name?: string;
      browser_download_url?: string;
      size?: number;
    }>;
  };

  const remoteVersion = (data.tag_name || data.name || '').replace(/^v/i, '').trim();
  if (!remoteVersion) {
    return {
      status: 'error',
      message: `Latest release on ${normalized} does not have a valid version tag.`,
    };
  }

  if (compareSemver(remoteVersion, currentVersion) <= 0) {
    return {
      status: 'up-to-date',
      message: `You are running the latest version (v${currentVersion}) synced with ${normalized}.`,
    };
  }

  const installerAssets: ReleaseAssetLink[] = (data.assets || [])
    .filter(
      (a): a is { name: string; browser_download_url: string; size?: number } =>
        Boolean(a.name && a.browser_download_url) &&
        /\.(exe|msi|appimage|dmg|deb|zip|tar\.gz)$/i.test(a.name || '')
    )
    .map((a) => ({
      name: a.name,
      url: a.browser_download_url,
      sizeBytes: a.size || 0,
    }));

  const fallbackUrl = installerAssets[0]?.url || data.html_url || `https://github.com/${normalized}/releases/latest`;

  return {
    status: 'available',
    update: {
      mode: 'github-release',
      version: remoteVersion,
      currentVersion,
      date: data.published_at,
      body: data.body,
      releaseUrl: data.html_url || `https://github.com/${normalized}/releases/latest`,
      installerAssets,
      downloadAndInstall: async (onProgress) => {
        onProgress?.(100);
        const bridge = getElectronBridge();
        if (bridge?.openExternal) {
          await bridge.openExternal(fallbackUrl);
          return;
        }
        const link = document.createElement('a');
        link.href = fallbackUrl;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.click();
      },
      relaunchApp: async () => {
        window.location.reload();
      },
      close: async () => {},
    },
  };
}

/**
 * Checks GitHub Releases API for newer NoteNotes desktop installer builds.
 */
export async function checkForUpdates(options?: { githubRepo?: string }): Promise<UpdateCheckResult> {
  const configuredRepo = options?.githubRepo !== undefined ? normalizeGithubRepo(options.githubRepo) : getConfiguredGithubRepo();
  let currentVersion = getCurrentAppVersion();
  const bridge = getElectronBridge();
  if (bridge?.getAppVersion) {
    try {
      const electronVer = await bridge.getAppVersion();
      if (electronVer) currentVersion = electronVer.replace(/^v/i, '');
    } catch {
      // Keep Vite build version fallback
    }
  }

  if (bridge?.checkDesktopUpdate) {
    try {
      const desktopRes = await bridge.checkDesktopUpdate();
      if (desktopRes?.supported) {
        if (desktopRes.error) {
          // Fall through to GitHub Release check if native check failed transiently
        } else if (
          desktopRes.updateInfo?.version &&
          compareSemver(desktopRes.updateInfo.version, currentVersion) > 0
        ) {
          const remoteVersion = desktopRes.updateInfo.version.replace(/^v/i, '').trim();
          const releaseUrl = configuredRepo
            ? `https://github.com/${configuredRepo}/releases/latest`
            : undefined;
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
                let unsub: (() => void) | undefined;
                if (bridge.onUpdaterEvent) {
                  unsub = bridge.onUpdaterEvent((evt) => {
                    if (evt.type === 'download-progress') {
                      onProgress?.(typeof evt.percent === 'number' ? evt.percent : null);
                    } else if (evt.type === 'update-downloaded') {
                      onProgress?.(100);
                    }
                  });
                }
                try {
                  const dl = await bridge.downloadDesktopUpdate?.();
                  if (dl && !dl.ok) {
                    throw new Error(dl.error || 'Failed to download desktop update.');
                  }
                  onProgress?.(100);
                } finally {
                  unsub?.();
                }
              },
              relaunchApp: async () => {
                const res = await bridge.quitAndInstallUpdate?.();
                if (res && !res.ok) {
                  throw new Error(res.error || 'Failed to restart and install update.');
                }
              },
              close: async () => {},
            },
          };
        } else {
          return {
            status: 'up-to-date',
            message: configuredRepo
              ? `You are running the latest version (v${currentVersion}) synced with ${configuredRepo}.`
              : `You are running the latest version (v${currentVersion}).`,
          };
        }
      }
    } catch {
      // Fall back to GitHub Releases API check cleanly
    }
  }

  try {
    return await checkGithubReleaseApi(configuredRepo, currentVersion);
  } catch (err) {
    return {
      status: 'error',
      message: err instanceof Error ? err.message : 'Unable to reach GitHub Releases API.',
    };
  }
}

/**
 * Runs asynchronously in the background after boot without blocking startup (<400ms).
 * Silently ignores offline/network errors.
 */
export async function checkForUpdatesSilent(): Promise<AvailableAppUpdate | null> {
  if (!isAutoUpdateCheckEnabled()) return null;
  if (!getConfiguredGithubRepo()) return null;

  try {
    const res = await checkForUpdates();
    return res.status === 'available' ? res.update : null;
  } catch {
    return null;
  }
}
