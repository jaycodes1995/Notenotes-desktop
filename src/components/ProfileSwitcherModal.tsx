import React, { useEffect, useState } from 'react';
import {
  Archive,
  Check,
  Copy,
  Download,
  FolderGit2,
  KeyRound,
  Layers,
  Lock,
  Pipette,
  Plus,
  ShieldCheck,
  Trash2,
  Unlock,
  Upload,
  X,
} from 'lucide-react';
import { ProfileColorValue, SyncConfig, VaultProfile } from '../types/note';
import {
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
  onSwitchProfile: (profileId: string) => Promise<boolean>;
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
}

type ModalMode = 'list' | 'create' | 'clone';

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
    const defaultName =
      nextMode === 'clone' ? `${activeProfile.name} Copy` : 'Test Import';
    setNameInput(defaultName);
    setSlugInput(sanitizeProfileSlug(defaultName));
    setSlugTouched(false);
    setColorInput(nextMode === 'clone' ? 'violet' : 'emerald');
    setPinInput('');
    setSwitchImmediately(true);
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
            <div className="flex flex-wrap items-center justify-between gap-2 bg-zinc-950/70 border border-zinc-800 rounded-xl p-3.5">
              <div className="space-y-0.5">
                <div className="text-white font-semibold flex items-center gap-1.5">
                  <ShieldCheck size={14} className="text-emerald-400" />
                  Strict Local &amp; Cloud Isolation
                </div>
                <p className="text-[11px] text-zinc-400">
                  Each vault uses its own IndexedDB database, OAuth credentials, and cloud folder{' '}
                  <code className="text-cyan-300">{rootBackupFolder}/&lt;slug&gt;/</code>.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => void handleExportAllProfiles()}
                  disabled={busy}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 disabled:opacity-50 text-zinc-200 font-medium flex items-center gap-1.5 transition text-xs"
                  title="Export all vault profiles, manifests, notes, and images to NoteNotes_Backup.zip"
                >
                  <Archive size={13} className="text-cyan-400" />
                  <span>Export All (.zip)</span>
                </button>
                <label className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium flex items-center gap-1.5 cursor-pointer transition text-xs">
                  <Upload size={13} className="text-emerald-400" />
                  <span>Restore (.zip)</span>
                  <input type="file" accept=".zip" onChange={handleImportZipBackup} className="hidden" />
                </label>
                <button
                  type="button"
                  onClick={() => openCreateForm('clone')}
                  className="px-2.5 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium flex items-center gap-1.5 transition text-xs"
                >
                  <Copy size={13} className="text-violet-400" />
                  Clone Active
                </button>
                <button
                  type="button"
                  onClick={() => openCreateForm('create')}
                  className="px-2.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-medium flex items-center gap-1.5 transition text-xs"
                >
                  <Plus size={14} />
                  New Empty Vault
                </button>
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
