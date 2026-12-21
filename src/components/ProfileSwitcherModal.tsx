import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  Archive,
  ArrowLeft,
  Check,
  CheckCircle2,
  ChevronRight,
  Cloud,
  Copy,
  Download,
  ExternalLink,
  Folder,
  FolderGit2,
  FolderInput,
  HardDrive,
  KeyRound,
  Layers,
  Lock,
  Pipette,
  Plus,
  RefreshCw,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import { ProfileColorValue, SyncConfig, VaultProfile } from '../types/note';
import {
  ensureUniqueProfileSlug,
  getProfileColorHex,
  isCustomHexProfileColor,
  PROFILE_COLOR_PRESETS,
  resolveBackupRootFolderName,
  resolveProfileColorStyles,
  sanitizeProfileSlug,
  verifyProfilePin,
} from '../services/profileManager';
import {
  exportAllProfilesZip,
  exportProfileVaultZip,
  smartImportZip,
} from '../services/sync/zipBackup';
import {
  FolderImportProgress,
  FolderVaultImportResult,
  importFolderAsVault,
  PickedFolderPayload,
  pickLocalFolderForVaultImport,
  readEntriesFromFileList,
  summarizePickedFolder,
} from '../services/import/folderVaultImporter';
import {
  browseCloudFolderLevel,
  CloudBrowseResult,
  CloudProviderId,
  CloudProviderStatus,
  detectConnectedCloudProviders,
  scanCloudFolderTree,
  signInCloudProviderForImport,
} from '../services/import/cloudVaultImporter';

interface VaultColorPickerProps {
  value: ProfileColorValue;
  onChange: (next: ProfileColorValue) => void;
  previewName?: string;
}

const VaultColorPicker: React.FC<VaultColorPickerProps> = ({
  value,
  onChange,
  previewName,
}) => {
  const resolved = resolveProfileColorStyles(value);
  const customSelected = isCustomHexProfileColor(value);
  const nativeHex = getProfileColorHex(value);

  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-center gap-2 pt-0.5">
        {PROFILE_COLOR_PRESETS.map(c => {
          const isSelected = value === c.id;
          return (
            <button
              key={c.id}
              type="button"
              onClick={() => onChange(c.id)}
              aria-label={`Select ${c.label} vault color`}
              aria-pressed={isSelected}
              style={{ backgroundColor: c.hex }}
              className={`w-6 h-6 rounded-full transition shrink-0 ${
                isSelected
                  ? 'ring-2 ring-white ring-offset-2 ring-offset-zinc-950 scale-105'
                  : 'opacity-70 hover:opacity-100 hover:scale-105'
              }`}
              title={`${c.label} (${c.hex})`}
            />
          );
        })}

        {/* Custom HTML Color Picker */}
        <label
          title={customSelected ? `Custom color ${resolved.hex}` : 'Pick custom color'}
          className={`relative w-6 h-6 rounded-full cursor-pointer flex items-center justify-center border transition shrink-0 ${
            customSelected
              ? 'ring-2 ring-white ring-offset-2 ring-offset-zinc-950 border-white/40 scale-105'
              : 'border-zinc-700 bg-zinc-900 hover:border-zinc-500 text-zinc-300 hover:text-white'
          }`}
          style={
            customSelected
              ? { backgroundColor: resolved.hex }
              : {
                  background:
                    'conic-gradient(from 0deg, #22d3ee, #34d399, #818cf8, #fb7185, #fbbf24, #22d3ee)',
                }
          }
        >
          <span className="w-3.5 h-3.5 rounded-full bg-zinc-950/75 flex items-center justify-center text-white">
            <Pipette size={9} />
          </span>
          <input
            type="color"
            value={nativeHex}
            onChange={e => onChange(e.target.value.toLowerCase())}
            aria-label="Custom vault color picker"
            className="sr-only"
          />
        </label>
      </div>

      {/* Live Subtle Tinted Badge Preview + Hex Readout */}
      <div className="flex items-center justify-between gap-2 pt-0.5">
        <span
          className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border text-[11px] font-medium max-w-[180px] truncate"
          style={resolved.badgeStyle}
        >
          <span className="w-2 h-2 rounded-full shrink-0" style={resolved.dotStyle} />
          <span className="truncate">{(previewName || '').trim() || 'Vault Badge'}</span>
        </span>
        <span className="text-[10px] font-mono tabular-nums text-zinc-400 shrink-0">
          {resolved.label}
          {!resolved.isCustomHex ? ` · ${resolved.hex.toUpperCase()}` : ''}
        </span>
      </div>
    </div>
  );
};

interface ProfileSwitcherModalProps {
  isOpen: boolean;
  onClose: () => void;
  profiles: VaultProfile[];
  activeProfile: VaultProfile;
  activeNotesCount: number;
  syncConfig: SyncConfig;
  onSwitchProfile: (
    profileId: string,
    options?: { skipPersistActive?: boolean; silentToast?: boolean; forceReload?: boolean }
  ) => Promise<boolean>;
  onCreateProfile: (opts: {
    name: string;
    slug?: string;
    color?: ProfileColorValue;
    pin?: string;
    switchImmediately?: boolean;
  }) => Promise<VaultProfile>;
  onCloneActiveProfile: (opts: {
    name: string;
    slug?: string;
    color?: ProfileColorValue;
    pin?: string;
    switchImmediately?: boolean;
  }) => Promise<VaultProfile>;
  onUpdateProfileDetails: (
    profileId: string,
    updates: { name?: string; color?: ProfileColorValue; newPin?: string; clearPin?: boolean }
  ) => Promise<void>;
  onDeleteProfile: (profileId: string) => Promise<boolean>;
  onOpenSyncOptions?: () => void;
}

type ModalMode = 'list' | 'create' | 'clone' | 'import-folder';
type ImportStep = 'source' | 'cloud-browse' | 'configure';

interface CloudBreadcrumb {
  id: string;
  name: string;
}

export const ProfileSwitcherModal: React.FC<ProfileSwitcherModalProps> = ({
  isOpen,
  onClose,
  profiles,
  activeProfile,
  activeNotesCount,
  syncConfig,
  onSwitchProfile,
  onCreateProfile,
  onCloneActiveProfile,
  onUpdateProfileDetails,
  onDeleteProfile,
  onOpenSyncOptions,
}) => {
  const [mode, setMode] = useState<ModalMode>('list');
  const [nameInput, setNameInput] = useState<string>('');
  const [slugInput, setSlugInput] = useState<string>('');
  const [slugTouched, setSlugTouched] = useState<boolean>(false);
  const [colorInput, setColorInput] = useState<ProfileColorValue>('emerald');
  const [pinInput, setPinInput] = useState<string>('');
  const [switchImmediately, setSwitchImmediately] = useState<boolean>(true);
  const [busy, setBusy] = useState<boolean>(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  // PIN unlock prompt state when switching to a locked profile
  const [unlockTarget, setUnlockTarget] = useState<VaultProfile | null>(null);
  const [unlockPin, setUnlockPin] = useState<string>('');
  const [unlockError, setUnlockError] = useState<string | null>(null);

  // Edit profile (name/color/PIN) state
  const [editingProfile, setEditingProfile] = useState<VaultProfile | null>(null);
  const [editName, setEditName] = useState<string>('');
  const [editColor, setEditColor] = useState<ProfileColorValue>('cyan');
  const [editNewPin, setEditNewPin] = useState<string>('');
  const [editClearPin, setEditClearPin] = useState<boolean>(false);

  // Delete confirmation state requiring typing exact profile name
  const [deleteTarget, setDeleteTarget] = useState<VaultProfile | null>(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState<string>('');
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [exportingProfileId, setExportingProfileId] = useState<string | null>(null);

  // Unified Import Vault (Local / Cloud) state
  const folderInputRef = useRef<HTMLInputElement | null>(null);
  const [importStep, setImportStep] = useState<ImportStep>('source');
  const [pickedFolder, setPickedFolder] = useState<PickedFolderPayload | null>(null);
  const [importTargetMode, setImportTargetMode] = useState<'new' | 'existing'>('new');
  const [importProgress, setImportProgress] = useState<FolderImportProgress | null>(null);
  const [importResult, setImportResult] = useState<FolderVaultImportResult | null>(null);
  const [cloudStatuses, setCloudStatuses] = useState<CloudProviderStatus[]>([]);
  const [cloudStatusLoading, setCloudStatusLoading] = useState<boolean>(false);
  const [cloudSigningIn, setCloudSigningIn] = useState<CloudProviderId | null>(null);
  const [selectedCloudProvider, setSelectedCloudProvider] = useState<CloudProviderId>('gdrive');
  const [cloudBreadcrumbs, setCloudBreadcrumbs] = useState<CloudBreadcrumb[]>([
    { id: 'root', name: 'My Drive' },
  ]);
  const [cloudListing, setCloudListing] = useState<CloudBrowseResult | null>(null);
  const [cloudBrowseLoading, setCloudBrowseLoading] = useState<boolean>(false);
  const [cloudScanning, setCloudScanning] = useState<boolean>(false);

  useEffect(() => {
    if (isOpen) {
      setMode('list');
      setErrorMsg(null);
      setInfoMsg(null);
      setExportingProfileId(null);
      setUnlockTarget(null);
      setUnlockPin('');
      setUnlockError(null);
      setEditingProfile(null);
      setDeleteTarget(null);
      setDeleteConfirmText('');
      setImportStep('source');
      setPickedFolder(null);
      setImportTargetMode('new');
      setImportProgress(null);
      setImportResult(null);
      setCloudListing(null);
      setCloudScanning(false);
    }
  }, [isOpen]);

  const handleExportAllProfiles = async () => {
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg('Compressing all profiles and images into NoteNotes_Backup.zip...');
    try {
      const blob = await exportAllProfilesZip();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'NoteNotes_Backup.zip';
      a.click();
      URL.revokeObjectURL(url);
      setInfoMsg('Successfully exported all vault profiles to NoteNotes_Backup.zip.');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to export NoteNotes_Backup.zip.');
      setInfoMsg(null);
    } finally {
      setBusy(false);
    }
  };

  const handleExportSingleProfile = async (profile: VaultProfile) => {
    setExportingProfileId(profile.id);
    setErrorMsg(null);
    try {
      const blob = await exportProfileVaultZip(profile);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `${profile.slug}_vault_backup_${Date.now()}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      setInfoMsg(`Exported "${profile.name}" to ${a.download}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Failed to export vault "${profile.name}".`);
    } finally {
      setExportingProfileId(null);
    }
  };

  const handleImportZipBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setBusy(true);
    setErrorMsg(null);
    setInfoMsg(`Unpacking and analyzing archive "${file.name}"...`);
    try {
      const res = await smartImportZip(file);
      setInfoMsg(res.summary);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : `Failed to import "${file.name}".`);
      setInfoMsg(null);
    } finally {
      setBusy(false);
    }
  };

  if (!isOpen) return null;

  const rootBackupFolder = resolveBackupRootFolderName(syncConfig);

  const openCreateForm = (nextMode: 'create' | 'clone') => {
    setMode(nextMode);
    setErrorMsg(null);
    setImportResult(null);
    setImportProgress(null);
    const defaultName =
      nextMode === 'clone' ? `${activeProfile.name} Copy` : 'Test Import';
    setNameInput(defaultName);
    setSlugInput(sanitizeProfileSlug(defaultName));
    setSlugTouched(false);
    setColorInput(nextMode === 'clone' ? 'violet' : 'emerald');
    setPinInput('');
    setSwitchImmediately(true);
  };

  const applyPickedFolderPayload = (payload: PickedFolderPayload) => {
    setPickedFolder(payload);
    setImportStep('configure');
    setImportResult(null);
    setImportProgress(null);
    setErrorMsg(null);
    const cleanName = payload.folderName.trim() || 'Imported Vault';
    setNameInput(cleanName);
    const baseSlug = sanitizeProfileSlug(cleanName);
    setSlugInput(baseSlug);
    setSlugTouched(false);
    setImportTargetMode('new');
    setColorInput(payload.source === 'gdrive' || payload.source === 'dropbox' ? 'cyan' : 'emerald');
    setPinInput('');
    setSwitchImmediately(true);
  };

  const refreshCloudProviderStatuses = async () => {
    setCloudStatusLoading(true);
    try {
      const statuses = await detectConnectedCloudProviders(activeProfile.id);
      setCloudStatuses(statuses);
      return statuses;
    } catch {
      const fallback: CloudProviderStatus[] = [
        { provider: 'gdrive', label: 'Google Drive', connected: false },
        { provider: 'dropbox', label: 'Dropbox', connected: false },
      ];
      setCloudStatuses(fallback);
      return fallback;
    } finally {
      setCloudStatusLoading(false);
    }
  };

  const loadCloudFolderLevel = async (provider: CloudProviderId, folderIdOrPath: string) => {
    setCloudBrowseLoading(true);
    setErrorMsg(null);
    try {
      const listing = await browseCloudFolderLevel(provider, folderIdOrPath, activeProfile.id);
      setCloudListing(listing);
    } catch (err) {
      setCloudListing({ folders: [], markdownCount: 0, imageCount: 0 });
      setErrorMsg(err instanceof Error ? err.message : 'Failed to browse cloud folder.');
    } finally {
      setCloudBrowseLoading(false);
    }
  };

  const handleOpenCloudBrowser = async (provider: CloudProviderId) => {
    setSelectedCloudProvider(provider);
    setImportStep('cloud-browse');
    setErrorMsg(null);
    const rootCrumb: CloudBreadcrumb =
      provider === 'gdrive'
        ? { id: 'root', name: 'My Drive' }
        : { id: '', name: 'Dropbox' };
    setCloudBreadcrumbs([rootCrumb]);
    await loadCloudFolderLevel(provider, rootCrumb.id);
  };

  const handleQuickCloudSignIn = async (provider: CloudProviderId) => {
    setCloudSigningIn(provider);
    setErrorMsg(null);
    try {
      await signInCloudProviderForImport(provider, activeProfile.id);
      await refreshCloudProviderStatuses();
      await handleOpenCloudBrowser(provider);
    } catch (err) {
      setErrorMsg(
        err instanceof Error
          ? err.message
          : `Could not sign in with ${provider === 'gdrive' ? 'Google Drive' : 'Dropbox'}.`
      );
    } finally {
      setCloudSigningIn(null);
    }
  };

  const handleScanAndSelectCloudFolder = async (folderIdOrPath: string, folderName: string) => {
    setCloudScanning(true);
    setErrorMsg(null);
    setImportProgress({
      stage: `Scanning ${selectedCloudProvider === 'gdrive' ? 'Google Drive' : 'Dropbox'}…`,
      message: `Reading "${folderName}"…`,
      current: 0,
      total: 1,
      percentage: 5,
    });
    try {
      const payload = await scanCloudFolderTree(
        selectedCloudProvider,
        folderIdOrPath,
        folderName,
        {
          profileId: activeProfile.id,
          onProgress: p => setImportProgress(p),
        }
      );
      if (payload.entries.length === 0) {
        setErrorMsg(`No Markdown notes or images were found inside "${folderName}".`);
        setImportProgress(null);
        return;
      }
      applyPickedFolderPayload(payload);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to scan cloud folder tree.');
      setImportProgress(null);
    } finally {
      setCloudScanning(false);
    }
  };

  const handleOpenImportFolder = async () => {
    setMode('import-folder');
    setImportStep('source');
    setErrorMsg(null);
    setInfoMsg(null);
    setImportResult(null);
    setImportProgress(null);
    setPickedFolder(null);
    setNameInput('');
    setSlugInput('');
    setSlugTouched(false);
    setImportTargetMode('new');
    setColorInput('emerald');
    setPinInput('');
    setSwitchImmediately(true);
    setCloudListing(null);
    void refreshCloudProviderStatuses();
  };

  const handlePickLocalFolder = async () => {
    setErrorMsg(null);
    try {
      const outcome = await pickLocalFolderForVaultImport();
      if (outcome.status === 'picked') {
        if (outcome.payload.entries.length === 0) {
          setErrorMsg('No supported files were found inside the selected folder.');
          return;
        }
        applyPickedFolderPayload({ ...outcome.payload, source: 'local' });
      } else if (outcome.status === 'unsupported') {
        folderInputRef.current?.click();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to read selected folder.');
    }
  };

  const handleFolderFallbackChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files;
    e.target.value = '';
    if (!files || files.length === 0) return;
    const payload = readEntriesFromFileList(files);
    if (payload.entries.length === 0) {
      setErrorMsg('No supported files were found inside the selected folder.');
      return;
    }
    applyPickedFolderPayload(payload);
  };

  const rawDesiredSlug = sanitizeProfileSlug(slugInput || nameInput || pickedFolder?.folderName || 'imported-vault');
  const matchingExistingProfile = profiles.find(
    p => p.slug.toLowerCase() === rawDesiredSlug.toLowerCase()
  );
  const resolvedUniqueNewSlug = ensureUniqueProfileSlug(rawDesiredSlug, profiles);
  const effectiveTargetSlug =
    importTargetMode === 'existing' && matchingExistingProfile
      ? matchingExistingProfile.slug
      : resolvedUniqueNewSlug;
  const effectiveTargetDbName =
    importTargetMode === 'existing' && matchingExistingProfile
      ? matchingExistingProfile.id === 'default'
        ? 'notenotes-db'
        : `notenotes-db-${matchingExistingProfile.id}`
      : `notenotes-db-${resolvedUniqueNewSlug}`;
  const pickedSummary = pickedFolder ? summarizePickedFolder(pickedFolder) : null;

  const handleRunFolderVaultImport = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pickedFolder) {
      setErrorMsg('Please choose a local folder first.');
      return;
    }
    const cleanName = nameInput.trim() || pickedFolder.folderName || 'Imported Vault';
    const useExisting =
      importTargetMode === 'existing' && Boolean(matchingExistingProfile);

    setBusy(true);
    setErrorMsg(null);
    setImportResult(null);
    setImportProgress({
      stage: 'Preparing isolated vault…',
      message: `Analyzing ${pickedFolder.entries.length} file(s)…`,
      current: 0,
      total: pickedFolder.entries.length,
      percentage: 2,
    });

    try {
      const res = await importFolderAsVault({
        payload: pickedFolder,
        vaultName: cleanName,
        slug: rawDesiredSlug,
        color: colorInput,
        pin: useExisting ? undefined : pinInput.trim() || undefined,
        targetExistingProfileId: useExisting ? matchingExistingProfile?.id : undefined,
        onProgress: p => setImportProgress(p),
      });
      setImportResult(res);
      setInfoMsg(
        `Imported ${res.notesImported} note(s), ${res.foldersImported} folder(s), and ${res.mediaImported} media file(s) into "${res.profile.name}".`
      );
      if (switchImmediately || (res.isReimport && res.profile.id === activeProfile.id)) {
        await onSwitchProfile(res.profile.id, {
          forceReload: res.isReimport && res.profile.id === activeProfile.id,
          silentToast: res.isReimport && res.profile.id === activeProfile.id,
        });
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Folder vault import failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleNameChange = (val: string) => {
    setNameInput(val);
    if (!slugTouched) {
      setSlugInput(sanitizeProfileSlug(val));
    }
  };

  const handleSubmitForm = async (e: React.FormEvent) => {
    e.preventDefault();
    const cleanName = nameInput.trim();
    if (!cleanName) {
      setErrorMsg('Please enter a vault profile name.');
      return;
    }
    setBusy(true);
    setErrorMsg(null);
    try {
      const payload = {
        name: cleanName,
        slug: sanitizeProfileSlug(slugInput || cleanName),
        color: colorInput,
        pin: pinInput.trim() || undefined,
        switchImmediately,
      };
      if (mode === 'clone') {
        await onCloneActiveProfile(payload);
      } else {
        await onCreateProfile(payload);
      }
      setMode('list');
      if (switchImmediately) {
        onClose();
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Could not save vault profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleRequestSwitch = async (profile: VaultProfile) => {
    if (profile.id === activeProfile.id) {
      onClose();
      return;
    }
    if (profile.pinHash) {
      setUnlockTarget(profile);
      setUnlockPin('');
      setUnlockError(null);
      return;
    }
    setBusy(true);
    try {
      const ok = await onSwitchProfile(profile.id);
      if (ok) onClose();
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!unlockTarget) return;
    setBusy(true);
    setUnlockError(null);
    try {
      const valid = await verifyProfilePin(unlockTarget, unlockPin);
      if (!valid) {
        setUnlockError('Incorrect PIN or passphrase.');
        return;
      }
      const ok = await onSwitchProfile(unlockTarget.id);
      if (ok) {
        setUnlockTarget(null);
        onClose();
      }
    } finally {
      setBusy(false);
    }
  };

  const handleOpenEdit = (profile: VaultProfile) => {
    setEditingProfile(profile);
    setEditName(profile.name);
    setEditColor(profile.color);
    setEditNewPin('');
    setEditClearPin(false);
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProfile || !editName.trim()) return;
    setBusy(true);
    try {
      await onUpdateProfileDetails(editingProfile.id, {
        name: editName.trim(),
        color: editColor,
        newPin: editNewPin.trim() || undefined,
        clearPin: editClearPin,
      });
      setEditingProfile(null);
    } finally {
      setBusy(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deleteTarget) return;
    if (deleteConfirmText.trim() !== deleteTarget.name.trim()) return;
    setBusy(true);
    try {
      await onDeleteProfile(deleteTarget.id);
      setDeleteTarget(null);
      setDeleteConfirmText('');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Vault Profiles & Workspaces"
      className="fixed inset-0 bg-black/75 backdrop-blur-sm z-[70] flex items-center justify-center p-4"
    >
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-2xl max-h-[88vh] flex flex-col overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="p-4 border-b border-zinc-800 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-2 font-bold text-white">
            <Layers size={18} className="text-cyan-400" />
            <span>Vault Profiles &amp; Isolated Workspaces</span>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white"
            aria-label="Close"
          >
            <X size={18} />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-xs text-zinc-300">
          {/* Action bar */}
          {mode === 'list' && !unlockTarget && !deleteTarget && !editingProfile && (
            <div className="bg-zinc-950/70 border border-zinc-800 rounded-xl p-4 space-y-3">
              <div className="space-y-0.5">
                <div className="text-white font-semibold flex items-center gap-1.5">
                  <ShieldCheck size={14} className="text-emerald-400 shrink-0" />
                  Strict Local &amp; Cloud Isolation
                </div>
                <p className="text-[11px] text-zinc-400 leading-relaxed">
                  Each vault uses its own IndexedDB database, OAuth credentials, and cloud folder{' '}
                  <code className="text-cyan-300">{rootBackupFolder}/&lt;slug&gt;/</code>.
                </p>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-zinc-800/80">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleExportAllProfiles()}
                    disabled={busy}
                    className="h-8 px-2.5 rounded-lg border border-zinc-700/80 bg-zinc-900/80 hover:bg-zinc-800 hover:border-zinc-600 disabled:opacity-50 text-zinc-200 font-medium inline-flex items-center gap-1.5 transition text-xs whitespace-nowrap"
                    title="Export all vault profiles, manifests, notes, and images to NoteNotes_Backup.zip"
                  >
                    <Archive size={13} className="text-zinc-400 shrink-0" />
                    <span>Export All (.zip)</span>
                  </button>
                  <label className="h-8 px-2.5 rounded-lg border border-zinc-700/80 bg-zinc-900/80 hover:bg-zinc-800 hover:border-zinc-600 text-zinc-200 font-medium inline-flex items-center gap-1.5 cursor-pointer transition text-xs whitespace-nowrap">
                    <Upload size={13} className="text-zinc-400 shrink-0" />
                    <span>Restore (.zip)</span>
                    <input type="file" accept=".zip" onChange={handleImportZipBackup} className="hidden" />
                  </label>
                  <button
                    type="button"
                    onClick={() => openCreateForm('clone')}
                    disabled={busy}
                    className="h-8 px-2.5 rounded-lg border border-zinc-700/80 bg-zinc-900/80 hover:bg-zinc-800 hover:border-zinc-600 disabled:opacity-50 text-zinc-200 font-medium inline-flex items-center gap-1.5 transition text-xs whitespace-nowrap"
                  >
                    <Copy size={13} className="text-zinc-400 shrink-0" />
                    <span>Clone Active</span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void handleOpenImportFolder()}
                    disabled={busy}
                    className="h-8 px-3 rounded-lg border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 disabled:opacity-50 text-cyan-200 font-medium inline-flex items-center gap-1.5 transition text-xs whitespace-nowrap"
                    title="Import a local folder or cloud folder tree as a new isolated vault"
                  >
                    <FolderInput size={13} className="text-cyan-400 shrink-0" />
                    <span>Import Vault</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => openCreateForm('create')}
                    disabled={busy}
                    className="h-8 px-3 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-semibold inline-flex items-center gap-1.5 transition text-xs whitespace-nowrap shadow-sm"
                  >
                    <Plus size={14} className="shrink-0" />
                    <span>New Empty Vault</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Info & Success Banner */}
          {infoMsg && (
            <div className="bg-emerald-500/10 border border-emerald-500/30 text-emerald-300 rounded-xl p-3 flex items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2">
                <ShieldCheck size={15} className="shrink-0 text-emerald-400" />
                <span>{infoMsg}</span>
              </div>
              <button
                type="button"
                onClick={() => setInfoMsg(null)}
                className="text-zinc-400 hover:text-white p-1"
              >
                <X size={14} />
              </button>
            </div>
          )}

          {/* PIN Unlock Dialog */}
          {unlockTarget && (
            <form
              onSubmit={handleVerifyUnlock}
              className="bg-zinc-950 border border-amber-500/40 rounded-xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="font-semibold text-white flex items-center gap-2">
                  <Lock size={15} className="text-amber-400" />
                  Unlock &ldquo;{unlockTarget.name}&rdquo; Vault
                </div>
                <button
                  type="button"
                  onClick={() => setUnlockTarget(null)}
                  className="text-zinc-400 hover:text-white p-1"
                >
                  <X size={14} />
                </button>
              </div>
              <p className="text-[11px] text-zinc-400">
                Enter the PIN or passphrase protecting this local vault profile.
              </p>
              <input
                type="password"
                autoFocus
                placeholder="Enter vault PIN / passphrase..."
                value={unlockPin}
                onChange={e => setUnlockPin(e.target.value)}
                className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-cyan-500"
              />
              {unlockError && (
                <div className="text-red-400 text-[11px] font-medium">{unlockError}</div>
              )}
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setUnlockTarget(null)}
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || !unlockPin.trim()}
                  className="px-4 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5"
                >
                  <Unlock size={13} /> Unlock &amp; Switch
                </button>
              </div>
            </form>
          )}

          {/* Edit Profile Panel */}
          {editingProfile && (
            <form
              onSubmit={handleSaveEdit}
              className="bg-zinc-950 border border-zinc-700 rounded-xl p-4 space-y-3"
            >
              <div className="flex items-center justify-between">
                <div className="font-semibold text-white flex items-center gap-2">
                  <KeyRound size={15} className="text-cyan-400" />
                  Edit Vault Profile: {editingProfile.name}
                </div>
                <button
                  type="button"
                  onClick={() => setEditingProfile(null)}
                  className="text-zinc-400 hover:text-white p-1"
                >
                  <X size={14} />
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-300">Profile Name</label>
                  <input
                    type="text"
                    value={editName}
                    onChange={e => setEditName(e.target.value)}
                    className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-300">Vault Color</label>
                  <VaultColorPicker
                    value={editColor}
                    onChange={setEditColor}
                    previewName={editName || editingProfile.name}
                  />
                </div>
              </div>
              <div className="space-y-1.5 pt-1">
                <label className="text-[11px] font-medium text-zinc-300">
                  {editingProfile.pinHash ? 'Replace PIN / Passphrase (optional)' : 'Add Optional PIN / Passphrase Lock'}
                </label>
                <input
                  type="password"
                  placeholder={editingProfile.pinHash ? 'Leave blank to keep existing PIN' : 'Optional PIN or passphrase...'}
                  value={editNewPin}
                  disabled={editClearPin}
                  onChange={e => setEditNewPin(e.target.value)}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-white disabled:opacity-40 focus:outline-none focus:border-cyan-500"
                />
                {editingProfile.pinHash && (
                  <label className="inline-flex items-center gap-2 text-[11px] text-amber-300 cursor-pointer pt-1">
                    <input
                      type="checkbox"
                      checked={editClearPin}
                      onChange={e => setEditClearPin(e.target.checked)}
                      className="accent-amber-500"
                    />
                    Remove PIN lock from this vault
                  </label>
                )}
              </div>
              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setEditingProfile(null)}
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || !editName.trim()}
                  className="px-4 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-semibold"
                >
                  Save Changes
                </button>
              </div>
            </form>
          )}

          {/* Delete Confirmation Panel */}
          {deleteTarget && (
            <div className="bg-zinc-950 border border-red-500/40 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="font-semibold text-red-300 flex items-center gap-2">
                  <Trash2 size={15} />
                  Delete Local Vault &ldquo;{deleteTarget.name}&rdquo;
                </div>
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="text-zinc-400 hover:text-white p-1"
                >
                  <X size={14} />
                </button>
              </div>
              <p className="text-[11px] text-zinc-300 leading-relaxed">
                This permanently deletes the local IndexedDB database, stored images, and cached sync tokens for{' '}
                <strong className="text-white">{deleteTarget.name}</strong>. Remote files on Google Drive or other clouds in{' '}
                <code className="text-cyan-300">{rootBackupFolder}/{deleteTarget.slug}/</code> are{' '}
                <strong className="text-emerald-300">never deleted automatically</strong>.
              </p>
              <div className="space-y-1">
                <label className="text-[11px] text-zinc-400">
                  Type <strong className="text-white select-all">{deleteTarget.name}</strong> to confirm deletion:
                </label>
                <input
                  type="text"
                  autoFocus
                  placeholder={deleteTarget.name}
                  value={deleteConfirmText}
                  onChange={e => setDeleteConfirmText(e.target.value)}
                  className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-red-500"
                />
              </div>
              <div className="flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setDeleteTarget(null)}
                  className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={busy || deleteConfirmText.trim() !== deleteTarget.name.trim()}
                  onClick={() => void handleConfirmDelete()}
                  className="px-4 py-1.5 rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-40 text-white font-semibold"
                >
                  Delete Local Vault
                </button>
              </div>
            </div>
          )}

          {/* Unified Import Vault Flow (Local Folder vs. Cloud Folder) */}
          {mode === 'import-folder' && (
            <form
              onSubmit={handleRunFolderVaultImport}
              className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-3.5"
            >
              <input
                ref={folderInputRef}
                type="file"
                multiple
                onChange={handleFolderFallbackChange}
                className="hidden"
                {...({ webkitdirectory: '' } as React.InputHTMLAttributes<HTMLInputElement>)}
              />

              {/* Header */}
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  {importStep !== 'source' && !busy && !importResult && !cloudScanning && (
                    <button
                      type="button"
                      onClick={() => {
                        setErrorMsg(null);
                        setImportProgress(null);
                        if (importStep === 'configure' && pickedFolder?.source && pickedFolder.source !== 'local') {
                          setImportStep('cloud-browse');
                        } else {
                          setImportStep('source');
                        }
                      }}
                      className="p-1 rounded-md hover:bg-zinc-800 text-zinc-400 hover:text-white transition"
                      aria-label="Back"
                    >
                      <ArrowLeft size={14} />
                    </button>
                  )}
                  <FolderInput size={15} className="text-cyan-400 shrink-0" />
                  <span className="font-semibold text-white text-sm truncate">
                    {importStep === 'source'
                      ? 'Import Vault'
                      : importStep === 'cloud-browse'
                      ? `Browse ${selectedCloudProvider === 'gdrive' ? 'Google Drive' : 'Dropbox'} Folder`
                      : `Configure ${
                          pickedFolder?.source === 'gdrive'
                            ? 'Google Drive'
                            : pickedFolder?.source === 'dropbox'
                            ? 'Dropbox'
                            : 'Local'
                        } Vault Import`}
                  </span>
                </div>
                <button
                  type="button"
                  disabled={busy || cloudScanning}
                  onClick={() => setMode('list')}
                  className="text-zinc-400 hover:text-white p-1 disabled:opacity-40"
                  aria-label="Close import"
                >
                  <X size={14} />
                </button>
              </div>

              {/* STEP 1: Two-Choice Source Picker */}
              {importStep === 'source' && (() => {
                const connectedProviders = cloudStatuses.filter(s => s.connected);
                const anyCloudConnected = connectedProviders.length > 0;
                return (
                  <div className="space-y-3">
                    <p className="text-[11px] text-zinc-400">
                      Choose a source folder to import into a brand-new isolated vault. Background sync starts paused and Trash stays local-only.
                    </p>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      {/* Card A: Local Folder */}
                      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 hover:border-zinc-700 p-4 flex flex-col justify-between gap-3 transition">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="w-8 h-8 rounded-lg bg-zinc-800 border border-zinc-700 flex items-center justify-center text-cyan-400">
                              <HardDrive size={16} />
                            </span>
                            <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-300 border border-zinc-700">
                              Device Storage
                            </span>
                          </div>
                          <div>
                            <div className="text-sm font-semibold text-white">Local Folder</div>
                            <p className="text-[11px] text-zinc-400 mt-0.5 leading-relaxed">
                              Pick an Obsidian, Joplin, or Markdown folder from your computer. Preserves subfolders and resolves relative, HTML, and wikilink images.
                            </p>
                          </div>
                        </div>
                        <button
                          type="button"
                          onClick={() => void handlePickLocalFolder()}
                          className="h-8 w-full px-3 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-semibold text-xs inline-flex items-center justify-center gap-1.5 transition"
                        >
                          <Folder size={13} />
                          <span>Choose Local Folder</span>
                        </button>
                      </div>

                      {/* Card B: Cloud Folder */}
                      <div className="rounded-xl border border-zinc-800 bg-zinc-900/60 hover:border-zinc-700 p-4 flex flex-col justify-between gap-3 transition">
                        <div className="space-y-2">
                          <div className="flex items-center justify-between gap-2">
                            <span className="w-8 h-8 rounded-lg bg-zinc-800 border border-zinc-700 flex items-center justify-center text-emerald-400">
                              <Cloud size={16} />
                            </span>
                            {cloudStatusLoading ? (
                              <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-zinc-800 text-zinc-400 border border-zinc-700 inline-flex items-center gap-1">
                                <RefreshCw size={9} className="animate-spin" />
                                Checking…
                              </span>
                            ) : anyCloudConnected ? (
                              <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                                Connected
                              </span>
                            ) : (
                              <span className="text-[10px] font-medium px-2 py-0.5 rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/30">
                                Not connected
                              </span>
                            )}
                          </div>
                          <div>
                            <div className="text-sm font-semibold text-white">Cloud Folder</div>
                            <p className="text-[11px] text-zinc-400 mt-0.5 leading-relaxed">
                              {anyCloudConnected
                                ? `Browse ${connectedProviders.map(p => p.label).join(' or ')} and import a full folder tree of .md notes and media with file-ID deduplication.`
                                : 'Connect Google Drive or Dropbox to browse and import synced backup folders into an isolated local vault.'}
                            </p>
                          </div>
                        </div>

                        {cloudStatusLoading ? (
                          <div className="h-8 rounded-lg bg-zinc-800/70 flex items-center justify-center text-[11px] text-zinc-400">
                            Checking cloud providers…
                          </div>
                        ) : anyCloudConnected ? (
                          <div className="space-y-1.5">
                            {connectedProviders.map(p => (
                              <button
                                key={p.provider}
                                type="button"
                                onClick={() => void handleOpenCloudBrowser(p.provider)}
                                className="h-8 w-full px-3 rounded-lg border border-cyan-500/40 bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-200 font-medium text-xs inline-flex items-center justify-between gap-2 transition"
                              >
                                <span className="inline-flex items-center gap-1.5 truncate">
                                  <Cloud size={13} className="text-cyan-400 shrink-0" />
                                  <span className="truncate">Browse {p.label}</span>
                                </span>
                                {p.accountEmail && (
                                  <span className="text-[10px] text-cyan-300/80 truncate max-w-[110px]">
                                    {p.accountEmail}
                                  </span>
                                )}
                              </button>
                            ))}
                          </div>
                        ) : (
                          <div className="space-y-1.5">
                            <div className="grid grid-cols-2 gap-1.5">
                              <button
                                type="button"
                                disabled={cloudSigningIn !== null}
                                onClick={() => void handleQuickCloudSignIn('gdrive')}
                                className="h-8 px-2 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 font-medium text-[11px] inline-flex items-center justify-center gap-1 transition"
                              >
                                {cloudSigningIn === 'gdrive' ? (
                                  <RefreshCw size={11} className="animate-spin" />
                                ) : (
                                  <Cloud size={11} className="text-cyan-400" />
                                )}
                                <span>Google Drive</span>
                              </button>
                              <button
                                type="button"
                                disabled={cloudSigningIn !== null}
                                onClick={() => void handleQuickCloudSignIn('dropbox')}
                                className="h-8 px-2 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 font-medium text-[11px] inline-flex items-center justify-center gap-1 transition"
                              >
                                {cloudSigningIn === 'dropbox' ? (
                                  <RefreshCw size={11} className="animate-spin" />
                                ) : (
                                  <Cloud size={11} className="text-sky-400" />
                                )}
                                <span>Dropbox</span>
                              </button>
                            </div>
                            {onOpenSyncOptions && (
                              <button
                                type="button"
                                onClick={onOpenSyncOptions}
                                className="h-7 w-full px-2.5 rounded-lg text-[11px] text-cyan-300 hover:text-cyan-200 hover:bg-zinc-800/80 inline-flex items-center justify-center gap-1 transition"
                              >
                                <ExternalLink size={11} />
                                <span>Open Options → Sync &amp; Backup</span>
                              </button>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })()}

              {/* STEP 2: Cloud Folder Browser */}
              {importStep === 'cloud-browse' && (() => {
                const connectedProviders = cloudStatuses.filter(s => s.connected);
                const currentCrumb = cloudBreadcrumbs[cloudBreadcrumbs.length - 1];
                return (
                  <div className="space-y-3">
                    {connectedProviders.length > 1 && (
                      <div className="flex items-center gap-1.5">
                        {connectedProviders.map(p => (
                          <button
                            key={p.provider}
                            type="button"
                            disabled={cloudScanning}
                            onClick={() => void handleOpenCloudBrowser(p.provider)}
                            className={`h-7 px-2.5 rounded-lg text-[11px] font-medium border transition ${
                              selectedCloudProvider === p.provider
                                ? 'bg-cyan-500/15 border-cyan-500/40 text-cyan-200'
                                : 'bg-zinc-900 border-zinc-800 text-zinc-400 hover:text-zinc-200'
                            }`}
                          >
                            {p.label}
                          </button>
                        ))}
                      </div>
                    )}

                    {/* Breadcrumb + Select current folder */}
                    <div className="flex flex-wrap items-center justify-between gap-2 bg-zinc-900/70 border border-zinc-800 rounded-lg px-3 py-2">
                      <div className="flex flex-wrap items-center gap-1 text-[11px] min-w-0">
                        {cloudBreadcrumbs.map((crumb, idx) => (
                          <React.Fragment key={`${crumb.id}-${idx}`}>
                            {idx > 0 && <ChevronRight size={12} className="text-zinc-600 shrink-0" />}
                            <button
                              type="button"
                              disabled={cloudBrowseLoading || cloudScanning}
                              onClick={() => {
                                const nextCrumbs = cloudBreadcrumbs.slice(0, idx + 1);
                                setCloudBreadcrumbs(nextCrumbs);
                                void loadCloudFolderLevel(selectedCloudProvider, crumb.id);
                              }}
                              className={`truncate max-w-[140px] ${
                                idx === cloudBreadcrumbs.length - 1
                                  ? 'text-white font-semibold'
                                  : 'text-cyan-300 hover:underline'
                              }`}
                            >
                              {crumb.name}
                            </button>
                          </React.Fragment>
                        ))}
                      </div>
                      <button
                        type="button"
                        disabled={cloudBrowseLoading || cloudScanning || !currentCrumb}
                        onClick={() =>
                          currentCrumb &&
                          void handleScanAndSelectCloudFolder(currentCrumb.id, currentCrumb.name)
                        }
                        className="h-7 px-2.5 rounded-md bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white text-[11px] font-semibold inline-flex items-center gap-1.5 shrink-0 transition"
                      >
                        <Check size={12} />
                        <span>Import This Folder</span>
                      </button>
                    </div>

                    {/* Folder Listing */}
                    <div className="border border-zinc-800 bg-zinc-900/40 rounded-lg max-h-56 overflow-y-auto divide-y divide-zinc-800/70">
                      {cloudBrowseLoading ? (
                        <div className="py-8 flex items-center justify-center gap-2 text-zinc-400 text-xs">
                          <RefreshCw size={13} className="animate-spin text-cyan-400" />
                          <span>Loading folders…</span>
                        </div>
                      ) : !cloudListing || cloudListing.folders.length === 0 ? (
                        <div className="py-6 px-4 text-center space-y-1">
                          <div className="text-zinc-300 text-xs font-medium">No subfolders here</div>
                          <div className="text-[11px] text-zinc-400">
                            {cloudListing && (cloudListing.markdownCount > 0 || cloudListing.imageCount > 0)
                              ? `Contains ${cloudListing.markdownCount} Markdown note(s) and ${cloudListing.imageCount} image(s). Click "Import This Folder" above.`
                              : 'You can still click "Import This Folder" to scan recursively.'}
                          </div>
                        </div>
                      ) : (
                        cloudListing.folders.map(folder => (
                          <div
                            key={folder.id}
                            className="flex items-center justify-between gap-2 px-3 py-2 hover:bg-zinc-800/60 transition"
                          >
                            <button
                              type="button"
                              disabled={cloudScanning}
                              onClick={() => {
                                setCloudBreadcrumbs(prev => [...prev, { id: folder.id, name: folder.name }]);
                                void loadCloudFolderLevel(selectedCloudProvider, folder.id);
                              }}
                              className="flex items-center gap-2 min-w-0 flex-1 text-left text-zinc-200 hover:text-white"
                            >
                              <Folder size={14} className="text-cyan-400 shrink-0" />
                              <span className="truncate font-medium">{folder.name}</span>
                            </button>
                            <button
                              type="button"
                              disabled={cloudScanning}
                              onClick={() => void handleScanAndSelectCloudFolder(folder.id, folder.name)}
                              className="h-6 px-2 rounded border border-zinc-700 bg-zinc-900 hover:border-cyan-500/50 hover:text-cyan-200 text-[10px] font-medium text-zinc-300 shrink-0 transition"
                            >
                              Select
                            </button>
                          </div>
                        ))
                      )}
                    </div>

                    {cloudListing && !cloudBrowseLoading && (
                      <div className="text-[11px] text-zinc-400 flex items-center justify-between">
                        <span>
                          Directly in this folder: {cloudListing.markdownCount} .md note(s) · {cloudListing.imageCount} image(s)
                        </span>
                        <span className="text-zinc-500">Full subfolder tree will be imported</span>
                      </div>
                    )}

                    {/* Scanning progress */}
                    {cloudScanning && importProgress && (
                      <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-3 space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                          <span className="text-white font-semibold flex items-center gap-1.5 truncate">
                            <RefreshCw size={12} className="animate-spin text-cyan-400 shrink-0" />
                            {importProgress.stage}
                          </span>
                          <span className="font-mono font-bold text-cyan-400 shrink-0">
                            {importProgress.percentage}%
                          </span>
                        </div>
                        <div className="w-full h-2 bg-zinc-800 rounded-full overflow-hidden">
                          <div
                            className="h-full bg-cyan-500 transition-all duration-150 rounded-full"
                            style={{ width: `${Math.max(2, Math.min(100, importProgress.percentage))}%` }}
                          />
                        </div>
                        <div className="text-[11px] text-zinc-400 truncate">{importProgress.message}</div>
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* STEP 3: Configure & Run Import */}
              {importStep === 'configure' && pickedFolder && (
                <div className="space-y-3.5">
                  <div className="flex flex-wrap items-center justify-between gap-3 bg-zinc-900/70 border border-zinc-800 rounded-lg p-3">
                    <div className="min-w-0 space-y-0.5">
                      <div className="text-white font-semibold truncate flex items-center gap-1.5">
                        <CheckCircle2 size={13} className="text-emerald-400 shrink-0" />
                        <span className="truncate">{pickedFolder.folderName}</span>
                        <span className="text-[10px] font-medium px-1.5 py-0.5 rounded bg-zinc-800 text-cyan-300 border border-zinc-700 shrink-0">
                          {pickedFolder.source === 'gdrive'
                            ? 'Google Drive'
                            : pickedFolder.source === 'dropbox'
                            ? 'Dropbox'
                            : 'Local Folder'}
                        </span>
                      </div>
                      {pickedSummary && (
                        <div className="text-[11px] text-zinc-400">
                          {pickedSummary.markdownCount} Markdown note(s) · {pickedSummary.folderCount} folder(s) · {pickedSummary.imageCount} image(s)
                          {pickedSummary.otherCount > 0 ? ` · ${pickedSummary.otherCount} unsupported` : ''}
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (pickedFolder.source === 'gdrive' || pickedFolder.source === 'dropbox') {
                          setImportStep('cloud-browse');
                        } else {
                          void handlePickLocalFolder();
                        }
                      }}
                      className="h-7 px-2.5 rounded-lg border border-zinc-700 bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 font-medium inline-flex items-center gap-1.5 text-[11px] shrink-0 transition"
                    >
                      Change Folder
                    </button>
                  </div>

                  <div className="bg-amber-500/10 border border-amber-500/30 rounded-lg p-2.5 text-[11px] text-amber-100/90">
                    Background sync starts paused (<code className="text-amber-200">syncPaused = true</code>) for safety, and Trash remains strictly local-only.
                    {pickedFolder.source === 'gdrive' || pickedFolder.source === 'dropbox'
                      ? ' Re-imports deduplicate by unique cloud file ID.'
                      : ' Relative, HTML, and wikilink images are copied into isolated local storage.'}
                  </div>
                </div>
              )}

              {importStep === 'configure' && pickedFolder && !importResult && (
                <>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-zinc-300">Vault Name</label>
                      <input
                        type="text"
                        disabled={busy || (importTargetMode === 'existing' && Boolean(matchingExistingProfile))}
                        placeholder="e.g. Research Notes"
                        value={nameInput}
                        onChange={e => handleNameChange(e.target.value)}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-cyan-500 disabled:opacity-60"
                      />
                    </div>
                    <div className="space-y-1">
                      <label className="text-[11px] font-medium text-zinc-300">
                        Vault Slug (URL-safe)
                      </label>
                      <input
                        type="text"
                        disabled={busy}
                        placeholder="research-notes"
                        value={slugInput}
                        onChange={e => {
                          setSlugTouched(true);
                          setSlugInput(e.target.value);
                        }}
                        className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-cyan-300 font-mono focus:outline-none focus:border-cyan-500 disabled:opacity-60"
                      />
                    </div>
                  </div>

                  {matchingExistingProfile && (
                    <div className="bg-zinc-900 border border-cyan-500/30 rounded-lg p-2.5 space-y-2 text-[11px]">
                      <div className="text-cyan-200 font-medium">
                        A vault with slug <code className="text-cyan-300">{matchingExistingProfile.slug}</code> already exists (&ldquo;{matchingExistingProfile.name}&rdquo;).
                      </div>
                      <div className="flex flex-wrap gap-3">
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-zinc-200">
                          <input
                            type="radio"
                            name="importTargetMode"
                            checked={importTargetMode === 'new'}
                            onChange={() => setImportTargetMode('new')}
                            className="accent-cyan-500"
                          />
                          Create new vault (<code className="text-cyan-300">{resolvedUniqueNewSlug}</code>)
                        </label>
                        <label className="inline-flex items-center gap-1.5 cursor-pointer text-zinc-200">
                          <input
                            type="radio"
                            name="importTargetMode"
                            checked={importTargetMode === 'existing'}
                            onChange={() => setImportTargetMode('existing')}
                            className="accent-cyan-500"
                          />
                          Re-import &amp; deduplicate into &ldquo;{matchingExistingProfile.name}&rdquo;
                        </label>
                      </div>
                    </div>
                  )}

                  <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px] text-zinc-400">
                    <span className="inline-flex items-center gap-1.5">
                      <Layers size={12} className="text-emerald-400 shrink-0" />
                      DB:{' '}
                      <code className="text-emerald-300 bg-zinc-900 px-1.5 py-0.5 rounded">
                        {effectiveTargetDbName}
                      </code>
                    </span>
                    <span className="inline-flex items-center gap-1.5">
                      <FolderGit2 size={12} className="text-cyan-400 shrink-0" />
                      Backup:{' '}
                      <code className="text-cyan-300 bg-zinc-900 px-1.5 py-0.5 rounded">
                        {rootBackupFolder}/{effectiveTargetSlug}/
                      </code>
                    </span>
                  </div>

                  {importTargetMode === 'new' && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-300">Vault Color</label>
                        <VaultColorPicker
                          value={colorInput}
                          onChange={setColorInput}
                          previewName={nameInput || pickedFolder.folderName}
                        />
                      </div>
                      <div className="space-y-1">
                        <label className="text-[11px] font-medium text-zinc-300">
                          Optional PIN / Passphrase Lock
                        </label>
                        <input
                          type="password"
                          disabled={busy}
                          placeholder="Leave blank for instant switching"
                          value={pinInput}
                          onChange={e => setPinInput(e.target.value)}
                          className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-white focus:outline-none focus:border-cyan-500 disabled:opacity-60"
                        />
                      </div>
                    </div>
                  )}

                  <label className="inline-flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                    <input
                      type="checkbox"
                      disabled={busy}
                      checked={switchImmediately}
                      onChange={e => setSwitchImmediately(e.target.checked)}
                      className="accent-cyan-500"
                    />
                    Switch to this vault immediately after importing
                  </label>
                </>
              )}

              {/* Live Progress Bar */}
              {importProgress && busy && (
                <div className="bg-zinc-900 border border-zinc-800 rounded-lg p-3 space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="text-white font-semibold flex items-center gap-1.5 truncate">
                      <RefreshCw size={12} className="animate-spin text-cyan-400 shrink-0" />
                      {importProgress.stage}
                    </span>
                    <span className="font-mono font-bold text-cyan-400 shrink-0">
                      {importProgress.percentage}%
                    </span>
                  </div>
                  <div className="w-full h-2 bg-zinc-800 rounded-full overflow-hidden">
                    <div
                      className="h-full bg-cyan-500 transition-all duration-150 rounded-full"
                      style={{ width: `${Math.max(2, Math.min(100, importProgress.percentage))}%` }}
                    />
                  </div>
                  <div className="text-[11px] text-zinc-400 truncate">{importProgress.message}</div>
                </div>
              )}

              {/* Post-Import Summary */}
              {importResult && (
                <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-3.5 space-y-2.5">
                  <div className="flex items-center gap-2 text-emerald-300 font-semibold text-xs">
                    <CheckCircle2 size={15} className="shrink-0 text-emerald-400" />
                    <span>
                      {importResult.isReimport ? 'Re-import complete' : 'Isolated vault created'} — &ldquo;{importResult.profile.name}&rdquo;
                    </span>
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-center">
                    <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-2">
                      <div className="text-base font-bold text-white tabular-nums">{importResult.notesImported}</div>
                      <div className="text-[10px] text-zinc-400">Notes Imported</div>
                    </div>
                    <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-2">
                      <div className="text-base font-bold text-white tabular-nums">{importResult.foldersImported}</div>
                      <div className="text-[10px] text-zinc-400">Folders Created</div>
                    </div>
                    <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-2">
                      <div className="text-base font-bold text-white tabular-nums">{importResult.mediaImported}</div>
                      <div className="text-[10px] text-zinc-400">Media Stored</div>
                    </div>
                    <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-2">
                      <div className="text-base font-bold text-white tabular-nums">
                        {importResult.deduplicatedCount + importResult.skippedCount}
                      </div>
                      <div className="text-[10px] text-zinc-400">
                        {importResult.deduplicatedCount} Dup · {importResult.skippedCount} Skip
                      </div>
                    </div>
                  </div>
                  <div className="text-[11px] text-zinc-300 flex flex-wrap items-center gap-x-4 gap-y-1">
                    <span>
                      DB: <code className="text-emerald-300">{importResult.dbName}</code>
                    </span>
                    <span>
                      Backup: <code className="text-cyan-300">{importResult.backupPath}</code>
                    </span>
                    {importResult.photoNotesCreated > 0 && (
                      <span className="text-zinc-400">
                        Includes {importResult.photoNotesCreated} standalone photo note(s).
                      </span>
                    )}
                  </div>
                  {importResult.warnings.length > 0 && (
                    <div className="bg-amber-500/10 border border-amber-500/30 rounded-md p-2 text-[11px] text-amber-200 space-y-0.5">
                      {importResult.warnings.slice(0, 4).map((w, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <AlertCircle size={12} className="shrink-0 mt-0.5 text-amber-400" />
                          <span>{w}</span>
                        </div>
                      ))}
                      {importResult.warnings.length > 4 && (
                        <div className="text-amber-300/80 pl-4">
                          + {importResult.warnings.length - 4} more warning(s)
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}

              {errorMsg && <div className="text-red-400 text-[11px] font-medium">{errorMsg}</div>}

              <div className="flex items-center justify-end gap-2 pt-1">
                {importResult ? (
                  <>
                    <button
                      type="button"
                      onClick={() => {
                        setImportResult(null);
                        setImportProgress(null);
                        setMode('list');
                      }}
                      className="h-8 px-3.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 text-zinc-200 font-medium text-xs"
                    >
                      Back to Vaults
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!switchImmediately) {
                          await onSwitchProfile(importResult.profile.id);
                        }
                        onClose();
                      }}
                      className="h-8 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-semibold text-xs"
                    >
                      {switchImmediately ? 'Done' : `Switch to "${importResult.profile.name}"`}
                    </button>
                  </>
                ) : importStep === 'configure' ? (
                  <>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setMode('list')}
                      className="h-8 px-3.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-50 text-zinc-200 font-medium text-xs"
                    >
                      Cancel
                    </button>
                    <button
                      type="submit"
                      disabled={busy || !pickedFolder || !(nameInput.trim() || pickedFolder.folderName)}
                      className="h-8 px-4 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-semibold text-xs"
                    >
                      {busy
                        ? 'Importing…'
                        : importTargetMode === 'existing' && matchingExistingProfile
                        ? 'Re-import & Deduplicate'
                        : 'Import Vault'}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    disabled={busy || cloudScanning}
                    onClick={() => setMode('list')}
                    className="h-8 px-3.5 rounded-lg border border-zinc-700 bg-zinc-900 hover:bg-zinc-800 disabled:opacity-50 text-zinc-200 font-medium text-xs"
                  >
                    Close
                  </button>
                )}
              </div>
            </form>
          )}

          {/* Create or Clone Form */}
          {(mode === 'create' || mode === 'clone') && (
            <form
              onSubmit={handleSubmitForm}
              className="bg-zinc-950 border border-zinc-800 rounded-xl p-4 space-y-3.5"
            >
              <div className="flex items-center justify-between">
                <div className="font-semibold text-white text-sm flex items-center gap-2">
                  {mode === 'clone' ? (
                    <>
                      <Copy size={15} className="text-violet-400" />
                      Clone &ldquo;{activeProfile.name}&rdquo; into Isolated Vault
                    </>
                  ) : (
                    <>
                      <Plus size={15} className="text-cyan-400" />
                      Create New Empty Vault Profile
                    </>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setMode('list')}
                  className="text-zinc-400 hover:text-white p-1"
                >
                  <X size={14} />
                </button>
              </div>

              {mode === 'clone' && (
                <div className="bg-violet-500/10 border border-violet-500/30 rounded-lg p-2.5 text-[11px] text-violet-200">
                  All {activeNotesCount} active note(s), notebooks, tags, images, and version history will be copied into a fresh IndexedDB database. Cloud file IDs are stripped and background sync starts paused so your main backup stays untouched.
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-300">Vault Name</label>
                  <input
                    type="text"
                    autoFocus
                    placeholder="e.g. Test Import or Work Notes"
                    value={nameInput}
                    onChange={e => handleNameChange(e.target.value)}
                    className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-300">
                    Cloud Subfolder Slug (URL-safe)
                  </label>
                  <input
                    type="text"
                    placeholder="test-import"
                    value={slugInput}
                    onChange={e => {
                      setSlugTouched(true);
                      setSlugInput(e.target.value);
                    }}
                    className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-2 text-cyan-300 font-mono focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <div className="text-[11px] text-zinc-400 flex items-center gap-1.5">
                <FolderGit2 size={13} className="text-cyan-400 shrink-0" />
                Remote backup path:{' '}
                <code className="text-cyan-300 bg-zinc-900 px-1.5 py-0.5 rounded">
                  {rootBackupFolder}/{sanitizeProfileSlug(slugInput || nameInput)}/
                </code>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-300">Vault Color</label>
                  <VaultColorPicker
                    value={colorInput}
                    onChange={setColorInput}
                    previewName={nameInput || 'New Vault'}
                  />
                </div>
                <div className="space-y-1">
                  <label className="text-[11px] font-medium text-zinc-300">
                    Optional PIN / Passphrase Lock
                  </label>
                  <input
                    type="password"
                    placeholder="Leave blank for instant switching"
                    value={pinInput}
                    onChange={e => setPinInput(e.target.value)}
                    className="w-full bg-zinc-900 border border-zinc-700 rounded-lg px-3 py-1.5 text-white focus:outline-none focus:border-cyan-500"
                  />
                </div>
              </div>

              <label className="inline-flex items-center gap-2 text-[11px] text-zinc-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={switchImmediately}
                  onChange={e => setSwitchImmediately(e.target.checked)}
                  className="accent-cyan-500"
                />
                Switch to this vault immediately after creating
              </label>

              {errorMsg && <div className="text-red-400 text-[11px] font-medium">{errorMsg}</div>}

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setMode('list')}
                  className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || !nameInput.trim()}
                  className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-semibold"
                >
                  {busy ? 'Working…' : mode === 'clone' ? 'Clone Vault' : 'Create Empty Vault'}
                </button>
              </div>
            </form>
          )}

          {/* Profiles List */}
          {mode === 'list' && !unlockTarget && !deleteTarget && !editingProfile && (
            <div className="space-y-2.5">
              {profiles.map(profile => {
                const isCurrent = profile.id === activeProfile.id;
                const resolvedColor = resolveProfileColorStyles(profile.color);
                const count = isCurrent ? activeNotesCount : profile.noteCount;
                const canDelete = profiles.length > 1;

                return (
                  <div
                    key={profile.id}
                    className={`p-3.5 rounded-xl border transition flex flex-wrap items-center justify-between gap-3 ${
                      isCurrent
                        ? ''
                        : 'bg-zinc-950/60 border-zinc-800 hover:border-zinc-700'
                    }`}
                    style={isCurrent ? resolvedColor.surfaceTintStyle : undefined}
                  >
                    <div className="flex items-start gap-3 min-w-0 flex-1">
                      <span
                        className="w-3 h-3 rounded-full mt-1 shrink-0"
                        style={resolvedColor.dotStyle}
                        aria-hidden="true"
                      />
                      <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-white text-sm truncate">
                            {profile.name}
                          </span>
                          {isCurrent && (
                            <span className="px-2 py-0.5 rounded-full bg-cyan-500/20 border border-cyan-500/40 text-cyan-300 text-[10px] font-semibold flex items-center gap-1">
                              <Check size={10} /> Active
                            </span>
                          )}
                          {profile.pinHash && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-500/15 border border-amber-500/30 text-amber-300 text-[10px] flex items-center gap-1">
                              <Lock size={9} /> PIN
                            </span>
                          )}
                          {typeof count === 'number' && (
                            <span className="text-[10px] text-zinc-400 bg-zinc-800 px-1.5 py-0.5 rounded-full tabular-nums">
                              {count} note{count === 1 ? '' : 's'}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-zinc-400 flex flex-wrap items-center gap-2">
                          <code className="text-zinc-300 font-mono">
                            {rootBackupFolder}/{profile.slug}/
                          </code>
                          <span className="text-zinc-600">·</span>
                          <span className="text-zinc-500">
                            DB: {profile.id === 'default' ? 'notenotes_desktop_db' : `notenotes-db-${profile.id}`}
                          </span>
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      {!isCurrent && (
                        <button
                          type="button"
                          onClick={() => void handleRequestSwitch(profile)}
                          disabled={busy}
                          className="px-3 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium transition flex items-center gap-1"
                        >
                          {profile.pinHash && <Lock size={11} />}
                          Switch
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || exportingProfileId === profile.id}
                        onClick={() => void handleExportSingleProfile(profile)}
                        className="p-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white disabled:opacity-40 transition"
                        title={`Export "${profile.name}" (.zip)`}
                      >
                        <Download size={14} className={exportingProfileId === profile.id ? 'animate-bounce text-cyan-400' : 'text-cyan-400'} />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(profile)}
                        className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 hover:text-white transition"
                        title="Edit name, color, or PIN lock"
                      >
                        PIN / Edit
                      </button>
                      <button
                        type="button"
                        disabled={!canDelete}
                        onClick={() => {
                          setDeleteTarget(profile);
                          setDeleteConfirmText('');
                        }}
                        className="p-1.5 rounded-lg bg-zinc-800 hover:bg-red-500/20 text-zinc-400 hover:text-red-400 disabled:opacity-30 disabled:pointer-events-none transition"
                        title={canDelete ? 'Delete local vault profile' : 'Cannot delete last remaining profile'}
                      >
                        <Trash2 size={14} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
};
