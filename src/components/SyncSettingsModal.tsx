import React, { useState, useEffect } from 'react';
import {
  X,
  Settings,
  Cloud,
  Lock,
  Download,
  Upload,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  UserCheck,
  LogOut,
  Folder,
  FolderSearch,
  ChevronRight,
  ArrowLeft,
  CopyCheck,
} from 'lucide-react';
import { User } from 'firebase/auth';
import {
  CloudDirectoryImportSummary,
  DriveBackupStatus,
  DriveFolder,
  EditorPreferences,
  Note,
  SyncConfig,
  SyncProgress,
  SyncTargetType,
} from '../types/note';
import { exportVaultZip, importVaultZip } from '../services/sync/zipBackup';
import { googleDriveAdapter, listDriveFolders } from '../services/sync/adapters/googleDriveAdapter';
import { oneDriveAdapter } from '../services/sync/adapters/oneDriveAdapter';
import { dropboxAdapter } from '../services/sync/adapters/dropboxAdapter';
import { webdavAdapter } from '../services/sync/adapters/webdavAdapter';
import { firebaseAdapter } from '../services/sync/adapters/firebaseAdapter';
import {
  signInWithGoogle,
  signOutFirebase,
  subscribeToAuthState,
  getCurrentUser,
  getGoogleDriveAccessToken,
  fetchGoogleDriveToken,
} from '../services/auth/firebaseAuth';

interface SyncSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  syncConfig: SyncConfig;
  onUpdateSyncConfig: (config: SyncConfig) => void;
  onTriggerSync: () => void;
  onBackupToGoogleDrive: (
    tokenOverride?: string
  ) => Promise<{
    backedUpCount: number;
    failedCount: number;
  }>;
  driveBackupStatus: DriveBackupStatus;
  onScanGoogleDrive: (folderId?: string, folderName?: string) => Promise<number>;
  onImportCloudDirectory: (
    provider: 'gdrive' | 'onedrive' | 'dropbox',
    folderRef?: string,
    folderName?: string,
    tokenOverride?: string
  ) => Promise<CloudDirectoryImportSummary>;
  isSyncing: boolean;
  syncProgress: SyncProgress;
  notes: Note[];
  onImportNotes: (importedNotes: Note[]) => Promise<{ importedCount: number; updatedCount: number } | void> | void;
  onOpenImportAppsModal?: () => void;
  editorPrefs: EditorPreferences;
  onUpdateEditorPrefs: (next: EditorPreferences) => void;
  onCleanDuplicatesNow: () => Promise<{ removedCount: number; trashedCount: number; deletedCount: number }>;
  onCreateDatedSnapshot?: (tokenOverride?: string) => Promise<{ snapshotFolderName: string; backedUpCount: number; failedCount: number }>;
}

export const SyncSettingsModal: React.FC<SyncSettingsModalProps> = ({
  isOpen,
  onClose,
  syncConfig,
  onUpdateSyncConfig,
  onTriggerSync,
  onBackupToGoogleDrive,
  driveBackupStatus,
  onScanGoogleDrive,
  onImportCloudDirectory,
  isSyncing,
  syncProgress,
  notes,
  onImportNotes,
  onOpenImportAppsModal,
  editorPrefs,
  onUpdateEditorPrefs,
  onCleanDuplicatesNow,
  onCreateDatedSnapshot,
}) => {
  const [config, setConfig] = useState<SyncConfig>(syncConfig);
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'success' | 'failed'>('idle');
  const [currentUser, setCurrentUser] = useState<User | null>(getCurrentUser());
  const [hasDriveToken, setHasDriveToken] = useState<boolean>(Boolean(getGoogleDriveAccessToken()));
  const [driveFolders, setDriveFolders] = useState<DriveFolder[]>([]);
  const [folderStack, setFolderStack] = useState<{ id: string; name: string }[]>([{ id: 'root', name: 'My Drive' }]);
  const [loadingFolders, setLoadingFolders] = useState<boolean>(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [oneDriveImportPath, setOneDriveImportPath] = useState<string>('NoteNotes');
  const [dropboxImportPath, setDropboxImportPath] = useState<string>('');
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const [importDetails, setImportDetails] = useState<CloudDirectoryImportSummary | null>(null);
  const [isCleaningDups, setIsCleaningDups] = useState<boolean>(false);

  useEffect(() => {
    setConfig(syncConfig);
  }, [syncConfig]);

  useEffect(() => {
    const unsub = subscribeToAuthState((user) => {
      setCurrentUser(user);
      setHasDriveToken(Boolean(getGoogleDriveAccessToken()));
    });
    return () => unsub();
  }, []);

  if (!isOpen) return null;

  const currentFolder = folderStack[folderStack.length - 1];

  const handleSave = () => {
    onUpdateSyncConfig(config);
    onClose();
  };

  const handleTestConnection = async () => {
    setTestStatus('testing');
    try {
      let ok = false;
      if (config.target === 'gdrive') {
        ok = await googleDriveAdapter.testConnection(config);
      } else if (config.target === 'onedrive') {
        ok = await oneDriveAdapter.testConnection(config);
      } else if (config.target === 'dropbox') {
        ok = await dropboxAdapter.testConnection(config);
      } else if (config.target === 'webdav') {
        ok = await webdavAdapter.testConnection(config);
      } else if (config.target === 'firebase') {
        ok = await firebaseAdapter.testConnection(config);
      } else {
        ok = true;
      }
      setTestStatus(ok ? 'success' : 'failed');
    } catch {
      setTestStatus('failed');
    }
  };

  const handleGoogleSignIn = async (scopeMode: 'backup' | 'full' = 'backup') => {
    setDriveError(null);
    try {
      const session = await signInWithGoogle(true, scopeMode);
      setCurrentUser(session.user);
      if (session.driveAccessToken) {
        setHasDriveToken(true);
        const updated = { ...config, gdriveAccessToken: session.driveAccessToken };
        setConfig(updated);
        onUpdateSyncConfig(updated);
      }
      setTestStatus('success');
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Google Sign-In failed.');
      setTestStatus('failed');
    }
  };

  const handleSignOut = async () => {
    await signOutFirebase();
    setCurrentUser(null);
    setHasDriveToken(false);
    setDriveFolders([]);
    setTestStatus('idle');
  };

  const handleBrowseDriveFolders = async (targetFolderId = 'root', newStack?: { id: string; name: string }[]) => {
    setDriveError(null);
    setLoadingFolders(true);
    try {
      const token =
        config.gdriveAccessToken?.trim() ||
        getGoogleDriveAccessToken('full') ||
        (await fetchGoogleDriveToken(false, 'full'));
      setHasDriveToken(true);
      const folders = await listDriveFolders(token, targetFolderId);
      setDriveFolders(folders);
      if (newStack) {
        setFolderStack(newStack);
      }
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Could not load Google Drive folders.');
    } finally {
      setLoadingFolders(false);
    }
  };

  const handleEnterFolder = (folder: DriveFolder) => {
    const nextStack = [...folderStack, { id: folder.id, name: folder.name }];
    setConfig((prev) => ({
      ...prev,
      gdriveFolderId: folder.id,
      gdriveFolderName: folder.name,
    }));
    void handleBrowseDriveFolders(folder.id, nextStack);
  };

  const handleNavigateUp = () => {
    if (folderStack.length <= 1) return;
    const nextStack = folderStack.slice(0, -1);
    const parent = nextStack[nextStack.length - 1];
    setConfig((prev) => ({
      ...prev,
      gdriveFolderId: parent.id === 'root' ? undefined : parent.id,
      gdriveFolderName: parent.name,
    }));
    void handleBrowseDriveFolders(parent.id, nextStack);
  };

  const handleScanAndImport = async (importEntireDrive = false) => {
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      onUpdateSyncConfig(config);
      if (importEntireDrive) {
        const res = await onImportCloudDirectory('gdrive', 'root', 'Google Drive', config.gdriveAccessToken);
        setImportDetails(res);
        setImportSummary(
          `Google Drive import complete: ${res.scannedSubfoldersCount} subfolder(s) scanned, ${res.importedCount} imported, ${res.updatedCount} updated, ${res.skippedItems.length} skipped${
            res.removedDuplicatesCount > 0 ? `, ${res.removedDuplicatesCount} duplicate(s) cleaned` : ''
          }${res.failedCount > 0 ? `, ${res.failedCount} failed` : ''}.`
        );
      } else {
        const scanId = config.gdriveFolderId || (folderStack.length > 1 ? currentFolder.id : undefined);
        const scanName = config.gdriveFolderName || (folderStack.length > 1 ? currentFolder.name : 'NoteNotes');
        const res = await onImportCloudDirectory('gdrive', scanId, scanName, config.gdriveAccessToken);
        setImportDetails(res);
        setImportSummary(
          `Google Drive "${scanName}" import complete: ${res.scannedSubfoldersCount} subfolder(s) scanned, ${res.importedCount} imported, ${res.updatedCount} updated, ${res.skippedItems.length} skipped${
            res.removedDuplicatesCount > 0 ? `, ${res.removedDuplicatesCount} duplicate(s) cleaned` : ''
          }${res.failedCount > 0 ? `, ${res.failedCount} failed` : ''}.`
        );
      }
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Failed to scan Google Drive folder.');
    }
  };

  const handleBackupToGoogleDrive = async () => {
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      onUpdateSyncConfig(config);
      const res = await onBackupToGoogleDrive(config.gdriveAccessToken);
      setImportSummary(
        res.backedUpCount > 0
          ? `Backed up ${res.backedUpCount} note${res.backedUpCount === 1 ? '' : 's'} to NoteNotes_Backup${
              res.failedCount > 0 ? ` (${res.failedCount} failed)` : ''
            }.`
          : 'Drive Backup: Up to date — all notes are already backed up in NoteNotes_Backup.'
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Google Drive backup failed.');
    }
  };

  const handleCreateDatedSnapshot = async () => {
    setDriveError(null);
    setImportSummary(null);
    try {
      onUpdateSyncConfig(config);
      if (!onCreateDatedSnapshot) return;
      const res = await onCreateDatedSnapshot(config.gdriveAccessToken);
      setImportSummary(
        `Created dated snapshot folder "${res.snapshotFolderName}" inside NoteNotes_Backup containing ${res.backedUpCount} note(s)${
          res.failedCount > 0 ? ` (${res.failedCount} failed)` : ''
        }.`
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Google Drive dated snapshot failed.');
    }
  };

  const handleImportOneDriveFolder = async () => {
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      onUpdateSyncConfig(config);
      const res = await onImportCloudDirectory(
        'onedrive',
        oneDriveImportPath,
        oneDriveImportPath || 'OneDrive',
        config.oneDriveAccessToken
      );
      setImportDetails(res);
      setImportSummary(
        `OneDrive import complete: ${res.scannedSubfoldersCount} subfolder(s) scanned, ${res.importedCount} imported, ${res.updatedCount} updated, ${res.skippedItems.length} skipped, ${res.failedCount} failed.`
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Failed to import folder from OneDrive.');
    }
  };

  const handleImportDropboxFolder = async () => {
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      onUpdateSyncConfig(config);
      const res = await onImportCloudDirectory(
        'dropbox',
        dropboxImportPath,
        dropboxImportPath || 'Dropbox',
        config.dropboxAccessToken
      );
      setImportDetails(res);
      setImportSummary(
        `Dropbox import complete: ${res.scannedSubfoldersCount} subfolder(s) scanned, ${res.importedCount} imported, ${res.updatedCount} updated, ${res.skippedItems.length} skipped, ${res.failedCount} failed.`
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Failed to import folder from Dropbox.');
    }
  };

  const handleCleanDuplicatesNow = async () => {
    setIsCleaningDups(true);
    setDriveError(null);
    try {
      const res = await onCleanDuplicatesNow();
      setImportSummary(
        res.removedCount > 0
          ? `Removed ${res.removedCount} duplicate note${res.removedCount === 1 ? '' : 's'}${
              res.deletedCount > 0 ? ' (permanently deleted)' : ' (moved to Trash)'
            }.`
          : 'Vault is clean — 0 duplicate notes found.'
      );
    } finally {
      setIsCleaningDups(false);
    }
  };

  const handleExportZip = async () => {
    const blob = await exportVaultZip(notes);
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `notenotes_vault_backup_${Date.now()}.zip`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const handleImportZip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const imported = await importVaultZip(file);
      await onImportNotes(imported);
    } catch (err) {
      setDriveError('Failed to import ZIP backup.');
      console.error(err);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-white">
            <Settings size={18} className="text-cyan-400" />
            <span>Sync, Cloud Providers & E2EE Settings</span>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white">
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-5 text-xs text-zinc-300">
          {/* Sync / Import Percentage Progress Bar */}
          {(syncProgress.active || syncProgress.phase !== 'idle') && (
            <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-white flex items-center gap-2">
                  {syncProgress.active && <RefreshCw size={13} className="animate-spin text-cyan-400" />}
                  {syncProgress.message || 'Syncing...'}
                </span>
                <span className="font-mono font-bold text-cyan-400">{syncProgress.percentage}%</span>
              </div>
              <div className="w-full h-2.5 bg-zinc-800 rounded-full overflow-hidden">
                <div
                  className={`h-full transition-all duration-200 rounded-full ${
                    syncProgress.phase === 'error'
                      ? 'bg-red-500'
                      : syncProgress.phase === 'done'
                      ? 'bg-emerald-500'
                      : 'bg-cyan-500'
                  }`}
                  style={{ width: `${Math.max(0, Math.min(100, syncProgress.percentage))}%` }}
                />
              </div>
              {syncProgress.total > 0 && (
                <div className="text-[11px] text-zinc-500 flex justify-between">
                  <span>Phase: {syncProgress.phase}</span>
                  <span>{syncProgress.current} / {syncProgress.total} files</span>
                </div>
              )}
            </div>
          )}

          {/* Target Selector */}
          <div className="space-y-2">
            <label className="font-semibold text-white flex items-center gap-1.5">
              <Cloud size={14} className="text-cyan-400" /> Sync Provider Target
            </label>
            <select
              value={config.target}
              onChange={e => {
                setConfig({ ...config, target: e.target.value as SyncTargetType });
                setTestStatus('idle');
                setDriveError(null);
              }}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg p-2.5 text-white focus:outline-none focus:border-cyan-500"
            >
              <option value="gdrive">Google Drive (.md Backup to NoteNotes_Backup & Manual Import)</option>
              <option value="firebase">Firebase Cloud Firestore Sync (Live Multi-Device Sync)</option>
              <option value="local">Local Folder / FS Access Cache</option>
              <option value="onedrive">OneDrive / Microsoft Graph</option>
              <option value="dropbox">Dropbox API v2</option>
              <option value="webdav">WebDAV / Nextcloud / ownCloud</option>
              <option value="s3">S3-Compatible / Cloudflare R2 / Backblaze B2</option>
            </select>
          </div>

          {/* Firebase / Google Account Auth Card */}
          {(config.target === 'firebase' || config.target === 'gdrive') && (
            <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-white flex items-center gap-1.5">
                  <UserCheck size={16} className="text-cyan-400" /> Firebase Google Authentication
                </span>
                {currentUser ? (
                  <div className="flex items-center gap-2">
                    {config.target === 'gdrive' && !hasDriveToken && (
                      <button
                        onClick={() => handleGoogleSignIn('backup')}
                        className="bg-cyan-600 hover:bg-cyan-500 text-white px-3 py-1.5 rounded-lg font-medium transition"
                      >
                        Grant Drive Backup Access
                      </button>
                    )}
                    <button
                      onClick={handleSignOut}
                      className="bg-red-500/20 text-red-400 hover:bg-red-500/30 px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition"
                    >
                      <LogOut size={13} /> Sign Out
                    </button>
                  </div>
                ) : (
                  <button
                    onClick={() => handleGoogleSignIn('backup')}
                    className="bg-cyan-600 hover:bg-cyan-500 text-white px-4 py-2 rounded-lg font-medium flex items-center gap-2 transition"
                  >
                    Sign in with Google
                  </button>
                )}
              </div>

              {currentUser ? (
                <div className="text-emerald-400 flex items-center justify-between bg-emerald-500/10 p-2.5 rounded-lg border border-emerald-500/20">
                  <span className="flex items-center gap-2">
                    <CheckCircle2 size={15} /> Signed in as <strong>{currentUser.email}</strong>
                  </span>
                  {config.target === 'gdrive' && (
                    <span className="text-[11px] text-cyan-300">
                      {hasDriveToken || config.gdriveAccessToken ? 'Drive token ready' : 'Token needed'}
                    </span>
                  )}
                </div>
              ) : (
                <p className="text-zinc-400">
                  Sign in once with Google via Firebase to authenticate your session and securely fetch OAuth tokens for Google Drive & Cloud Sync.
                </p>
              )}
            </div>
          )}

          {/* Google Drive Safe Upload-Only Backup + Manual Folder Import */}
          {config.target === 'gdrive' && (
            <div className="space-y-4">
              {/* Upload-Only Backup Panel */}
              <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <div className="font-semibold text-white flex items-center gap-1.5">
                      <Upload size={15} className="text-cyan-400" /> Safe Upload-Only Backup (<span className="font-mono text-cyan-300">NoteNotes_Backup</span>)
                    </div>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Updates existing backed-up `.md` files in-place inside <strong className="text-zinc-200">NoteNotes_Backup</strong> (with matching notebook subfolders). Never pulls or overwrites local notes automatically.
                    </p>
                  </div>
                  <span
                    className={`px-2.5 py-1 rounded-full text-[11px] font-medium border shrink-0 ${
                      driveBackupStatus.state === 'up-to-date'
                        ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-400'
                        : driveBackupStatus.state === 'backing-up'
                        ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300'
                        : driveBackupStatus.state === 'error'
                        ? 'bg-red-500/10 border-red-500/30 text-red-400'
                        : driveBackupStatus.state === 'pending'
                        ? 'bg-amber-500/10 border-amber-500/30 text-amber-300'
                        : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                    }`}
                  >
                    {driveBackupStatus.label}
                  </span>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-zinc-400">
                    Pending changes: <strong className="text-white">{driveBackupStatus.pendingCount}</strong> note{driveBackupStatus.pendingCount === 1 ? '' : 's'}
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={handleCreateDatedSnapshot}
                      disabled={isSyncing || driveBackupStatus.state === 'backing-up'}
                      className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 px-3.5 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                      title="Creates a dated folder (Backup_YYYY-MM-DD_HHmm) inside NoteNotes_Backup with all non-trashed notes"
                    >
                      <Folder size={14} className="text-cyan-400" />
                      Save Full Snapshot Folder
                    </button>
                    <button
                      onClick={handleBackupToGoogleDrive}
                      disabled={isSyncing || driveBackupStatus.state === 'backing-up'}
                      className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                    >
                      {driveBackupStatus.state === 'backing-up' ? (
                        <RefreshCw size={14} className="animate-spin" />
                      ) : (
                        <Upload size={14} />
                      )}
                      Backup to Google Drive Now
                    </button>
                  </div>
                </div>

                <label className="flex items-center justify-between cursor-pointer pt-2 border-t border-zinc-800/80">
                  <div>
                    <div className="font-medium text-zinc-200">Auto-Backup Edits to Drive</div>
                    <div className="text-zinc-400">
                      Silently back up new and edited .md notes to NoteNotes_Backup 15s after typing stops
                    </div>
                  </div>
                  <input
                    type="checkbox"
                    checked={Boolean(config.autoBackupDriveEdits)}
                    onChange={e => {
                      const updated = { ...config, autoBackupDriveEdits: e.target.checked };
                      setConfig(updated);
                      onUpdateSyncConfig(updated);
                    }}
                    className="w-4 h-4 accent-cyan-500 cursor-pointer shrink-0 ml-3"
                  />
                </label>
              </div>

              {/* Manual Import Folder Panel (Explicit One-Time Pull) */}
              <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-white flex items-center gap-1.5">
                    <FolderSearch size={15} className="text-cyan-400" /> Manual Import from Google Drive (One-Time)
                  </span>
                  <button
                    onClick={() => handleBrowseDriveFolders(currentFolder.id)}
                    disabled={loadingFolders}
                    className="bg-zinc-800 hover:bg-zinc-700 text-white px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition"
                  >
                    <RefreshCw size={12} className={loadingFolders ? 'animate-spin text-cyan-400' : ''} />
                    {driveFolders.length > 0 ? 'Refresh Folders' : 'Browse Drive Folders'}
                  </button>
                </div>

                {/* Breadcrumb */}
                <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 bg-zinc-900 px-3 py-2 rounded-lg border border-zinc-800">
                  {folderStack.length > 1 && (
                    <button
                      onClick={handleNavigateUp}
                      className="p-1 hover:bg-zinc-800 rounded text-zinc-300 mr-1"
                      title="Up one folder"
                    >
                      <ArrowLeft size={13} />
                    </button>
                  )}
                  {folderStack.map((item, idx) => (
                    <React.Fragment key={item.id}>
                      {idx > 0 && <ChevronRight size={12} className="text-zinc-600" />}
                      <span className={idx === folderStack.length - 1 ? 'text-cyan-400 font-semibold' : ''}>
                        {item.name}
                      </span>
                    </React.Fragment>
                  ))}
                </div>

                {/* Folder list */}
                {driveFolders.length > 0 && (
                  <div className="max-h-36 overflow-y-auto divide-y divide-zinc-800/60 border border-zinc-800 rounded-lg bg-zinc-900/60">
                    {driveFolders.map((folder) => (
                      <button
                        key={folder.id}
                        onClick={() => handleEnterFolder(folder)}
                        className="w-full flex items-center justify-between px-3 py-2 hover:bg-zinc-800/80 text-left transition"
                      >
                        <span className="flex items-center gap-2 text-zinc-200">
                          <Folder size={14} className="text-cyan-400" />
                          {folder.name}
                        </span>
                        <ChevronRight size={13} className="text-zinc-500" />
                      </button>
                    ))}
                  </div>
                )}

                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-zinc-400">
                    Import source: <strong className="text-white">{config.gdriveFolderName || (folderStack.length > 1 ? currentFolder.name : 'NoteNotes')}</strong>
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      onClick={() => handleScanAndImport(true)}
                      disabled={isSyncing}
                      className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 px-3 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                      title="Explicitly scan My Drive folders and import .md notes once"
                    >
                      <FolderSearch size={13} /> Import Entire My Drive
                    </button>
                    <button
                      onClick={() => handleScanAndImport(false)}
                      disabled={isSyncing}
                      className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-white px-3.5 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                    >
                      <Download size={14} /> Import Folder (.md)
                    </button>
                  </div>
                </div>

                <details className="pt-1">
                  <summary className="text-[11px] text-zinc-500 cursor-pointer hover:text-zinc-300">
                    Advanced: Manual OAuth Access Token Override
                  </summary>
                  <div className="mt-2 space-y-1">
                    <input
                      type="password"
                      placeholder="Optional manual ya29... token"
                      value={config.gdriveAccessToken || ''}
                      onChange={e => setConfig({ ...config, gdriveAccessToken: e.target.value })}
                      className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                    />
                  </div>
                </details>
              </div>
            </div>
          )}

          {config.target === 'onedrive' && (
            <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
              <div className="space-y-1.5">
                <label className="font-medium text-zinc-400">OneDrive Access Token</label>
                <input
                  type="password"
                  placeholder="EwD..."
                  value={config.oneDriveAccessToken || ''}
                  onChange={e => setConfig({ ...config, oneDriveAccessToken: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                />
              </div>
              <div className="pt-2 border-t border-zinc-800/80 space-y-2">
                <div className="font-semibold text-white flex items-center gap-1.5">
                  <FolderSearch size={14} className="text-cyan-400" /> Import Folder & Nested .md Notes (Joplin-style)
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="Folder path (e.g. NoteNotes or empty for root)"
                    value={oneDriveImportPath}
                    onChange={e => setOneDriveImportPath(e.target.value)}
                    className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                  />
                  <button
                    onClick={handleImportOneDriveFolder}
                    disabled={isSyncing}
                    className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3.5 py-2 rounded-lg font-medium flex items-center gap-1.5 transition shrink-0"
                  >
                    <Download size={14} /> Import Folder (.md)
                  </button>
                </div>
              </div>
            </div>
          )}

          {config.target === 'dropbox' && (
            <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
              <div className="space-y-1.5">
                <label className="font-medium text-zinc-400">Dropbox Access Token</label>
                <input
                  type="password"
                  placeholder="sl..."
                  value={config.dropboxAccessToken || ''}
                  onChange={e => setConfig({ ...config, dropboxAccessToken: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                />
              </div>
              <div className="pt-2 border-t border-zinc-800/80 space-y-2">
                <div className="font-semibold text-white flex items-center gap-1.5">
                  <FolderSearch size={14} className="text-cyan-400" /> Import Folder & Nested .md Notes (Joplin-style)
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="text"
                    placeholder="Folder path (e.g. /NoteNotes or empty for root)"
                    value={dropboxImportPath}
                    onChange={e => setDropboxImportPath(e.target.value)}
                    className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                  />
                  <button
                    onClick={handleImportDropboxFolder}
                    disabled={isSyncing}
                    className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3.5 py-2 rounded-lg font-medium flex items-center gap-1.5 transition shrink-0"
                  >
                    <Download size={14} /> Import Folder (.md)
                  </button>
                </div>
              </div>
            </div>
          )}

          {config.target === 'webdav' && (
            <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
              <div className="space-y-1">
                <label className="font-medium text-zinc-400">WebDAV URL</label>
                <input
                  type="text"
                  placeholder="https://cloud.example.com/remote.php/dav/files/user/NoteNotes"
                  value={config.webdavUrl || ''}
                  onChange={e => setConfig({ ...config, webdavUrl: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <input
                  type="text"
                  placeholder="Username"
                  value={config.webdavUser || ''}
                  onChange={e => setConfig({ ...config, webdavUser: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                />
                <input
                  type="password"
                  placeholder="Password"
                  value={config.webdavPass || ''}
                  onChange={e => setConfig({ ...config, webdavPass: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                />
              </div>
            </div>
          )}

          {importSummary && (
            <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 p-3.5 rounded-xl space-y-2.5">
              <div className="flex items-start gap-2">
                <CheckCircle2 size={15} className="shrink-0 mt-0.5 text-emerald-400" />
                <span className="font-medium text-emerald-200">{importSummary}</span>
              </div>

              {importDetails && (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                  <div className="bg-zinc-950/70 border border-emerald-500/20 rounded-lg px-2.5 py-1.5">
                    <div className="text-zinc-400">Subfolders Scanned</div>
                    <div className="text-white font-bold tabular-nums">{importDetails.scannedSubfoldersCount}</div>
                  </div>
                  <div className="bg-zinc-950/70 border border-emerald-500/20 rounded-lg px-2.5 py-1.5">
                    <div className="text-zinc-400">Imported</div>
                    <div className="text-emerald-300 font-bold tabular-nums">{importDetails.importedCount}</div>
                  </div>
                  <div className="bg-zinc-950/70 border border-emerald-500/20 rounded-lg px-2.5 py-1.5">
                    <div className="text-zinc-400">Updated</div>
                    <div className="text-cyan-300 font-bold tabular-nums">{importDetails.updatedCount}</div>
                  </div>
                  <div className="bg-zinc-950/70 border border-emerald-500/20 rounded-lg px-2.5 py-1.5">
                    <div className="text-zinc-400">Skipped / Failed</div>
                    <div className="text-amber-300 font-bold tabular-nums">
                      {importDetails.skippedItems.length}
                      {importDetails.failedCount > 0 ? ` (${importDetails.failedCount} err)` : ''}
                    </div>
                  </div>
                </div>
              )}

              {importDetails && importDetails.skippedItems.length > 0 && (
                <details className="text-[11px] bg-zinc-950/60 border border-zinc-800 rounded-lg p-2.5">
                  <summary className="cursor-pointer text-zinc-300 font-medium hover:text-white">
                    View {importDetails.skippedItems.length} skipped item{importDetails.skippedItems.length === 1 ? '' : 's'} &amp; reasons
                  </summary>
                  <div className="mt-2 max-h-36 overflow-y-auto space-y-1.5 pr-1">
                    {importDetails.skippedItems.map((item, idx) => (
                      <div key={`${item.folderPath}/${item.name}_${idx}`} className="flex flex-col border-b border-zinc-800/60 pb-1 last:border-0">
                        <span className="font-mono text-zinc-200 truncate">
                          {item.folderPath}/{item.name}
                        </span>
                        <span className="text-zinc-400">{item.reason}</span>
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          )}

          {driveError && (
            <div className="bg-red-500/10 border border-red-500/30 text-red-400 p-3 rounded-lg flex items-center gap-2">
              <AlertCircle size={15} className="shrink-0" />
              <span>{driveError}</span>
            </div>
          )}

          {/* Test Connection Button & Status */}
          {config.target !== 'local' && (
            <div className="flex items-center gap-3">
              <button
                onClick={handleTestConnection}
                disabled={testStatus === 'testing'}
                className="bg-zinc-800 hover:bg-zinc-700 text-white px-4 py-2 rounded-lg font-medium transition flex items-center gap-2"
              >
                {testStatus === 'testing' ? <RefreshCw size={14} className="animate-spin text-cyan-400" /> : <Cloud size={14} />}
                Test Connection
              </button>
              {testStatus === 'success' && (
                <span className="flex items-center gap-1 text-emerald-400 font-medium">
                  <CheckCircle2 size={15} /> Connection successful!
                </span>
              )}
              {testStatus === 'failed' && (
                <span className="flex items-center gap-1 text-red-400 font-medium">
                  <AlertCircle size={15} /> Connection failed. Check credentials or sign-in.
                </span>
              )}
            </div>
          )}

          {/* E2EE Section */}
          <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-white">
                <Lock size={15} className="text-cyan-400" /> End-to-End Encryption (E2EE)
              </div>
              <input
                type="checkbox"
                checked={config.e2eeEnabled}
                onChange={e => setConfig({ ...config, e2eeEnabled: e.target.checked })}
                className="w-4 h-4 accent-cyan-500 cursor-pointer"
              />
            </div>
            <p className="text-zinc-400">
              Encrypts all notes with AES-GCM-256 and PBKDF2 before uploading to cloud storage.
            </p>
            {config.e2eeEnabled && (
              <div className="space-y-1 pt-2">
                <label className="font-medium text-zinc-300">E2EE Secret Passphrase</label>
                <input
                  type="password"
                  placeholder="Enter strong passphrase..."
                  value={config.e2eePassphrase || ''}
                  onChange={e => setConfig({ ...config, e2eePassphrase: e.target.value })}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white"
                />
              </div>
            )}
          </div>

          {/* Automatic Duplicate Prevention & Auto-Clean */}
          <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-white">
                <CopyCheck size={15} className="text-cyan-400" /> Automatic Duplicate Prevention & Auto-Clean
              </div>
              <button
                type="button"
                onClick={handleCleanDuplicatesNow}
                disabled={isCleaningDups || isSyncing}
                className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
              >
                {isCleaningDups ? <RefreshCw size={13} className="animate-spin" /> : <CopyCheck size={13} />}
                {isCleaningDups ? 'Cleaning...' : 'Clean Duplicates Now'}
              </button>
            </div>

            <label className="flex items-center justify-between cursor-pointer pt-1">
              <div>
                <div className="font-medium text-zinc-200">Auto-Clean Duplicates</div>
                <div className="text-zinc-400">
                  Skip identical SHA-256 notes and automatically keep newest copy during imports & cloud sync
                </div>
              </div>
              <input
                type="checkbox"
                checked={editorPrefs.autoCleanDuplicates}
                onChange={e => onUpdateEditorPrefs({ ...editorPrefs, autoCleanDuplicates: e.target.checked })}
                className="w-4 h-4 accent-cyan-500 cursor-pointer shrink-0 ml-3"
              />
            </label>

            <label className="flex items-center justify-between cursor-pointer pt-2 border-t border-zinc-800/80">
              <div>
                <div className="font-medium text-zinc-200">Auto-Cleanup Duplicate Trash</div>
                <div className="text-zinc-400">
                  Save snapshot to Version History and permanently delete older duplicate copies instead of keeping in Trash
                </div>
              </div>
              <input
                type="checkbox"
                checked={editorPrefs.autoCleanupDuplicateTrash}
                onChange={e =>
                  onUpdateEditorPrefs({ ...editorPrefs, autoCleanupDuplicateTrash: e.target.checked })
                }
                className="w-4 h-4 accent-cyan-500 cursor-pointer shrink-0 ml-3"
              />
            </label>
          </div>

          {/* ZIP Backup / Restore */}
          <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="font-semibold text-white mb-1">Local Vault Backup & App Importers</div>
              <p className="text-zinc-400">Export your vault as .zip or import from Obsidian, Joplin (.jex), Notion, Evernote (.enex), Keep & more.</p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {onOpenImportAppsModal && (
                <button
                  onClick={() => {
                    onClose();
                    onOpenImportAppsModal();
                  }}
                  className="bg-cyan-600/20 hover:bg-cyan-600/30 border border-cyan-500/40 text-cyan-300 px-3 py-2 rounded-lg flex items-center gap-1.5 transition"
                >
                  <Upload size={14} /> Import Other Apps
                </button>
              )}
              <button
                onClick={handleExportZip}
                className="bg-zinc-800 hover:bg-zinc-700 text-white px-3 py-2 rounded-lg flex items-center gap-1.5 transition"
              >
                <Download size={14} /> Export ZIP
              </button>
              <label className="bg-zinc-800 hover:bg-zinc-700 text-white px-3 py-2 rounded-lg flex items-center gap-1.5 cursor-pointer transition">
                <Upload size={14} /> Import ZIP
                <input type="file" accept=".zip" onChange={handleImportZip} className="hidden" />
              </label>
            </div>
          </div>
        </div>

        <div className="p-4 border-t border-zinc-800 flex items-center justify-between bg-zinc-900/80">
          <button
            onClick={() => {
              onUpdateSyncConfig(config);
              onTriggerSync();
            }}
            disabled={isSyncing}
            className="bg-zinc-800 hover:bg-zinc-700 text-white px-4 py-2 rounded-lg flex items-center gap-2 transition"
          >
            <RefreshCw size={14} className={isSyncing ? 'animate-spin text-cyan-400' : ''} />
            {isSyncing ? `Syncing (${syncProgress.percentage}%)` : 'Sync Now'}
          </button>
          <div className="flex items-center gap-2">
            <button onClick={onClose} className="px-4 py-2 hover:bg-zinc-800 rounded-lg text-zinc-400">Cancel</button>
            <button onClick={handleSave} className="bg-cyan-600 hover:bg-cyan-500 text-white px-5 py-2 rounded-lg font-medium transition">Save Settings</button>
          </div>
        </div>
      </div>
    </div>
  );
};
