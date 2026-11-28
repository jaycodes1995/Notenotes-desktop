export interface AvailableAppUpdate {
  version: string;
  currentVersion: string;
  date?: string;
  body?: string;
  downloadAndInstall: (onProgress?: (percent: number | null) => void) => Promise<void>;
  relaunchApp: () => Promise<void>;
  close: () => Promise<void>;
}

export type UpdateCheckResult =
  | { status: 'unsupported'; message: string }
  | { status: 'up-to-date'; message: string }
  | { status: 'available'; update: AvailableAppUpdate }
  | { status: 'error'; message: string };

export function isTauriEnvironment(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * Checks for NoteNotes desktop updates via @tauri-apps/plugin-updater.
 * Strictly guarded by `'__TAURI_INTERNALS__' in window` so the web preview
 * never loads Tauri runtime modules or crashes.
 */
export async function checkForUpdates(): Promise<UpdateCheckResult> {
  if (!isTauriEnvironment()) {
    return {
      status: 'unsupported',
      message: 'Desktop auto-updates are only available inside the NoteNotes Windows/Desktop app.',
    };
  }

  try {
    const [{ check }, { relaunch }] = await Promise.all([
      import('@tauri-apps/plugin-updater'),
      import('@tauri-apps/plugin-process'),
    ]);

    const update = await check();
    if (!update) {
      return {
        status: 'up-to-date',
        message: 'You are running the latest version of NoteNotes.',
      };
    }

    const wrappedUpdate: AvailableAppUpdate = {
      version: update.version,
      currentVersion: update.currentVersion,
      date: update.date,
      body: update.body,
      downloadAndInstall: async (onProgress) => {
        let contentLength: number | undefined;
        let downloaded = 0;

        await update.downloadAndInstall((event) => {
          if (event.event === 'Started') {
            contentLength = event.data.contentLength;
            onProgress?.(contentLength ? 0 : null);
          } else if (event.event === 'Progress') {
            downloaded += event.data.chunkLength;
            if (contentLength && contentLength > 0) {
              onProgress?.(Math.min(100, Math.round((downloaded / contentLength) * 100)));
            } else {
              onProgress?.(null);
            }
          } else if (event.event === 'Finished') {
            onProgress?.(100);
          }
        });
      },
      relaunchApp: async () => {
        await relaunch();
      },
      close: async () => {
        await update.close();
      },
    };

    return {
      status: 'available',
      update: wrappedUpdate,
    };
  } catch (err) {
    const message =
      err instanceof Error ? err.message : 'Unable to reach GitHub releases to check for updates.';
    return {
      status: 'error',
      message,
    };
  }
}

/**
 * Runs on startup inside Tauri, silently ignoring offline/network errors
 * so offline note-taking always boots cleanly under 400ms.
 */
export async function checkForUpdatesSilent(): Promise<AvailableAppUpdate | null> {
  if (!isTauriEnvironment()) return null;
  try {
    const res = await checkForUpdates();
    return res.status === 'available' ? res.update : null;
  } catch {
    return null;
  }
}
