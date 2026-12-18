import React, { useState } from 'react';
import {
  X,
  FolderInput,
  Upload,
  CheckCircle2,
  AlertCircle,
  RefreshCw,
  FileArchive,
  FolderOpen,
  Sparkles,
  Image as ImageIcon,
  Download,
  Archive,
  FolderSearch,
} from 'lucide-react';
import {
  CloudDirectoryImportSummary,
  Note,
  SyncConfig,
  SyncProgress,
  VaultProfile,
} from '../types/note';
import {
  ImportAppsOptions,
  ImportSourceApp,
  MultiAppImportResult,
} from '../services/import/multiAppImporter';
import {
  exportActiveVaultZip,
  exportAllProfilesZip,
  smartImportZip,
} from '../services/sync/zipBackup';
import { DriveBrowseFile } from '../services/sync/adapters/googleDriveAdapter';
import { getActiveProfile } from '../services/profileManager';
import { closeProfileDatabase, openProfileDatabase } from '../services/localVault';
import { ToggleSwitch } from './ToggleSwitch';
import { GoogleDriveFolderImportCard } from './GoogleDriveFolderImportCard';

interface ImportAppsModalProps {
  isOpen: boolean;
  onClose: () => void;
  onImportFiles: (
    files: FileList | File[] | any[],
    sourceApp: ImportSourceApp,
    rootNotebook?: string,
    options?: ImportAppsOptions
  ) => Promise<MultiAppImportResult>;
  isSyncing: boolean;
  syncProgress: SyncProgress;
  embedded?: boolean;
  activeProfile?: VaultProfile;
  notes?: Note[];
  onUpdateSyncProgress?: (progress: SyncProgress) => void;
  onImportNotes?: (importedNotes: Note[]) => Promise<{ importedCount: number; updatedCount: number } | void> | void;
  syncConfig?: SyncConfig;
  onUpdateSyncConfig?: (config: SyncConfig) => void;
  onImportCloudDirectory?: (
    provider: 'gdrive' | 'onedrive' | 'dropbox',
    folderRef?: string,
    folderName?: string,
    tokenOverride?: string,
    destinationNotebook?: string
  ) => Promise<CloudDirectoryImportSummary>;
  onImportSpecificDriveFiles?: (
    files: DriveBrowseFile[],
    notebookName?: string,
    tokenOverride?: string
  ) => Promise<CloudDirectoryImportSummary>;
  notebooks?: string[];
  driveSessionExpired?: boolean;
  onOpenSyncSettings?: () => void;
}

const APP_PRESETS: {
  id: ImportSourceApp;
  name: string;
  hint: string;
}[] = [
  {
    id: 'auto',
    name: 'Auto-Detect',
    hint: 'Automatically detects Markdown vaults, Joplin (.jex/raw), Obsidian, Notion, Evernote (.enex), Keep, HTML & .zip archives.',
  },
  {
    id: 'html_txt',
    name: 'Markdown / Folder',
    hint: 'Imports nested local folders, .zip archives, .md, .txt, .html files, and embedded images into matching subfolders.',
  },
  {
    id: 'joplin',
    name: 'Joplin (.jex)',
    hint: 'Parses Joplin .jex archives & raw directories with nested notebooks, _resources images, tags, To-dos, and metadata.',
  },
  {
    id: 'obsidian',
    name: 'Obsidian',
    hint: 'Imports nested Obsidian vault directories or .zip archives with frontmatter, #tags, images, and [[WikiLinks]].',
  },
];

type WebkitEntry = {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  fullPath?: string;
  file?: (success: (f: File) => void, error?: (err: DOMException) => void) => void;
  createReader?: () => {
    readEntries: (success: (entries: WebkitEntry[]) => void, error?: (err: DOMException) => void) => void;
  };
};

function attachRelativePath(file: File, relativePath: string): File {
  const clean = relativePath.replace(/^\/+/, '');
  try {
    Object.defineProperty(file, 'webkitRelativePath', {
      value: clean,
      configurable: true,
    });
  } catch {
    // Fallback property read by multiAppImporter when webkitRelativePath is non-configurable
  }
  (file as File & { __relativePath?: string }).__relativePath = clean;
  return file;
}

async function readDirectoryEntryRecursive(dirEntry: WebkitEntry, parentPath: string): Promise<File[]> {
  const reader = dirEntry.createReader?.();
  if (!reader) return [];

  const allEntries: WebkitEntry[] = [];
  while (true) {
    const batch = await new Promise<WebkitEntry[]>((resolve, reject) => {
      reader.readEntries(resolve, reject);
    });
    if (!batch || batch.length === 0) break;
    allEntries.push(...batch);
  }

  const collected: File[] = [];
  const currentBase = parentPath ? `${parentPath}/${dirEntry.name}` : dirEntry.name;

  for (const child of allEntries) {
    if (child.isFile && child.file) {
      const file = await new Promise<File>((resolve, reject) => {
        child.file!(resolve, reject);
      });
      collected.push(attachRelativePath(file, `${currentBase}/${child.name}`));
    } else if (child.isDirectory) {
      const nested = await readDirectoryEntryRecursive(child, currentBase);
      collected.push(...nested);
    }
  }

  return collected;
}

async function extractDroppedFiles(dataTransfer: DataTransfer): Promise<File[]> {
  const items = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const rawEntries = items.map(item => {
    const fn = (item as unknown as { webkitGetAsEntry?: () => WebkitEntry | null }).webkitGetAsEntry;
    return typeof fn === 'function' ? fn.call(item) : null;
  });
  const entries = rawEntries.filter((entry): entry is WebkitEntry => entry !== null);

  if (entries.length > 0) {
    const out: File[] = [];
    for (const entry of entries) {
      if (entry.isFile && entry.file) {
        const file = await new Promise<File>((resolve, reject) => {
          entry.file!(resolve, reject);
        });
        out.push(attachRelativePath(file, entry.fullPath || file.name));
      } else if (entry.isDirectory) {
        const dirFiles = await readDirectoryEntryRecursive(entry, '');
        out.push(...dirFiles);
      }
    }
    if (out.length > 0) return out;
  }

  return Array.from(dataTransfer.files || []);
}

export const ImportAppsModal: React.FC<ImportAppsModalProps> = ({
  isOpen,
  onClose,
  onImportFiles,
  isSyncing,
  syncProgress,
  embedded = false,
  activeProfile,
  notes = [],
  onUpdateSyncProgress,
  onImportNotes,
  syncConfig,
  onUpdateSyncConfig,
  onImportCloudDirectory,
  onImportSpecificDriveFiles,
  notebooks = [],
  driveSessionExpired = false,
  onOpenSyncSettings,
}) => {
  const [importSourceMode, setImportSourceMode] = useState<'local' | 'gdrive'>('local');
  const [selectedApp, setSelectedApp] = useState<ImportSourceApp>('auto');
  const [rootNotebook, setRootNotebook] = useState<string>('');
  const [includeTxt, setIncludeTxt] = useState<boolean>(true);
  const [result, setResult] = useState<MultiAppImportResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [hasRunInSession, setHasRunInSession] = useState(false);
  const [isExportingZip, setIsExportingZip] = useState(false);
  const [exportMessage, setExportMessage] = useState<string | null>(null);

  if (!embedded && !isOpen) return null;

  const currentProfile = activeProfile || getActiveProfile();
  const activePreset = APP_PRESETS.find(a => a.id === selectedApp) || APP_PRESETS[0];

  const handleExportActiveZip = async () => {
    setIsExportingZip(true);
    setError(null);
    setExportMessage(null);
    try {
      const blob = await exportActiveVaultZip(currentProfile, notes, {
        onProgress: p => onUpdateSyncProgress?.(p),
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${currentProfile.slug}_vault_backup_${Date.now()}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setExportMessage(
        `Exported "${currentProfile.name}" (${notes.length} note(s) + images) to ${a.download}.`
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export active vault .zip.');
    } finally {
      setIsExportingZip(false);
    }
  };

  const handleExportAllProfilesZip = async () => {
    setIsExportingZip(true);
    setError(null);
    setExportMessage(null);
    try {
      const blob = await exportAllProfilesZip(p => onUpdateSyncProgress?.(p));
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'NoteNotes_Backup.zip';
      a.click();
      URL.revokeObjectURL(url);
      setExportMessage(
        'Exported all vault profiles, manifests, notes, and images to NoteNotes_Backup.zip.'
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to export all profiles .zip.');
    } finally {
      setIsExportingZip(false);
    }
  };

  const handleRestoreZip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!onImportNotes) {
      await handleFiles([file]);
      return;
    }
    setError(null);
    setResult(null);
    setExportMessage(null);
    setHasRunInSession(true);
    try {
      const res = await smartImportZip(file, p => onUpdateSyncProgress?.(p));
      if (res.isMultiProfile && res.multiResult) {
        const activeDb = await openProfileDatabase(currentProfile.id);
        let activeNotes: Note[] = [];
        try {
          activeNotes = await activeDb.getAll('notes');
        } finally {
          closeProfileDatabase(activeDb);
        }
        await onImportNotes(activeNotes);
        setExportMessage(res.summary);
        onUpdateSyncProgress?.({
          active: false,
          phase: 'done',
          stage: 'Multi-profile restore complete',
          current: res.multiResult.totalNotes,
          total: res.multiResult.totalNotes,
          percentage: 100,
          message: res.summary,
        });
      } else {
        const imported = res.singleNotes || [];
        const counts = await onImportNotes(imported);
        const summary = counts
          ? `Restored ${counts.importedCount} new, ${counts.updatedCount} updated note(s) from "${file.name}".`
          : `Restored ${imported.length} note(s) from "${file.name}".`;
        setExportMessage(summary);
        onUpdateSyncProgress?.({
          active: false,
          phase: 'done',
          stage: 'Restore complete',
          current: imported.length,
          total: imported.length,
          percentage: 100,
          message: summary,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Failed to restore archive "${file.name}".`;
      setError(msg);
      onUpdateSyncProgress?.({
        active: false,
        phase: 'error',
        stage: 'Restore failed',
        current: 0,
        total: 0,
        percentage: 0,
        message: msg,
      });
    }
  };

  const handleFiles = async (files: FileList | File[]) => {
    if (!files || files.length === 0) return;
    setError(null);
    setResult(null);
    setHasRunInSession(true);
    try {
      const res = await onImportFiles(files, selectedApp, rootNotebook.trim() || undefined, {
        includeTxt,
      });
      setResult(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to import notes from selected files.');
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setIsDragging(false);
    setError(null);
    try {
      const files = await extractDroppedFiles(e.dataTransfer);
      if (files.length === 0) {
        setError('No files were detected in the dropped item(s). Try selecting the .zip file or folder directly.');
        return;
      }
      await handleFiles(files);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not read dropped folder or archive.');
    }
  };

  const showProgressCard =
    syncProgress.active ||
    isSyncing ||
    isExportingZip ||
    (hasRunInSession && (syncProgress.phase === 'done' || syncProgress.phase === 'error'));

  const bodyContent = (
    <div className="space-y-4 text-xs text-zinc-300">
      {/* One-Click Vault .zip Export & Archive Restore */}
      <div className="bg-zinc-950/60 border border-zinc-800 rounded-xl p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="font-semibold text-white text-sm flex items-center gap-2">
              <Archive size={15} className="text-cyan-400" />
              <span>Export Vaults &amp; Portable .zip Backups</span>
            </div>
            <p className="text-zinc-400 mt-0.5">
              Download an offline-ready <code className="text-cyan-300">.zip</code> archive for{' '}
              <strong className="text-zinc-200">{currentProfile.name}</strong> or package every vault profile into{' '}
              <code className="text-cyan-300">NoteNotes_Backup.zip</code>.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void handleExportActiveZip()}
            disabled={isExportingZip || isSyncing}
            className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-100 px-3.5 py-2 rounded-lg font-medium flex items-center gap-2 transition"
          >
            {isExportingZip ? (
              <RefreshCw size={14} className="animate-spin text-cyan-400" />
            ) : (
              <Download size={14} className="text-cyan-400" />
            )}
            <span>Export Active Vault (.zip)</span>
          </button>

          <button
            type="button"
            onClick={() => void handleExportAllProfilesZip()}
            disabled={isExportingZip || isSyncing}
            className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3.5 py-2 rounded-lg font-medium flex items-center gap-2 transition"
          >
            {isExportingZip ? (
              <RefreshCw size={14} className="animate-spin" />
            ) : (
              <Archive size={14} />
            )}
            <span>Export All Vault Profiles (NoteNotes_Backup.zip)</span>
          </button>

          <label
            className={`bg-zinc-800 hover:bg-zinc-700 text-zinc-100 px-3.5 py-2 rounded-lg font-medium flex items-center gap-2 cursor-pointer transition ${
              isExportingZip || isSyncing ? 'opacity-50 pointer-events-none' : ''
            }`}
          >
            <Upload size={14} className="text-emerald-400" />
            <span>Restore .zip Archive</span>
            <input
              type="file"
              accept=".zip"
              disabled={isExportingZip || isSyncing}
              onChange={e => void handleRestoreZip(e)}
              className="hidden"
            />
          </label>
        </div>

        {exportMessage && (
          <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 px-3 py-2 rounded-lg flex items-center gap-2">
            <CheckCircle2 size={14} className="shrink-0" />
            <span>{exportMessage}</span>
          </div>
        )}
      </div>

      {/* Import Source Toggle: Local Files/Archives vs Drive Importer */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
        <div className="inline-flex items-center gap-1 p-1 bg-zinc-900/90 border border-zinc-800 rounded-xl">
          <button
            type="button"
            onClick={() => setImportSourceMode('local')}
            className={`px-3 py-1.5 text-xs rounded-lg flex items-center gap-1.5 transition ${
              importSourceMode === 'local'
                ? 'bg-sky-500 text-zinc-950 font-semibold'
                : 'font-medium text-zinc-400 hover:text-white'
            }`}
          >
            <FolderOpen size={13} /> Local Files / Archives (.zip, .jex, .md, Obsidian)
          </button>
          <button
            type="button"
            onClick={() => setImportSourceMode('gdrive')}
            className={`px-3 py-1.5 text-xs rounded-lg flex items-center gap-1.5 transition ${
              importSourceMode === 'gdrive'
                ? 'bg-sky-500 text-zinc-950 font-semibold'
                : 'font-medium text-zinc-400 hover:text-white'
            }`}
          >
            <FolderSearch size={13} /> Drive Importer
          </button>
        </div>
      </div>

      {importSourceMode === 'gdrive' ? (
        <GoogleDriveFolderImportCard
          isOpen={embedded || isOpen}
          activeProfile={currentProfile}
          syncConfig={syncConfig}
          onUpdateSyncConfig={onUpdateSyncConfig}
          onImportCloudDirectory={onImportCloudDirectory}
          onImportSpecificDriveFiles={onImportSpecificDriveFiles}
          notebooks={notebooks}
          notes={notes}
          isSyncing={isSyncing}
          syncProgress={syncProgress}
          driveSessionExpired={driveSessionExpired}
          onOpenSyncSettings={onOpenSyncSettings}
        />
      ) : (
        /* Universal Importer */
        <div className="space-y-3.5">
          {/* Compact 4-Pill Source Selector */}
          <div className="space-y-2">
            <div className="font-semibold text-white flex items-center gap-1.5">
              <Sparkles size={14} className="text-cyan-400" />
              <span>1. Import Source</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {APP_PRESETS.map(app => {
                const active = selectedApp === app.id;
                return (
                  <button
                    key={app.id}
                    type="button"
                    disabled={isSyncing}
                    onClick={() => setSelectedApp(app.id)}
                    className={`px-3.5 py-1.5 rounded-full border text-xs font-medium transition disabled:opacity-60 ${
                      active
                        ? 'bg-cyan-600 border-cyan-500 text-white shadow-sm'
                        : 'bg-zinc-950/70 border-zinc-800 text-zinc-300 hover:border-zinc-700 hover:text-white'
                    }`}
                  >
                    {app.name}
                  </button>
                );
              })}
            </div>
            <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg px-3 py-2 text-[11px] text-zinc-400">
              <strong className="text-cyan-400">{activePreset.name}:</strong> {activePreset.hint}
            </div>
          </div>

          {/* Optional Target Root Notebook + .txt toggle */}
          <div className="space-y-2">
            <label className="font-semibold text-white block">
              2. Target Parent Notebook <span className="text-zinc-500 font-normal">(optional — leave blank to keep original folder names)</span>
            </label>
            <input
              type="text"
              value={rootNotebook}
              disabled={isSyncing}
              onChange={e => setRootNotebook(e.target.value)}
              placeholder="e.g. Imports/Obsidian or Archive"
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-1.5 text-white placeholder-zinc-500 focus:outline-none focus:border-cyan-500 disabled:opacity-60"
            />
            <div className="flex items-center justify-between gap-3">
              <span className="text-[11px] text-zinc-300">
                Include plain text (<code className="text-cyan-300">.txt</code>) files alongside Markdown (<code className="text-cyan-300">.md</code>) &amp; embedded images
              </span>
              <ToggleSwitch
                checked={includeTxt}
                disabled={isSyncing}
                onChange={setIncludeTxt}
                ariaLabel="Include plain text files"
              />
            </div>
          </div>

          {/* Dropzone + File / Vault Folder Pickers */}
          <div
            onDragOver={e => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={e => {
              void handleDrop(e);
            }}
            className={`border-2 border-dashed rounded-xl p-4 text-center space-y-3 transition ${
              isDragging
                ? 'border-cyan-400 bg-cyan-500/10'
                : 'border-zinc-700 bg-zinc-950/50 hover:border-zinc-600'
            }`}
          >
            <div className="flex flex-col items-center gap-1">
              <Upload size={22} className="text-cyan-400" />
              <div className="font-semibold text-white text-sm">
                Drop .zip archives, local folders, or notes here
              </div>
              <p className="text-zinc-400 text-[11px] max-w-md">
                Supports <span className="font-mono text-zinc-300">.zip</span>, <span className="font-mono text-zinc-300">.jex</span>,{' '}
                <span className="font-mono text-zinc-300">.enex</span>, <span className="font-mono text-zinc-300">.json</span>,{' '}
                <span className="font-mono text-zinc-300">.bear2bk</span>, <span className="font-mono text-zinc-300">.md</span>,{' '}
                <span className="font-mono text-zinc-300">.txt</span>, <span className="font-mono text-zinc-300">.html</span>, images (<span className="font-mono text-zinc-300">_resources</span>), and full local folders.
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-3">
              <label className={`bg-cyan-600 hover:bg-cyan-500 text-white px-4 py-2 rounded-lg font-medium flex items-center gap-2 cursor-pointer transition ${isSyncing ? 'opacity-50 pointer-events-none' : ''}`}>
                <FileArchive size={15} /> Choose .zip / Export File(s)
                <input
                  type="file"
                  multiple
                  disabled={isSyncing}
                  accept=".jex,.enex,.zip,.json,.bear2bk,.md,.markdown,.mdown,.mkd,.txt,.html,.htm,.png,.jpg,.jpeg,.gif,.webp,.svg,.bmp"
                  onChange={e => {
                    if (e.target.files?.length) void handleFiles(e.target.files);
                    e.target.value = '';
                  }}
                  className="hidden"
                />
              </label>

              <button
                type="button"
                disabled={isSyncing}
                onClick={async () => {
                  setError(null);
                  setResult(null);
                  setHasRunInSession(true);
                  try {
                    const electronAPI = (window as Window & { electronAPI?: { importLocalFolder?: () => Promise<{ rootName: string; entries: any[] } | null> } }).electronAPI;
                    if (electronAPI?.importLocalFolder) {
                      const res = await electronAPI.importLocalFolder();
                      if (!res) return;
                      const rawEntries = res.entries.map((entry: any) => ({
                        path: entry.relativePath,
                        name: entry.name,
                        readText: async () => entry.content || '',
                        readBuffer: async () => {
                          if (entry.base64) {
                            const binString = atob(entry.base64);
                            const bytes = new Uint8Array(binString.length);
                            for (let i = 0; i < binString.length; i++) {
                              bytes[i] = binString.charCodeAt(i);
                            }
                            return bytes.buffer;
                          }
                          return new ArrayBuffer(0);
                        },
                      }));
                      const importRes = await onImportFiles(rawEntries, selectedApp, rootNotebook.trim() || res.rootName, { includeTxt });
                      setResult(importRes);
                      return;
                    }

                    if (typeof window !== 'undefined' && 'showDirectoryPicker' in window) {
                      const dirHandle = await (window as any).showDirectoryPicker();
                      const files: File[] = [];
                      async function readDirHandle(handle: any, pathPrefix = '') {
                        for await (const entry of handle.values()) {
                          if (entry.name.startsWith('.')) continue;
                          const subPath = pathPrefix ? `${pathPrefix}/${entry.name}` : entry.name;
                          if (entry.kind === 'file') {
                            const file = await entry.getFile();
                            Object.defineProperty(file, 'webkitRelativePath', { value: subPath, writable: true });
                            files.push(file);
                          } else if (entry.kind === 'directory') {
                            await readDirHandle(entry, subPath);
                          }
                        }
                      }
                      await readDirHandle(dirHandle);
                      if (files.length > 0) {
                        const importRes = await onImportFiles(files, selectedApp, rootNotebook.trim() || dirHandle.name, { includeTxt });
                        setResult(importRes);
                      }
                      return;
                    }

                    const input = document.createElement('input');
                    input.type = 'file';
                    input.multiple = true;
                    (input as any).webkitdirectory = true;
                    input.onchange = (e: any) => {
                      if (e.target.files?.length) void handleFiles(e.target.files);
                    };
                    input.click();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Failed to import local folder.');
                  }
                }}
                className={`bg-zinc-800 hover:bg-zinc-700 text-zinc-100 px-4 py-2 rounded-lg font-medium flex items-center gap-2 cursor-pointer transition ${isSyncing ? 'opacity-50 pointer-events-none' : ''}`}
              >
                <FolderOpen size={15} className="text-cyan-400" /> Choose Vault / Folder
              </button>
            </div>
          </div>

          {/* Live Import / Sync Progress Bar */}
          {showProgressCard && (
            <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {syncProgress.active || isSyncing ? (
                    <RefreshCw size={13} className="animate-spin text-cyan-400 shrink-0" />
                  ) : syncProgress.phase === 'error' ? (
                    <AlertCircle size={13} className="text-red-400 shrink-0" />
                  ) : (
                    <CheckCircle2 size={13} className="text-emerald-400 shrink-0" />
                  )}
                  <span className="text-white font-semibold truncate">
                    {syncProgress.stage || syncProgress.message || 'Importing notes…'}
                  </span>
                </div>
                <span className="font-mono font-bold text-cyan-400 shrink-0">
                  {syncProgress.percentage}%
                </span>
              </div>

              <div className="w-full h-2.5 bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-150 rounded-full ${
                    syncProgress.phase === 'error'
                      ? 'bg-red-500'
                      : syncProgress.phase === 'done'
                      ? 'bg-emerald-500'
                      : 'bg-cyan-500'
                  }`}
                  style={{ width: `${Math.max(0, Math.min(100, syncProgress.percentage))}%` }}
                />
              </div>

              <div className="flex items-center justify-between text-[11px] text-zinc-400 gap-2">
                <span className="truncate">{syncProgress.message}</span>
                {syncProgress.total > 0 && (
                  <span className="font-mono text-zinc-400 shrink-0">
                    {syncProgress.current} / {syncProgress.total}
                  </span>
                )}
              </div>
            </div>
          )}

          {/* Completion Summary */}
          {result && (
            <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 p-3.5 rounded-xl space-y-2">
              <div className="flex items-center gap-2 font-semibold text-emerald-200">
                <CheckCircle2 size={16} className="shrink-0" />
                <span>
                  Imported {result.notes.length} note(s) across {result.folders.length} folder(s)
                  {result.imagesImported > 0 ? ` · ${result.imagesImported} image(s) synced` : ''}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-3 text-[11px] text-emerald-300/90">
                <span>Detected format: <strong>{result.detectedApp}</strong></span>
                {result.imagesImported > 0 && (
                  <span className="inline-flex items-center gap-1 text-cyan-300">
                    <ImageIcon size={12} /> {result.imagesImported} local image(s) saved &amp; linked
                  </span>
                )}
                {result.skippedCount > 0 && (
                  <span className="text-zinc-300">{result.skippedCount} non-note file(s) skipped</span>
                )}
              </div>
              {result.warnings.length > 0 && (
                <details className="bg-zinc-950/60 border border-amber-500/30 rounded-lg p-2.5 text-[11px] text-amber-300">
                  <summary className="cursor-pointer font-medium">
                    {result.warnings.length} warning{result.warnings.length === 1 ? '' : 's'} during import
                  </summary>
                  <ul className="mt-1.5 space-y-1 max-h-32 overflow-y-auto text-amber-200/90 list-disc pl-4">
                    {result.warnings.map((w, idx) => (
                      <li key={idx}>{w}</li>
                    ))}
                  </ul>
                </details>
              )}
            </div>
          )}

          {error && (
            <div className="bg-red-500/10 border border-red-500/30 text-red-400 p-3.5 rounded-xl flex items-start gap-2">
              <AlertCircle size={15} className="shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
        </div>
      )}
    </div>
  );

  if (embedded) {
    return bodyContent;
  }

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-3xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-white text-sm">
            <FolderInput size={18} className="text-cyan-400" />
            <span>Import &amp; Export Vaults</span>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-4">{bodyContent}</div>

        <div className="p-4 border-t border-zinc-800 flex items-center justify-end bg-zinc-900/80">
          <button
            onClick={onClose}
            className="px-4 py-2 bg-zinc-800 hover:bg-zinc-700 text-white rounded-lg text-xs font-medium transition"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
