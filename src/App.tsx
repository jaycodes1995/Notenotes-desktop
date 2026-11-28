import React, { useEffect, useCallback } from 'react';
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

export default function App() {
  const vault = useNotesVault();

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
        onTogglePin={vault.togglePin} onToggleTodoType={vault.toggleTodoType} onToggleTodoCompleted={vault.toggleTodoCompleted}
        onToggleLock={vault.toggleLockNote} onDuplicateNote={vault.duplicateNote}
        onExportMarkdown={vault.exportSingleNoteMarkdown} onExportHtml={vault.exportSingleNoteHtml}
        onSelectNoteByTitle={handleSelectNoteByTitle}
        searchQuery={vault.searchQuery} setSearchQuery={vault.setSearchQuery}
        isNoteListOpen={vault.isNoteListOpen} onToggleNoteList={() => vault.setIsNoteListOpen(!vault.isNoteListOpen)}
        onToggleSidebar={() => vault.setIsSidebarOpen(!vault.isSidebarOpen)}
        isInspectorOpen={vault.isInspectorOpen} onToggleInspector={() => vault.setIsInspectorOpen(!vault.isInspectorOpen)}
        onToggleTask={vault.toggleTaskInNote} onOpenStatsModal={() => vault.setIsStatsModalOpen(true)}
        onOpenOptionsModal={() => vault.setIsOptionsModalOpen(true)} onOpenNoteProperties={() => vault.setIsNotePropertiesOpen(true)}
        onOpenHistoryDrawer={() => vault.setIsHistoryDrawerOpen(true)}
        onFlushVersionSnapshot={vault.flushEditSnapshotIfDirty}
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
      />
      <NotePropertiesModal isOpen={vault.isNotePropertiesOpen} onClose={() => vault.setIsNotePropertiesOpen(false)} note={vault.activeNote} onUpdateNote={vault.updateNote} onSaveSnapshot={vault.saveRevisionSnapshot} onRestoreRevision={vault.restoreRevision} />
      <SyncSettingsModal
        isOpen={vault.isSyncModalOpen} onClose={() => vault.setIsSyncModalOpen(false)} syncConfig={vault.syncConfig} onUpdateSyncConfig={vault.updateSyncConfig}
        onTriggerSync={vault.triggerSync} onScanGoogleDrive={vault.scanAndImportGoogleDrive} onImportCloudDirectory={vault.importCloudDriveDirectory}
        isSyncing={vault.isSyncing} syncProgress={vault.syncProgress} notes={vault.notes} onImportNotes={vault.importNotesBatch} onOpenImportAppsModal={() => vault.setIsImportAppsModalOpen(true)}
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
    </div>
  );
}
