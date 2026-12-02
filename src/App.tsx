import React, { useEffect, useCallback, useRef, useState } from 'react';
import { AlertTriangle, CheckCircle2, CloudDownload, Download, Info, Lock, PauseCircle, RefreshCw, Unlock, X } from 'lucide-react';
import { useNotesVault } from './hooks/useNotesVault';
import { usePaneWidths } from './hooks/usePaneWidths';
import { Sidebar } from './components/Sidebar';
import { EditorArea } from './components/EditorArea';
import { Inspector } from './components/Inspector';
import { ResizeHandle } from './components/ResizeHandle';
import { CommandPalette } from './components/CommandPalette';
import { TaskAggregatorModal } from './components/TaskAggregatorModal';
import { SyncSettingsModal } from './components/SyncSettingsModal';
import { VaultStatsModal } from './components/VaultStatsModal';
import { JoplinOptionsModal } from './components/JoplinOptionsModal';
import { NotePropertiesModal } from './components/NotePropertiesModal';
import { ImportAppsModal } from './components/ImportAppsModal';
import { NoteHistoryDrawer } from './components/NoteHistoryDrawer';
import { ProfileSwitcherModal } from './components/ProfileSwitcherModal';
import { QuickNoteMiniWindow } from './components/QuickNoteMiniWindow';
import { matchesShortcut } from './services/shortcuts';
import { ShortcutActionId, VaultProfile } from './types/note';
import { AvailableAppUpdate, checkForUpdatesSilent } from './lib/updater';
import { handleWebOAuthPopupReturnIfPresent } from './services/auth/directOAuth';
import { verifyProfilePin } from './services/profileManager';
import {
  getElectronDesktopBridge,
  getTrayBehaviorSettings,
  matchesElectronAccelerator,
  syncTraySettingsToElectron,
} from './services/desktopTraySettings';

export default function App() {
  useEffect(() => {
    handleWebOAuthPopupReturnIfPresent();
  }, []);

  const vault = useNotesVault();
  const {
    widths,
    setSidebarWidth,
    setNoteListWidth,
    setInspectorWidth,
    setSplitRatio,
    resetSidebarWidth,
    resetNoteListWidth,
    resetInspectorWidth,
    resetSplitRatio,
  } = usePaneWidths();
  const sidebarDragStartWidthRef = useRef<number>(widths.sidebarWidth);
  const inspectorDragStartWidthRef = useRef<number>(widths.inspectorWidth);
  const [startupUpdate, setStartupUpdate] = useState<AvailableAppUpdate | null>(null);
  const [showUpdatePrompt, setShowUpdatePrompt] = useState(false);
  const [pinUnlockProfile, setPinUnlockProfile] = useState<VaultProfile | null>(null);
  const [pinUnlockInput, setPinUnlockInput] = useState('');
  const [pinUnlockError, setPinUnlockError] = useState<string | null>(null);
  const [isQuickNoteOverlayOpen, setIsQuickNoteOverlayOpen] = useState(false);
  const [jumpToHeadingRequest, setJumpToHeadingRequest] = useState<{
    text: string;
    lineIndex: number;
    nonce: number;
  } | null>(null);

  useEffect(() => {
    const initialTray = getTrayBehaviorSettings();
    const isElectron = Boolean(
      (window as Window & { electronAPI?: { isElectron?: boolean } }).electronAPI?.isElectron
    );
    if (isElectron) {
      document.body.classList.add('is-electron');
      document.documentElement.setAttribute('data-electron', 'true');
      void syncTraySettingsToElectron({
        minimizeToTray: initialTray.minimizeToTray,
        quickNoteGlobalShortcut: initialTray.quickNoteGlobalShortcut,
        quickNoteShortcut: initialTray.quickNoteShortcut,
      });
    }
  }, []);

  const handleOpenQuickNote = useCallback(() => {
    const api = getElectronDesktopBridge();
    if (api?.isElectron && api.openQuickNoteWindow) {
      void api.openQuickNoteWindow();
      return;
    }
    setIsQuickNoteOverlayOpen(true);
  }, []);

  useEffect(() => {
    const activeTheme = vault.editorPrefs.theme || 'dark';
    document.documentElement.setAttribute('data-theme', activeTheme);
  }, [vault.editorPrefs.theme]);

  useEffect(() => {
    let styleEl = document.getElementById('notenotes-custom-css') as HTMLStyleElement | null;
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'notenotes-custom-css';
      document.head.appendChild(styleEl);
    }
    styleEl.textContent = vault.editorPrefs.customCss || '';
  }, [vault.editorPrefs.customCss]);

  useEffect(() => {
    let cancelled = false;
    void checkForUpdatesSilent().then((update) => {
      if (!cancelled && update) {
        setStartupUpdate(update);
        setShowUpdatePrompt(true);
      }
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const openNoteTab = useCallback((id: string) => {
    vault.setActiveNoteId(id);
    if (!vault.openTabs.includes(id)) vault.setOpenTabs(prev => [...prev, id]);
  }, [vault]);

  const runActionById = useCallback((id: ShortcutActionId) => {
    const active = vault.activeNote;
    const map: Partial<Record<ShortcutActionId, () => void>> = {
      'app.commandPalette': () => vault.setIsCommandPaletteOpen(p => !p), 'app.globalTasks': () => vault.setIsTaskModalOpen(p => !p),
      'app.vaultStats': () => vault.setIsStatsModalOpen(p => !p),
      'app.syncNow': () => vault.triggerSync(), 'app.toggleSidebar': () => vault.setIsSidebarOpen(p => !p),
      'app.toggleNoteList': () => vault.setIsNoteListOpen(p => !p), 'app.toggleInspector': () => vault.setIsInspectorOpen(p => !p),
      'app.cycleLayout': () => vault.cycleEditorMode(), 'app.openOptions': () => vault.setIsOptionsModalOpen(p => !p),
      'app.openQuickNote': () => handleOpenQuickNote(),
      'note.newNote': () => vault.createNote('Untitled Note', undefined, '', false), 'note.newTodo': () => vault.createNote('Untitled To-do', undefined, '', true),
      'note.findInNote': () => vault.setIsFindReplaceOpen(p => !p), 'note.properties': () => vault.setIsNotePropertiesOpen(p => !p),
      'note.toggleTodoDone': () => active && vault.toggleTodoCompleted(active.id), 'note.duplicate': () => active && vault.duplicateNote(active.id),
      'note.togglePin': () => active && vault.togglePin(active.id), 'note.toggleLock': () => active && vault.toggleLockNote(active.id),
      'note.exportMarkdown': () => active && vault.exportSingleNoteMarkdown(active),
    };
    map[id]?.();
  }, [vault]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    const settings = getTrayBehaviorSettings();
    if (
      settings.quickNoteGlobalShortcut &&
      settings.quickNoteShortcut &&
      matchesElectronAccelerator(e, settings.quickNoteShortcut)
    ) {
      e.preventDefault();
      handleOpenQuickNote();
      return;
    }
    const entries = Object.entries(vault.shortcuts) as [ShortcutActionId, string][];
    for (const [id, combo] of entries) {
      if (!id.startsWith('md.') && matchesShortcut(e, combo)) {
        e.preventDefault();
        runActionById(id);
        return;
      }
    }
  }, [vault.shortcuts, runActionById, handleOpenQuickNote]);

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  const handleSelectNoteByTitle = (title: string) => {
    const found = vault.notes.find(n => n.title.toLowerCase() === title.toLowerCase() && !n.trash);
    if (found) openNoteTab(found.id);
    else vault.createNote(title);
  };

  const handleSidebarSelectProfile = useCallback(
    (profile: VaultProfile) => {
      if (profile.id === vault.activeProfileId) return;
      if (profile.pinHash) {
        setPinUnlockProfile(profile);
        setPinUnlockInput('');
        setPinUnlockError(null);
        return;
      }
      void vault.switchProfile(profile.id);
    },
    [vault]
  );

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
      setPinUnlockProfile(null);
      setPinUnlockInput('');
      setPinUnlockError(null);
      await vault.switchProfile(targetId);
    },
    [pinUnlockProfile, pinUnlockInput, vault]
  );

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-zinc-950 font-sans">
      <Sidebar
        isOpen={vault.isSidebarOpen} onToggleOpen={() => vault.setIsSidebarOpen(!vault.isSidebarOpen)}
        notebooks={vault.notebooks} tags={vault.tags} selectedNotebook={vault.selectedNotebook}
        setSelectedNotebook={vault.setSelectedNotebook} selectedTag={vault.setSelectedTag} selectedTagValue={vault.selectedTag}
        viewFilter={vault.viewFilter} setViewFilter={vault.setViewFilter}
        onCreateNote={(isTodo) => vault.createNote(undefined, undefined, '', Boolean(isTodo))}
        onCreateNotebook={vault.createNotebook} onRenameNotebook={vault.renameNotebook} onDeleteNotebook={vault.deleteNotebook}
        onEmptyTrash={vault.emptyTrash}
        onImportMarkdownFiles={vault.importMarkdownFiles}
        onOpenSyncModal={() => vault.setIsSyncModalOpen(true)} onOpenTaskModal={() => vault.setIsTaskModalOpen(true)}
        onOpenStatsModal={() => vault.setIsStatsModalOpen(true)}
        onOpenOptionsModal={() => vault.setIsOptionsModalOpen(true)} onOpenImportAppsModal={() => vault.setIsImportAppsModalOpen(true)}
        onOpenCommandPalette={() => vault.setIsCommandPaletteOpen(true)} onTriggerSync={() => void vault.triggerSync()}
        isSyncing={vault.isSyncing} syncProgress={vault.syncProgress} onDismissSyncProgress={vault.dismissSyncProgress}
        driveBackupStatus={vault.driveBackupStatus} syncConfig={vault.syncConfig}
        syncPaused={vault.syncPaused} onToggleSyncPaused={vault.toggleSyncPaused}
        shortcuts={vault.shortcuts} notes={vault.notes}
        profiles={vault.profiles}
        activeProfile={vault.activeProfile}
        onSelectProfile={handleSidebarSelectProfile}
        onOpenProfileModal={() => vault.setIsProfileModalOpen(true)}
        onOpenQuickNote={handleOpenQuickNote}
        nextAutoSyncAt={vault.nextAutoSyncAt}
        width={widths.sidebarWidth}
      />
      {vault.isSidebarOpen && (
        <ResizeHandle
          ariaLabel="Resize notebook sidebar"
          title="Drag to resize sidebar · Double-click to reset (240px)"
          onDragStart={() => {
            sidebarDragStartWidthRef.current = widths.sidebarWidth;
          }}
          onDrag={(deltaX) => {
            setSidebarWidth(sidebarDragStartWidthRef.current + deltaX);
          }}
          onDoubleClick={resetSidebarWidth}
        />
      )}
      <EditorArea
        profileId={vault.activeProfileId}
        notes={vault.notes} filteredNotes={vault.filteredNotes} notebooks={vault.notebooks}
        selectedNotebook={vault.selectedNotebook} selectedTag={vault.selectedTag} viewFilter={vault.viewFilter}
        includeSubnotebooks={vault.includeSubnotebooks} setIncludeSubnotebooks={vault.setIncludeSubnotebooks}
        activeNote={vault.activeNote} activeNoteId={vault.activeNoteId} setActiveNoteId={vault.setActiveNoteId}
        openTabs={vault.openTabs} setOpenTabs={vault.setOpenTabs}
        onCreateNote={(isTodo) => vault.createNote(undefined, undefined, '', Boolean(isTodo))}
        onUpdateNote={vault.updateNote} onDeleteNote={vault.deleteNote} onRestoreNote={vault.restoreNote}
        onEmptyTrash={vault.emptyTrash}
        onTogglePin={vault.togglePin} onToggleTodoType={vault.toggleTodoType} onToggleTodoCompleted={vault.toggleTodoCompleted}
        onToggleLock={vault.toggleLockNote} onDuplicateNote={vault.duplicateNote}
        onExportMarkdown={vault.exportSingleNoteMarkdown} onExportHtml={vault.exportSingleNoteHtml}
        onSelectNoteByTitle={handleSelectNoteByTitle}
        searchQuery={vault.searchQuery} setSearchQuery={vault.setSearchQuery}
        isNoteListOpen={vault.isNoteListOpen} onToggleNoteList={() => vault.setIsNoteListOpen(!vault.isNoteListOpen)}
        onToggleSidebar={() => vault.setIsSidebarOpen(!vault.isSidebarOpen)}
        isInspectorOpen={vault.isInspectorOpen} onToggleInspector={() => vault.setIsInspectorOpen(!vault.isInspectorOpen)}
        onToggleTask={vault.toggleTaskInNote} onOpenStatsModal={() => vault.setIsStatsModalOpen(true)}
        onOpenOptionsModal={() => vault.setIsOptionsModalOpen(true)} onOpenSyncModal={() => vault.setIsSyncModalOpen(true)} onOpenNoteProperties={() => vault.setIsNotePropertiesOpen(true)}
        onOpenHistoryDrawer={() => vault.setIsHistoryDrawerOpen(true)}
        onFlushVersionSnapshot={vault.flushEditSnapshotIfDirty}
        driveBackupStatus={vault.driveBackupStatus}
        syncPaused={vault.syncPaused}
        onToggleSyncPaused={vault.toggleSyncPaused}
        editorMode={vault.editorMode} setEditorMode={vault.setEditorMode}
        jumpToHeadingRequest={jumpToHeadingRequest}
        isFindReplaceOpen={vault.isFindReplaceOpen} setIsFindReplaceOpen={vault.setIsFindReplaceOpen}
        editorPrefs={vault.editorPrefs} onUpdateEditorPrefs={vault.updateEditorPrefs} shortcuts={vault.shortcuts}
        hotstrings={vault.hotstrings} customHotstrings={vault.customHotstrings} onTriggerActionById={runActionById}
        noteListWidth={widths.noteListWidth}
        onResizeNoteList={setNoteListWidth}
        onResetNoteListWidth={resetNoteListWidth}
        splitRatio={widths.splitRatio}
        onResizeSplitRatio={setSplitRatio}
        onResetSplitRatio={resetSplitRatio}
      />
      {vault.isInspectorOpen && vault.activeNote && (
        <ResizeHandle
          ariaLabel="Resize inspector panel"
          title="Drag to resize inspector · Double-click to reset (280px)"
          onDragStart={() => {
            inspectorDragStartWidthRef.current = widths.inspectorWidth;
          }}
          onDrag={(deltaX) => {
            setInspectorWidth(inspectorDragStartWidthRef.current - deltaX);
          }}
          onDoubleClick={resetInspectorWidth}
        />
      )}
      <Inspector
        isOpen={vault.isInspectorOpen} onToggleOpen={() => vault.setIsInspectorOpen(false)}
        activeNote={vault.activeNote} outgoingWikilinks={vault.outgoingWikilinks}
        incomingBacklinks={vault.incomingBacklinks} onSelectNoteByTitle={handleSelectNoteByTitle}
        onJumpToHeading={(text, lineIndex) => setJumpToHeadingRequest({ text, lineIndex, nonce: Date.now() })}
        onOpenStatsModal={() => vault.setIsStatsModalOpen(true)}
        width={widths.inspectorWidth}
      />
      <CommandPalette
        isOpen={vault.isCommandPaletteOpen} onClose={() => vault.setIsCommandPaletteOpen(false)}
        notes={vault.notes} shortcuts={vault.shortcuts} onSelectNote={openNoteTab}
        onCreateNote={(isTodo) => vault.createNote(undefined, undefined, '', Boolean(isTodo))}
        onDuplicateActiveNote={() => vault.activeNote && vault.duplicateNote(vault.activeNote.id)}
        onOpenNoteProperties={() => vault.setIsNotePropertiesOpen(true)}
        onOpenTaskModal={() => vault.setIsTaskModalOpen(true)}
        onOpenStatsModal={() => vault.setIsStatsModalOpen(true)} onOpenOptionsModal={() => vault.setIsOptionsModalOpen(true)}
        onOpenSyncModal={() => vault.setIsSyncModalOpen(true)}
      />
      <TaskAggregatorModal isOpen={vault.isTaskModalOpen} onClose={() => vault.setIsTaskModalOpen(false)} tasks={vault.allTasks} onToggleTask={vault.toggleTaskInNote} />
      <VaultStatsModal
        isOpen={vault.isStatsModalOpen} onClose={() => vault.setIsStatsModalOpen(false)}
        notes={vault.notes} notebooks={vault.notebooks} tags={vault.tags} syncConfig={vault.syncConfig}
        onSelectNote={openNoteTab} onTrashNotesBatch={vault.trashNotesBatch} onMergeDuplicateNotes={vault.mergeDuplicateNotes}
        onSelectNotebook={(nb) => { vault.setSelectedNotebook(nb); vault.setViewFilter('all'); vault.setSelectedTag(null); }}
        onSelectTag={(tag) => { vault.setSelectedTag(tag); vault.setViewFilter('all'); vault.setSelectedNotebook(null); }}
        onCreateSummaryNote={vault.createNote}
      />
      <JoplinOptionsModal
        isOpen={vault.isOptionsModalOpen} onClose={() => vault.setIsOptionsModalOpen(false)}
        editorPrefs={vault.editorPrefs} onUpdateEditorPrefs={vault.updateEditorPrefs}
        shortcuts={vault.shortcuts} onUpdateShortcuts={vault.updateShortcuts}
        hotstrings={vault.hotstrings} onUpdateHotstrings={vault.updateHotstrings} customHotstrings={vault.customHotstrings} onUpdateCustomHotstrings={vault.updateCustomHotstrings}
        onCleanDuplicatesNow={() => vault.cleanVaultDuplicates({ showEmptyToast: true })}
        onSafeResetVault={vault.safeResetVaultForFreshImport}
        activeNotesCount={vault.notes.filter(n => !n.trash).length}
        startupUpdate={startupUpdate}
        onOpenQuickNote={handleOpenQuickNote}
      />
      <NotePropertiesModal isOpen={vault.isNotePropertiesOpen} onClose={() => vault.setIsNotePropertiesOpen(false)} note={vault.activeNote} onUpdateNote={vault.updateNote} onSaveSnapshot={vault.saveRevisionSnapshot} onRestoreRevision={vault.restoreRevision} />
      <SyncSettingsModal
        isOpen={vault.isSyncModalOpen} onClose={() => vault.setIsSyncModalOpen(false)}
        activeProfile={vault.activeProfile}
        syncConfig={vault.syncConfig} onUpdateSyncConfig={vault.updateSyncConfig}
        onTriggerSync={vault.triggerSync} onBackupToGoogleDrive={vault.backupToGoogleDrive} driveBackupStatus={vault.driveBackupStatus}
        onScanGoogleDrive={vault.scanAndImportGoogleDrive} onImportCloudDirectory={vault.importCloudDriveDirectory}
        onImportSpecificDriveFiles={vault.importSpecificGoogleDriveFiles} notebooks={vault.notebooks}
        isSyncing={vault.isSyncing} syncProgress={vault.syncProgress} onUpdateSyncProgress={vault.setSyncProgress} notes={vault.notes} onImportNotes={vault.importNotesBatch} onOpenImportAppsModal={() => vault.setIsImportAppsModalOpen(true)}
        editorPrefs={vault.editorPrefs} onUpdateEditorPrefs={vault.updateEditorPrefs}
        onCleanDuplicatesNow={() => vault.cleanVaultDuplicates({ showEmptyToast: true })}
        onCreateDatedSnapshot={vault.createDatedDriveSnapshot}
        syncPaused={vault.syncPaused}
        onToggleSyncPaused={vault.toggleSyncPaused}
        driveSessionExpired={vault.driveSessionExpired}
        onReconnectGoogleDrive={vault.reconnectGoogleDrive}
        nextAutoSyncAt={vault.nextAutoSyncAt}
        onSafeResetVault={vault.safeResetVaultForFreshImport}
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
      <ImportAppsModal isOpen={vault.isImportAppsModalOpen} onClose={() => vault.setIsImportAppsModalOpen(false)} onImportFiles={vault.importFromOtherApps} isSyncing={vault.isSyncing} syncProgress={vault.syncProgress} />
      <NoteHistoryDrawer
        isOpen={vault.isHistoryDrawerOpen}
        onClose={() => vault.setIsHistoryDrawerOpen(false)}
        note={vault.activeNote}
        loadVersions={vault.loadNoteVersions}
        onSaveSnapshot={vault.saveRevisionSnapshot}
        onRestoreVersion={vault.restoreNoteVersion}
        onTogglePinVersion={vault.togglePinVersion}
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
                  New GitHub release found (current: v{startupUpdate.currentVersion}).
                </div>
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
            <a
              href={
                startupUpdate.installerAssets?.[0]?.url ||
                startupUpdate.releaseUrl ||
                '#'
              }
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setShowUpdatePrompt(false)}
              className="bg-cyan-600 hover:bg-cyan-500 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
            >
              <Download size={12} />
              Download Update
            </a>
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
                Google Drive session expired after 1 hour &mdash; click Reconnect Google Drive to resume sync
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

      {/* Bulk-Delete Sync Circuit Breaker Confirmation Dialog */}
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
                <h3 className="font-bold text-sm text-white">
                  Bulk-Delete Guardrail Triggered
                </h3>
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

      {/* Empty-Vault Sync Protection Dialog */}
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
                  <h3 className="font-bold text-sm text-white">
                    Empty-Vault Protection Active
                  </h3>
                  <p className="text-zinc-300 leading-relaxed">
                    {vault.emptyVaultPrompt.reason}
                  </p>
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
      {/* Quick PIN Unlock Prompt when switching from Sidebar dropdown */}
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
                onClick={() => setPinUnlockProfile(null)}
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
                onClick={() => setPinUnlockProfile(null)}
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
          onClose={() => setIsQuickNoteOverlayOpen(false)}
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
    </div>
  );
}
