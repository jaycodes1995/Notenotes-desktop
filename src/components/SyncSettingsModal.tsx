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
  CopyCheck,
  Users,
  HardDrive,
  KeyRound,
  Layers,
  Eye,
  EyeOff,
  Trash2,
  PauseCircle,
  ShieldAlert,
  ArrowUpRight,
  ArrowDownLeft,
  Clock,
  ExternalLink,
  FileJson,
  HelpCircle,
  Zap,
} from 'lucide-react';
import { User } from 'firebase/auth';
import {
  CloudDirectoryImportSummary,
  DriveBackupStatus,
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
  resolveBackupRootFolderName,
  resolveProfileRemoteBasePath,
} from '../services/profileManager';
import {
  ALLOWED_AUTO_SYNC_INTERVALS,
  getEffectiveSyncMode,
  isSyncTargetConfigured,
  normalizeSyncIntervalMinutes,
} from '../services/sync/syncGuardrails';
import { AutoSyncCountdown } from './AutoSyncCountdown';
import {
  DriveBrowseFile,
  ensureProfileDriveBackupFolder,
  googleDriveAdapter,
  isDriveAuthExpiredError,
} from '../services/sync/adapters/googleDriveAdapter';
import { oneDriveAdapter } from '../services/sync/adapters/oneDriveAdapter';
import { dropboxAdapter } from '../services/sync/adapters/dropboxAdapter';
import { webdavAdapter } from '../services/sync/adapters/webdavAdapter';
import { s3Adapter } from '../services/sync/adapters/s3Adapter';
import { localFolderAdapter } from '../services/sync/adapters/localFolderAdapter';
import { firebaseAdapter } from '../services/sync/adapters/firebaseAdapter';
import {
  GDRIVE_EXPIRED_MESSAGE,
  signInWithGoogleOfflineOAuth,
  signInWithGoogleQuickFirebase,
  reconnectGoogleDriveSession,
  signOutFirebase,
  subscribeToAuthState,
  subscribeToDriveAuthChanges,
  getCurrentUser,
  getGoogleDriveAccessToken,
  getGoogleDriveAccountEmail,
  getGoogleDriveTokenScope,
  hasGoogleDriveSession,
  fetchGoogleDriveToken,
  isGoogleDriveTokenExpired,
} from '../services/auth/firebaseAuth';
import {
  clearPersistedOAuthToken,
  clearStoredGoogleClientSecretAndRefreshToken,
  DEFAULT_DROPBOX_APP_KEY,
  DROPBOX_ELECTRON_REDIRECT_URI,
  ensureFreshDropboxAccessToken,
  extractOAuthTokenFromInput,
  getExpectedWebRedirectUri,
  getGoogleDesktopClientSecret,
  getPersistedOAuthRecord,
  getPersistedOAuthToken,
  getSavedGoogleClientIdOverride,
  getSavedGoogleClientSecretOverride,
  getValidGoogleAccessToken,
  GOOGLE_DESKTOP_CLIENT_ID,
  GOOGLE_ELECTRON_REDIRECT_URI,
  hasBuiltInGoogleDesktopSecret,
  hasGoogleRefreshSession,
  hydrateDropboxSessionFromSafeStorage,
  hydrateGoogleSessionFromSafeStorage,
  launchDirectOAuthFlow,
  OAuthSyncProvider,
  parseGoogleInstalledClientJson,
  savePersistedOAuthToken,
  setSavedGoogleClientIdOverride,
  setSavedGoogleClientSecretOverride,
  signInWithDropbox,
} from '../services/auth/directOAuth';
import { ToggleSwitch } from './ToggleSwitch';

interface SyncSettingsModalProps {
  isOpen: boolean;
  onClose: () => void;
  activeProfile?: VaultProfile;
  syncConfig: SyncConfig;
  onUpdateSyncConfig: (config: SyncConfig) => void;
  onTriggerSync: (options?: { bypassPullConfirm?: boolean }) => void;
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
  editorPrefs: EditorPreferences;
  onUpdateEditorPrefs: (next: EditorPreferences) => void;
  onCleanDuplicatesNow: () => Promise<{ removedCount: number; trashedCount: number; deletedCount: number }>;
  onCreateDatedSnapshot?: (tokenOverride?: string) => Promise<{ snapshotFolderName: string; backedUpCount: number; failedCount: number }>;
  syncPaused?: boolean;
  onToggleSyncPaused?: () => void;
  driveSessionExpired?: boolean;
  onReconnectGoogleDrive?: () => Promise<void>;
  nextAutoSyncAt?: number | null;
  embedded?: boolean;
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
  onScanGoogleDrive: _onScanGoogleDrive,
  onImportCloudDirectory,
  onImportSpecificDriveFiles: _onImportSpecificDriveFiles,
  notebooks: _notebooks = [],
  isSyncing,
  syncProgress,
  onUpdateSyncProgress: _onUpdateSyncProgress,
  notes: _notes,
  onImportNotes: _onImportNotes,
  editorPrefs,
  onUpdateEditorPrefs,
  onCleanDuplicatesNow,
  onCreateDatedSnapshot,
  syncPaused = false,
  onToggleSyncPaused,
  driveSessionExpired = false,
  onReconnectGoogleDrive,
  nextAutoSyncAt = null,
  embedded = false,
}) => {
  const activeProfileId = activeProfile?.id;
  const [config, setConfig] = useState<SyncConfig>(syncConfig);
  const [testStatus, setTestStatus] = useState<'idle' | 'testing' | 'success' | 'failed'>('idle');
  const [currentUser, setCurrentUser] = useState<User | null>(getCurrentUser());
  const [driveAccountEmail, setDriveAccountEmail] = useState<string | null>(() =>
    getGoogleDriveAccountEmail(activeProfileId)
  );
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
  const [driveError, setDriveError] = useState<string | null>(null);
  const [importSummary, setImportSummary] = useState<string | null>(null);
  const [importDetails, setImportDetails] = useState<CloudDirectoryImportSummary | null>(null);
  const [isCleaningDups, setIsCleaningDups] = useState<boolean>(false);
  const [activeTab, setActiveTab] = useState<'cloud' | 'security'>('cloud');
  const [oauthLoadingProvider, setOauthLoadingProvider] = useState<OAuthSyncProvider | null>(null);
  const [revealTokenFor, setRevealTokenFor] = useState<Partial<Record<OAuthSyncProvider, boolean>>>({});
  const [customGoogleClientId, setCustomGoogleClientId] = useState<string>(
    () => getSavedGoogleClientIdOverride() || GOOGLE_DESKTOP_CLIENT_ID
  );
  const [customGoogleClientSecret, setCustomGoogleClientSecret] = useState<string>(() =>
    getSavedGoogleClientSecretOverride()
  );
  const [revealGoogleClientSecret, setRevealGoogleClientSecret] = useState<boolean>(false);
  const [clientJsonFeedback, setClientJsonFeedback] = useState<string | null>(null);
  const [isOfflineGoogleAuthBusy, setIsOfflineGoogleAuthBusy] = useState<boolean>(false);
  const [confirmPullPending, setConfirmPullPending] = useState<boolean>(false);
  const googleClientJsonInputRef = React.useRef<HTMLInputElement | null>(null);
  const [oneDriveImportPath, setOneDriveImportPath] = useState<string>('NoteNotes');
  const [dropboxImportPath, setDropboxImportPath] = useState<string>('');
  const [testDetailMessage, setTestDetailMessage] = useState<string | null>(null);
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
      setHasDriveToken(
        Boolean(getGoogleDriveAccessToken('backup', activeProfileId) || hasGoogleRefreshSession(activeProfileId))
      );
      setHasFullDriveToken(getGoogleDriveTokenScope(activeProfileId) === 'full');
      setIsTokenExpiredState(driveSessionExpired || isGoogleDriveTokenExpired(activeProfileId));
      setDriveAccountEmail(getGoogleDriveAccountEmail(activeProfileId));
      setHasGoogleSessionState(hasGoogleDriveSession(activeProfileId));
      const dRec = getPersistedOAuthRecord('dropbox', activeProfileId);
      setDropboxAccount(
        dRec?.accountName || dRec?.accountEmail
          ? { accountName: dRec.accountName, accountEmail: dRec.accountEmail }
          : null
      );
    };

    if (isOpen) {
      setCustomGoogleClientId(getSavedGoogleClientIdOverride() || GOOGLE_DESKTOP_CLIENT_ID);
      setCustomGoogleClientSecret(getSavedGoogleClientSecretOverride());
      syncLocalAuthState();
      void hydrateGoogleSessionFromSafeStorage(activeProfileId).then(hydrated => {
        if (cancelled || !hydrated) return;
        if (hydrated.hasRefreshToken) {
          void getValidGoogleAccessToken({ profileId: activeProfileId }).catch(() => null);
        }
        syncLocalAuthState();
      });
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

  if (!embedded && !isOpen) return null;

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

    let refreshedGoogleToken: string | null = null;
    if (target === 'gdrive') {
      try {
        refreshedGoogleToken = await getValidGoogleAccessToken({
          profileId: activeProfileId,
          fallbackToken: cfgToTest.gdriveAccessToken,
        });
      } catch {
        refreshedGoogleToken = null;
      }
    }

    const withTokens: SyncConfig = {
      ...cfgToTest,
      rootBackupFolder: resolveBackupRootFolderName(cfgToTest),
      profileSlug: activeProfileSlug,
      gdriveAccessToken:
        refreshedGoogleToken?.trim() ||
        getGoogleDriveAccessToken('backup', activeProfileId) ||
        undefined,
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

  const handleQuickGoogleSignIn = async (scopeMode: 'backup' | 'full' = 'backup') => {
    setDriveError(null);
    setClientJsonFeedback(null);
    setIsGoogleAuthBusy(true);
    try {
      const session = await signInWithGoogleQuickFirebase(scopeMode, activeProfileId, true);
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
      setTestDetailMessage(`Quick Firebase Session connected to ${profileRemotePath}/`);
    } catch (err) {
      const exactMessage =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
          ? err
          : (err as { message?: string } | null)?.message || String(err);
      setDriveError(exactMessage || 'Quick Google Sign-In failed.');
      setTestStatus('failed');
    } finally {
      setIsGoogleAuthBusy(false);
    }
  };

  const handleOfflineGoogleSignIn = async (scopeMode: 'backup' | 'full' = 'backup') => {
    setDriveError(null);
    setClientJsonFeedback(null);
    setIsOfflineGoogleAuthBusy(true);
    setIsGoogleAuthBusy(true);
    try {
      const session = await signInWithGoogleOfflineOAuth(scopeMode, activeProfileId);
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
      setTestDetailMessage(`Offline Auto-Refresh Session connected to ${profileRemotePath}/`);
    } catch (err) {
      const exactMessage =
        err instanceof Error
          ? err.message
          : typeof err === 'string'
          ? err
          : (err as { message?: string } | null)?.message || String(err);
      setDriveError(exactMessage || 'Offline Google OAuth2 Sign-In failed.');
      setTestStatus('failed');
    } finally {
      setIsOfflineGoogleAuthBusy(false);
      setIsGoogleAuthBusy(false);
    }
  };

  const handleGoogleClientJsonFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setDriveError(null);
    setClientJsonFeedback(null);
    try {
      const text = await file.text();
      const { clientId, clientSecret } = parseGoogleInstalledClientJson(text);
      setCustomGoogleClientId(clientId);
      setCustomGoogleClientSecret(clientSecret);
      setSavedGoogleClientIdOverride(clientId);
      setSavedGoogleClientSecretOverride(clientSecret);
      setClientJsonFeedback(`Loaded credentials from ${file.name}. Click "Sign in for Permanent Offline Sync" below.`);
    } catch (err) {
      setDriveError(
        err instanceof Error ? err.message : 'Could not parse Google client_secret JSON file.'
      );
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
    setDriveAccountEmail(null);
    setHasGoogleSessionState(false);
    setHasDriveToken(false);
    setHasFullDriveToken(false);
    setIsTokenExpiredState(false);
    setTestStatus('idle');
    setTestDetailMessage(null);
    const updated: SyncConfig = { ...config, gdriveAccessToken: undefined };
    setConfig(updated);
    onUpdateSyncConfig(updated);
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
                    <div>
                      <div className="font-semibold text-white mb-1 flex items-center gap-1.5">
                        <HardDrive size={15} className="text-cyan-400" />
                        {isSecondarySection ? 'Mirror: Local Folder Sync' : 'Local Folder Sync'}
                      </div>
                      <p className="text-zinc-400">
                        Configure a local folder sync label or directory path for local vault mirroring. Portable <code className="text-cyan-300">.zip</code> vault exports &amp; restores live in <strong>Import &amp; Export</strong>.
                      </p>
                    </div>
                    <div className="space-y-1">
                      <label className="font-medium text-zinc-300">Local Sync Label / Folder Path</label>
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
                const isDriveSignedIn = Boolean(
                  currentUser || hasGoogleSessionState || hasDriveToken
                );
                const hasPermanentRefreshSession = hasGoogleRefreshSession(activeProfileId);
                const activeDesktopClientId =
                  customGoogleClientId.trim() || GOOGLE_DESKTOP_CLIENT_ID;
                const hasDesktopSecretConfigured = Boolean(
                  customGoogleClientSecret.trim() ||
                    getGoogleDesktopClientSecret(activeDesktopClientId)
                );
                const resolvedDriveEmail =
                  currentUser?.email || driveAccountEmail || 'Google Account';
                const showExpiredReconnect =
                  isDriveSignedIn && (isTokenExpiredState || !hasDriveToken);
                return (
                  <div className="space-y-4">
                    {/* Shared Connection Status Banner */}
                    {isDriveSignedIn && !showExpiredReconnect && (
                      <div className="text-emerald-400 flex flex-wrap items-center justify-between gap-2 bg-emerald-500/10 p-3 rounded-xl border border-emerald-500/20 text-xs">
                        <span className="flex items-center gap-2">
                          <CheckCircle2 size={15} className="shrink-0" />
                          <span>
                            Signed in as <strong>{resolvedDriveEmail}</strong> — Connected to{' '}
                            <code className="font-mono text-cyan-300">{profileRemotePath}/</code>
                          </span>
                        </span>
                        <div className="flex items-center gap-2">
                          <span className="text-[11px] text-emerald-300/90 font-medium">
                            {hasPermanentRefreshSession
                              ? 'Permanent Offline Auto-Refresh'
                              : '1-Hour Firebase Session'}{' '}
                            · {hasFullDriveToken ? 'Full Drive + Backup' : 'Backup Ready'}
                          </span>
                          <button
                            type="button"
                            onClick={() => void handleRefreshDriveSession('backup')}
                            disabled={isGoogleAuthBusy}
                            className="bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 px-2.5 py-1 rounded-lg font-medium flex items-center gap-1 transition"
                          >
                            <RefreshCw size={12} className={isGoogleAuthBusy ? 'animate-spin text-cyan-400' : 'text-cyan-400'} />
                            Refresh
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSignOut()}
                            className="bg-red-500/20 text-red-400 hover:bg-red-500/30 px-2.5 py-1 rounded-lg flex items-center gap-1 transition"
                          >
                            <LogOut size={12} /> Sign Out
                          </button>
                        </div>
                      </div>
                    )}

                    {showExpiredReconnect && (
                      <div className="bg-amber-500/10 border border-amber-500/30 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="flex items-start gap-2 text-amber-200">
                          <AlertCircle size={15} className="text-amber-400 shrink-0 mt-0.5" />
                          <div>
                            <div className="font-medium">
                              {GDRIVE_EXPIRED_MESSAGE}
                            </div>
                            <div className="text-[11px] text-amber-300/80 mt-0.5">
                              Signed in as <strong>{resolvedDriveEmail}</strong> · Local notes are completely untouched.
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => void handleRefreshDriveSession('backup')}
                            disabled={isGoogleAuthBusy}
                            className="bg-amber-500 hover:bg-amber-400 disabled:opacity-50 text-zinc-950 font-semibold px-3.5 py-1.5 rounded-lg flex items-center gap-1.5 transition shrink-0"
                          >
                            <RefreshCw size={13} className={isGoogleAuthBusy ? 'animate-spin' : ''} />
                            Reconnect Google Drive
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleSignOut()}
                            className="bg-zinc-800 hover:bg-zinc-700 text-zinc-300 px-2.5 py-1.5 rounded-lg flex items-center gap-1 transition"
                          >
                            <LogOut size={12} /> Sign Out
                          </button>
                        </div>
                      </div>
                    )}

                    {/* Google Sign-In Cards (hidden once that sign-in mode is already connected) */}
                    {(!isDriveSignedIn || !hasPermanentRefreshSession) && (
                      <div
                        className={`grid grid-cols-1 ${
                          !isDriveSignedIn ? 'md:grid-cols-2' : ''
                        } gap-3`}
                      >
                        {/* Primary Option: Quick Sign-In with Google (Firebase, Zero Setup) */}
                        {!isDriveSignedIn && (
                          <div className="bg-zinc-950/60 p-4 rounded-xl border border-cyan-500/30 flex flex-col justify-between gap-3">
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-white flex items-center gap-1.5">
                                  <Zap size={15} className="text-cyan-400" />
                                  Quick Sign-In (Zero Setup)
                                </span>
                                <span className="text-[10px] px-2 py-0.5 rounded bg-cyan-500/15 border border-cyan-500/30 text-cyan-300 font-medium">
                                  Recommended
                                </span>
                              </div>
                              <p className="text-[11px] text-zinc-400 leading-relaxed">
                                Instant Google Sign-In via Firebase Auth (<code className="text-cyan-300">drive.file</code> scope) to <strong className="text-zinc-200">{profileRemotePath}/</strong>. Works in Web &amp; Windows <code className="text-zinc-300">.exe</code> with <strong className="text-zinc-200">zero Client Secret</strong> needed (1-hour session; click Reconnect when prompted).
                              </p>
                            </div>

                            <button
                              type="button"
                              onClick={() => void handleQuickGoogleSignIn('backup')}
                              disabled={isGoogleAuthBusy}
                              className="w-full bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-4 py-2.5 rounded-lg font-semibold flex items-center justify-center gap-2 transition"
                            >
                              {isGoogleAuthBusy && !isOfflineGoogleAuthBusy ? (
                                <RefreshCw size={14} className="animate-spin" />
                              ) : (
                                <UserCheck size={14} />
                              )}
                              Sign in with Google (Quick / 1-Hour Session)
                            </button>
                          </div>
                        )}

                        {/* Secondary Option: Offline Auto-Refresh (Permanent Session) */}
                        {!hasPermanentRefreshSession && (
                          <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 flex flex-col justify-between gap-3">
                            <div className="space-y-1.5">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-white flex items-center gap-1.5">
                                  <KeyRound size={15} className="text-emerald-400" />
                                  {isDriveSignedIn
                                    ? 'Upgrade to Offline Auto-Refresh (Permanent)'
                                    : 'Offline Auto-Refresh (Permanent)'}
                                </span>
                                <span
                                  className={`text-[10px] px-2 py-0.5 rounded border font-medium ${
                                    customGoogleClientSecret.trim()
                                      ? 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                                      : hasBuiltInGoogleDesktopSecret()
                                      ? 'bg-cyan-500/10 border-cyan-500/30 text-cyan-300'
                                      : 'bg-zinc-900 border-zinc-700 text-zinc-400'
                                  }`}
                                >
                                  {customGoogleClientSecret.trim()
                                    ? 'Custom Secret Saved'
                                    : hasBuiltInGoogleDesktopSecret()
                                    ? 'Built-in Secret'
                                    : 'Custom Key Needed'}
                                </span>
                              </div>
                              <p className="text-[11px] text-zinc-400 leading-relaxed">
                                Uses <code className="text-zinc-300">{GOOGLE_ELECTRON_REDIRECT_URI}</code> PKCE + Electron <code className="text-zinc-300">safeStorage</code> refresh tokens so backups stay connected past 1 hour &amp; across restarts.
                              </p>
                            </div>

                            <div className="space-y-2">
                              <div className="flex items-center gap-1.5">
                                <button
                                  type="button"
                                  onClick={() => void handleOfflineGoogleSignIn('backup')}
                                  disabled={isGoogleAuthBusy}
                                  className="flex-1 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-white border border-zinc-700 px-3 py-2 rounded-lg font-semibold text-xs flex items-center justify-center gap-1.5 transition"
                                >
                                  {isOfflineGoogleAuthBusy ? (
                                    <RefreshCw size={13} className="animate-spin text-emerald-400" />
                                  ) : (
                                    <KeyRound size={13} className="text-emerald-400" />
                                  )}
                                  Sign in for Permanent Offline Sync
                                </button>
                                <input
                                  ref={googleClientJsonInputRef}
                                  type="file"
                                  accept=".json,application/json"
                                  onChange={e => void handleGoogleClientJsonFileChange(e)}
                                  className="hidden"
                                />
                                <button
                                  type="button"
                                  onClick={() => googleClientJsonInputRef.current?.click()}
                                  className="bg-zinc-900 hover:bg-zinc-800 border border-zinc-700 text-zinc-200 px-2.5 py-2 rounded-lg text-[11px] font-medium flex items-center gap-1.5 transition shrink-0"
                                  title="Load client_secret_*.json downloaded from Google Cloud Console"
                                >
                                  <FileJson size={13} className="text-cyan-400" />
                                  Load JSON
                                </button>
                              </div>
                            </div>
                          </div>
                        )}
                      </div>
                    )}

                    {clientJsonFeedback && (
                      <div className="text-[11px] text-emerald-300 bg-emerald-500/10 border border-emerald-500/25 rounded-lg px-3 py-2">
                        {clientJsonFeedback}
                      </div>
                    )}

                    {/* Offline Auto-Refresh Credentials & 5-Step Helper */}
                    <div className="bg-zinc-950/60 p-4 rounded-xl border border-zinc-800 space-y-3">
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-[11px] font-medium text-zinc-300">
                              Google Desktop OAuth Client ID
                            </label>
                            <div className="flex items-center gap-1.5">
                              <span className="text-[10px] text-zinc-500">
                                {customGoogleClientId.trim() &&
                                customGoogleClientId.trim() !== GOOGLE_DESKTOP_CLIENT_ID
                                  ? 'Custom Override'
                                  : 'Default Active'}
                              </span>
                              {customGoogleClientId.trim() &&
                                customGoogleClientId.trim() !== GOOGLE_DESKTOP_CLIENT_ID && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setCustomGoogleClientId(GOOGLE_DESKTOP_CLIENT_ID);
                                      setSavedGoogleClientIdOverride('');
                                    }}
                                    className="text-[10px] text-cyan-400 hover:text-cyan-300 font-medium"
                                    title="Revert to built-in fallback Google Client ID"
                                  >
                                    Reset
                                  </button>
                                )}
                            </div>
                          </div>
                          <input
                            type="text"
                            placeholder={GOOGLE_DESKTOP_CLIENT_ID}
                            value={customGoogleClientId}
                            onChange={e => {
                              const next = e.target.value;
                              const trimmed = next.trim();
                              setCustomGoogleClientId(next);
                              setSavedGoogleClientIdOverride(
                                trimmed === GOOGLE_DESKTOP_CLIENT_ID ? '' : next
                              );
                            }}
                            onBlur={() => {
                              if (!customGoogleClientId.trim()) {
                                setCustomGoogleClientId(GOOGLE_DESKTOP_CLIENT_ID);
                                setSavedGoogleClientIdOverride('');
                              }
                            }}
                            className="w-full bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white font-mono text-[11px] focus:outline-none focus:border-cyan-500"
                          />
                        </div>
                        <div className="space-y-1">
                          <label className="text-[11px] font-medium text-zinc-300">
                            Google Desktop Client Secret (masked)
                          </label>
                          <div className="flex items-center gap-1.5">
                            <input
                              type={revealGoogleClientSecret ? 'text' : 'password'}
                              placeholder={
                                hasDesktopSecretConfigured
                                  ? '•••••••••••• (configured)'
                                  : 'Paste Client Secret or click Load JSON above'
                              }
                              value={customGoogleClientSecret}
                              onChange={e => {
                                const next = e.target.value;
                                setCustomGoogleClientSecret(next);
                                setSavedGoogleClientSecretOverride(next);
                              }}
                              className="flex-1 bg-zinc-900 border border-zinc-700 rounded-lg p-2 text-white font-mono text-[11px] focus:outline-none focus:border-cyan-500"
                            />
                            <button
                              type="button"
                              onClick={() => setRevealGoogleClientSecret(prev => !prev)}
                              className="p-2 bg-zinc-800 hover:bg-zinc-700 rounded-lg text-zinc-300"
                              title={revealGoogleClientSecret ? 'Hide Client Secret' : 'Show Client Secret'}
                            >
                              {revealGoogleClientSecret ? <EyeOff size={13} /> : <Eye size={13} />}
                            </button>
                            {(customGoogleClientSecret.trim() || hasPermanentRefreshSession) && (
                              <button
                                type="button"
                                onClick={() => {
                                  clearStoredGoogleClientSecretAndRefreshToken(activeProfileId);
                                  setCustomGoogleClientSecret('');
                                  setHasDriveToken(
                                    Boolean(
                                      getGoogleDriveAccessToken('backup', activeProfileId) ||
                                        hasGoogleRefreshSession(activeProfileId)
                                    )
                                  );
                                  setHasFullDriveToken(
                                    getGoogleDriveTokenScope(activeProfileId) === 'full'
                                  );
                                  setIsTokenExpiredState(
                                    driveSessionExpired || isGoogleDriveTokenExpired(activeProfileId)
                                  );
                                  setHasGoogleSessionState(hasGoogleDriveSession(activeProfileId));
                                  setClientJsonFeedback(
                                    'Cleared stored Google Client Secret & Electron safeStorage refresh token. Fallback Client ID and Firebase Quick Sign-In remain intact.'
                                  );
                                }}
                                className="p-2 bg-zinc-800 hover:bg-red-500/20 rounded-lg text-zinc-400 hover:text-red-400 transition"
                                title="Clear stored Google Client Secret & safeStorage refresh token (preserves fallback Client ID and Firebase sign-in)"
                              >
                                <Trash2 size={13} />
                              </button>
                            )}
                          </div>
                        </div>
                      </div>

                      <details className="pt-2 border-t border-zinc-800/80">
                        <summary className="text-[11px] text-zinc-300 cursor-pointer hover:text-white font-medium flex items-center justify-between gap-2 select-none">
                          <span className="flex items-center gap-1.5">
                            <HelpCircle size={13} className="text-cyan-400" />
                            How to get your free Google Client ID &amp; Secret (5 steps)
                          </span>
                          <span className="text-[10px] text-zinc-500">Click to expand</span>
                        </summary>
                        <div className="mt-3 space-y-2.5 bg-zinc-900/70 border border-zinc-800 rounded-lg p-3 text-[11px] text-zinc-300">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="text-zinc-400">
                              Create your own free Desktop OAuth credentials in Google Cloud Console:
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => googleClientJsonInputRef.current?.click()}
                                className="bg-zinc-800 hover:bg-zinc-700 border border-zinc-700 text-zinc-200 px-2.5 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                              >
                                <FileJson size={12} className="text-cyan-400" />
                                Load <code className="font-mono">client_secret_*.json</code>
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  const url = 'https://console.cloud.google.com/apis/credentials';
                                  const bridge = (
                                    window as Window & {
                                      electronAPI?: { openExternal?: (u: string) => Promise<void> };
                                    }
                                  ).electronAPI;
                                  if (bridge?.openExternal) {
                                    void bridge.openExternal(url);
                                  } else {
                                    const link = document.createElement('a');
                                    link.href = url;
                                    link.target = '_blank';
                                    link.rel = 'noopener noreferrer';
                                    link.click();
                                  }
                                }}
                                className="bg-cyan-600 hover:bg-cyan-500 text-white px-2.5 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                              >
                                <ExternalLink size={12} />
                                Open Google Cloud Credentials
                              </button>
                            </div>
                          </div>
                          <ol className="list-decimal list-inside space-y-1 text-zinc-400 leading-relaxed">
                            <li>
                              Open Google Cloud Console and <strong className="text-zinc-200">create a new project</strong>.
                            </li>
                            <li>
                              Go to <strong className="text-zinc-200">APIs &amp; Services → Library</strong> and enable <strong className="text-zinc-200">Google Drive API</strong>.
                            </li>
                            <li>
                              Open <strong className="text-zinc-200">OAuth consent screen</strong>, choose <strong className="text-zinc-200">External</strong>, and add your Gmail address under <strong className="text-zinc-200">Test users</strong> while unverified.
                            </li>
                            <li>
                              Click <strong className="text-zinc-200">+ Create credentials → OAuth client ID → Desktop app</strong>.
                            </li>
                            <li>
                              Paste <strong className="text-zinc-200">both</strong> the matching <strong className="text-zinc-200">Client ID</strong> &amp; <strong className="text-zinc-200">Client Secret</strong> from that <strong className="text-zinc-200">same project</strong> above (or click <strong className="text-zinc-200">Load <code className="font-mono">client_secret_*.json</code></strong>). Never mix NoteNotes&apos; fallback Client ID with your own secret.
                            </li>
                          </ol>
                          <div className="text-[10.5px] text-zinc-400 pt-1 border-t border-zinc-800/70">
                            Want zero Google Cloud setup? Use <strong className="text-emerald-300">Google Drive for Desktop + Local Folder</strong> sync (see <strong className="text-zinc-200">Guide &amp; Workarounds</strong> in the sidebar).
                          </div>
                        </div>
                      </details>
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

                  {activeSyncMode === 'push' && effectiveInterval > 0 && (
                    <div className="bg-amber-500/10 border border-amber-500/35 rounded-lg p-3 flex flex-wrap items-center justify-between gap-2.5 text-[11px]">
                      <div className="flex items-start gap-2 text-amber-200 min-w-0 flex-1">
                        <AlertCircle size={15} className="text-amber-400 shrink-0 mt-0.5" />
                        <div>
                          <div className="font-semibold text-amber-200">
                            Scheduled Auto-Push is armed (Every {effectiveInterval} min)
                          </div>
                          <p className="text-amber-300/85 leading-snug mt-0.5">
                            Pause background sync during bulk edits, mass deletions, or folder reorganizations so half-finished changes are not pushed automatically.
                          </p>
                        </div>
                      </div>
                      {onToggleSyncPaused && !syncPaused && (
                        <button
                          type="button"
                          onClick={onToggleSyncPaused}
                          className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-200 font-semibold flex items-center gap-1.5 shrink-0 transition"
                        >
                          <PauseCircle size={13} />
                          <span>Pause Sync</span>
                        </button>
                      )}
                    </div>
                  )}

                  <div className="pt-2.5 border-t border-zinc-800/80 space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                      <div>
                        <div className="font-medium text-zinc-200">
                          Allow background sync in system tray
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          When off (default), scheduled auto-sync ticks automatically pause while NoteNotes is hidden in the system tray.
                        </div>
                      </div>
                      <ToggleSwitch
                        checked={Boolean(config.allowBackgroundSyncInTray)}
                        onChange={next => {
                          const updated: SyncConfig = {
                            ...config,
                            allowBackgroundSyncInTray: next,
                          };
                          setConfig(updated);
                          onUpdateSyncConfig(updated);
                        }}
                        ariaLabel="Allow background sync in system tray"
                      />
                    </div>

                    <div className="flex items-center justify-between gap-3 pt-2 border-t border-zinc-800/60">
                      <div>
                        <div className="font-medium text-zinc-200">
                          Reset to Manual Only after Push
                        </div>
                        <div className="text-[11px] text-zinc-400">
                          Automatically reverts Scheduled Auto-Push back to Manual Only right after a manual push finishes.
                        </div>
                      </div>
                      <ToggleSwitch
                        checked={Boolean(config.resetToManualAfterPush)}
                        onChange={next => {
                          const updated: SyncConfig = {
                            ...config,
                            resetToManualAfterPush: next,
                          };
                          setConfig(updated);
                          onUpdateSyncConfig(updated);
                        }}
                        ariaLabel="Reset to Manual Only after Push"
                      />
                    </div>
                  </div>

                  <p className="text-[10px] text-zinc-400">
                    Scheduled timers run only in <code className="text-zinc-300">Push Local → Drive</code> mode. Delta uploads compare <code className="text-zinc-300">rev</code> &amp; <code className="text-zinc-300">updatedAt</code>, and empty local vaults never delete Drive files.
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
    </div>
  );

  const actionFooter = (
    <div className="space-y-2.5">
      {confirmPullPending && getEffectiveSyncMode(config) === 'pull' && (
        <div className="bg-amber-500/10 border border-amber-500/40 rounded-lg p-3 flex flex-wrap items-center justify-between gap-2 text-xs">
          <div className="flex items-start gap-2 text-amber-200 min-w-0 flex-1">
            <ShieldAlert size={15} className="text-amber-400 shrink-0 mt-0.5" />
            <span>
              <strong className="text-amber-100">Confirm Pull from Cloud:</strong> Downloads remote notes into this local vault and replaces or removes local differences.
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmPullPending(false)}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium transition"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={() => {
                setConfirmPullPending(false);
                onUpdateSyncConfig(config);
                onTriggerSync({ bypassPullConfirm: true });
              }}
              className="px-3 py-1.5 rounded-lg bg-amber-500 hover:bg-amber-400 text-zinc-950 font-semibold transition"
            >
              Confirm Pull
            </button>
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={() => {
            if (getEffectiveSyncMode(config) === 'pull') {
              setConfirmPullPending(true);
              return;
            }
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
