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
  KeyRound,
  Layers,
  Archive,
  Eye,
  EyeOff,
  Trash2,
  PauseCircle,
  ShieldAlert,
  ArrowUpRight,
  ArrowDownLeft,
  Clock,
  RotateCcw,
} from 'lucide-react';
import { User } from 'firebase/auth';
import {
  CloudDirectoryImportSummary,
  DriveBackupStatus,
  DriveFolder,
  EditorPreferences,
  Note,
  SyncConfig,
  SyncMode,
  SyncProgress,
  SyncTargetType,
  VaultProfile,
} from '../types/note';
import {
  DEFAULT_ROOT_BACKUP_FOLDER,
  getActiveProfile,
  resolveBackupRootFolderName,
  resolveProfileRemoteBasePath,
} from '../services/profileManager';
import {
  exportActiveVaultZip,
  exportAllProfilesZip,
  smartImportZip,
} from '../services/sync/zipBackup';
import {
  ALLOWED_AUTO_SYNC_INTERVALS,
  getEffectiveSyncMode,
  isSyncTargetConfigured,
  normalizeSyncIntervalMinutes,
} from '../services/sync/syncGuardrails';
import { AutoSyncCountdown } from './AutoSyncCountdown';
import { closeProfileDatabase, openProfileDatabase } from '../services/localVault';
import {
  DriveBrowseFile,
  DriveFolderSearchResult,
  ensureProfileDriveBackupFolder,
  googleDriveAdapter,
  isDriveAuthExpiredError,
  listAllDriveFolders,
  listDriveFolderContents,
} from '../services/sync/adapters/googleDriveAdapter';
import { oneDriveAdapter } from '../services/sync/adapters/oneDriveAdapter';
import { dropboxAdapter } from '../services/sync/adapters/dropboxAdapter';
import { webdavAdapter } from '../services/sync/adapters/webdavAdapter';
import { s3Adapter } from '../services/sync/adapters/s3Adapter';
import { localFolderAdapter } from '../services/sync/adapters/localFolderAdapter';
import { firebaseAdapter } from '../services/sync/adapters/firebaseAdapter';
import {
  GDRIVE_EXPIRED_MESSAGE,
  signInWithGoogle,
  reconnectGoogleDriveSession,
  signOutFirebase,
  subscribeToAuthState,
  subscribeToDriveAuthChanges,
  getCurrentUser,
  getGoogleDriveAccessToken,
  getGoogleDriveTokenScope,
  fetchGoogleDriveToken,
  isGoogleDriveTokenExpired,
} from '../services/auth/firebaseAuth';
import {
  clearPersistedOAuthToken,
  DEFAULT_DROPBOX_APP_KEY,
  DROPBOX_ELECTRON_REDIRECT_URI,
  ensureFreshDropboxAccessToken,
  extractOAuthTokenFromInput,
  getExpectedWebRedirectUri,
  getPersistedOAuthRecord,
  getPersistedOAuthToken,
  hydrateDropboxSessionFromSafeStorage,
  launchDirectOAuthFlow,
  OAuthSyncProvider,
  savePersistedOAuthToken,
  signInWithDropbox,
} from '../services/auth/directOAuth';
import { ToggleSwitch } from './ToggleSwitch';

interface SyncSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeProfile?: VaultProfile;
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
  onUpdateSyncProgress?: (progress: SyncProgress) => void;
  notes: Note[];
  onImportNotes: (importedNotes: Note[]) => Promise<{ importedCount: number; updatedCount: number } | void> | void;
  onOpenImportAppsModal?: () => void;
  editorPrefs: EditorPreferences;
  onUpdateEditorPrefs: (next: EditorPreferences) => void;
  onCleanDuplicatesNow: () => Promise<{ removedCount: number; trashedCount: number; deletedCount: number }>;
  onCreateDatedSnapshot?: (tokenOverride?: string) => Promise<{ snapshotFolderName: string; backedUpCount: number; failedCount: number }>;
  syncPaused?: boolean;
  onToggleSyncPaused?: () => void;
  driveSessionExpired?: boolean;
  onReconnectGoogleDrive?: () => Promise<void>;
  nextAutoSyncAt?: number | null;
  onSafeResetVault?: () => Promise<{ exportedCount: number; backupFilename: string }>;
  embedded?: boolean;
  onOpenImportTab?: () => void;
}

export const SyncSettingsModal: React.FC<SyncSettingsModalProps> = ({
  isOpen,
  onClose,
  activeProfile,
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
  onUpdateSyncProgress,
  notes,
  onImportNotes,
  onOpenImportAppsModal,
  editorPrefs,
  onUpdateEditorPrefs,
  onCleanDuplicatesNow,
  onCreateDatedSnapshot,
  syncPaused = false,
  onToggleSyncPaused,
  driveSessionExpired = false,
  onReconnectGoogleDrive,
  nextAutoSyncAt = null,
  onSafeResetVault,
  embedded = false,
  onOpenImportTab,
}) => {
  const activeProfileId = activeProfile?.id;
  const [config, setConfig] = useState<SyncConfig>(syncConfig);
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'success' | 'failed'>('idle');
  const [currentUser, setCurrentUser] = useState<User | null>(getCurrentUser());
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
  const [folderStack, setFolderStack] = useState<{ id: string; name: string }[]>([{ id: 'root', name: 'My Drive' }]);
  const [selectedImportFolder, setSelectedImportFolder] = useState<{ id: string; name: string; path: string }>({
    id: 'root',
    name: 'My Drive',
    path: 'My Drive',
  });
  const [folderSearchQuery, setFolderSearchQuery] = useState<string>('');
  const [allDriveFoldersCache, setAllDriveFoldersCache] = useState<DriveFolderSearchResult[] | null>(null);
  const [folderSearchResults, setFolderSearchResults] = useState<DriveFolderSearchResult[] | null>(null);
  const [searchingAllFolders, setSearchingAllFolders] = useState<boolean>(false);
  const [destinationMode, setDestinationMode] = useState<'preserve' | 'custom'>('preserve');
  const [customDestNotebook, setCustomDestNotebook] = useState<string>('');
  const [loadingFolders, setLoadingFolders] = useState<boolean>(false);
  const [driveError, setDriveError] = useState<string | null>(null);
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const [importDetails, setImportDetails] = useState<CloudDirectoryImportSummary | null>(null);
  const [isCleaningDups, setIsCleaningDups] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'cloud' | 'import' | 'security'>('cloud');
  const [oauthLoadingProvider, setOauthLoadingProvider] = useState<OAuthSyncProvider | null>(null);
  const [revealTokenFor, setRevealTokenFor] = useState<Partial<Record<OAuthSyncProvider, boolean>>>({});
  const [oneDriveImportPath, setOneDriveImportPath] = useState<string>('NoteNotes');
  const [dropboxImportPath, setDropboxImportPath] = useState<string>('');
  const [testDetailMessage, setTestDetailMessage] = useState<string | null>(null);
  const [isExportingZip, setIsExportingZip] = useState<boolean>(false);
  const [showSafeResetConfirm, setShowSafeResetConfirm] = useState<boolean>(false);
  const [isResettingVault, setIsResettingVault] = useState<boolean>(false);
  const [savedFeedback, setSavedFeedback] = useState<boolean>(false);
  const [dropboxAccount, setDropboxAccount] = useState<{
    accountName?: string;
    accountEmail?: string;
  } | null>(() => {
    const rec = getPersistedOAuthRecord('dropbox', activeProfileId);
    return rec?.accountName || rec?.accountEmail
      ? { accountName: rec.accountName, accountEmail: rec.accountEmail }
      : null;
  });

  useEffect(() => {
    setConfig(syncConfig);
  }, [syncConfig]);

  const activeProfileSlug = activeProfile?.slug || config.profileSlug || 'main';
  const profileRemotePath = resolveProfileRemoteBasePath(config, activeProfileSlug);

  useEffect(() => {
    let cancelled = false;
    const syncLocalAuthState = () => {
      setHasDriveToken(Boolean(getGoogleDriveAccessToken('backup', activeProfileId)));
      setHasFullDriveToken(getGoogleDriveTokenScope(activeProfileId) === 'full');
      setIsTokenExpiredState(driveSessionExpired || isGoogleDriveTokenExpired(activeProfileId));
      const dRec = getPersistedOAuthRecord('dropbox', activeProfileId);
      setDropboxAccount(
        dRec?.accountName || dRec?.accountEmail
          ? { accountName: dRec.accountName, accountEmail: dRec.accountEmail }
          : null
      );
    };

    if (isOpen) {
      syncLocalAuthState();
      void hydrateDropboxSessionFromSafeStorage(activeProfileId).then(hydrated => {
        if (cancelled || !hydrated) return;
        if (hydrated.accountName || hydrated.accountEmail) {
          setDropboxAccount({
            accountName: hydrated.accountName,
            accountEmail: hydrated.accountEmail,
          });
        }
        if (hydrated.accessToken && !syncConfig.dropboxAccessToken) {
          setConfig(prev =>
            prev.dropboxAccessToken
              ? prev
              : {
                  ...prev,
                  dropboxAccessToken: hydrated.accessToken,
                  dropboxClientId: prev.dropboxClientId || hydrated.clientId || DEFAULT_DROPBOX_APP_KEY,
                }
          );
        }
      });
    }

    const unsubAuth = subscribeToAuthState((user) => {
      setCurrentUser(user);
      syncLocalAuthState();
    });
    const unsubDrive = subscribeToDriveAuthChanges(syncLocalAuthState);
    return () => {
      cancelled = true;
      unsubAuth();
      unsubDrive();
    };
  }, [isOpen, activeProfileId, driveSessionExpired, syncConfig.dropboxAccessToken]);

  useEffect(() => {
    if (!isOpen || activeTab !== 'import') return;
    const q = folderSearchQuery.trim().toLowerCase();
    if (!q) {
      setFolderSearchResults(null);
      return;
    }

    if (allDriveFoldersCache !== null) {
      setFolderSearchResults(
        allDriveFoldersCache.filter(
          (f) => f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q)
        )
      );
      return;
    }

    const token = getGoogleDriveAccessToken('full', activeProfileId);
    if (!token) {
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      setSearchingAllFolders(true);
      try {
        const all = await listAllDriveFolders(token, '');
        if (cancelled) return;
        setAllDriveFoldersCache(all);
        const latestQ = folderSearchQuery.trim().toLowerCase();
        if (latestQ) {
          setFolderSearchResults(
            all.filter(
              (f) => f.name.toLowerCase().includes(latestQ) || f.path.toLowerCase().includes(latestQ)
            )
          );
        }
      } catch (err) {
        if (!cancelled) {
          setDriveError(err instanceof Error ? err.message : 'Could not search Google Drive folders.');
        }
      } finally {
        if (!cancelled) {
          setSearchingAllFolders(false);
        }
      }
    }, 250);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [folderSearchQuery, allDriveFoldersCache, isOpen, activeTab, activeProfileId, hasFullDriveToken]);

  if (!embedded && !isOpen) return null;

  const isLocalBackupTarget = config.target === 'local';
  const currentFolder = folderStack[folderStack.length - 1];
  const folderFilterQ = folderSearchQuery.trim().toLowerCase();
  const visibleDriveFolders = folderFilterQ
    ? driveFolders.filter((f) => f.name.toLowerCase().includes(folderFilterQ))
    : driveFolders;
  const availableNotebooks = Array.from(
    new Set([
      ...notebooks,
      ...notes.filter((n) => !n.trash).map((n) => n.notebook).filter(Boolean),
    ])
  ).sort();

  const handleSave = () => {
    onUpdateSyncConfig(config);
    if (embedded) {
      setSavedFeedback(true);
      window.setTimeout(() => setSavedFeedback(false), 2000);
      return;
    }
    onClose();
  };

  const isElectronEnv =
    typeof window !== 'undefined' &&
    Boolean((window as Window & { electronAPI?: { isElectron?: boolean } }).electronAPI?.isElectron);

  const testSingleTarget = async (target: SyncTargetType, cfgToTest: SyncConfig): Promise<boolean> => {
    let refreshedDropboxToken: string | null = null;
    if (target === 'dropbox') {
      try {
        refreshedDropboxToken = await ensureFreshDropboxAccessToken(
          activeProfileId,
          cfgToTest.dropboxClientId
        );
      } catch {
        refreshedDropboxToken = null;
      }
    }

    const withTokens: SyncConfig = {
      ...cfgToTest,
      rootBackupFolder: resolveBackupRootFolderName(cfgToTest),
      profileSlug: activeProfileSlug,
      gdriveAccessToken: getGoogleDriveAccessToken('backup', activeProfileId) || undefined,
      oneDriveAccessToken:
        cfgToTest.oneDriveAccessToken?.trim() || getPersistedOAuthToken('onedrive', activeProfileId) || undefined,
      dropboxClientId: cfgToTest.dropboxClientId?.trim() || DEFAULT_DROPBOX_APP_KEY,
      dropboxAccessToken:
        refreshedDropboxToken?.trim() ||
        cfgToTest.dropboxAccessToken?.trim() ||
        getPersistedOAuthToken('dropbox', activeProfileId) ||
        undefined,
    };

    if (target === 'local') return localFolderAdapter.testConnection(withTokens);
    if (target === 'gdrive') return googleDriveAdapter.testConnection(withTokens);
    if (target === 'onedrive') return oneDriveAdapter.testConnection(withTokens);
    if (target === 'dropbox') return dropboxAdapter.testConnection(withTokens);
    if (target === 'webdav') return webdavAdapter.testConnection(withTokens);
    if (target === 's3') return s3Adapter.testConnection(withTokens);
    if (target === 'firebase') return firebaseAdapter.testConnection(withTokens);
    return false;
  };

  const handleTestConnection = async () => {
    setTestStatus('testing');
    setTestDetailMessage(null);
    setDriveError(null);
    try {
      const primaryOk = await testSingleTarget(config.target, config);
      if (
        config.secondaryMirrorEnabled &&
        config.secondaryTarget &&
        config.secondaryTarget !== 'none' &&
        config.secondaryTarget !== config.target
      ) {
        const secondaryOk = await testSingleTarget(config.secondaryTarget, config);
        setTestStatus(primaryOk && secondaryOk ? 'success' : 'failed');
        setTestDetailMessage(
          `Primary (${config.target}): ${primaryOk ? 'OK' : 'Failed'} · Mirror (${config.secondaryTarget}): ${secondaryOk ? 'OK' : 'Failed'}`
        );
      } else {
        setTestStatus(primaryOk ? 'success' : 'failed');
      }
    } catch {
      setTestStatus('failed');
    }
  };

  const handleGrabOAuthToken = async (provider: Exclude<OAuthSyncProvider, 'gdrive'>) => {
    setDriveError(null);
    setImportSummary(null);
    setOauthLoadingProvider(provider);
    try {
      const clientId =
        provider === 'onedrive'
          ? config.oneDriveClientId?.trim()
          : config.dropboxClientId?.trim() || DEFAULT_DROPBOX_APP_KEY;

      const res =
        provider === 'dropbox'
          ? await signInWithDropbox({
              clientId,
              profileId: activeProfileId,
            })
          : await launchDirectOAuthFlow({
              provider,
              clientId,
              profileId: activeProfileId,
            });

      if (provider === 'dropbox') {
        setDropboxAccount(
          res.accountName || res.accountEmail
            ? { accountName: res.accountName, accountEmail: res.accountEmail }
            : null
        );
      }

      const existingDropboxRec = getPersistedOAuthRecord('dropbox', activeProfileId);
      const hadExistingToken =
        provider === 'onedrive'
          ? Boolean(config.oneDriveAccessToken?.trim() || getPersistedOAuthToken('onedrive', activeProfileId))
          : Boolean(
              config.dropboxAccessToken?.trim() ||
                existingDropboxRec?.accessToken ||
                existingDropboxRec?.hasRefreshToken
            );
      const nextInterval = normalizeSyncIntervalMinutes(config.syncIntervalMinutes, true) || 10;

      const updated: SyncConfig =
        provider === 'onedrive'
          ? {
              ...config,
              oneDriveAccessToken: res.accessToken,
              oneDriveClientId: res.clientId,
              syncMode: hadExistingToken ? getEffectiveSyncMode(config) : 'pull',
              autoSync: hadExistingToken ? config.autoSync !== false : true,
              syncIntervalMinutes: hadExistingToken ? config.syncIntervalMinutes ?? nextInterval : nextInterval,
            }
          : {
              ...config,
              dropboxAccessToken: res.accessToken,
              dropboxClientId: res.clientId,
              syncMode: hadExistingToken ? getEffectiveSyncMode(config) : 'pull',
              autoSync: hadExistingToken ? config.autoSync !== false : true,
              syncIntervalMinutes: hadExistingToken ? config.syncIntervalMinutes ?? nextInterval : nextInterval,
            };

      setConfig(updated);
      onUpdateSyncConfig(updated);

      setTestStatus('success');
      setTestDetailMessage(
        provider === 'onedrive'
          ? 'OneDrive OAuth token captured and saved persistently.'
          : res.accountEmail || res.accountName
          ? `Signed in to Dropbox as ${res.accountName || res.accountEmail}.`
          : res.hasRefreshToken
          ? 'Signed in to Dropbox with automatic offline token refresh.'
          : 'Signed in to Dropbox and saved session persistently.'
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : `Failed to capture ${provider} OAuth token.`);
      setTestStatus('failed');
    } finally {
      setOauthLoadingProvider(null);
    }
  };

  const handleManualTokenPasteChange = (
    provider: Exclude<OAuthSyncProvider, 'gdrive'>,
    rawValue: string
  ) => {
    const clean = extractOAuthTokenFromInput(rawValue);
    let updated: SyncConfig;
    if (provider === 'onedrive') {
      updated = { ...config, oneDriveAccessToken: clean };
      if (clean) {
        savePersistedOAuthToken('onedrive', clean, { clientId: config.oneDriveClientId, profileId: activeProfileId });
      } else {
        clearPersistedOAuthToken('onedrive', activeProfileId);
      }
    } else {
      updated = { ...config, dropboxAccessToken: clean };
      if (clean) {
        savePersistedOAuthToken('dropbox', clean, {
          clientId: config.dropboxClientId?.trim() || DEFAULT_DROPBOX_APP_KEY,
          profileId: activeProfileId,
        });
      } else {
        clearPersistedOAuthToken('dropbox', activeProfileId);
        setDropboxAccount(null);
      }
    }
    setConfig(updated);
    onUpdateSyncConfig(updated);
  };

  const handleClearPersistedToken = (provider: Exclude<OAuthSyncProvider, 'gdrive'>) => {
    clearPersistedOAuthToken(provider, activeProfileId);
    if (provider === 'dropbox') {
      setDropboxAccount(null);
    }
    const updated: SyncConfig =
      provider === 'onedrive'
        ? { ...config, oneDriveAccessToken: '' }
        : { ...config, dropboxAccessToken: '' };
    setConfig(updated);
    onUpdateSyncConfig(updated);
  };

  const handleImportExternalCloudProvider = async (provider: 'onedrive' | 'dropbox') => {
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      const folderPath = provider === 'onedrive' ? oneDriveImportPath : dropboxImportPath;
      let token: string | undefined;
      if (provider === 'onedrive') {
        token =
          config.oneDriveAccessToken?.trim() || getPersistedOAuthToken('onedrive', activeProfileId) || undefined;
      } else {
        const refreshed = await ensureFreshDropboxAccessToken(activeProfileId, config.dropboxClientId);
        token =
          refreshed?.trim() ||
          config.dropboxAccessToken?.trim() ||
          getPersistedOAuthToken('dropbox', activeProfileId) ||
          undefined;
      }
      onUpdateSyncConfig(config);
      const res = await onImportCloudDirectory(provider, folderPath, folderPath || provider, token);
      setImportDetails(res);
      setImportSummary(
        `${provider === 'onedrive' ? 'OneDrive' : 'Dropbox'} import complete: ${res.importedCount} imported, ${res.updatedCount} updated.`
      );
    } catch (err) {
      setDriveError(err instanceof Error ? err.message : `Failed to import from ${provider}.`);
    }
  };

  const getFullDriveImportToken = async (forceConsent = false): Promise<string> => {
    const existingFull = getGoogleDriveAccessToken('full', activeProfileId);
    if (existingFull && !forceConsent) {
      setHasDriveToken(true);
      setHasFullDriveToken(true);
      setIsTokenExpiredState(false);
      return existingFull;
    }

    const token = await fetchGoogleDriveToken(forceConsent, 'full', activeProfileId);
    setCurrentUser(getCurrentUser());
    setHasDriveToken(true);
    setHasFullDriveToken(true);
    setIsTokenExpiredState(false);
    return token;
  };

  const connectDriveFolderImmediately = async (token: string) => {
    const rootFolder = resolveBackupRootFolderName(config);
    const resolved = await ensureProfileDriveBackupFolder(token, rootFolder, activeProfileSlug);
    const isNewDriveConnection = !config.driveBackupFolderId;
    const defaultInterval = normalizeSyncIntervalMinutes(config.syncIntervalMinutes, true) || 10;
    const nextCfg: SyncConfig = {
      ...config,
      rootBackupFolder: rootFolder,
      profileSlug: activeProfileSlug,
      driveBackupFolderId: resolved.profileFolderId,
      driveBackupProfileKey: resolved.fullPathLabel,
      gdriveAccessToken: token,
      syncMode: isNewDriveConnection ? 'pull' : getEffectiveSyncMode(config),
      autoSync: isNewDriveConnection ? true : config.autoSync !== false,
      syncIntervalMinutes: isNewDriveConnection
        ? defaultInterval
        : config.syncIntervalMinutes ?? defaultInterval,
    };
    setConfig(nextCfg);
    onUpdateSyncConfig(nextCfg);
  };

  const handleGoogleSignIn = async (scopeMode: 'backup' | 'full' = 'backup') => {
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
        await connectDriveFolderImmediately(session.driveAccessToken);
      }
      setTestStatus('success');
      setTestDetailMessage(`Connected to ${profileRemotePath}/`);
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
      setTestStatus('failed');
    } finally {
      setIsGoogleAuthBusy(false);
    }
  };

  const handleRefreshDriveSession = async (scopeMode: 'backup' | 'full' = 'backup') => {
    setDriveError(null);
    setIsGoogleAuthBusy(true);
    try {
      if (scopeMode === 'backup' && onReconnectGoogleDrive) {
        await onReconnectGoogleDrive();
        setCurrentUser(getCurrentUser());
        setHasDriveToken(Boolean(getGoogleDriveAccessToken('backup', activeProfileId)));
        setIsTokenExpiredState(false);
      } else {
        const session = await reconnectGoogleDriveSession(activeProfileId, scopeMode);
        setCurrentUser(session.user);
        if (session.driveAccessToken) {
          setHasDriveToken(true);
          setHasFullDriveToken(
            getGoogleDriveTokenScope(activeProfileId) === 'full' || scopeMode === 'full'
          );
          setIsTokenExpiredState(false);
          await connectDriveFolderImmediately(session.driveAccessToken);
        }
      }
      setTestStatus('success');
      setTestDetailMessage(`Session refreshed — connected to ${profileRemotePath}/`);
    } catch (err) {
      const exactMessage =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
          ? err
          : (err as { message?: string } | null)?.message || String(err);
      setDriveError(exactMessage || 'Could not refresh Google Drive session.');
      setTestStatus('failed');
    } finally {
      setIsGoogleAuthBusy(false);
    }
  };

  const handleSignOut = async () => {
    await signOutFirebase(activeProfileId);
    setCurrentUser(null);
    setHasDriveToken(false);
    setHasFullDriveToken(false);
    setIsTokenExpiredState(false);
    setDriveFolders([]);
    setDriveFiles([]);
    setSelectedDriveFileIds(new Set());
    setAllDriveFoldersCache(null);
    setFolderSearchResults(null);
    setFolderStack([{ id: 'root', name: 'My Drive' }]);
    setSelectedImportFolder({ id: 'root', name: 'My Drive', path: 'My Drive' });
    setTestStatus('idle');
    setTestDetailMessage(null);
    const updated: SyncConfig = { ...config, gdriveAccessToken: undefined };
    setConfig(updated);
    onUpdateSyncConfig(updated);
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
    if (targetFolderId === 'root' || forceConsent) {
      setAllDriveFoldersCache(null);
    }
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

  const handleScanAndImport = async () => {
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      const token = await getFullDriveImportToken(false);
      const destNotebook =
        destinationMode === 'custom' && customDestNotebook.trim()
          ? customDestNotebook.trim()
          : undefined;
      const scanId = selectedImportFolder.id || 'root';
      const scanName = selectedImportFolder.name || 'My Drive';
      const res = await onImportCloudDirectory('gdrive', scanId, scanName, token, destNotebook);
      setImportDetails(res);
      setImportSummary(
        `Google Drive "${scanName}" import complete: ${res.scannedSubfoldersCount} subfolder(s) scanned, ${res.importedCount} imported, ${res.updatedCount} updated, ${res.skippedItems.length} skipped${
          res.removedDuplicatesCount > 0 ? `, ${res.removedDuplicatesCount} duplicate(s) cleaned` : ''
        }${res.failedCount > 0 ? `, ${res.failedCount} failed` : ''}.`
      );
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
      setDriveError(err instanceof Error ? err.message : 'Failed to import selected Drive files.');
    }
  };

  const handleBackupToGoogleDrive = async () => {
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      onUpdateSyncConfig(config);
      const res = await onBackupToGoogleDrive();
      setImportSummary(
        res.backedUpCount > 0
          ? `Backed up ${res.backedUpCount} note${res.backedUpCount === 1 ? '' : 's'} to ${profileRemotePath}${
              res.failedCount > 0 ? ` (${res.failedCount} failed)` : ''
            }.`
          : `Drive Backup: Up to date — all notes are already backed up in ${profileRemotePath}.`
      );
    } catch (err) {
      setDriveError(
        isDriveAuthExpiredError(err)
          ? GDRIVE_EXPIRED_MESSAGE
          : err instanceof Error
          ? err.message
          : 'Google Drive backup failed.'
      );
    }
  };

  const handleCreateDatedSnapshot = async () => {
    setDriveError(null);
    setImportSummary(null);
    try {
      onUpdateSyncConfig(config);
      if (!onCreateDatedSnapshot) return;
      const res = await onCreateDatedSnapshot();
      setImportSummary(
        `Created dated snapshot folder "${res.snapshotFolderName}" inside ${profileRemotePath} containing ${res.backedUpCount} note(s)${
          res.failedCount > 0 ? ` (${res.failedCount} failed)` : ''
        }.`
      );
    } catch (err) {
      setDriveError(
        isDriveAuthExpiredError(err)
          ? GDRIVE_EXPIRED_MESSAGE
          : err instanceof Error
          ? err.message
          : 'Google Drive dated snapshot failed.'
      );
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

  const currentProfile = activeProfile || getActiveProfile();

  const handleExportActiveZip = async () => {
    setIsExportingZip(true);
    setDriveError(null);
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
      setImportSummary(`Exported active vault "${currentProfile.name}" (${notes.length} note(s) + images) to ${a.download}`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to export active vault ZIP.';
      setDriveError(msg);
    } finally {
      setIsExportingZip(false);
    }
  };

  const handleExportAllProfilesZip = async () => {
    setIsExportingZip(true);
    setDriveError(null);
    try {
      const blob = await exportAllProfilesZip(p => onUpdateSyncProgress?.(p));
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'NoteNotes_Backup.zip';
      a.click();
      URL.revokeObjectURL(url);
      setImportSummary('Exported all vault profiles, manifests, notes, and images to NoteNotes_Backup.zip.');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to export all profiles ZIP.';
      setDriveError(msg);
    } finally {
      setIsExportingZip(false);
    }
  };

  // Backward-compatible alias
  const handleExportZip = handleExportActiveZip;

  const handleImportZip = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setDriveError(null);
    setImportSummary(null);
    setImportDetails(null);
    try {
      const result = await smartImportZip(file, p => onUpdateSyncProgress?.(p));
      if (result.isMultiProfile && result.multiResult) {
        // Multi-profile restore completed directly into each profile database.
        // Reload active profile notes into the UI so the active workspace refreshes immediately.
        const activeDb = await openProfileDatabase(currentProfile.id);
        let activeNotes: Note[] = [];
        try {
          activeNotes = await activeDb.getAll('notes');
        } finally {
          closeProfileDatabase(activeDb);
        }
        await onImportNotes(activeNotes);
        setImportSummary(result.summary);
        onUpdateSyncProgress?.({
          active: false,
          phase: 'done',
          stage: 'Multi-profile restore complete',
          current: result.multiResult.totalNotes,
          total: result.multiResult.totalNotes,
          percentage: 100,
          message: result.summary,
        });
      } else {
        const imported = result.singleNotes || [];
        const counts = await onImportNotes(imported);
        const summary = counts
          ? `ZIP import complete: ${counts.importedCount} new, ${counts.updatedCount} updated note(s) from "${file.name}".`
          : `Imported ${imported.length} note(s) from "${file.name}".`;
        setImportSummary(summary);
        onUpdateSyncProgress?.({
          active: false,
          phase: 'done',
          stage: 'Import complete',
          current: imported.length,
          total: imported.length,
          percentage: 100,
          message: summary,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : `Failed to import ZIP archive "${file.name}".`;
      setDriveError(msg);
      onUpdateSyncProgress?.({
        active: false,
        phase: 'error',
        stage: 'Import failed',
        current: 0,
        total: 0,
        percentage: 0,
        message: msg,
      });
      console.error(err);
    }
  };

  const subTabsBar = (
    <div className="inline-flex items-center gap-1 p-1 bg-zinc-900/90 border border-zinc-800 rounded-xl">
      <button
        type="button"
        onClick={() => setActiveTab('cloud')}
        className={`px-3 py-1.5 text-xs rounded-lg flex items-center gap-1.5 transition ${
          activeTab === 'cloud'
            ? 'bg-sky-500 text-zinc-950 font-semibold'
            : 'font-medium text-zinc-400 hover:text-white'
        }`}
      >
        <Cloud size={13} /> Cloud Providers &amp; Sync
      </button>
      <button
        type="button"
        onClick={() => setActiveTab('import')}
        className={`px-3 py-1.5 text-xs rounded-lg flex items-center gap-1.5 transition ${
          activeTab === 'import'
            ? 'bg-sky-500 text-zinc-950 font-semibold'
            : 'font-medium text-zinc-400 hover:text-white'
        }`}
      >
        <FolderSearch size={13} /> Drive Folder Import
      </button>
      <button
        type="button"
        onClick={() => setActiveTab('security')}
        className={`px-3 py-1.5 text-xs rounded-lg flex items-center gap-1.5 transition ${
          activeTab === 'security'
            ? 'bg-sky-500 text-zinc-950 font-semibold'
            : 'font-medium text-zinc-400 hover:text-white'
        }`}
      >
        <Lock size={13} /> Security &amp; Duplicates
      </button>
    </div>
  );

  const innerContent = (
    <div className="space-y-5 text-xs text-zinc-300">
      {embedded && <div className="flex flex-wrap items-center justify-between gap-2">{subTabsBar}</div>}
          {/* Sync / Import Percentage Progress Bar */}
          {(syncProgress.active || syncProgress.phase !== 'idle') && (
            <div className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-2">
              <div className="flex items-center justify-between text-xs gap-2">
                <span className="font-semibold text-white flex items-center gap-2 min-w-0">
                  {syncProgress.active && <RefreshCw size={13} className="animate-spin text-cyan-400 shrink-0" />}
                  <span className="truncate">{syncProgress.stage || syncProgress.message || 'Syncing…'}</span>
                </span>
                <span className="font-mono font-bold text-cyan-400 shrink-0">{syncProgress.percentage}%</span>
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
              <div className="text-[11px] text-zinc-400 flex justify-between gap-2">
                <span className="truncate">{syncProgress.message}</span>
                {syncProgress.total > 0 && (
                  <span className="font-mono shrink-0">{syncProgress.current} / {syncProgress.total}</span>
                )}
              </div>
            </div>
          )}

          {/* Provider & Secondary Mirror Selectors (Cloud & Backup tab) */}
          {activeTab === 'cloud' && (() => {
            const renderProviderPanel = (providerTarget: SyncTargetType, isSecondarySection = false) => {
              if (providerTarget === 'local') {
                return (
                  <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="font-semibold text-white mb-1 flex items-center gap-1.5">
                          <HardDrive size={15} className="text-cyan-400" />
                          {isSecondarySection ? 'Mirror: Local Folder & ZIP Backup' : 'Local Folder & ZIP Backup'}
                        </div>
                        <p className="text-zinc-400">
                          Export the active vault, package all profiles into <code className="text-cyan-300">NoteNotes_Backup.zip</code>, or smart-restore any archive.
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={handleExportActiveZip}
                          disabled={isExportingZip}
                          className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                          title={`Export active "${currentProfile.name}" vault (${notes.length} note(s) + images)`}
                        >
                          <Download size={13} className="text-cyan-400" />
                          <span>Active ({currentProfile.slug}.zip)</span>
                        </button>
                        <button
                          type="button"
                          onClick={handleExportAllProfilesZip}
                          disabled={isExportingZip}
                          className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                          title="Export all vault profiles, manifests, notes, and images matching Google Drive hierarchy"
                        >
                          <Archive size={13} />
                          <span>All Vaults (NoteNotes_Backup.zip)</span>
                        </button>
                        <label className="bg-zinc-800 hover:bg-zinc-700 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 cursor-pointer transition">
                          <Upload size={13} className="text-emerald-400" />
                          <span>Restore ZIP</span>
                          <input type="file" accept=".zip" onChange={handleImportZip} className="hidden" />
                        </label>
                      </div>
                    </div>
                    <div className="text-[11px] text-zinc-400 bg-zinc-900/60 p-2 rounded-lg border border-zinc-800/80">
                      💡 <strong>Smart Multi-Profile Restore:</strong> Uploading <code className="text-cyan-300">NoteNotes_Backup.zip</code> automatically detects and restores all isolated profile vaults while pausing cloud sync for safety.
                    </div>
                    <div className="space-y-1">
                      <label className="font-medium text-zinc-300">Local Sync Label / Folder Path (Optional)</label>
                      <input
                        type="text"
                        placeholder="e.g. C:\\Users\\You\\Documents\\NoteNotes"
                        value={config.localFolderPath || ''}
                        onChange={e => setConfig({ ...config, localFolderPath: e.target.value })}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                  </div>
                );
              }

              if (providerTarget === 'gdrive') {
                const showExpiredReconnect =
                  Boolean(currentUser) && (isTokenExpiredState || !hasDriveToken);
                return (
                  <div className="space-y-4">
                    {/* Single Unified Firebase Google Sign-In Card */}
                    <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <span className="font-semibold text-white flex items-center gap-1.5">
                            <UserCheck size={16} className="text-cyan-400" /> Google Drive (Firebase Google Sign-In)
                          </span>
                          <p className="text-[11px] text-zinc-400 mt-0.5">
                            Unified sign-in with <code className="text-cyan-300">drive.file</code> scope connected to <strong className="text-zinc-200">{profileRemotePath}/</strong>.
                          </p>
                        </div>

                        {currentUser ? (
                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              onClick={() => void handleRefreshDriveSession('backup')}
                              disabled={isGoogleAuthBusy}
                              className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                            >
                              <RefreshCw size={13} className={isGoogleAuthBusy ? 'animate-spin text-cyan-400' : 'text-cyan-400'} />
                              Refresh Session
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleSignOut()}
                              className="bg-red-500/20 text-red-400 hover:bg-red-500/30 px-3 py-1.5 rounded-lg flex items-center gap-1.5 transition"
                            >
                              <LogOut size={13} /> Sign Out
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => void handleGoogleSignIn('backup')}
                            disabled={isGoogleAuthBusy}
                            className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-4 py-2 rounded-lg font-semibold flex items-center gap-2 transition"
                          >
                            {isGoogleAuthBusy ? (
                              <RefreshCw size={14} className="animate-spin" />
                            ) : (
                              <UserCheck size={14} />
                            )}
                            Sign in with Google
                          </button>
                        )}
                      </div>

                      {currentUser && !showExpiredReconnect && (
                        <div className="text-emerald-400 flex flex-wrap items-center justify-between gap-2 bg-emerald-500/10 p-3 rounded-lg border border-emerald-500/20 text-xs">
                          <span className="flex items-center gap-2">
                            <CheckCircle2 size={15} className="shrink-0" />
                            <span>
                              Signed in as <strong>{currentUser.email}</strong> — Connected to{' '}
                              <code className="font-mono text-cyan-300">{profileRemotePath}/</code>
                            </span>
                          </span>
                          <span className="text-[11px] text-emerald-300/90 font-medium">
                            {hasFullDriveToken ? 'Full Drive + Backup Ready' : 'Backup Ready'}
                          </span>
                        </div>
                      )}

                      {showExpiredReconnect && (
                        <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-start gap-2 text-amber-200">
                            <AlertCircle size={15} className="text-amber-400 shrink-0 mt-0.5" />
                            <div>
                              <div className="font-medium">
                                {GDRIVE_EXPIRED_MESSAGE}
                              </div>
                              <div className="text-[11px] text-amber-300/80 mt-0.5">
                                Signed in as <strong>{currentUser?.email}</strong> · Local notes are completely untouched.
                              </div>
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => void handleRefreshDriveSession('backup')}
                            disabled={isGoogleAuthBusy}
                            className="bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold px-3.5 py-1.5 rounded-lg flex items-center gap-1.5 transition shrink-0"
                          >
                            <RefreshCw size={13} className={isGoogleAuthBusy ? 'animate-spin' : ''} />
                            Reconnect Google Drive
                          </button>
                        </div>
                      )}
                    </div>

                    {/* Upload-Only Backup Panel */}
                    <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                          <div className="font-semibold text-white flex items-center gap-1.5">
                            <Upload size={15} className="text-cyan-400" /> Safe Upload-Only Backup (<span className="font-mono text-cyan-300">{profileRemotePath}</span>)
                          </div>
                          <p className="text-[11px] text-zinc-400 mt-0.5">
                            Updates existing backed-up `.md` files in-place inside <strong className="text-zinc-200">{profileRemotePath}</strong> (with matching notebook subfolders).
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

                      <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-zinc-800/80">
                        <div>
                          <div className="font-medium text-zinc-200">Auto-Backup Edits to Drive</div>
                          <div className="text-zinc-400">
                            Silently back up new and edited .md notes to NoteNotes_Backup 15s after typing stops
                          </div>
                        </div>
                        <ToggleSwitch
                          checked={Boolean(config.autoBackupDriveEdits)}
                          onChange={next => {
                            const updated = { ...config, autoBackupDriveEdits: next };
                            setConfig(updated);
                            onUpdateSyncConfig(updated);
                          }}
                          ariaLabel="Auto-Backup Edits to Drive"
                        />
                      </div>
                    </div>
                  </div>
                );
              }

              if (providerTarget === 'onedrive') {
                const oneDriveToken =
                  config.oneDriveAccessToken?.trim() || getPersistedOAuthToken('onedrive', activeProfileId) || '';
                const isRevealed = Boolean(revealTokenFor.onedrive);
                return (
                  <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-white flex items-center gap-1.5">
                          <KeyRound size={15} className="text-cyan-400" /> OneDrive (Microsoft Graph) OAuth Finder
                        </span>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          Syncs `.md` notes to <code className="text-cyan-300">/NoteNotes</code> via Microsoft Graph API v1.0.
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleGrabOAuthToken('onedrive')}
                          disabled={oauthLoadingProvider === 'onedrive'}
                          className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3.5 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                        >
                          {oauthLoadingProvider === 'onedrive' ? (
                            <RefreshCw size={13} className="animate-spin" />
                          ) : (
                            <KeyRound size={13} />
                          )}
                          Sign In &amp; Grab OAuth Token
                        </button>
                        {oneDriveToken && (
                          <button
                            type="button"
                            onClick={() => handleClearPersistedToken('onedrive')}
                            className="p-2 rounded-lg bg-zinc-800 hover:bg-red-500/20 text-zinc-400 hover:text-red-400 transition"
                            title="Clear saved OneDrive token"
                          >
                            <Trash2 size={13} />
                          </button>
                        )}
                      </div>
                    </div>

                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-zinc-300">
                        Azure / Microsoft Entra Application (Client) ID
                      </label>
                      <input
                        type="text"
                        placeholder="e.g. xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx"
                        value={config.oneDriveClientId || ''}
                        onChange={e => setConfig({ ...config, oneDriveClientId: e.target.value })}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white font-mono text-[11px] focus:outline-none focus:border-cyan-500"
                      />
                    </div>

                    {oneDriveToken && (
                      <div className="text-emerald-400 flex items-center justify-between bg-emerald-500/10 p-2 rounded-lg border border-emerald-500/20 text-[11px]">
                        <span className="flex items-center gap-1.5 font-medium">
                          <CheckCircle2 size={14} /> Persistent OneDrive OAuth token saved
                        </span>
                        <span className="font-mono text-emerald-300/80">
                          {oneDriveToken.slice(0, 8)}...{oneDriveToken.slice(-4)}
                        </span>
                      </div>
                    )}

                    <details>
                      <summary className="text-[11px] text-zinc-400 cursor-pointer hover:text-zinc-200 font-medium">
                        Paste / Inspect Access Token
                      </summary>
                      <div className="mt-2 space-y-1.5">
                        <div className="flex items-center gap-1.5">
                          <input
                            type={isRevealed ? 'text' : 'password'}
                            placeholder="Paste Microsoft Graph access token or callback URL..."
                            value={config.oneDriveAccessToken || ''}
                            onChange={e => handleManualTokenPasteChange('onedrive', e.target.value)}
                            className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white font-mono text-[11px] focus:outline-none focus:border-cyan-500"
                          />
                          <button
                            type="button"
                            onClick={() => setRevealTokenFor(prev => ({ ...prev, onedrive: !prev.onedrive }))}
                            className="p-2 bg-zinc-800 hover:bg-zinc-700 rounded-lg text-zinc-300"
                            title={isRevealed ? 'Hide token' : 'Inspect token'}
                          >
                            {isRevealed ? <EyeOff size={13} /> : <Eye size={13} />}
                          </button>
                        </div>
                        <p className="text-[10px] text-zinc-500">
                          Register redirect URI: <code className="text-zinc-400">{isElectronEnv ? 'http://localhost' : getExpectedWebRedirectUri()}</code>
                        </p>
                      </div>
                    </details>

                    <div className="pt-2 border-t border-zinc-800/80 flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        placeholder="OneDrive folder to scan (default: NoteNotes)"
                        value={oneDriveImportPath}
                        onChange={e => setOneDriveImportPath(e.target.value)}
                        className="flex-1 min-w-[180px] bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white text-[11px] focus:outline-none focus:border-cyan-500"
                      />
                      <button
                        type="button"
                        onClick={() => void handleImportExternalCloudProvider('onedrive')}
                        disabled={isSyncing || !oneDriveToken}
                        className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                      >
                        <Download size={13} className="text-cyan-400" /> Import OneDrive Folder
                      </button>
                    </div>
                  </div>
                );
              }

              if (providerTarget === 'dropbox') {
                const dropboxRecord = getPersistedOAuthRecord('dropbox', activeProfileId);
                const dropboxToken =
                  config.dropboxAccessToken?.trim() || dropboxRecord?.accessToken?.trim() || '';
                const hasDropboxOfflineSession = Boolean(
                  dropboxToken || dropboxRecord?.hasRefreshToken || dropboxRecord?.refreshToken
                );
                const accountDisplay =
                  dropboxAccount?.accountName && dropboxAccount?.accountEmail
                    ? `${dropboxAccount.accountName} (${dropboxAccount.accountEmail})`
                    : dropboxAccount?.accountEmail || dropboxAccount?.accountName || '';
                const isRevealed = Boolean(revealTokenFor.dropbox);
                return (
                  <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-semibold text-white flex items-center gap-1.5">
                          <KeyRound size={15} className="text-cyan-400" /> Dropbox (API v2)
                        </span>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          One-click browser OAuth2 PKCE sign-in with encrypted offline token refresh across restarts.
                        </p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => handleGrabOAuthToken('dropbox')}
                          disabled={oauthLoadingProvider === 'dropbox'}
                          className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3.5 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                        >
                          {oauthLoadingProvider === 'dropbox' ? (
                            <RefreshCw size={13} className="animate-spin" />
                          ) : (
                            <KeyRound size={13} />
                          )}
                          {hasDropboxOfflineSession ? 'Reconnect Dropbox' : 'Sign in with Dropbox'}
                        </button>
                        {hasDropboxOfflineSession && (
                          <button
                            type="button"
                            onClick={() => handleClearPersistedToken('dropbox')}
                            className="px-3 py-2 rounded-lg bg-zinc-800 hover:bg-red-500/20 text-zinc-300 hover:text-red-300 font-medium flex items-center gap-1.5 transition"
                            title="Sign out of Dropbox and clear saved credentials"
                          >
                            <LogOut size={13} />
                            Sign Out
                          </button>
                        )}
                      </div>
                    </div>

                    {hasDropboxOfflineSession ? (
                      <div className="text-emerald-400 flex flex-wrap items-center justify-between gap-2 bg-emerald-500/10 p-2.5 rounded-lg border border-emerald-500/20 text-[11px]">
                        <span className="flex items-center gap-1.5 font-medium">
                          <CheckCircle2 size={14} />
                          <span>
                            {accountDisplay ? `Connected as ${accountDisplay}` : 'Connected to Dropbox'}
                            {dropboxRecord?.hasRefreshToken || dropboxRecord?.refreshToken
                              ? ' · Offline auto-refresh active'
                              : ''}
                          </span>
                        </span>
                        {dropboxToken && (
                          <span className="font-mono text-emerald-300/80">
                            {dropboxToken.slice(0, 8)}...{dropboxToken.slice(-4)}
                          </span>
                        )}
                      </div>
                    ) : (
                      <div className="text-[11px] text-zinc-400 bg-zinc-900/70 p-2.5 rounded-lg border border-zinc-800">
                        Not signed in. Click <span className="text-zinc-200 font-medium">Sign in with Dropbox</span> to authorize NoteNotes in your browser—no manual token copying required.
                      </div>
                    )}

                    <div className="pt-2 border-t border-zinc-800/80 flex flex-wrap items-center gap-2">
                      <input
                        type="text"
                        placeholder="Dropbox folder path (blank = App Root)"
                        value={dropboxImportPath}
                        onChange={e => setDropboxImportPath(e.target.value)}
                        className="flex-1 min-w-[180px] bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white text-[11px] focus:outline-none focus:border-cyan-500"
                      />
                      <button
                        type="button"
                        onClick={() => void handleImportExternalCloudProvider('dropbox')}
                        disabled={isSyncing || !hasDropboxOfflineSession}
                        className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-40 text-zinc-200 px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                      >
                        <Download size={13} className="text-cyan-400" /> Import Dropbox Folder
                      </button>
                    </div>

                    <details className="pt-1">
                      <summary className="text-[11px] text-zinc-400 cursor-pointer hover:text-zinc-200 font-medium">
                        Manual Token / Custom App Key
                      </summary>
                      <div className="mt-2.5 space-y-2.5 bg-zinc-900/60 p-3 rounded-lg border border-zinc-800/80">
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-zinc-300">
                            Dropbox App Key (Client ID)
                          </label>
                          <input
                            type="text"
                            placeholder={DEFAULT_DROPBOX_APP_KEY}
                            value={config.dropboxClientId ?? DEFAULT_DROPBOX_APP_KEY}
                            onChange={e => setConfig({ ...config, dropboxClientId: e.target.value })}
                            className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white font-mono text-[11px] focus:outline-none focus:border-cyan-500"
                          />
                          <p className="text-[10px] text-zinc-500">
                            Uses NoteNotes public App Key (<code className="text-zinc-400">{DEFAULT_DROPBOX_APP_KEY}</code>) when left blank.
                          </p>
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-zinc-300">
                            Paste / Inspect Access Token
                          </label>
                          <div className="flex items-center gap-1.5">
                            <input
                              type={isRevealed ? 'text' : 'password'}
                              placeholder="Paste Dropbox sl.... token or callback URL..."
                              value={config.dropboxAccessToken || ''}
                              onChange={e => handleManualTokenPasteChange('dropbox', e.target.value)}
                              className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white font-mono text-[11px] focus:outline-none focus:border-cyan-500"
                            />
                            <button
                              type="button"
                              onClick={() => setRevealTokenFor(prev => ({ ...prev, dropbox: !prev.dropbox }))}
                              className="p-2 bg-zinc-800 hover:bg-zinc-700 rounded-lg text-zinc-300"
                              title={isRevealed ? 'Hide token' : 'Inspect token'}
                            >
                              {isRevealed ? <EyeOff size={13} /> : <Eye size={13} />}
                            </button>
                          </div>
                          <p className="text-[10px] text-zinc-500">
                            Dropbox App Console Redirect URI:{' '}
                            <code className="text-zinc-400">
                              {isElectronEnv ? DROPBOX_ELECTRON_REDIRECT_URI : getExpectedWebRedirectUri('dropbox')}
                            </code>
                          </p>
                        </div>
                      </div>
                    </details>
                  </div>
                );
              }

              if (providerTarget === 'webdav') {
                return (
                  <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                    <div className="font-semibold text-white flex items-center gap-1.5">
                      <Cloud size={15} className="text-cyan-400" /> WebDAV / Nextcloud / ownCloud
                    </div>
                    <div className="space-y-2">
                      <div>
                        <label className="text-[11px] font-medium text-zinc-300">WebDAV Server URL</label>
                        <input
                          type="url"
                          placeholder="https://cloud.example.com/remote.php/dav/files/user/NoteNotes"
                          value={config.webdavUrl || ''}
                          onChange={e => setConfig({ ...config, webdavUrl: e.target.value })}
                          className="w-full mt-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <div>
                          <label className="text-[11px] font-medium text-zinc-300">Username</label>
                          <input
                            type="text"
                            placeholder="username"
                            value={config.webdavUser || ''}
                            onChange={e => setConfig({ ...config, webdavUser: e.target.value })}
                            className="w-full mt-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] font-medium text-zinc-300">App Password</label>
                          <input
                            type="password"
                            placeholder="••••••••••••"
                            value={config.webdavPass || ''}
                            onChange={e => setConfig({ ...config, webdavPass: e.target.value })}
                            className="w-full mt-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                );
              }

              if (providerTarget === 's3') {
                return (
                  <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                    <div className="font-semibold text-white flex items-center gap-1.5">
                      <Cloud size={15} className="text-cyan-400" /> S3-Compatible (AWS / Cloudflare R2 / Backblaze B2)
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <div className="sm:col-span-2">
                        <label className="text-[11px] font-medium text-zinc-300">Endpoint URL</label>
                        <input
                          type="url"
                          placeholder="https://s3.us-west-002.backblazeb2.com"
                          value={config.s3Endpoint || ''}
                          onChange={e => setConfig({ ...config, s3Endpoint: e.target.value })}
                          className="w-full mt-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-medium text-zinc-300">Bucket Name</label>
                        <input
                          type="text"
                          placeholder="notenotes-vault"
                          value={config.s3Bucket || ''}
                          onChange={e => setConfig({ ...config, s3Bucket: e.target.value })}
                          className="w-full mt-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-medium text-zinc-300">Region</label>
                        <input
                          type="text"
                          placeholder="us-east-1 / auto"
                          value={config.s3Region || ''}
                          onChange={e => setConfig({ ...config, s3Region: e.target.value })}
                          className="w-full mt-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-medium text-zinc-300">Access Key ID</label>
                        <input
                          type="text"
                          placeholder="Access Key"
                          value={config.s3AccessKey || ''}
                          onChange={e => setConfig({ ...config, s3AccessKey: e.target.value })}
                          className="w-full mt-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                      <div>
                        <label className="text-[11px] font-medium text-zinc-300">Secret Access Key</label>
                        <input
                          type="password"
                          placeholder="Secret Key"
                          value={config.s3SecretKey || ''}
                          onChange={e => setConfig({ ...config, s3SecretKey: e.target.value })}
                          className="w-full mt-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                        />
                      </div>
                    </div>
                  </div>
                );
              }

              return null;
            };

            const secondaryTarget = config.secondaryTarget || (config.target === 'local' ? 'gdrive' : 'local');
            const showSecondaryConfig =
              Boolean(config.secondaryMirrorEnabled) &&
              secondaryTarget !== 'none' &&
              secondaryTarget !== config.target;

            const activeSyncMode: SyncMode = getEffectiveSyncMode(config);
            const effectiveInterval = normalizeSyncIntervalMinutes(
              config.syncIntervalMinutes,
              config.autoSync
            );
            const targetConfigured = isSyncTargetConfigured(config, activeProfileId);

            return (
              <div className="space-y-4">
                {/* Global Pause Background Sync Switch */}
                {onToggleSyncPaused && (
                  <div
                    className={`p-4 rounded-xl border transition space-y-2 ${
                      syncPaused
                        ? 'bg-amber-500/10 border-amber-500/40'
                        : 'bg-zinc-950/60 border-zinc-800'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="font-semibold text-white flex items-center gap-1.5">
                          <PauseCircle
                            size={15}
                            className={syncPaused ? 'text-amber-400' : 'text-cyan-400'}
                          />
                          Pause Background Sync
                          {syncPaused && (
                            <span className="ml-1 px-2 py-0.5 rounded bg-amber-500/20 text-amber-300 text-[10px] font-semibold">
                              PAUSED
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-zinc-400 mt-0.5">
                          Immediately halts all automatic background uploads and deletions while keeping your cloud session signed in.
                        </p>
                      </div>
                      <ToggleSwitch
                        checked={syncPaused}
                        onChange={() => onToggleSyncPaused()}
                        ariaLabel="Pause Background Sync"
                      />
                    </div>
                  </div>
                )}

                {/* Explicit Sync Mode Selector — Pull-First Safe Default */}
                <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-white flex items-center gap-1.5">
                      <ShieldAlert size={15} className="text-cyan-400" />
                      Sync Direction &amp; Safety Mode (for Sync Now &amp; Auto-Sync)
                    </div>
                    <span className="text-[10px] text-zinc-400">
                      Pre-push <code className="text-zinc-300">manifest.backup</code> &amp; &gt;5 bulk-delete guardrail active
                    </span>
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                    <button
                      type="button"
                      onClick={() => {
                        const updated = { ...config, syncMode: 'pull' as SyncMode };
                        setConfig(updated);
                        onUpdateSyncConfig(updated);
                      }}
                      className={`text-left p-2.5 rounded-lg border transition space-y-1 ${
                        activeSyncMode === 'pull'
                          ? 'bg-cyan-600/15 border-cyan-500 text-white'
                          : 'bg-zinc-900/70 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                      }`}
                    >
                      <div className="font-semibold text-[11px] flex items-center justify-between gap-1">
                        <span className="flex items-center gap-1.5">
                          <ArrowDownLeft size={13} className="text-amber-400 shrink-0" />
                          Pull Drive → Local
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300 text-[9px] font-semibold">
                          Safe Default
                        </span>
                      </div>
                      <p className="text-[10px] text-zinc-400 leading-snug">
                        Manual restore only. Downloads cloud notes into local IndexedDB without modifying Drive or running on an auto-timer.
                      </p>
                    </button>

                    <button
                      type="button"
                      onClick={() => {
                        const updated = { ...config, syncMode: 'push' as SyncMode };
                        setConfig(updated);
                        onUpdateSyncConfig(updated);
                      }}
                      className={`text-left p-2.5 rounded-lg border transition space-y-1 ${
                        activeSyncMode === 'push'
                          ? 'bg-cyan-600/15 border-cyan-500 text-white'
                          : 'bg-zinc-900/70 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                      }`}
                    >
                      <div className="font-semibold text-[11px] flex items-center gap-1.5">
                        <ArrowUpRight size={13} className="text-emerald-400 shrink-0" />
                        Push Local → Drive
                      </div>
                      <p className="text-[10px] text-zinc-400 leading-snug">
                        Mirrors local changes outward on manual click or 5–15 min schedule. Snapshots <code className="text-zinc-300">manifest.backup</code> first &amp; confirms deletes.
                      </p>
                    </button>
                  </div>
                </div>

                {/* User-Configurable Scheduled Auto-Push Cadence & Delta Uploads */}
                <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-white flex items-center gap-1.5">
                      <Clock size={15} className="text-cyan-400" />
                      Scheduled Auto-Push Interval
                    </div>
                    <AutoSyncCountdown
                      nextAutoSyncAt={nextAutoSyncAt}
                      intervalMinutes={effectiveInterval}
                      syncPaused={syncPaused}
                      isConfigured={targetConfigured}
                      syncMode={activeSyncMode}
                    />
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                    {ALLOWED_AUTO_SYNC_INTERVALS.map(minutes => {
                      const isSelected = effectiveInterval === minutes;
                      const label =
                        minutes === 0
                          ? 'Manual Only'
                          : minutes === 10
                          ? 'Every 10 min'
                          : `Every ${minutes} min`;
                      return (
                        <button
                          key={minutes}
                          type="button"
                          onClick={() => {
                            const updated: SyncConfig = {
                              ...config,
                              autoSync: minutes > 0,
                              syncIntervalMinutes: minutes,
                            };
                            setConfig(updated);
                            onUpdateSyncConfig(updated);
                          }}
                          className={`px-2.5 py-2 rounded-lg border text-[11px] font-medium transition flex items-center justify-between gap-1 ${
                            isSelected
                              ? 'bg-cyan-600/15 border-cyan-500 text-white'
                              : 'bg-zinc-900/70 border-zinc-800 text-zinc-300 hover:border-zinc-700'
                          }`}
                        >
                          <span>{label}</span>
                          {minutes === 10 && (
                            <span className="px-1.5 py-0.5 rounded bg-zinc-800 text-[9px] text-cyan-300 font-semibold">
                              Default
                            </span>
                          )}
                        </button>
                      );
                    })}
                  </div>
                  <p className="text-[10px] text-zinc-400">
                    Scheduled timers run only in <code className="text-zinc-300">Push Local → Drive</code> mode (and pause when hidden to tray). Delta uploads compare <code className="text-zinc-300">rev</code> &amp; <code className="text-zinc-300">updatedAt</code>, and empty local vaults never delete Drive files.
                  </p>
                </div>

                {/* Customizable Root Backup Folder + Isolated Profile Subfolder */}
                <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="font-semibold text-white flex items-center gap-1.5">
                      <Folder size={15} className="text-cyan-400" />
                      Remote Backup Folder &amp; Profile Isolation
                    </div>
                    {activeProfile && (
                      <span className="text-[10px] px-2 py-0.5 rounded-full bg-zinc-900 border border-zinc-700 text-zinc-300">
                        Vault: <strong className="text-white">{activeProfile.name}</strong>
                      </span>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 items-end">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-zinc-300">
                        Root Backup Folder Name
                      </label>
                      <input
                        type="text"
                        placeholder={DEFAULT_ROOT_BACKUP_FOLDER}
                        value={config.rootBackupFolder ?? DEFAULT_ROOT_BACKUP_FOLDER}
                        onChange={e =>
                          setConfig({
                            ...config,
                            rootBackupFolder: e.target.value,
                            driveBackupFolderId: undefined,
                            driveBackupProfileKey: undefined,
                          })
                        }
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-2.5 py-1.5 text-white font-mono text-[11px] focus:outline-none focus:border-cyan-500"
                      />
                    </div>
                    <div className="bg-zinc-900/90 border border-zinc-800 rounded-lg px-3 py-2 space-y-0.5">
                      <div className="text-[10px] uppercase tracking-wider text-zinc-500 font-semibold">
                        Active Cloud Subfolder
                      </div>
                      <div className="font-mono text-[11px] text-cyan-300 truncate" title={profileRemotePath}>
                        {profileRemotePath}/
                      </div>
                    </div>
                  </div>
                  <p className="text-[10px] text-zinc-400">
                    All queries, <code className="text-zinc-300">manifest.json</code>, notes, and attachments for this profile stay strictly isolated inside <code className="text-cyan-300">{profileRemotePath}/</code>.
                  </p>
                </div>

                <div className="space-y-2">
                  <label className="font-semibold text-white flex items-center gap-1.5">
                    <Cloud size={14} className="text-cyan-400" /> Primary Sync Provider
                  </label>
                  <select
                    value={config.target === 'none' ? 'local' : config.target}
                    onChange={e => {
                      const nextTarget = e.target.value as SyncTargetType;
                      const switchingToCloud =
                        nextTarget !== 'local' &&
                        nextTarget !== 'none' &&
                        (config.target === 'local' || config.target === 'none');
                      setConfig({
                        ...config,
                        target: nextTarget,
                        ...(switchingToCloud
                          ? {
                              syncMode: 'pull' as SyncMode,
                              autoSync: true,
                              syncIntervalMinutes:
                                normalizeSyncIntervalMinutes(config.syncIntervalMinutes, true) || 10,
                            }
                          : {}),
                      });
                      setTestStatus('idle');
                      setTestDetailMessage(null);
                      setDriveError(null);
                    }}
                    className="w-full bg-zinc-950 border border-zinc-700 rounded-lg p-2.5 text-white focus:outline-none focus:border-cyan-500"
                  >
                    <option value="gdrive">Google Drive (NoteNotes_Backup)</option>
                    <option value="onedrive">OneDrive (Microsoft Graph)</option>
                    <option value="dropbox">Dropbox (API v2)</option>
                    <option value="webdav">WebDAV / Nextcloud / ownCloud</option>
                    <option value="s3">S3-Compatible (AWS / Cloudflare R2 / Backblaze B2)</option>
                    <option value="local">Local Folder (FS Access / Electron)</option>
                    {config.target === 'firebase' && <option value="firebase">Firebase Cloud Sync</option>}
                  </select>
                </div>

                {renderProviderPanel(config.target)}

                {/* Dual-Backup / Secondary Mirror Backup Toggle */}
                <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                  <div className="flex items-center justify-between gap-3">
                    <div>
                      <div className="font-semibold text-white flex items-center gap-1.5">
                        <Layers size={15} className="text-cyan-400" /> Enable Secondary Mirror Backup
                      </div>
                      <p className="text-[11px] text-zinc-400 mt-0.5">
                        Back up your vault to two targets simultaneously (e.g., Google Drive + Local Folder or OneDrive).
                      </p>
                    </div>
                    <ToggleSwitch
                      checked={Boolean(config.secondaryMirrorEnabled)}
                      onChange={next => {
                        const defaultMirror: SyncTargetType =
                          config.target === 'local' ? 'gdrive' : 'local';
                        const updated: SyncConfig = {
                          ...config,
                          secondaryMirrorEnabled: next,
                          secondaryTarget:
                            config.secondaryTarget && config.secondaryTarget !== 'none'
                              ? config.secondaryTarget
                              : defaultMirror,
                        };
                        setConfig(updated);
                        setTestStatus('idle');
                        setTestDetailMessage(null);
                      }}
                      ariaLabel="Enable Secondary Mirror Backup"
                    />
                  </div>

                  {config.secondaryMirrorEnabled && (
                    <div className="pt-2 border-t border-zinc-800/80 space-y-3">
                      <div className="space-y-1.5">
                        <label className="text-[11px] font-medium text-zinc-300">
                          Secondary Mirror Target
                        </label>
                        <select
                          value={secondaryTarget}
                          onChange={e => {
                            setConfig({ ...config, secondaryTarget: e.target.value as SyncTargetType });
                            setTestStatus('idle');
                            setTestDetailMessage(null);
                          }}
                          className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white focus:outline-none focus:border-cyan-500"
                        >
                          <option value="local">Local Folder (FS Access / Electron)</option>
                          <option value="gdrive">Google Drive (NoteNotes_Backup)</option>
                          <option value="onedrive">OneDrive (Microsoft Graph)</option>
                          <option value="dropbox">Dropbox (API v2)</option>
                          <option value="webdav">WebDAV / Nextcloud / ownCloud</option>
                          <option value="s3">S3-Compatible (AWS / Cloudflare R2 / Backblaze B2)</option>
                        </select>
                        {secondaryTarget === config.target && (
                          <p className="text-[11px] text-amber-400">
                            Choose a different target from your primary provider to mirror backups across two locations.
                          </p>
                        )}
                      </div>

                      {showSecondaryConfig && (
                        <div className="space-y-2">
                          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-400">
                            Secondary Mirror Target Settings
                          </div>
                          {renderProviderPanel(secondaryTarget, true)}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </div>
            );
          })()}

          {/* Manual Import Folder Panel (Any My Drive / Shared Folder or Specific .md Files) */}
          {activeTab === 'import' && (
            <div className="space-y-4">
              {!currentUser && !hasFullDriveToken && !hasDriveToken && (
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
              {currentUser && isTokenExpiredState && !hasFullDriveToken && (
                <div className="bg-amber-950/35 p-3.5 rounded-xl border border-amber-500/40 flex flex-wrap items-center justify-between gap-2">
                  <span className="text-amber-200 flex items-center gap-2">
                    <AlertCircle size={15} className="text-amber-400 shrink-0" />
                    {GDRIVE_EXPIRED_MESSAGE}
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleRefreshDriveSession('full')}
                    disabled={isGoogleAuthBusy}
                    className="bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white px-3.5 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                  >
                    <RefreshCw size={12} className={isGoogleAuthBusy ? 'animate-spin' : ''} />
                    Reconnect Google Drive
                  </button>
                </div>
              )}
              <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-semibold text-white flex items-center gap-1.5">
                      <FolderSearch size={15} className="text-cyan-400" /> Import Any Google Drive Folder or .md Files
                    </span>
                    <p className="text-[11px] text-zinc-400 mt-0.5">
                      Browse <strong className="text-zinc-200">My Drive</strong> or <strong className="text-zinc-200">Shared with me</strong>, filter folders as you type, or select specific <code className="text-cyan-300">.md</code> files to import.
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    {currentUser && !hasDriveToken && !hasFullDriveToken && (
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

                {/* Location Switcher & Live Folder Filter */}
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
                  <div className="relative flex-1 min-w-[190px]">
                    <Search size={12} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-zinc-500" />
                    <input
                      type="text"
                      placeholder="Filter Drive folders as you type..."
                      value={folderSearchQuery}
                      onChange={(e) => setFolderSearchQuery(e.target.value)}
                      className="w-full bg-zinc-900 border border-zinc-800 rounded-lg pl-7 pr-7 py-1.5 text-[11px] text-white placeholder:text-zinc-500 focus:outline-none focus:border-cyan-500"
                    />
                    {searchingAllFolders ? (
                      <RefreshCw size={11} className="absolute right-2.5 top-1/2 -translate-y-1/2 text-cyan-400 animate-spin" />
                    ) : folderSearchQuery ? (
                      <button
                        type="button"
                        onClick={() => {
                          setFolderSearchQuery('');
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
                {(visibleDriveFolders.length > 0 || driveFiles.length > 0) && (
                  <div className="max-h-56 overflow-y-auto divide-y divide-zinc-800/60 border border-zinc-800 rounded-lg bg-zinc-900/60">
                    {visibleDriveFolders.map((folder) => {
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
                          value={
                            customDestNotebook === '' || availableNotebooks.includes(customDestNotebook)
                              ? customDestNotebook
                              : '__new__'
                          }
                          onChange={(e) => {
                            if (e.target.value !== '__new__') setCustomDestNotebook(e.target.value);
                          }}
                          className="bg-zinc-950 border border-zinc-700 rounded px-2 py-1 text-[11px] text-white"
                        >
                          <option value="">All Notes (Uncategorized)</option>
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
                      onClick={handleScanAndImport}
                      disabled={isSyncing}
                      className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3.5 py-2 rounded-lg font-medium flex items-center gap-1.5 transition"
                    >
                      <Download size={14} /> Import &ldquo;{selectedImportFolder.name}&rdquo; (.md)
                    </button>
                  </div>
                </div>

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
          {activeTab === 'cloud' && (
            <div className="flex flex-wrap items-center gap-3">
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
                  <CheckCircle2 size={15} /> {testDetailMessage || 'Connection successful!'}
                </span>
              )}
              {testStatus === 'failed' && (
                <span className="flex items-center gap-1 text-red-400 font-medium">
                  <AlertCircle size={15} /> {testDetailMessage || 'Connection failed. Check credentials or token.'}
                </span>
              )}
            </div>
          )}

          {/* E2EE Section (Always visible in Cloud & Backup and Security tabs) */}
          {(activeTab === 'cloud' || activeTab === 'security') && (
          <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
            <div className="flex items-center justify-between gap-3">
              <div className="flex items-center gap-2 font-semibold text-white">
                <Lock size={15} className="text-cyan-400" /> End-to-End Encryption (E2EE)
              </div>
              <ToggleSwitch
                checked={config.e2eeEnabled}
                onChange={next => setConfig({ ...config, e2eeEnabled: next })}
                ariaLabel="Enable End-to-End Encryption"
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
          )}

          {/* Automatic Duplicate Prevention & Auto-Clean */}
          {activeTab === 'security' && (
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

            <div className="flex items-center justify-between gap-3 pt-1">
              <div>
                <div className="font-medium text-zinc-200">Auto-Clean Duplicates</div>
                <div className="text-zinc-400">
                  Skip identical SHA-256 notes and automatically keep newest copy during imports & cloud sync
                </div>
              </div>
              <ToggleSwitch
                checked={editorPrefs.autoCleanDuplicates}
                onChange={next => onUpdateEditorPrefs({ ...editorPrefs, autoCleanDuplicates: next })}
                ariaLabel="Auto-Clean Duplicates"
              />
            </div>

            <div className="flex items-center justify-between gap-3 pt-2.5 border-t border-zinc-800/80">
              <div>
                <div className="font-medium text-zinc-200">Auto-Cleanup Duplicate Trash</div>
                <div className="text-zinc-400">
                  Save snapshot to Version History and permanently delete older duplicate copies instead of keeping in Trash
                </div>
              </div>
              <ToggleSwitch
                checked={editorPrefs.autoCleanupDuplicateTrash}
                onChange={next =>
                  onUpdateEditorPrefs({ ...editorPrefs, autoCleanupDuplicateTrash: next })
                }
                ariaLabel="Auto-Cleanup Duplicate Trash"
              />
            </div>
          </div>
          )}

          {/* Safe Vault Reset & Fresh Import Wizard */}
          {activeTab === 'security' && onSafeResetVault && (
            <div className="bg-zinc-950/60 p-4 rounded-xl border border-amber-500/30 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 font-semibold text-white">
                  <RotateCcw size={15} className="text-amber-400" />
                  Safe Vault Reset &amp; Fresh Import Wizard
                </div>
                {!showSafeResetConfirm && (
                  <button
                    type="button"
                    onClick={() => setShowSafeResetConfirm(true)}
                    disabled={isSyncing || isResettingVault}
                    className="bg-amber-600/20 hover:bg-amber-600/30 border border-amber-500/40 text-amber-200 px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                  >
                    <RotateCcw size={13} /> Reset &amp; Re-Import
                  </button>
                )}
              </div>
              <p className="text-zinc-400 leading-relaxed">
                Cleanly start over on this vault without risking cloud data: (1) pauses background sync, (2) downloads an emergency <code className="text-cyan-300">.zip</code> backup, and (3) clears local IndexedDB before launching the Universal Importer.
              </p>
              {showSafeResetConfirm && (
                <div className="bg-zinc-900 border border-amber-500/40 rounded-lg p-3 space-y-2.5">
                  <div className="text-amber-200 font-medium">
                    Confirm Safe Reset for &ldquo;{currentProfile.name}&rdquo; ({notes.filter(n => !n.trash).length} active local notes)?
                  </div>
                  <div className="flex items-center justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => setShowSafeResetConfirm(false)}
                      disabled={isResettingVault}
                      className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 transition"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={isResettingVault}
                      onClick={async () => {
                        setIsResettingVault(true);
                        try {
                          await onSafeResetVault();
                          setShowSafeResetConfirm(false);
                          if (onOpenImportTab) {
                            onOpenImportTab();
                          } else {
                            onClose();
                            onOpenImportAppsModal?.();
                          }
                        } finally {
                          setIsResettingVault(false);
                        }
                      }}
                      className="px-3.5 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 transition"
                    >
                      {isResettingVault ? <RefreshCw size={13} className="animate-spin" /> : <RotateCcw size={13} />}
                      {isResettingVault ? 'Backing up & resetting...' : 'Pause Sync, Export ZIP & Reset'}
                    </button>
                  </div>
                </div>
              )}
            </div>
          )}
    </div>
  );

  const actionFooter = (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <button
        type="button"
        onClick={() => {
          onUpdateSyncConfig(config);
          onTriggerSync();
        }}
        disabled={isSyncing}
        className="bg-zinc-800 hover:bg-zinc-700 text-white px-4 py-2 rounded-lg text-xs font-medium flex items-center gap-2 transition"
      >
        <RefreshCw size={14} className={isSyncing ? 'animate-spin text-cyan-400' : ''} />
        {isSyncing
          ? `Syncing (${syncProgress.percentage}%)`
          : `Sync Now (${getEffectiveSyncMode(config) === 'push' ? 'Push' : 'Pull'})`}
      </button>
      <div className="flex items-center gap-2">
        {savedFeedback && (
          <span className="flex items-center gap-1 text-emerald-400 text-xs font-medium">
            <CheckCircle2 size={14} /> Sync settings saved
          </span>
        )}
        {!embedded && (
          <button type="button" onClick={onClose} className="px-4 py-2 hover:bg-zinc-800 rounded-lg text-zinc-400">
            Cancel
          </button>
        )}
        <button
          type="button"
          onClick={handleSave}
          className="bg-sky-500 hover:bg-sky-400 text-zinc-950 px-4 py-2 rounded-lg text-xs font-semibold transition"
        >
          Save Sync Settings
        </button>
      </div>
    </div>
  );

  if (embedded) {
    return (
      <div className="space-y-5">
        {innerContent}
        <div className="pt-4 border-t border-zinc-800">{actionFooter}</div>
      </div>
    );
  }

  return (
    <div className="fixed inset-0 bg-black/70 backdrop-blur-sm z-50 flex items-center justify-center p-4">
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
          <div className="flex items-center gap-2 font-bold text-white">
            <Settings size={18} className="text-cyan-400" />
            <span>Sync, Cloud Providers &amp; E2EE Settings</span>
          </div>
          <button onClick={onClose} className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white">
            <X size={18} />
          </button>
        </div>

        <div className="px-4 py-2.5 border-b border-zinc-800 bg-zinc-950/40">{subTabsBar}</div>

        <div className="flex-1 overflow-y-auto p-6">{innerContent}</div>

        <div className="p-4 border-t border-zinc-800 bg-zinc-900/80">{actionFooter}</div>
      </div>
    </div>
  );
};
