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
  FileText,
  Search,
  Check,
  CheckSquare,
  Square,
  Users,
  HardDrive,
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
import {
  DriveBrowseFile,
  DriveFolderSearchResult,
  googleDriveAdapter,
  listAllDriveFolders,
  listDriveFolderContents,
} from '../services/sync/adapters/googleDriveAdapter';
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
  getGoogleDriveTokenScope,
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
    tokenOverride?: string,
    destinationNotebook?: string
  ) => Promise<CloudDirectoryImportSummary>;
  onImportSpecificDriveFiles?: (
    files: DriveBrowseFile[],
    notebookName?: string,
    tokenOverride?: string
  ) => Promise<CloudDirectoryImportSummary>;
  notebooks?: string[];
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
  onImportSpecificDriveFiles,
  notebooks = [],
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
  const [hasFullDriveToken, setHasFullDriveToken] = useState<boolean>(getGoogleDriveTokenScope() === 'full');
  const [manualTokenInput, setManualTokenInput] = useState<string>('');
  const [driveFolders, setDriveFolders] = useState<DriveFolder[]>([]);
  const [driveFiles, setDriveFiles] = useState<DriveBrowseFile[]>([]);
  const [selectedDriveFileIds, setSelectedDriveFileIds] = useState<Set<string>>(new Set());
  const [folderStack, setFolderStack] = useState<{ id: string; name: string }[]>([{ id: 'root', name: 'My Drive' }]);
  const [selectedImportFolder, setSelectedImportFolder] = useState<{ id: string; name: string; path: string }>({
    id: 'root',
    name: 'My Drive',
    path: 'My Drive',
  });
  const [folderSearchQuery, setFolderSearchQuery] = useState<string>('');
  const [folderSearchResults, setFolderSearchResults] = useState<DriveFolderSearchResult[] | null>(null);
  const [searchingAllFolders, setSearchingAllFolders] = useState<boolean>(false);
  const [destinationMode, setDestinationMode] = useState<'preserve' | 'custom'>('preserve');
  const [customDestNotebook, setCustomDestNotebook] = useState<string>('Inbox');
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
    if (isOpen) {
      setHasDriveToken(Boolean(getGoogleDriveAccessToken()));
      setHasFullDriveToken(getGoogleDriveTokenScope() === 'full');
    }
  }, [isOpen]);

  useEffect(() => {
    const unsub = subscribeToAuthState((user) => {
      setCurrentUser(user);
      setHasDriveToken(Boolean(getGoogleDriveAccessToken()));
      setHasFullDriveToken(getGoogleDriveTokenScope() === 'full');
    });
    return () => unsub();
  }, []);

  if (!isOpen) return null;

  const currentFolder = folderStack[folderStack.length - 1];
  const availableNotebooks = Array.from(
    new Set([
      'Inbox',
      ...notebooks,
      ...notes.filter((n) => !n.trash).map((n) => n.notebook).filter(Boolean),
    ])
  ).sort();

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

  const clearLegacySavedDriveToken = () => {
    if (config.gdriveAccessToken) {
      const cleaned = { ...config, gdriveAccessToken: undefined };
      setConfig(cleaned);
      onUpdateSyncConfig(cleaned);
    }
  };

  const getFullDriveImportToken = async (forceConsent = false): Promise<string> => {
    const manual = manualTokenInput.trim();
    if (manual) return manual;

    const existingFull = getGoogleDriveAccessToken('full');
    if (existingFull && !forceConsent) {
      setHasDriveToken(true);
      setHasFullDriveToken(true);
      clearLegacySavedDriveToken();
      return existingFull;
    }

    const token = await fetchGoogleDriveToken(forceConsent, 'full');
    setCurrentUser(getCurrentUser());
    setHasDriveToken(true);
    setHasFullDriveToken(true);
    clearLegacySavedDriveToken();
    return token;
  };

  const handleGoogleSignIn = async (scopeMode: 'backup' | 'full' = 'backup') => {
    setDriveError(null);
    try {
      const session = await signInWithGoogle(true, scopeMode);
      setCurrentUser(session.user);
      if (session.driveAccessToken) {
        setHasDriveToken(true);
        setHasFullDriveToken(getGoogleDriveTokenScope() === 'full' || scopeMode === 'full');
      }
      // Never persist OAuth access tokens into IndexedDB syncConfig so a backup-only
      // drive.file token never blocks full Drive folder browsing later.
      if (config.gdriveAccessToken) {
        const updated = { ...config, gdriveAccessToken: undefined };
        setConfig(updated);
        onUpdateSyncConfig(updated);
      }
      setTestStatus('success');
      if (scopeMode === 'full') {
        await handleBrowseDriveFolders('root', [{ id: 'root', name: 'My Drive' }], false, session.driveAccessToken || undefined);
      }
    } catch (err) {
      const exactMessage =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
          ? err
          : (err as { message?: string } | null)?.message || String(err);
      setDriveError(exactMessage || 'Google Sign-In failed.');
      setTestStatus('failed');
    }
  };

  const handleSignOut = async () => {
    await signOutFirebase();
    setCurrentUser(null);
    setHasDriveToken(false);
    setHasFullDriveToken(false);
    setManualTokenInput('');
    setDriveFolders([]);
    setDriveFiles([]);
    setSelectedDriveFileIds(new Set());
    setFolderSearchResults(null);
    setFolderStack([{ id: 'root', name: 'My Drive' }]);
    setSelectedImportFolder({ id: 'root', name: 'My Drive', path: 'My Drive' });
    clearLegacySavedDriveToken();
    setTestStatus('idle');
  };

  const handleBrowseDriveFolders = async (
    targetFolderId = 'root',
    newStack?: { id: string; name: string }[],
    forceConsent = false,
    explicitToken?: string
  ) => {
    setDriveError(null);
    setLoadingFolders(true);
    setFolderSearchResults(null);
    try {
      const token = explicitToken || (await getFullDriveImportToken(forceConsent));
      const contents = await listDriveFolderContents(token, targetFolderId);
      setDriveFolders(contents.folders);
      setDriveFiles(contents.files);
      setSelectedDriveFileIds(new Set());
      const activeStack = newStack || folderStack;
      if (newStack) {
        setFolderStack(newStack);
      }
      const activeTail = activeStack[activeStack.length - 1] || { id: targetFolderId, name: 'My Drive' };
      const fullPath = activeStack.map((s) => s.name).join(' / ');
      setSelectedImportFolder({ id: activeTail.id, name: activeTail.name, path: fullPath });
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

  const handleSelectFolderRow = (folder: { id: string; name: string }, explicitPath?: string) => {
    const path = explicitPath || [...folderStack.map((s) => s.name), folder.name].join(' / ');
    setSelectedImportFolder({ id: folder.id, name: folder.name, path });
    setConfig((prev) => ({
      ...prev,
      gdriveFolderId: folder.id === 'root' ? undefined : folder.id,
      gdriveFolderName: folder.name,
    }));
  };

  const handleJumpBreadcrumb = (idx: number) => {
    const nextStack = folderStack.slice(0, idx + 1);
    const target = nextStack[nextStack.length - 1];
    setConfig((prev) => ({
      ...prev,
      gdriveFolderId: target.id === 'root' || target.id === '__shared__' ? undefined : target.id,
      gdriveFolderName: target.name,
    }));
    void handleBrowseDriveFolders(target.id, nextStack);
  };

  const handleNavigateUp = () => {
    if (folderStack.length <= 1) return;
    handleJumpBreadcrumb(folderStack.length - 2);
  };

  const handleSearchAllDriveFolders = async () => {
    setDriveError(null);
    setSearchingAllFolders(true);
    try {
      const token = await getFullDriveImportToken(false);
      const results = await listAllDriveFolders(token, folderSearchQuery);
      setFolderSearchResults(results);
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Could not search Google Drive folders.');
    } finally {
      setSearchingAllFolders(false);
    }
  };

  const handleOpenSearchResult = (res: DriveFolderSearchResult) => {
    const isShared = res.path.startsWith('Shared');
    const rootEntry = isShared ? { id: '__shared__', name: 'Shared with me' } : { id: 'root', name: 'My Drive' };
    const nextStack = [rootEntry, { id: res.id, name: res.name }];
    setConfig((prev) => ({
      ...prev,
      gdriveFolderId: res.id,
      gdriveFolderName: res.name,
    }));
    void handleBrowseDriveFolders(res.id, nextStack);
  };

  const toggleDriveFileSelection = (fileId: string) => {
    setSelectedDriveFileIds((prev) => {
      const next = new Set(prev);
      if (next.has(fileId)) next.delete(fileId);
      else next.add(fileId);
      return next;
    });
  };

  const toggleSelectAllDriveFiles = () => {
    if (selectedDriveFileIds.size === driveFiles.length) {
      setSelectedDriveFileIds(new Set());
    } else {
      setSelectedDriveFileIds(new Set(driveFiles.map((f) => f.id)));
    }
  };

  const handleScanAndImport = async (importEntireDrive = false) => {
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      clearLegacySavedDriveToken();
      const token = await getFullDriveImportToken(false);
      const destNotebook =
        destinationMode === 'custom' && customDestNotebook.trim()
          ? customDestNotebook.trim()
          : undefined;
      if (importEntireDrive) {
        const res = await onImportCloudDirectory('gdrive', 'root', 'My Drive', token, destNotebook);
        setImportDetails(res);
        setImportSummary(
          `Google Drive import complete: ${res.scannedSubfoldersCount} subfolder(s) scanned, ${res.importedCount} imported, ${res.updatedCount} updated, ${res.skippedItems.length} skipped${
            res.removedDuplicatesCount > 0 ? `, ${res.removedDuplicatesCount} duplicate(s) cleaned` : ''
          }${res.failedCount > 0 ? `, ${res.failedCount} failed` : ''}.`
        );
      } else {
        const scanId = selectedImportFolder.id || 'root';
        const scanName = selectedImportFolder.name || 'My Drive';
        const res = await onImportCloudDirectory('gdrive', scanId, scanName, token, destNotebook);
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

  const handleImportSelectedFiles = async () => {
    if (!onImportSpecificDriveFiles || selectedDriveFileIds.size === 0) return;
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      const token = await getFullDriveImportToken(false);
      const checkedFiles = driveFiles.filter((f) => selectedDriveFileIds.has(f.id));
      const destNotebook =
        destinationMode === 'custom' && customDestNotebook.trim()
          ? customDestNotebook.trim()
          : currentFolder.id === 'root' || currentFolder.id === '__shared__'
          ? 'Inbox'
          : currentFolder.name;
      const res = await onImportSpecificDriveFiles(checkedFiles, destNotebook, token);
      setImportDetails(res);
      setImportSummary(
        `Imported ${checkedFiles.length} selected file(s) into "${destNotebook}": ${res.importedCount} new, ${res.updatedCount} updated, ${res.skippedItems.length} skipped${
          res.failedCount > 0 ? `, ${res.failedCount} failed` : ''
        }.`
      );
      setSelectedDriveFileIds(new Set());
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Failed to import selected Drive files.');
    }
  };

  const handleBackupToGoogleDrive = async () => {
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      onUpdateSyncConfig(config);
      const res = await onBackupToGoogleDrive(manualTokenInput.trim() || undefined);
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
      const res = await onCreateDatedSnapshot(manualTokenInput.trim() || undefined);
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
                      {hasFullDriveToken
                        ? 'Full Drive + Backup Ready'
                        : hasDriveToken
                        ? 'Backup Ready (Authorize Full Drive below to browse all folders)'
                        : 'Token needed'}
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

              {/* Manual Import Folder Panel (Any My Drive / Shared Folder or Specific .md Files) */}
              <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-white flex items-center gap-1.5">
                      <FolderSearch size={15} className="text-cyan-400" /> Import Any Google Drive Folder or .md Files
                    </span>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Browse <strong className="text-zinc-200">My Drive</strong> or <strong className="text-zinc-200">Shared with me</strong>, search any folder by name, or select specific <code className="text-cyan-300">.md</code> files to import.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {!hasFullDriveToken && (
                      <button
                        type="button"
                        onClick={() => handleGoogleSignIn('full')}
                        className="bg-cyan-600 hover:bg-cyan-500 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                        title="Grant read/browse access to all folders in Google Drive"
                      >
                        <FolderSearch size={12} /> Authorize Full Drive
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleBrowseDriveFolders(currentFolder.id, folderStack, !hasFullDriveToken)}
                      disabled={loadingFolders}
                      className="bg-zinc-800 hover:bg-zinc-700 text-white px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition"
                    >
                      <RefreshCw size={12} className={loadingFolders ? 'animate-spin text-cyan-400' : ''} />
                      {driveFolders.length > 0 || driveFiles.length > 0 ? 'Refresh' : 'Browse Drive Folders'}
                    </button>
                  </div>
                </div>

                {/* Location Switcher & Global Folder Search */}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      void handleBrowseDriveFolders('root', [{ id: 'root', name: 'My Drive' }], !hasFullDriveToken)
                    }
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border transition ${
                      folderStack[0]?.id === 'root' && !folderSearchResults
                        ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    <HardDrive size={12} /> My Drive
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      void handleBrowseDriveFolders(
                        '__shared__',
                        [{ id: '__shared__', name: 'Shared with me' }],
                        !hasFullDriveToken
                      )
                    }
                    className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border transition ${
                      folderStack[0]?.id === '__shared__' && !folderSearchResults
                        ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                        : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800'
                    }`}
                  >
                    <Users size={12} /> Shared with me
                  </button>
                  <div className="flex-1 min-w-[190px] flex items-center gap-1.5">
                    <div className="relative flex-1">
                      <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                      <input
                        type="text"
                        placeholder="Search any folder in Drive..."
                        value={folderSearchQuery}
                        onChange={(e) => setFolderSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            void handleSearchAllDriveFolders();
                          }
                        }}
                        className="w-full bg-zinc-900 border border-zinc-800 rounded-lg pl-7 pr-2.5 py-1.5 text-[11px] text-white placeholder:text-zinc-500 focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                    <button
                      type="button"
                      onClick={() => void handleSearchAllDriveFolders()}
                      disabled={searchingAllFolders}
                      className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 px-2.5 py-1.5 rounded-lg text-[11px] font-medium shrink-0 transition"
                    >
                      {searchingAllFolders ? 'Searching...' : 'Find Folders'}
                    </button>
                  </div>
                </div>

                {/* Global Search Results */}
                {folderSearchResults !== null && (
                  <div className="border border-cyan-500/30 rounded-lg bg-zinc-900/90 overflow-hidden">
                    <div className="px-3 py-1.5 bg-zinc-950/70 border-b border-zinc-800 flex items-center justify-between text-[11px]">
                      <span className="text-cyan-300 font-medium">
                        Found {folderSearchResults.length} folder{folderSearchResults.length === 1 ? '' : 's'}
                      </span>
                      <button
                        type="button"
                        onClick={() => setFolderSearchResults(null)}
                        className="text-zinc-400 hover:text-white"
                      >
                        Close Search
                      </button>
                    </div>
                    {folderSearchResults.length === 0 ? (
                      <div className="px-3 py-3 text-[11px] text-zinc-400">
                        No matching folders found in Google Drive.
                      </div>
                    ) : (
                      <div className="max-h-44 overflow-y-auto divide-y divide-zinc-800/60">
                        {folderSearchResults.map((res) => {
                          const isSelected = selectedImportFolder.id === res.id;
                          return (
                            <div
                              key={res.id}
                              className={`flex items-center justify-between gap-2 px-3 py-2 text-[11px] ${
                                isSelected ? 'bg-cyan-500/10' : 'hover:bg-zinc-800/70'
                              }`}
                            >
                              <button
                                type="button"
                                onClick={() => handleOpenSearchResult(res)}
                                className="flex-1 min-w-0 text-left flex items-center gap-2"
                                title="Open this folder"
                              >
                                <Folder size={13} className="text-cyan-400 shrink-0" />
                                <div className="truncate">
                                  <div className="text-zinc-100 font-medium truncate">{res.name}</div>
                                  <div className="text-[10px] text-zinc-500 truncate">{res.path}</div>
                                </div>
                              </button>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => handleSelectFolderRow(res, res.path)}
                                  className={`px-2 py-1 rounded text-[10px] font-medium flex items-center gap-1 transition ${
                                    isSelected
                                      ? 'bg-cyan-600 text-white'
                                      : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                                  }`}
                                >
                                  {isSelected && <Check size={10} />}
                                  {isSelected ? 'Selected' : 'Select'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => handleOpenSearchResult(res)}
                                  className="px-2 py-1 rounded text-[10px] bg-zinc-800 hover:bg-zinc-700 text-zinc-300"
                                >
                                  Open
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                )}

                {/* Breadcrumb */}
                <div className="flex flex-wrap items-center gap-1 text-[11px] text-zinc-400 bg-zinc-900 px-3 py-2 rounded-lg border border-zinc-800">
                  {folderStack.length > 1 && (
                    <button
                      type="button"
                      onClick={handleNavigateUp}
                      className="p-1 hover:bg-zinc-800 rounded text-zinc-300 mr-1"
                      title="Up one folder"
                    >
                      <ArrowLeft size={13} />
                    </button>
                  )}
                  {folderStack.map((item, idx) => (
                    <React.Fragment key={`${item.id}_${idx}`}>
                      {idx > 0 && <ChevronRight size={12} className="text-zinc-600" />}
                      <button
                        type="button"
                        onClick={() => handleJumpBreadcrumb(idx)}
                        className={`hover:text-white transition ${
                          idx === folderStack.length - 1 ? 'text-cyan-400 font-semibold' : 'text-zinc-400'
                        }`}
                      >
                        {item.name}
                      </button>
                    </React.Fragment>
                  ))}
                </div>

                {/* Folder & .md File Browser */}
                {(driveFolders.length > 0 || driveFiles.length > 0) && (
                  <div className="max-h-56 overflow-y-auto divide-y divide-zinc-800/60 border border-zinc-800 rounded-lg bg-zinc-900/60">
                    {driveFolders.map((folder) => {
                      const isSelected = selectedImportFolder.id === folder.id;
                      return (
                        <div
                          key={folder.id}
                          className={`flex items-center justify-between px-3 py-2 transition ${
                            isSelected ? 'bg-cyan-500/10' : 'hover:bg-zinc-800/80'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => handleEnterFolder(folder)}
                            className="flex-1 min-w-0 flex items-center gap-2 text-left text-zinc-200"
                          >
                            <Folder size={14} className="text-cyan-400 shrink-0" />
                            <span className="truncate font-medium">{folder.name}</span>
                          </button>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleSelectFolderRow(folder)}
                              className={`px-2 py-1 rounded text-[10px] font-medium flex items-center gap-1 transition ${
                                isSelected
                                  ? 'bg-cyan-600 text-white'
                                  : 'bg-zinc-800 hover:bg-zinc-700 text-zinc-200'
                              }`}
                            >
                              {isSelected && <Check size={10} />}
                              {isSelected ? 'Selected' : 'Select'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleEnterFolder(folder)}
                              className="p-1 text-zinc-400 hover:text-white rounded hover:bg-zinc-700"
                              title="Open folder"
                            >
                              <ChevronRight size={13} />
                            </button>
                          </div>
                        </div>
                      );
                    })}

                    {driveFiles.length > 0 && (
                      <div className="px-3 py-1.5 bg-zinc-950/70 flex items-center justify-between text-[11px] text-zinc-400">
                        <span>
                          {driveFiles.length} Markdown, Doc & Image file{driveFiles.length === 1 ? '' : 's'} in this folder
                        </span>
                        <button
                          type="button"
                          onClick={toggleSelectAllDriveFiles}
                          className="text-cyan-400 hover:text-cyan-300 font-medium"
                        >
                          {selectedDriveFileIds.size === driveFiles.length ? 'Clear Selection' : 'Select All Files'}
                        </button>
                      </div>
                    )}

                    {driveFiles.map((file) => {
                      const checked = selectedDriveFileIds.has(file.id);
                      return (
                        <button
                          key={file.id}
                          type="button"
                          onClick={() => toggleDriveFileSelection(file.id)}
                          className={`w-full flex items-center justify-between gap-2 px-3 py-2 text-left transition ${
                            checked ? 'bg-cyan-500/10' : 'hover:bg-zinc-800/60'
                          }`}
                        >
                          <span className="flex items-center gap-2 min-w-0 text-zinc-200">
                            {checked ? (
                              <CheckSquare size={14} className="text-cyan-400 shrink-0" />
                            ) : (
                              <Square size={14} className="text-zinc-500 shrink-0" />
                            )}
                            <FileText size={13} className="text-emerald-400 shrink-0" />
                            <span className="truncate">{file.name}</span>
                          </span>
                          <span className="text-[10px] text-zinc-500 shrink-0">
                            {file.mimeType === 'application/vnd.google-apps.document' ? 'Google Doc' : '.md'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}

                {/* Destination Notebook Option */}
                <div className="bg-zinc-900/70 border border-zinc-800 rounded-lg p-2.5 flex flex-wrap items-center justify-between gap-2 text-[11px]">
                  <span className="text-zinc-400 font-medium">Import into NoteNotes:</span>
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-1.5 cursor-pointer text-zinc-200">
                      <input
                        type="radio"
                        name="gdriveDestMode"
                        checked={destinationMode === 'preserve'}
                        onChange={() => setDestinationMode('preserve')}
                        className="accent-cyan-500"
                      />
                      Preserve Drive folders
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer text-zinc-200">
                      <input
                        type="radio"
                        name="gdriveDestMode"
                        checked={destinationMode === 'custom'}
                        onChange={() => setDestinationMode('custom')}
                        className="accent-cyan-500"
                      />
                      Specific notebook:
                    </label>
                    {destinationMode === 'custom' && (
                      <div className="flex items-center gap-1.5">
                        <select
                          value={availableNotebooks.includes(customDestNotebook) ? customDestNotebook : '__new__'}
                          onChange={(e) => {
                            if (e.target.value !== '__new__') setCustomDestNotebook(e.target.value);
                          }}
                          className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-[11px] text-white"
                        >
                          {availableNotebooks.map((nb) => (
                            <option key={nb} value={nb}>
                              {nb}
                            </option>
                          ))}
                          <option value="__new__">Custom name...</option>
                        </select>
                        <input
                          type="text"
                          value={customDestNotebook}
                          onChange={(e) => setCustomDestNotebook(e.target.value)}
                          placeholder="Notebook name"
                          className="w-28 bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-[11px] text-white"
                        />
                      </div>
                    )}
                  </div>
                </div>

                {/* Action Buttons */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <span className="text-[11px] text-zinc-400">
                    Selected folder: <strong className="text-cyan-300">{selectedImportFolder.path}</strong>
                  </span>
                  <div className="flex flex-wrap items-center gap-2">
                    {selectedDriveFileIds.size > 0 && onImportSpecificDriveFiles && (
                      <button
                        type="button"
                        onClick={handleImportSelectedFiles}
                        disabled={isSyncing}
                        className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white px-3 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                      >
                        <Download size={13} /> Import Checked Files ({selectedDriveFileIds.size})
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => handleScanAndImport(true)}
                      disabled={isSyncing}
                      className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 px-3 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                      title="Scan all My Drive folders and subfolders for .md notes"
                    >
                      <FolderSearch size={13} /> Import Entire My Drive
                    </button>
                    <button
                      type="button"
                      onClick={() => handleScanAndImport(false)}
                      disabled={isSyncing}
                      className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3.5 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                    >
                      <Download size={14} /> Import &ldquo;{selectedImportFolder.name}&rdquo; (.md)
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
                      value={manualTokenInput}
                      onChange={(e) => setManualTokenInput(e.target.value)}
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
