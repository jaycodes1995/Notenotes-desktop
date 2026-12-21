import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  Check,
  CheckCircle2,
  CheckSquare,
  ChevronRight,
  Download,
  FileText,
  Folder,
  FolderSearch,
  HardDrive,
  RefreshCw,
  Search,
  Square,
  UserCheck,
  Users,
  X,
} from 'lucide-react';
import { User } from 'firebase/auth';
import {
  CloudDirectoryImportSummary,
  DriveFolder,
  Note,
  SyncConfig,
  SyncProgress,
  VaultProfile,
} from '../types/note';
import {
  resolveBackupRootFolderName,
} from '../services/profileManager';
import {
  getEffectiveSyncMode,
  normalizeSyncIntervalMinutes,
} from '../services/sync/syncGuardrails';
import {
  DriveBrowseFile,
  DriveFolderSearchResult,
  ensureProfileDriveBackupFolder,
  listAllDriveFolders,
  listDriveFolderContents,
} from '../services/sync/adapters/googleDriveAdapter';
import {
  listAllDropboxFolders,
  listDropboxFolderContents,
} from '../services/sync/adapters/dropboxAdapter';
import {
  listOneDriveFolderContents,
} from '../services/sync/adapters/oneDriveAdapter';
import {
  GDRIVE_EXPIRED_MESSAGE,
  fetchGoogleDriveToken,
  getCurrentUser,
  getGoogleDriveAccessToken,
  getGoogleDriveTokenScope,
  hasGoogleDriveSession,
  isGoogleDriveTokenExpired,
  reconnectGoogleDriveSession,
  signInWithGoogle,
  subscribeToAuthState,
  subscribeToDriveAuthChanges,
} from '../services/auth/firebaseAuth';
import {
  DEFAULT_DROPBOX_APP_KEY,
  getPersistedOAuthToken,
  getValidDropboxAccessToken,
  getValidGoogleAccessToken,
  hasGoogleRefreshSession,
  hydrateDropboxSessionFromSafeStorage,
  hydrateGoogleSessionFromSafeStorage,
  signInWithDropbox,
} from '../services/auth/directOAuth';

type DriveImportProvider = 'gdrive' | 'dropbox' | 'onedrive';

const PROVIDER_META: Record<
  DriveImportProvider,
  { label: string; rootId: string; rootLabel: string; hasShared: boolean }
> = {
  gdrive: { label: 'Google Drive', rootId: 'root', rootLabel: 'My Drive', hasShared: true },
  dropbox: { label: 'Dropbox', rootId: '', rootLabel: 'Dropbox', hasShared: false },
  onedrive: { label: 'OneDrive', rootId: 'root', rootLabel: 'My Drive', hasShared: true },
};

interface GoogleDriveFolderImportCardProps {
  isOpen: boolean;
  activeProfile?: VaultProfile;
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
  notes?: Note[];
  isSyncing: boolean;
  syncProgress: SyncProgress;
  driveSessionExpired?: boolean;
  onOpenSyncSettings?: () => void;
}

export const GoogleDriveFolderImportCard: React.FC<GoogleDriveFolderImportCardProps> = ({
  isOpen,
  activeProfile,
  syncConfig,
  onUpdateSyncConfig,
  onImportCloudDirectory,
  onImportSpecificDriveFiles,
  notebooks = [],
  notes = [],
  isSyncing,
  syncProgress,
  driveSessionExpired = false,
  onOpenSyncSettings,
}) => {
  const activeProfileId = activeProfile?.id;
  const activeProfileSlug = activeProfile?.slug || syncConfig?.profileSlug || 'main';
  const [provider, setProvider] = useState<DriveImportProvider>('gdrive');
  const [hasDropboxToken, setHasDropboxToken] = useState<boolean>(() =>
    Boolean(syncConfig?.dropboxAccessToken?.trim() || getPersistedOAuthToken('dropbox', activeProfileId))
  );
  const [hasOneDriveToken, setHasOneDriveToken] = useState<boolean>(() =>
    Boolean(syncConfig?.oneDriveAccessToken?.trim() || getPersistedOAuthToken('onedrive', activeProfileId))
  );
  const [isProviderAuthBusy, setIsProviderAuthBusy] = useState<boolean>(false);

  const [currentUser, setCurrentUser] = useState<User | null>(getCurrentUser());
  const [hasGoogleSessionState, setHasGoogleSessionState] = useState<boolean>(() =>
    hasGoogleDriveSession(activeProfileId)
  );
  const [hasDriveToken, setHasDriveToken] = useState<boolean>(
    Boolean(getGoogleDriveAccessToken('backup', activeProfileId))
  );
  const [hasFullDriveToken, setHasFullDriveToken] = useState<boolean>(
    getGoogleDriveTokenScope(activeProfileId) === 'full'
  );
  const [isTokenExpiredState, setIsTokenExpiredState] = useState<boolean>(
    () => driveSessionExpired || isGoogleDriveTokenExpired(activeProfileId)
  );
  const [isGoogleAuthBusy, setIsGoogleAuthBusy] = useState<boolean>(false);

  const [driveFolders, setDriveFolders] = useState<DriveFolder[]>([]);
  const [driveFiles, setDriveFiles] = useState<DriveBrowseFile[]>([]);
  const [selectedDriveFileIds, setSelectedDriveFileIds] = useState<Set<string>>(new Set());
  const [folderStack, setFolderStack] = useState<{ id: string; name: string }[]>([
    { id: 'root', name: 'My Drive' },
  ]);
  const [selectedImportFolder, setSelectedImportFolder] = useState<{
    id: string;
    name: string;
    path: string;
  }>({
    id: 'root',
    name: 'My Drive',
    path: 'My Drive',
  });
  const [folderSearchQuery, setFolderSearchQuery] = useState<string>('');
  const [debouncedFolderSearchQuery, setDebouncedFolderSearchQuery] = useState<string>('');
  const [allDriveFoldersCache, setAllDriveFoldersCache] = useState<DriveFolderSearchResult[] | null>(
    null
  );
  const [folderSearchResults, setFolderSearchResults] = useState<DriveFolderSearchResult[] | null>(
    null
  );
  const [searchingAllFolders, setSearchingAllFolders] = useState<boolean>(false);
  const [destinationMode, setDestinationMode] = useState<'preserve' | 'custom'>('preserve');
  const [customDestNotebook, setCustomDestNotebook] = useState<string>('');
  const [loadingFolders, setLoadingFolders] = useState<boolean>(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const [importDetails, setImportDetails] = useState<CloudDirectoryImportSummary | null>(null);
  const [hasRunInSession, setHasRunInSession] = useState<boolean>(false);

  useEffect(() => {
    let cancelled = false;
    const syncLocalAuthState = () => {
      setHasDriveToken(
        Boolean(getGoogleDriveAccessToken('backup', activeProfileId) || hasGoogleRefreshSession(activeProfileId))
      );
      setHasFullDriveToken(getGoogleDriveTokenScope(activeProfileId) === 'full');
      setIsTokenExpiredState(driveSessionExpired || isGoogleDriveTokenExpired(activeProfileId));
      setHasGoogleSessionState(hasGoogleDriveSession(activeProfileId));
      setHasDropboxToken(
        Boolean(syncConfig?.dropboxAccessToken?.trim() || getPersistedOAuthToken('dropbox', activeProfileId))
      );
      setHasOneDriveToken(
        Boolean(syncConfig?.oneDriveAccessToken?.trim() || getPersistedOAuthToken('onedrive', activeProfileId))
      );
    };

    if (isOpen) {
      syncLocalAuthState();
      void hydrateGoogleSessionFromSafeStorage(activeProfileId).then(hydrated => {
        if (cancelled || !hydrated) return;
        syncLocalAuthState();
      });
      void hydrateDropboxSessionFromSafeStorage(activeProfileId).then(hydrated => {
        if (cancelled || !hydrated) return;
        syncLocalAuthState();
      });
    }

    const unsubAuth = subscribeToAuthState(user => {
      setCurrentUser(user);
      syncLocalAuthState();
    });
    const unsubDrive = subscribeToDriveAuthChanges(syncLocalAuthState);
    return () => {
      cancelled = true;
      unsubAuth();
      unsubDrive();
    };
  }, [isOpen, activeProfileId, driveSessionExpired, syncConfig?.dropboxAccessToken, syncConfig?.oneDriveAccessToken]);

  useEffect(() => {
    const trimmed = folderSearchQuery.trim();
    if (!trimmed) {
      setDebouncedFolderSearchQuery('');
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedFolderSearchQuery(trimmed);
    }, 250);
    return () => window.clearTimeout(timer);
  }, [folderSearchQuery]);

  useEffect(() => {
    if (!isOpen) return;
    const q = debouncedFolderSearchQuery.trim().toLowerCase();
    if (!q) {
      setFolderSearchResults(null);
      return;
    }

    if (allDriveFoldersCache !== null) {
      setFolderSearchResults(
        allDriveFoldersCache.filter(
          f => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)
        )
      );
      return;
    }

    if (provider === 'onedrive') {
      // OneDrive uses live current-folder filtering without a full recursive index call
      return;
    }

    let cancelled = false;
    const runSearch = async () => {
      setSearchingAllFolders(true);
      try {
        let all: DriveFolderSearchResult[] = [];
        if (provider === 'gdrive') {
          const token =
            (await getValidGoogleAccessToken({
              profileId: activeProfileId,
              requiredScope: 'full',
            }).catch(() => null)) || getGoogleDriveAccessToken('full', activeProfileId);
          if (!token) return;
          all = await listAllDriveFolders(token, '');
        } else {
          const token = await getValidDropboxAccessToken({
            profileId: activeProfileId,
            clientId: syncConfig?.dropboxClientId || DEFAULT_DROPBOX_APP_KEY,
          }).catch(() => '');
          const resolvedToken =
            token || syncConfig?.dropboxAccessToken?.trim() || getPersistedOAuthToken('dropbox', activeProfileId);
          if (!resolvedToken) return;
          all = await listAllDropboxFolders(resolvedToken, {
            profileId: activeProfileId,
            clientId: syncConfig?.dropboxClientId || DEFAULT_DROPBOX_APP_KEY,
          });
        }
        if (cancelled) return;
        setAllDriveFoldersCache(all);
        const latestQ = debouncedFolderSearchQuery.trim().toLowerCase();
        if (latestQ) {
          setFolderSearchResults(
            all.filter(
              f => f.name.toLowerCase().includes(latestQ) || f.path.toLowerCase().includes(latestQ)
            )
          );
        }
      } catch (err) {
        if (!cancelled) {
          setDriveError(
            err instanceof Error
              ? err.message
              : `Could not search ${PROVIDER_META[provider].label} folders.`
          );
        }
      } finally {
        if (!cancelled) {
          setSearchingAllFolders(false);
        }
      }
    };
    void runSearch();

    return () => {
      cancelled = true;
    };
  }, [
    debouncedFolderSearchQuery,
    allDriveFoldersCache,
    isOpen,
    activeProfileId,
    hasFullDriveToken,
    provider,
    syncConfig?.dropboxAccessToken,
    syncConfig?.dropboxClientId,
  ]);

  const currentFolder = folderStack[folderStack.length - 1];
  const folderFilterQ = debouncedFolderSearchQuery.trim().toLowerCase();
  const visibleDriveFolders = folderFilterQ
    ? driveFolders.filter(f => f.name.toLowerCase().includes(folderFilterQ))
    : driveFolders;
  const isRootFolderBlockedForImport =
    (provider === 'gdrive' &&
      (selectedImportFolder.id === 'root' || selectedImportFolder.id === '__shared__')) ||
    (provider === 'onedrive' && selectedImportFolder.id === 'root');
  const isGdriveConnectedAny = Boolean(
    currentUser || hasGoogleSessionState || hasFullDriveToken || hasDriveToken
  );
  const needsGdriveInitialSignIn = provider === 'gdrive' && !isGdriveConnectedAny;
  const needsGdriveReconnect =
    provider === 'gdrive' &&
    isGdriveConnectedAny &&
    isTokenExpiredState &&
    !hasFullDriveToken;
  const needsGdriveFullScopeUpgrade =
    provider === 'gdrive' &&
    isGdriveConnectedAny &&
    !needsGdriveReconnect &&
    !hasFullDriveToken;
  const availableNotebooks = Array.from(
    new Set([
      ...notebooks,
      ...notes.filter(n => !n.trash).map(n => n.notebook).filter(Boolean),
    ])
  ).sort();

  const persistDriveConnectionIfPossible = async (token: string) => {
    if (!syncConfig || !onUpdateSyncConfig) return;
    try {
      const rootFolder = resolveBackupRootFolderName(syncConfig);
      const resolved = await ensureProfileDriveBackupFolder(token, rootFolder, activeProfileSlug);
      const isNewDriveConnection = !syncConfig.driveBackupFolderId;
      const defaultInterval = normalizeSyncIntervalMinutes(syncConfig.syncIntervalMinutes, true) || 10;
      onUpdateSyncConfig({
        ...syncConfig,
        rootBackupFolder: rootFolder,
        profileSlug: activeProfileSlug,
        driveBackupFolderId: resolved.profileFolderId,
        driveBackupProfileKey: resolved.fullPathLabel,
        gdriveAccessToken: token,
        syncMode: isNewDriveConnection ? 'pull' : getEffectiveSyncMode(syncConfig),
        autoSync: isNewDriveConnection ? true : syncConfig.autoSync !== false,
        syncIntervalMinutes: isNewDriveConnection
          ? defaultInterval
          : syncConfig.syncIntervalMinutes ?? defaultInterval,
      });
    } catch {
      // Non-fatal during folder import authorization
    }
  };

  const getFullDriveImportToken = async (forceConsent = false): Promise<string> => {
    if (!forceConsent) {
      const validFull = await getValidGoogleAccessToken({
        profileId: activeProfileId,
        requiredScope: 'full',
      }).catch(() => null);
      if (validFull) {
        setHasDriveToken(true);
        setHasFullDriveToken(true);
        setIsTokenExpiredState(false);
        return validFull;
      }
      const existingFull = getGoogleDriveAccessToken('full', activeProfileId);
      if (existingFull) {
        setHasDriveToken(true);
        setHasFullDriveToken(true);
        setIsTokenExpiredState(false);
        return existingFull;
      }
    }

    const token = await fetchGoogleDriveToken(forceConsent, 'full', activeProfileId);
    setCurrentUser(getCurrentUser());
    setHasDriveToken(true);
    setHasFullDriveToken(true);
    setIsTokenExpiredState(false);
    return token;
  };

  const resolveProviderToken = async (
    targetProvider: DriveImportProvider,
    forceConsent = false
  ): Promise<string> => {
    if (targetProvider === 'gdrive') {
      return getFullDriveImportToken(forceConsent);
    }
    if (targetProvider === 'dropbox') {
      const fresh = await getValidDropboxAccessToken({
        profileId: activeProfileId,
        clientId: syncConfig?.dropboxClientId || DEFAULT_DROPBOX_APP_KEY,
      }).catch(() => '');
      const token =
        fresh || syncConfig?.dropboxAccessToken?.trim() || getPersistedOAuthToken('dropbox', activeProfileId);
      if (!token) {
        throw new Error('Connect Dropbox first to browse and import folders.');
      }
      setHasDropboxToken(true);
      return token;
    }
    const token =
      syncConfig?.oneDriveAccessToken?.trim() || getPersistedOAuthToken('onedrive', activeProfileId);
    if (!token) {
      throw new Error('Connect OneDrive in Options → Sync & Backup to browse and import folders.');
    }
    setHasOneDriveToken(true);
    return token;
  };

  const handleSwitchProvider = (nextProvider: DriveImportProvider) => {
    if (nextProvider === provider) return;
    const meta = PROVIDER_META[nextProvider];
    setProvider(nextProvider);
    setDriveFolders([]);
    setDriveFiles([]);
    setSelectedDriveFileIds(new Set());
    setFolderStack([{ id: meta.rootId, name: meta.rootLabel }]);
    setSelectedImportFolder({ id: meta.rootId, name: meta.rootLabel, path: meta.rootLabel });
    setFolderSearchQuery('');
    setDebouncedFolderSearchQuery('');
    setAllDriveFoldersCache(null);
    setFolderSearchResults(null);
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
  };

  const handleConnectDropbox = async () => {
    setDriveError(null);
    setIsProviderAuthBusy(true);
    try {
      const res = await signInWithDropbox({
        clientId: syncConfig?.dropboxClientId || DEFAULT_DROPBOX_APP_KEY,
        profileId: activeProfileId,
      });
      setHasDropboxToken(true);
      if (syncConfig && onUpdateSyncConfig) {
        onUpdateSyncConfig({
          ...syncConfig,
          dropboxAccessToken: res.accessToken,
        });
      }
      await handleBrowseDriveFolders('', [{ id: '', name: 'Dropbox' }], false, res.accessToken, 'dropbox');
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : 'Dropbox sign-in failed.');
    } finally {
      setIsProviderAuthBusy(false);
    }
  };

  const handleBrowseDriveFolders = async (
    targetFolderId?: string,
    newStack?: { id: string; name: string }[],
    forceConsent = false,
    explicitToken?: string,
    explicitProvider?: DriveImportProvider
  ) => {
    const activeProvider = explicitProvider || provider;
    const meta = PROVIDER_META[activeProvider];
    const resolvedTarget = targetFolderId !== undefined ? targetFolderId : meta.rootId;

    setDriveError(null);
    setLoadingFolders(true);
    setFolderSearchResults(null);
    if (resolvedTarget === meta.rootId || forceConsent) {
      setAllDriveFoldersCache(null);
    }
    try {
      const token = explicitToken || (await resolveProviderToken(activeProvider, forceConsent));
      const contents =
        activeProvider === 'gdrive'
          ? await listDriveFolderContents(token, resolvedTarget)
          : activeProvider === 'dropbox'
          ? await listDropboxFolderContents(token, resolvedTarget, {
              profileId: activeProfileId,
              clientId: syncConfig?.dropboxClientId || DEFAULT_DROPBOX_APP_KEY,
            })
          : await listOneDriveFolderContents(token, resolvedTarget);
      setDriveFolders(contents.folders);
      setDriveFiles(contents.files);
      setSelectedDriveFileIds(new Set());
      const activeStack = newStack || folderStack;
      if (newStack) {
        setFolderStack(newStack);
      }
      const activeTail = activeStack[activeStack.length - 1] || {
        id: resolvedTarget,
        name: meta.rootLabel,
      };
      const fullPath = activeStack.map(s => s.name).join(' / ');
      setSelectedImportFolder({ id: activeTail.id, name: activeTail.name, path: fullPath });
    } catch (err) {
      setDriveError(
        err instanceof Error ? err.message : `Could not load ${meta.label} folders.`
      );
    } finally {
      setLoadingFolders(false);
    }
  };

  const handleGoogleSignIn = async (scopeMode: 'backup' | 'full' = 'full') => {
    setDriveError(null);
    setIsGoogleAuthBusy(true);
    try {
      const session = await signInWithGoogle(true, scopeMode, activeProfileId);
      setCurrentUser(session.user);
      if (session.driveAccessToken) {
        setHasDriveToken(true);
        setHasFullDriveToken(
          getGoogleDriveTokenScope(activeProfileId) === 'full' || scopeMode === 'full'
        );
        setIsTokenExpiredState(false);
        await persistDriveConnectionIfPossible(session.driveAccessToken);
      }
      if (scopeMode === 'full') {
        await handleBrowseDriveFolders(
          'root',
          [{ id: 'root', name: 'My Drive' }],
          false,
          session.driveAccessToken || undefined
        );
      }
    } catch (err) {
      const exactMessage =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
          ? err
          : (err as { message?: string } | null)?.message || String(err);
      setDriveError(exactMessage || 'Google Sign-In failed.');
    } finally {
      setIsGoogleAuthBusy(false);
    }
  };

  const handleRefreshDriveSession = async () => {
    setDriveError(null);
    setIsGoogleAuthBusy(true);
    try {
      const session = await reconnectGoogleDriveSession(activeProfileId, 'full');
      setCurrentUser(session.user);
      if (session.driveAccessToken) {
        setHasDriveToken(true);
        setHasFullDriveToken(true);
        setIsTokenExpiredState(false);
        await persistDriveConnectionIfPossible(session.driveAccessToken);
      }
    } catch (err) {
      const exactMessage =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
          ? err
          : (err as { message?: string } | null)?.message || String(err);
      setDriveError(exactMessage || 'Could not refresh Google Drive session.');
    } finally {
      setIsGoogleAuthBusy(false);
    }
  };

  const handleEnterFolder = (folder: DriveFolder) => {
    const nextStack = [...folderStack, { id: folder.id, name: folder.name }];
    if (provider === 'gdrive' && syncConfig && onUpdateSyncConfig) {
      onUpdateSyncConfig({
        ...syncConfig,
        gdriveFolderId: folder.id,
        gdriveFolderName: folder.name,
      });
    }
    void handleBrowseDriveFolders(folder.id, nextStack);
  };

  const handleSelectFolderRow = (folder: { id: string; name: string }, explicitPath?: string) => {
    const path = explicitPath || [...folderStack.map(s => s.name), folder.name].join(' / ');
    setSelectedImportFolder({ id: folder.id, name: folder.name, path });
    if (provider === 'gdrive' && syncConfig && onUpdateSyncConfig) {
      onUpdateSyncConfig({
        ...syncConfig,
        gdriveFolderId: folder.id === 'root' ? undefined : folder.id,
        gdriveFolderName: folder.name,
      });
    }
  };

  const handleJumpBreadcrumb = (idx: number) => {
    const nextStack = folderStack.slice(0, idx + 1);
    const target = nextStack[nextStack.length - 1];
    if (provider === 'gdrive' && syncConfig && onUpdateSyncConfig) {
      onUpdateSyncConfig({
        ...syncConfig,
        gdriveFolderId: target.id === 'root' || target.id === '__shared__' ? undefined : target.id,
        gdriveFolderName: target.name,
      });
    }
    void handleBrowseDriveFolders(target.id, nextStack);
  };

  const handleNavigateUp = () => {
    if (folderStack.length <= 1) return;
    handleJumpBreadcrumb(folderStack.length - 2);
  };

  const handleOpenSearchResult = (res: DriveFolderSearchResult) => {
    const meta = PROVIDER_META[provider];
    const isShared = provider !== 'dropbox' && res.path.startsWith('Shared');
    const rootEntry = isShared
      ? { id: '__shared__', name: 'Shared with me' }
      : { id: meta.rootId, name: meta.rootLabel };
    const nextStack = [rootEntry, { id: res.id, name: res.name }];
    if (provider === 'gdrive' && syncConfig && onUpdateSyncConfig) {
      onUpdateSyncConfig({
        ...syncConfig,
        gdriveFolderId: res.id,
        gdriveFolderName: res.name,
      });
    }
    void handleBrowseDriveFolders(res.id, nextStack);
  };

  const toggleDriveFileSelection = (fileId: string) => {
    setSelectedDriveFileIds(prev => {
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
      setSelectedDriveFileIds(new Set(driveFiles.map(f => f.id)));
    }
  };

  const handleScanAndImport = async () => {
    if (!onImportCloudDirectory) return;
    if (isRootFolderBlockedForImport) {
      setDriveError('Select or open a specific subfolder to import instead of importing your entire Drive.');
      return;
    }
    const meta = PROVIDER_META[provider];
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    setHasRunInSession(true);
    try {
      const token = await resolveProviderToken(provider, false);
      const destNotebook =
        destinationMode === 'custom' && customDestNotebook.trim()
          ? customDestNotebook.trim()
          : undefined;
      const scanId =
        provider === 'dropbox'
          ? selectedImportFolder.id || ''
          : selectedImportFolder.id === '__shared__'
          ? 'root'
          : selectedImportFolder.id || 'root';
      const scanName = selectedImportFolder.name || meta.rootLabel;
      const res = await onImportCloudDirectory(provider, scanId, scanName, token, destNotebook);
      setImportDetails(res);
      setImportSummary(
        `${meta.label} "${scanName}" import complete: ${res.scannedSubfoldersCount} subfolder(s) scanned, ${res.importedCount} imported, ${res.updatedCount} updated, ${res.skippedItems.length} skipped${
          res.removedDuplicatesCount > 0 ? `, ${res.removedDuplicatesCount} duplicate(s) cleaned` : ''
        }${res.failedCount > 0 ? `, ${res.failedCount} failed` : ''}.`
      );
    } catch (err) {
      setDriveError(
        err instanceof Error ? err.message : `Failed to scan ${meta.label} folder.`
      );
    }
  };

  const handleImportSelectedFiles = async () => {
    if (!onImportSpecificDriveFiles || selectedDriveFileIds.size === 0) return;
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    setHasRunInSession(true);
    try {
      const token = await getFullDriveImportToken(false);
      const checkedFiles = driveFiles.filter(f => selectedDriveFileIds.has(f.id));
      const destNotebook =
        destinationMode === 'custom'
          ? customDestNotebook.trim()
          : currentFolder.id === 'root' || currentFolder.id === '__shared__'
          ? ''
          : currentFolder.name;
      const destLabel = destNotebook || 'All Notes';
      const res = await onImportSpecificDriveFiles(checkedFiles, destNotebook, token);
      setImportDetails(res);
      setImportSummary(
        `Imported ${checkedFiles.length} selected file(s) into "${destLabel}": ${res.importedCount} new, ${res.updatedCount} updated, ${res.skippedItems.length} skipped${
          res.failedCount > 0 ? `, ${res.failedCount} failed` : ''
        }.`
      );
      setSelectedDriveFileIds(new Set());
    } catch (err) {
      setDriveError(
        err instanceof Error ? err.message : 'Failed to import selected Drive files.'
      );
    }
  };

  const showProgressCard =
    syncProgress.active ||
    isSyncing ||
    (hasRunInSession && (syncProgress.phase === 'done' || syncProgress.phase === 'error'));

  return (
    <div className="space-y-4 text-xs text-zinc-300">
      {/* Drive Source Switcher: Google Drive | Dropbox | OneDrive */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="Drive Importer source"
          className="inline-flex items-center gap-1 p-1 bg-zinc-900 border border-zinc-800 rounded-xl"
        >
          {(['gdrive', 'dropbox', 'onedrive'] as DriveImportProvider[]).map(p => {
            const active = provider === p;
            const connected =
              p === 'gdrive'
                ? Boolean(currentUser || hasGoogleSessionState || hasFullDriveToken || hasDriveToken)
                : p === 'dropbox'
                ? hasDropboxToken
                : hasOneDriveToken;
            return (
              <button
                key={p}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => handleSwitchProvider(p)}
                className={`px-3 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 transition ${
                  active
                    ? 'bg-cyan-600 text-white shadow-sm font-semibold'
                    : 'text-zinc-400 hover:text-white hover:bg-zinc-800/70'
                }`}
              >
                <span
                  className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                    connected ? 'bg-emerald-400' : 'bg-zinc-600'
                  }`}
                />
                <span>{PROVIDER_META[p].label}</span>
              </button>
            );
          })}
        </div>
      </div>

      {/* Friendly Connect Prompts Per Selected Drive */}
      {needsGdriveInitialSignIn && (
        <div className="bg-zinc-950/60 p-3.5 rounded-xl border border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <span className="text-zinc-300 flex items-center gap-2">
            <UserCheck size={15} className="text-cyan-400" />
            Sign in with Google to browse and import folders from Google Drive.
          </span>
          <button
            type="button"
            onClick={() => void handleGoogleSignIn('full')}
            disabled={isGoogleAuthBusy}
            className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3.5 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
          >
            <UserCheck size={13} /> Sign in with Google
          </button>
        </div>
      )}

      {needsGdriveReconnect && (
        <div className="bg-amber-950/35 p-3.5 rounded-xl border border-amber-500/40 flex flex-wrap items-center justify-between gap-2">
          <span className="text-amber-200 flex items-center gap-2">
            <AlertCircle size={15} className="text-amber-400 shrink-0" />
            {GDRIVE_EXPIRED_MESSAGE}
          </span>
          <button
            type="button"
            onClick={() => void handleRefreshDriveSession()}
            disabled={isGoogleAuthBusy}
            className="bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white px-3.5 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
          >
            <RefreshCw size={12} className={isGoogleAuthBusy ? 'animate-spin' : ''} />
            Reconnect Google Drive
          </button>
        </div>
      )}

      {provider === 'dropbox' && !hasDropboxToken && (
        <div className="bg-zinc-950/60 p-3.5 rounded-xl border border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <span className="text-zinc-300 flex items-center gap-2">
            <UserCheck size={15} className="text-cyan-400" />
            Dropbox is not linked yet. Connect your account to browse and import folders.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => void handleConnectDropbox()}
              disabled={isProviderAuthBusy}
              className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3.5 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
            >
              <UserCheck size={13} />
              {isProviderAuthBusy ? 'Connecting...' : 'Connect Dropbox'}
            </button>
          </div>
        </div>
      )}

      {provider === 'onedrive' && !hasOneDriveToken && (
        <div className="bg-zinc-950/60 p-3.5 rounded-xl border border-zinc-800 flex flex-wrap items-center justify-between gap-2">
          <span className="text-zinc-300 flex items-center gap-2">
            <UserCheck size={15} className="text-cyan-400" />
            OneDrive is not linked yet. Connect it in <strong className="text-white">Options &rarr; Sync &amp; Backup</strong> to browse folders.
          </span>
          {onOpenSyncSettings && (
            <button
              type="button"
              onClick={onOpenSyncSettings}
              className="bg-cyan-600 hover:bg-cyan-500 text-white px-3.5 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
            >
              Open Sync &amp; Backup
            </button>
          )}
        </div>
      )}

      <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <span className="font-semibold text-white flex items-center gap-1.5 text-sm">
              <FolderSearch size={15} className="text-cyan-400" /> Drive Importer &mdash; {PROVIDER_META[provider].label}
            </span>
            <p className="text-[11px] text-zinc-400 mt-0.5">
              Browse <strong className="text-zinc-200">{PROVIDER_META[provider].rootLabel}</strong>
              {PROVIDER_META[provider].hasShared && (
                <>
                  {' '}or <strong className="text-zinc-200">Shared with me</strong>
                </>
              )}
              , filter folders as you type, or select <code className="text-cyan-300">.md</code> files to import.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {needsGdriveFullScopeUpgrade && (
              <button
                type="button"
                onClick={() => void handleGoogleSignIn('full')}
                disabled={isGoogleAuthBusy}
                className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                title="Grant read/browse access to all folders in Google Drive"
              >
                <FolderSearch size={12} /> Authorize Full Drive
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                void handleBrowseDriveFolders(
                  currentFolder.id,
                  folderStack,
                  provider === 'gdrive' && !hasFullDriveToken
                )
              }
              disabled={loadingFolders}
              className="bg-zinc-800 hover:bg-zinc-700 text-white px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition"
            >
              <RefreshCw size={12} className={loadingFolders ? 'animate-spin text-cyan-400' : ''} />
              {driveFolders.length > 0 || driveFiles.length > 0 ? 'Refresh' : 'Browse Drive Folders'}
            </button>
          </div>
        </div>

        {/* Location Switcher & Live Folder Filter */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() =>
              void handleBrowseDriveFolders(
                PROVIDER_META[provider].rootId,
                [{ id: PROVIDER_META[provider].rootId, name: PROVIDER_META[provider].rootLabel }],
                provider === 'gdrive' && !hasFullDriveToken
              )
            }
            className={`px-2.5 py-1.5 rounded-lg text-[11px] font-medium flex items-center gap-1.5 border transition ${
              folderStack[0]?.id === PROVIDER_META[provider].rootId && !folderSearchResults
                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-300'
                : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800'
            }`}
          >
            <HardDrive size={12} /> {PROVIDER_META[provider].rootLabel}
          </button>
          {PROVIDER_META[provider].hasShared && (
            <button
              type="button"
              onClick={() =>
                void handleBrowseDriveFolders(
                  '__shared__',
                  [{ id: '__shared__', name: 'Shared with me' }],
                  provider === 'gdrive' && !hasFullDriveToken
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
          )}
          <div className="relative flex-1 min-w-[190px]">
            <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
            <input
              type="text"
              placeholder="Filter Drive folders as you type..."
              value={folderSearchQuery}
              onChange={e => setFolderSearchQuery(e.target.value)}
              className="w-full bg-zinc-900 border border-zinc-800 rounded-lg pl-7 pr-7 py-1.5 text-[11px] text-white placeholder:text-zinc-500 focus:outline-none focus:border-cyan-500"
            />
            {searchingAllFolders ? (
              <RefreshCw
                size={11}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-cyan-400 animate-spin"
              />
            ) : folderSearchQuery ? (
              <button
                type="button"
                onClick={() => {
                  setFolderSearchQuery('');
                  setDebouncedFolderSearchQuery('');
                  setFolderSearchResults(null);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-white"
                aria-label="Clear folder filter"
              >
                <X size={11} />
              </button>
            ) : null}
          </div>
        </div>

        {/* Global Search Results */}
        {folderSearchResults !== null && (
          <div className="border border-cyan-500/30 rounded-lg bg-zinc-900/90 overflow-hidden">
            <div className="px-3 py-1.5 bg-zinc-950/70 border-b border-zinc-800 flex items-center justify-between text-[11px]">
              <span className="text-cyan-300 font-medium">
                Found {folderSearchResults.length} folder
                {folderSearchResults.length === 1 ? '' : 's'}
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
                {folderSearchResults.map(res => {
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
                  idx === folderStack.length - 1
                    ? 'text-cyan-400 font-semibold'
                    : 'text-zinc-400'
                }`}
              >
                {item.name}
              </button>
            </React.Fragment>
          ))}
        </div>

        {/* Folder & .md File Browser */}
        {(visibleDriveFolders.length > 0 || driveFiles.length > 0) && (
          <div className="max-h-56 overflow-y-auto divide-y divide-zinc-800/60 border border-zinc-800 rounded-lg bg-zinc-900/60">
            {visibleDriveFolders.map(folder => {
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
                  {driveFiles.length} Markdown, Doc &amp; Image file
                  {driveFiles.length === 1 ? '' : 's'} in this folder
                </span>
                <button
                  type="button"
                  onClick={toggleSelectAllDriveFiles}
                  className="text-cyan-400 hover:text-cyan-300 font-medium"
                >
                  {selectedDriveFileIds.size === driveFiles.length
                    ? 'Clear Selection'
                    : 'Select All Files'}
                </button>
              </div>
            )}

            {driveFiles.map(file => {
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
                  value={
                    customDestNotebook === '' || availableNotebooks.includes(customDestNotebook)
                      ? customDestNotebook
                      : '__new__'
                  }
                  onChange={e => {
                    if (e.target.value !== '__new__') setCustomDestNotebook(e.target.value);
                  }}
                  className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-[11px] text-white"
                >
                  <option value="">All Notes (Uncategorized)</option>
                  {availableNotebooks.map(nb => (
                    <option key={nb} value={nb}>
                      {nb}
                    </option>
                  ))}
                  <option value="__new__">Custom name...</option>
                </select>
                <input
                  type="text"
                  value={customDestNotebook}
                  onChange={e => setCustomDestNotebook(e.target.value)}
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
            {isRootFolderBlockedForImport ? (
              <>
                Browsing <strong className="text-zinc-200">{selectedImportFolder.path}</strong> &mdash; open or select a subfolder above to import
              </>
            ) : (
              <>
                Selected subfolder: <strong className="text-cyan-300">{selectedImportFolder.path}</strong>
              </>
            )}
          </span>
          <div className="flex flex-wrap items-center gap-2">
            {provider === 'gdrive' && selectedDriveFileIds.size > 0 && onImportSpecificDriveFiles && (
              <button
                type="button"
                onClick={() => void handleImportSelectedFiles()}
                disabled={isSyncing}
                className="bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 text-white px-3 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
              >
                <Download size={13} /> Import Checked Files ({selectedDriveFileIds.size})
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleScanAndImport()}
              disabled={isSyncing || !onImportCloudDirectory || isRootFolderBlockedForImport}
              title={
                isRootFolderBlockedForImport
                  ? 'Select a specific subfolder instead of importing your entire Drive'
                  : `Import notes and images from "${selectedImportFolder.name}"`
              }
              className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 disabled:cursor-not-allowed text-white px-3.5 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
            >
              <Download size={14} />{' '}
              {isRootFolderBlockedForImport
                ? 'Select a Subfolder to Import'
                : `Import "${selectedImportFolder.name}" (.md)`}
            </button>
          </div>
        </div>
      </div>

      {/* Live Import Progress */}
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
                {syncProgress.stage || syncProgress.message || 'Importing from Google Drive…'}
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
                <div className="text-white font-bold tabular-nums">
                  {importDetails.scannedSubfoldersCount}
                </div>
              </div>
              <div className="bg-zinc-950/70 border border-emerald-500/20 rounded-lg px-2.5 py-1.5">
                <div className="text-zinc-400">Imported</div>
                <div className="text-emerald-300 font-bold tabular-nums">
                  {importDetails.importedCount}
                </div>
              </div>
              <div className="bg-zinc-950/70 border border-emerald-500/20 rounded-lg px-2.5 py-1.5">
                <div className="text-zinc-400">Updated</div>
                <div className="text-cyan-300 font-bold tabular-nums">
                  {importDetails.updatedCount}
                </div>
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
                View {importDetails.skippedItems.length} skipped item
                {importDetails.skippedItems.length === 1 ? '' : 's'} &amp; reasons
              </summary>
              <div className="mt-2 max-h-36 overflow-y-auto space-y-1.5 pr-1">
                {importDetails.skippedItems.map((item, idx) => (
                  <div
                    key={`${item.folderPath}/${item.name}_${idx}`}
                    className="flex flex-col border-b border-zinc-800/60 pb-1 last:border-0"
                  >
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
    </div>
  );
};
