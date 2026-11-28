import React, { useEffect, useCallback, useState } from 'react';
import { CheckCircle2, Download, Info, RefreshCw, X } from 'lucide-react';
import { useNotesVault } from './hooks/useNotesVault';
import { Sidebar } from './components/Sidebar';
import { EditorArea } from './components/EditorArea';
import { Inspector } from './components/Inspector';
import { CommandPalette } from './components/CommandPalette';
import { TaskAggregatorModal } from './components/TaskAggregatorModal';
import { KnowledgeGraphModal } from './components/KnowledgeGraphModal';
import { SyncSettingsModal } from './components/SyncSettingsModal';
import { VaultStatsModal } from './components/VaultStatsModal';
import { JoplinOptionsModal } from './components/JoplinOptionsModal';
import { NotePropertiesModal } from './components/NotePropertiesModal';
import { ImportAppsModal } from './components/ImportAppsModal';
import { NoteHistoryDrawer } from './components/NoteHistoryDrawer';
import { matchesShortcut } from './services/shortcuts';
import { ShortcutActionId } from './types/note';
import { AvailableAppUpdate, checkForUpdatesSilent } from './lib/updater';

export default function App() {
  const vault = useNotesVault();
  const [startupUpdate, setStartupUpdate] = useState<AvailableAppUpdate | null>(null);
  const [showUpdatePrompt, setShowUpdatePrompt] = useState(false);
  const [isInstallingUpdate, setIsInstallingUpdate] = useState(false);
  const [updateProgressPct, setUpdateProgressPct] = useState<number | null>(null);
  const [updateErrorMsg, setUpdateErrorMsg] = useState<string | null>(null);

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
      'app.knowledgeGraph': () => vault.setIsGraphModalOpen(p => !p), 'app.vaultStats': () => vault.setIsStatsModalOpen(p => !p),
      'app.syncNow': () => vault.triggerSync(), 'app.toggleSidebar': () => vault.setIsSidebarOpen(p => !p),
      'app.toggleNoteList': () => vault.setIsNoteListOpen(p => !p), 'app.toggleInspector': () => vault.setIsInspectorOpen(p => !p),
      'app.cycleLayout': () => vault.cycleEditorMode(), 'app.openOptions': () => vault.setIsOptionsModalOpen(p => !p),
      'note.newNote': () => vault.createNote('Untitled Note', undefined, '', false), 'note.newTodo': () => vault.createNote('Untitled To-do', undefined, '', true),
      'note.findInNote': () => vault.setIsFindReplaceOpen(p => !p), 'note.properties': () => vault.setIsNotePropertiesOpen(p => !p),
      'note.toggleTodoDone': () => active && vault.toggleTodoCompleted(active.id), 'note.duplicate': () => active && vault.duplicateNote(active.id),
      'note.togglePin': () => active && vault.togglePin(active.id), 'note.toggleLock': () => active && vault.toggleLockNote(active.id),
      'note.exportMarkdown': () => active && vault.exportSingleNoteMarkdown(active),
    };
    map[id]?.();
  }, [vault]);

  const handleKeyDown = useCallback((e: KeyboardEvent) => {
    const entries = Object.entries(vault.shortcuts) as [ShortcutActionId, string][];
    for (const [id, combo] of entries) {
      if (!id.startsWith('md.') && matchesShortcut(e, combo)) {
        e.preventDefault();
        runActionById(id);
        return;
      }
    }
  }, [vault.shortcuts, runActionById]);

  useEffect(() => {
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [handleKeyDown]);

  const handleSelectNoteByTitle = (title: string) => {
    const found = vault.notes.find(n => n.title.toLowerCase() === title.toLowerCase() && !n.trash);
    if (found) openNoteTab(found.id);
    else vault.createNote(title);
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-zinc-950 font-sans">
      <Sidebar
        isOpen={vault.isSidebarOpen} onToggleOpen={() => vault.setIsSidebarOpen(!vault.isSidebarOpen)}
        notebooks={vault.notebooks} tags={vault.tags} selectedNotebook={vault.selectedNotebook}
        setSelectedNotebook={vault.setSelectedNotebook} selectedTag={vault.setSelectedTag} selectedTagValue={vault.selectedTag}
        viewFilter={vault.viewFilter} setViewFilter={vault.setViewFilter}
        onCreateNote={(isTodo) => vault.createNote(undefined, undefined, '', Boolean(isTodo))}
        onCreateNotebook={vault.createNotebook} onRenameNotebook={vault.renameNotebook} onDeleteNotebook={vault.deleteNotebook}
        onEmptyInbox={vault.emptyInbox} onEmptyTrash={vault.emptyTrash}
        onImportMarkdownFiles={vault.importMarkdownFiles}
        onOpenSyncModal={() => vault.setIsSyncModalOpen(true)} onOpenTaskModal={() => vault.setIsTaskModalOpen(true)}
        onOpenGraphModal={() => vault.setIsGraphModalOpen(true)} onOpenStatsModal={() => vault.setIsStatsModalOpen(true)}
        onOpenOptionsModal={() => vault.setIsOptionsModalOpen(true)} onOpenImportAppsModal={() => vault.setIsImportAppsModalOpen(true)}
        onOpenCommandPalette={() => vault.setIsCommandPaletteOpen(true)} onTriggerSync={vault.triggerSync}
        isSyncing={vault.isSyncing} syncProgress={vault.syncProgress} shortcuts={vault.shortcuts} notes={vault.notes}
      />
      <EditorArea
        notes={vault.notes} filteredNotes={vault.filteredNotes} notebooks={vault.notebooks}
        selectedNotebook={vault.selectedNotebook} selectedTag={vault.selectedTag} viewFilter={vault.viewFilter}
        activeNote={vault.activeNote} activeNoteId={vault.activeNoteId} setActiveNoteId={vault.setActiveNoteId}
        openTabs={vault.openTabs} setOpenTabs={vault.setOpenTabs}
        onCreateNote={(isTodo) => vault.createNote(undefined, undefined, '', Boolean(isTodo))}
        onUpdateNote={vault.updateNote} onDeleteNote={vault.deleteNote} onRestoreNote={vault.restoreNote}
        onEmptyInbox={vault.emptyInbox} onEmptyTrash={vault.emptyTrash}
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
        editorMode={vault.editorMode} setEditorMode={vault.setEditorMode}
        isFindReplaceOpen={vault.isFindReplaceOpen} setIsFindReplaceOpen={vault.setIsFindReplaceOpen}
        editorPrefs={vault.editorPrefs} onUpdateEditorPrefs={vault.updateEditorPrefs} shortcuts={vault.shortcuts}
        hotstrings={vault.hotstrings} customHotstrings={vault.customHotstrings} onTriggerActionById={runActionById}
      />
      <Inspector
        isOpen={vault.isInspectorOpen} onToggleOpen={() => vault.setIsInspectorOpen(false)}
        activeNote={vault.activeNote} outgoingWikilinks={vault.outgoingWikilinks}
        incomingBacklinks={vault.incomingBacklinks} onSelectNoteByTitle={handleSelectNoteByTitle}
        onOpenStatsModal={() => vault.setIsStatsModalOpen(true)}
      />
      <CommandPalette
        isOpen={vault.isCommandPaletteOpen} onClose={() => vault.setIsCommandPaletteOpen(false)}
        notes={vault.notes} shortcuts={vault.shortcuts} onSelectNote={openNoteTab}
        onCreateNote={(isTodo) => vault.createNote(undefined, undefined, '', Boolean(isTodo))}
        onDuplicateActiveNote={() => vault.activeNote && vault.duplicateNote(vault.activeNote.id)}
        onOpenNoteProperties={() => vault.setIsNotePropertiesOpen(true)}
        onOpenTaskModal={() => vault.setIsTaskModalOpen(true)} onOpenGraphModal={() => vault.setIsGraphModalOpen(true)}
        onOpenStatsModal={() => vault.setIsStatsModalOpen(true)} onOpenOptionsModal={() => vault.setIsOptionsModalOpen(true)}
        onOpenSyncModal={() => vault.setIsSyncModalOpen(true)}
      />
      <TaskAggregatorModal isOpen={vault.isTaskModalOpen} onClose={() => vault.setIsTaskModalOpen(false)} tasks={vault.allTasks} onToggleTask={vault.toggleTaskInNote} />
      <KnowledgeGraphModal isOpen={vault.isGraphModalOpen} onClose={() => vault.setIsGraphModalOpen(false)} notes={vault.notes} onSelectNote={openNoteTab} />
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
        startupUpdate={startupUpdate}
      />
      <NotePropertiesModal isOpen={vault.isNotePropertiesOpen} onClose={() => vault.setIsNotePropertiesOpen(false)} note={vault.activeNote} onUpdateNote={vault.updateNote} onSaveSnapshot={vault.saveRevisionSnapshot} onRestoreRevision={vault.restoreRevision} />
      <SyncSettingsModal
        isOpen={vault.isSyncModalOpen} onClose={() => vault.setIsSyncModalOpen(false)} syncConfig={vault.syncConfig} onUpdateSyncConfig={vault.updateSyncConfig}
        onTriggerSync={vault.triggerSync} onBackupToGoogleDrive={vault.backupToGoogleDrive} driveBackupStatus={vault.driveBackupStatus}
        onScanGoogleDrive={vault.scanAndImportGoogleDrive} onImportCloudDirectory={vault.importCloudDriveDirectory}
        onImportSpecificDriveFiles={vault.importSpecificGoogleDriveFiles} notebooks={vault.notebooks}
        isSyncing={vault.isSyncing} syncProgress={vault.syncProgress} notes={vault.notes} onImportNotes={vault.importNotesBatch} onOpenImportAppsModal={() => vault.setIsImportAppsModalOpen(true)}
        editorPrefs={vault.editorPrefs} onUpdateEditorPrefs={vault.updateEditorPrefs}
        onCleanDuplicatesNow={() => vault.cleanVaultDuplicates({ showEmptyToast: true })}
        onCreateDatedSnapshot={vault.createDatedDriveSnapshot}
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
                    {startupUpdate.mode === 'tauri-native'
                      ? `Update from v${startupUpdate.currentVersion} and relaunch automatically.`
                      : `New GitHub release found (current: v${startupUpdate.currentVersion}).`}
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
            {updateErrorMsg && <div className="text-red-400 text-[11px]">{updateErrorMsg}</div>}
            <div className="flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowUpdatePrompt(false)}
                className="px-2.5 py-1.5 rounded-lg text-zinc-400 hover:bg-zinc-800 transition"
              >
                Later
              </button>
              {startupUpdate.mode === 'tauri-native' ? (
                <button
                  type="button"
                  disabled={isInstallingUpdate}
                  onClick={async () => {
                    setIsInstallingUpdate(true);
                    setUpdateErrorMsg(null);
                    try {
                      await startupUpdate.downloadAndInstall((pct) => setUpdateProgressPct(pct));
                      await startupUpdate.relaunchApp();
                    } catch (err) {
                      setUpdateErrorMsg(
                        err instanceof Error ? err.message : 'Update installation failed.'
                      );
                      setIsInstallingUpdate(false);
                    }
                  }}
                  className="bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white px-3 py-1.5 rounded-lg font-medium flex items-center gap-1.5 transition"
                >
                  {isInstallingUpdate ? (
                    <RefreshCw size={12} className="animate-spin" />
                  ) : (
                    <Download size={12} />
                  )}
                  {isInstallingUpdate
                    ? updateProgressPct !== null
                      ? `Installing (${updateProgressPct}%)...`
                      : 'Installing...'
                    : 'Install & Relaunch'}
                </button>
              ) : (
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
              )}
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
    </div>
  );
}
