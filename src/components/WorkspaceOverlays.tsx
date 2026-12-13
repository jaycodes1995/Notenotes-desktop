import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CloudDownload,
  Download,
  Info,
  Lock,
  PauseCircle,
  RefreshCw,
  Unlock,
  X,
} from 'lucide-react';
import { useNotesVault } from '../hooks/useNotesVault';
import { VaultProfile } from '../types/note';
import { AvailableAppUpdate, checkForUpdatesSilent } from '../lib/updater';
import { verifyProfilePin } from '../services/profileManager';
import { CommandPalette } from './CommandPalette';
import { TaskAggregatorModal } from './TaskAggregatorModal';
import { VaultStatsModal } from './VaultStatsModal';
import { JoplinOptionsModal } from './JoplinOptionsModal';
import { NotePropertiesModal } from './NotePropertiesModal';
import { NoteHistoryDrawer } from './NoteHistoryDrawer';
import { ProfileSwitcherModal } from './ProfileSwitcherModal';
import { QuickNoteMiniWindow } from './QuickNoteMiniWindow';
import { NoteMoverModal } from './NoteMoverModal';
import { FolderMoverModal } from './FolderMoverModal';

interface WorkspaceOverlaysProps {
  vault: ReturnType<typeof useNotesVault>;
  openNoteTab: (id: string) => void;
  onOpenQuickNote: () => void;
  isQuickNoteOverlayOpen: boolean;
  onCloseQuickNoteOverlay: () => void;
  pinUnlockProfile: VaultProfile | null;
  onClosePinUnlock: () => void;
  onClearSelectedNotes?: () => void;
  noteMoverTargetIds?: string[] | null;
  onOpenNoteMover?: (noteIds?: string[]) => void;
  onCloseNoteMover?: () => void;
  folderMoverSourcePath?: string | null;
  onCloseFolderMover?: () => void;
  onRunPluginEditorAction?: (actionKey: string) => void;
  onRunPluginNoteTransformer?: (transformerKey: string, mode: 'apply' | 'export') => void;
}

export const WorkspaceOverlays: React.FC<WorkspaceOverlaysProps> = ({
  vault,
  openNoteTab,
  onOpenQuickNote,
  isQuickNoteOverlayOpen,
  onCloseQuickNoteOverlay,
  pinUnlockProfile,
  onClosePinUnlock,
  onClearSelectedNotes,
  noteMoverTargetIds = null,
  onOpenNoteMover,
  onCloseNoteMover,
  folderMoverSourcePath = null,
  onCloseFolderMover,
  onRunPluginEditorAction,
  onRunPluginNoteTransformer,
}) => {
  const [startupUpdate, setStartupUpdate] = useState<AvailableAppUpdate | null>(null);
  const [showUpdatePrompt, setShowUpdatePrompt] = useState(false);
  const [isDownloadingUpdate, setIsDownloadingUpdate] = useState(false);
  const [updateDownloadPercent, setUpdateDownloadPercent] = useState<number | null>(null);
  const [isUpdateDownloaded, setIsUpdateDownloaded] = useState(false);
  const [updateInstallError, setUpdateInstallError] = useState<string | null>(null);
  const [pinUnlockInput, setPinUnlockInput] = useState('');
  const [pinUnlockError, setPinUnlockError] = useState<string | null>(null);

  useEffect(() => {
    setPinUnlockInput('');
    setPinUnlockError(null);
  }, [pinUnlockProfile]);

  useEffect(() => {
    let cancelled = false;
    void checkForUpdatesSilent().then(update => {
      if (!cancelled && update) {
        setStartupUpdate(update);
        setShowUpdatePrompt(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleConfirmQuickPinUnlock = useCallback(
    async (e: React.FormEvent) => {
      e.preventDefault();
      if (!pinUnlockProfile) return;
      const valid = await verifyProfilePin(pinUnlockProfile, pinUnlockInput);
      if (!valid) {
        setPinUnlockError('Incorrect PIN or passphrase.');
        return;
      }
      const targetId = pinUnlockProfile.id;
      onClosePinUnlock();
      setPinUnlockInput('');
      setPinUnlockError(null);
      await vault.switchProfile(targetId);
    },
    [pinUnlockProfile, pinUnlockInput, onClosePinUnlock, vault]
  );

  return (
    <>
      <CommandPalette
        isOpen={vault.isCommandPaletteOpen}
        onClose={() => vault.setIsCommandPaletteOpen(false)}
        notes={vault.notes}
        shortcuts={vault.shortcuts}
        onSelectNote={openNoteTab}
        onCreateNote={isTodo => vault.createNote(undefined, undefined, '', Boolean(isTodo))}
        onDuplicateActiveNote={() => vault.activeNote && vault.duplicateNote(vault.activeNote.id)}
        onOpenNoteProperties={() => vault.setIsNotePropertiesOpen(true)}
        onOpenTaskModal={() => vault.setIsTaskModalOpen(true)}
        onOpenStatsModal={() => vault.setIsStatsModalOpen(true)}
        onOpenOptionsModal={vault.openOptionsModal}
        onOpenNoteMover={onOpenNoteMover ? () => onOpenNoteMover() : undefined}
        onRunPluginEditorAction={onRunPluginEditorAction}
        onRunPluginNoteTransformer={onRunPluginNoteTransformer}
      />
      <TaskAggregatorModal
        isOpen={vault.isTaskModalOpen}
        onClose={() => vault.setIsTaskModalOpen(false)}
        tasks={vault.allTasks}
        onToggleTask={vault.toggleTaskInNote}
      />
      <VaultStatsModal
        isOpen={vault.isStatsModalOpen}
        onClose={() => vault.setIsStatsModalOpen(false)}
        notes={vault.notes}
        notebooks={vault.notebooks}
        tags={vault.tags}
        syncConfig={vault.syncConfig}
        onSelectNote={openNoteTab}
        onTrashNotesBatch={vault.trashNotesBatch}
        onMergeDuplicateNotes={vault.mergeDuplicateNotes}
        onSelectNotebook={nb => {
          vault.setSelectedNotebook(nb);
          vault.setViewFilter('all');
          vault.setSelectedTag(null);
        }}
        onSelectTag={tag => {
          vault.setSelectedTag(tag);
          vault.setViewFilter('all');
          vault.setSelectedNotebook(null);
        }}
      />
      <JoplinOptionsModal
        isOpen={vault.isOptionsModalOpen}
        initialTab={vault.optionsModalTab}
        onTabChange={vault.setOptionsModalTab}
        onClose={() => vault.setIsOptionsModalOpen(false)}
        editorPrefs={vault.editorPrefs}
        onUpdateEditorPrefs={vault.updateEditorPrefs}
        shortcuts={vault.shortcuts}
        onUpdateShortcuts={vault.updateShortcuts}
        hotstrings={vault.hotstrings}
        onUpdateHotstrings={vault.updateHotstrings}
        customHotstrings={vault.customHotstrings}
        onUpdateCustomHotstrings={vault.updateCustomHotstrings}
        onCleanDuplicatesNow={() => vault.cleanVaultDuplicates({ showEmptyToast: true })}
        startupUpdate={startupUpdate}
        onOpenQuickNote={onOpenQuickNote}
        activeProfile={vault.activeProfile}
        syncConfig={vault.syncConfig}
        onUpdateSyncConfig={vault.updateSyncConfig}
        onTriggerSync={vault.triggerSync}
        onBackupToGoogleDrive={vault.backupToGoogleDrive}
        driveBackupStatus={vault.driveBackupStatus}
        onScanGoogleDrive={vault.scanAndImportGoogleDrive}
        onImportCloudDirectory={vault.importCloudDriveDirectory}
        onImportSpecificDriveFiles={vault.importSpecificGoogleDriveFiles}
        notebooks={vault.notebooks}
        isSyncing={vault.isSyncing}
        syncProgress={vault.syncProgress}
        onUpdateSyncProgress={vault.setSyncProgress}
        notes={vault.notes}
        onImportNotes={vault.importNotesBatch}
        onCreateDatedSnapshot={vault.createDatedDriveSnapshot}
        syncPaused={vault.syncPaused}
        onToggleSyncPaused={vault.toggleSyncPaused}
        driveSessionExpired={vault.driveSessionExpired}
        onReconnectGoogleDrive={vault.reconnectGoogleDrive}
        nextAutoSyncAt={vault.nextAutoSyncAt}
        onImportFiles={vault.importFromOtherApps}
      />
      <NotePropertiesModal
        isOpen={vault.isNotePropertiesOpen}
        onClose={() => vault.setIsNotePropertiesOpen(false)}
        note={vault.activeNote}
        onUpdateNote={vault.updateNote}
        onSaveSnapshot={vault.saveRevisionSnapshot}
        onRestoreRevision={vault.restoreRevision}
      />
      <ProfileSwitcherModal
        isOpen={vault.isProfileModalOpen}
        onClose={() => vault.setIsProfileModalOpen(false)}
        profiles={vault.profiles}
        activeProfile={vault.activeProfile}
        activeNotesCount={vault.notes.filter(n => !n.trash).length}
        syncConfig={vault.syncConfig}
        onSwitchProfile={vault.switchProfile}
        onCreateProfile={vault.createNewProfile}
        onCloneActiveProfile={vault.cloneActiveProfile}
        onUpdateProfileDetails={vault.updateProfileDetails}
        onDeleteProfile={vault.deleteProfile}
      />
      <NoteHistoryDrawer
        isOpen={vault.isHistoryDrawerOpen}
        onClose={() => vault.setIsHistoryDrawerOpen(false)}
        note={vault.activeNote}
        loadVersions={vault.loadNoteVersions}
        onSaveSnapshot={vault.saveRevisionSnapshot}
        onRestoreVersion={vault.restoreNoteVersion}
        onTogglePinVersion={vault.togglePinVersion}
      />
      <NoteMoverModal
        isOpen={Boolean(noteMoverTargetIds && noteMoverTargetIds.length > 0)}
        onClose={() => onCloseNoteMover?.()}
        profileId={vault.activeProfileId}
        activeProfileColor={vault.activeProfile.color}
        activeProfileName={vault.activeProfile.name}
        activeTheme={vault.editorPrefs.theme || 'dark'}
        targetNotes={vault.notes.filter(
          n => !n.trash && Boolean(noteMoverTargetIds?.includes(n.id))
        )}
        notebooks={vault.notebooks}
        allNotes={vault.notes}
        currentNotebook={vault.selectedNotebook}
        onCreateNotebook={vault.createNotebook}
        onMoveNotes={async (ids, target) => {
          const moved = await vault.moveNotesBatch(ids, target);
          if (moved > 0) {
            onClearSelectedNotes?.();
          }
          return moved;
        }}
      />
      <FolderMoverModal
        isOpen={Boolean(folderMoverSourcePath)}
        onClose={() => onCloseFolderMover?.()}
        sourceFolderPath={folderMoverSourcePath}
        notebooks={vault.notebooks}
        allNotes={vault.notes}
        activeProfileColor={vault.activeProfile.color}
        activeProfileName={vault.activeProfile.name}
        activeTheme={vault.editorPrefs.theme || 'dark'}
        onCreateNotebook={vault.createNotebook}
        onMoveFolder={vault.moveFolder}
      />

      {startupUpdate && showUpdatePrompt && (
        <div
          role="dialog"
          aria-label="Desktop update available"
          className="fixed bottom-4 left-4 z-[60] max-w-sm bg-zinc-900/95 border border-cyan-500/40 text-zinc-100 p-3.5 rounded-xl shadow-2xl space-y-2.5 text-xs backdrop-blur-sm"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <Download size={15} className="text-cyan-400 shrink-0 mt-0.5" />
              <div>
                <div className="font-semibold text-white">
                  NoteNotes v{startupUpdate.version} Available
                </div>
                <div className="text-zinc-400">
                  {isUpdateDownloaded
                    ? 'Update downloaded and ready — restarting to install.'
                    : isDownloadingUpdate
                    ? `Downloading update${updateDownloadPercent !== null ? ` (${updateDownloadPercent}%)` : '...'}`
                    : `New GitHub release found (current: v${startupUpdate.currentVersion}).`}
                </div>
                {updateInstallError && (
                  <div className="text-red-400 text-[11px] mt-1">{updateInstallError}</div>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setShowUpdatePrompt(false)}
              className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white shrink-0"
              aria-label="Dismiss update notification"
            >
              <X size={13} />
            </button>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setShowUpdatePrompt(false)}
              className="px-2.5 py-1.5 rounded-lg text-zinc-400 hover:bg-zinc-800 transition"
            >
              Later
            </button>
            {startupUpdate.mode === 'electron-updater' ? (
              isUpdateDownloaded ? (
                <button
                  type="button"
                  onClick={() => {
                    setUpdateInstallError(null);
                    void startupUpdate.relaunchApp().catch(err => {
                      setUpdateInstallError(
                        err instanceof Error ? err.message : 'Failed to restart and install update.'
                      );
                    });
                  }}
                  className="bg-emerald-600 hover:bg-emerald-500 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                >
                  <RefreshCw size={12} />
                  Restart &amp; Install
                </button>
              ) : (
                <button
                  type="button"
                  disabled={isDownloadingUpdate}
                  onClick={() => {
                    setIsDownloadingUpdate(true);
                    setUpdateDownloadPercent(0);
                    setUpdateInstallError(null);
                    void startupUpdate
                      .downloadAndInstall(pct => setUpdateDownloadPercent(pct))
                      .then(async () => {
                        setIsUpdateDownloaded(true);
                        setIsDownloadingUpdate(false);
                        await startupUpdate.relaunchApp();
                      })
                      .catch(err => {
                        setIsDownloadingUpdate(false);
                        setUpdateInstallError(
                          err instanceof Error ? err.message : 'Update download failed.'
                        );
                      });
                  }}
                  className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-60 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                >
                  <Download size={12} />
                  {isDownloadingUpdate
                    ? `Downloading${updateDownloadPercent !== null ? ` ${updateDownloadPercent}%` : '...'}`
                    : 'Install & Relaunch'}
                </button>
              )
            ) : (
              <a
                href={startupUpdate.installerAssets?.[0]?.url || startupUpdate.releaseUrl || '#'}
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => setShowUpdatePrompt(false)}
                className="bg-cyan-600 hover:bg-cyan-500 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
              >
                <Download size={12} />
                Download Update
              </a>
            )}
          </div>
        </div>
      )}

      {vault.driveSessionExpired && (
        <div
          role="status"
          aria-live="polite"
          className="fixed top-4 right-4 z-[65] max-w-md bg-zinc-900/95 border border-amber-500/50 text-amber-100 p-3.5 rounded-xl shadow-2xl space-y-2.5 text-xs backdrop-blur-sm"
        >
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertTriangle size={15} className="text-amber-400 shrink-0 mt-0.5" />
              <div className="leading-snug">
                Google Drive session expired after 1 hour &mdash; click Reconnect Google Drive to
                resume sync
              </div>
            </div>
            <button
              type="button"
              onClick={vault.dismissDriveSessionExpired}
              className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white shrink-0"
              aria-label="Dismiss Drive reconnect prompt"
            >
              <X size={13} />
            </button>
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={vault.dismissDriveSessionExpired}
              className="px-2.5 py-1.5 rounded-lg text-zinc-400 hover:bg-zinc-800 transition"
            >
              Later
            </button>
            <button
              type="button"
              onClick={() => void vault.reconnectGoogleDrive()}
              className="bg-amber-600 hover:bg-amber-500 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
            >
              <RefreshCw size={12} />
              Reconnect Google Drive
            </button>
          </div>
        </div>
      )}

      {vault.toastMessage && (
        <div
          role="status"
          aria-live="polite"
          className="fixed bottom-4 right-4 z-[60] max-w-sm bg-zinc-900/95 border border-zinc-700/90 text-zinc-100 px-3.5 py-2.5 rounded-xl shadow-2xl flex items-center gap-2.5 text-xs backdrop-blur-sm"
        >
          {vault.toastMessage.tone === 'info' ? (
            <Info size={15} className="text-cyan-400 shrink-0" />
          ) : (
            <CheckCircle2 size={15} className="text-emerald-400 shrink-0" />
          )}
          <span className="font-medium leading-snug">{vault.toastMessage.text}</span>
          <button
            type="button"
            onClick={vault.dismissToast}
            className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white shrink-0"
            aria-label="Dismiss notification"
          >
            <X size={13} />
          </button>
        </div>
      )}

      {vault.bulkDeletePrompt && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Confirm bulk deletion during sync"
          className="fixed inset-0 bg-black/75 z-[75] flex items-center justify-center p-4"
        >
          <div className="bg-zinc-900 border border-red-500/40 rounded-xl w-full max-w-md p-5 shadow-2xl space-y-4 text-xs text-zinc-300">
            <div className="flex items-start gap-3">
              <div className="p-2 rounded-lg bg-red-500/15 border border-red-500/30 text-red-400 shrink-0">
                <AlertTriangle size={18} />
              </div>
              <div className="space-y-1">
                <h3 className="font-bold text-sm text-white">Bulk-Delete Guardrail Triggered</h3>
                <p className="text-red-200 font-medium leading-relaxed">
                  Sync is about to delete {vault.bulkDeletePrompt.deleteCount} note
                  {vault.bulkDeletePrompt.deleteCount === 1 ? '' : 's'} from{' '}
                  {vault.bulkDeletePrompt.target}. Approve or Cancel?
                </p>
              </div>
            </div>

            <div className="bg-zinc-950/70 border border-zinc-800 rounded-lg p-3 text-[11px] text-zinc-400 leading-relaxed">
              {vault.bulkDeletePrompt.summary}
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={vault.cancelBulkDeletePrompt}
                className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => void vault.approveBulkDeletePrompt()}
                className="px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white font-semibold transition"
              >
                Approve &amp; Delete {vault.bulkDeletePrompt.deleteCount} Note
                {vault.bulkDeletePrompt.deleteCount === 1 ? '' : 's'}
              </button>
            </div>
          </div>
        </div>
      )}

      {vault.emptyVaultPrompt && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Empty vault sync protection"
          className="fixed inset-0 bg-black/75 z-[75] flex items-center justify-center p-4"
        >
          <div className="bg-zinc-900 border border-amber-500/40 rounded-xl w-full max-w-md p-5 shadow-2xl space-y-4 text-xs text-zinc-300">
            <div className="flex items-start justify-between gap-2">
              <div className="flex items-start gap-3">
                <div className="p-2 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-400 shrink-0">
                  <PauseCircle size={18} />
                </div>
                <div className="space-y-1">
                  <h3 className="font-bold text-sm text-white">Empty-Vault Protection Active</h3>
                  <p className="text-zinc-300 leading-relaxed">{vault.emptyVaultPrompt.reason}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={vault.dismissEmptyVaultPrompt}
                className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white shrink-0"
                aria-label="Close"
              >
                <X size={14} />
              </button>
            </div>

            <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={vault.pauseSyncFromEmptyVaultPrompt}
                className="px-3.5 py-2 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium flex items-center justify-center gap-1.5 transition"
              >
                <PauseCircle size={13} className="text-amber-400" />
                Pause Sync until Import
              </button>
              <button
                type="button"
                onClick={() => void vault.restoreFromGoogleDriveForEmptyVault()}
                className="px-4 py-2 rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white font-semibold flex items-center justify-center gap-1.5 transition"
              >
                <CloudDownload size={13} />
                Restore from Google Drive
              </button>
            </div>
          </div>
        </div>
      )}

      {pinUnlockProfile && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Unlock vault profile"
          className="fixed inset-0 bg-black/75 z-[75] flex items-center justify-center p-4"
        >
          <form
            onSubmit={handleConfirmQuickPinUnlock}
            className="bg-zinc-900 border border-amber-500/40 rounded-xl w-full max-w-sm p-5 shadow-2xl space-y-3.5 text-xs text-zinc-300"
          >
            <div className="flex items-center justify-between">
              <div className="font-bold text-sm text-white flex items-center gap-2">
                <Lock size={15} className="text-amber-400" />
                Unlock &ldquo;{pinUnlockProfile.name}&rdquo;
              </div>
              <button
                type="button"
                onClick={onClosePinUnlock}
                className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white"
                aria-label="Close"
              >
                <X size={14} />
              </button>
            </div>
            <p className="text-zinc-400">
              Enter the PIN or passphrase to open this isolated vault.
            </p>
            <input
              type="password"
              autoFocus
              placeholder="PIN / passphrase..."
              value={pinUnlockInput}
              onChange={e => setPinUnlockInput(e.target.value)}
              className="w-full bg-zinc-950 border border-zinc-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:border-cyan-500"
            />
            {pinUnlockError && (
              <div className="text-red-400 text-[11px] font-medium">{pinUnlockError}</div>
            )}
            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClosePinUnlock}
                className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-200 font-medium"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={!pinUnlockInput.trim()}
                className="px-4 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5"
              >
                <Unlock size={13} /> Unlock
              </button>
            </div>
          </form>
        </div>
      )}

      {isQuickNoteOverlayOpen && (
        <QuickNoteMiniWindow
          mode="overlay"
          onClose={onCloseQuickNoteOverlay}
          activeProfileId={vault.activeProfileId}
          notebooks={vault.notebooks}
          notes={vault.notes}
          activeNote={vault.activeNote}
          selectedNotebook={vault.selectedNotebook}
          hotstrings={vault.hotstrings}
          customHotstrings={vault.customHotstrings}
          onExternalNoteSaved={(savedNote, pid) => {
            vault.applyExternalNoteUpdate(savedNote, pid);
            if (pid === vault.activeProfileId) {
              vault.showToast(`Quick note saved: "${savedNote.title}"`);
            } else {
              const targetProf = vault.profiles.find(p => p.id === pid);
              vault.showToast(
                `Quick note saved to ${targetProf?.name || pid}: "${savedNote.title}"`
              );
            }
          }}
          onExternalNotebookCreated={(notebookPath, pid) => {
            if (pid === vault.activeProfileId) {
              void vault.createNotebook(notebookPath);
            }
          }}
        />
      )}
    </>
  );
};
