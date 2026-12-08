import React, { useRef, useState } from 'react';
import { useNotesVault } from './hooks/useNotesVault';
import { usePaneWidths } from './hooks/usePaneWidths';
import { useWorkspaceEffects } from './hooks/useWorkspaceEffects';
import { Sidebar } from './components/Sidebar';
import { EditorArea } from './components/EditorArea';
import { Inspector } from './components/Inspector';
import { ResizeHandle } from './components/ResizeHandle';
import { WorkspaceOverlays } from './components/WorkspaceOverlays';

export default function App() {
  const vault = useNotesVault();
  const {
    widths, setSidebarWidth, setNoteListWidth, setInspectorWidth, setSplitRatio,
    resetSidebarWidth, resetNoteListWidth, resetInspectorWidth, resetSplitRatio,
  } = usePaneWidths();
  const {
    pinUnlockProfile, setPinUnlockProfile, isQuickNoteOverlayOpen, setIsQuickNoteOverlayOpen,
    selectedNoteIds, setSelectedNoteIds, noteMoverTargetIds, openNoteMover, closeNoteMover,
    handleOpenQuickNote, openNoteTab, runActionById, runPluginEditorAction, runPluginNoteTransformer,
    handleSelectNoteByTitle, handleSidebarSelectProfile,
  } = useWorkspaceEffects(vault);
  const sidebarDragStartWidthRef = useRef<number>(widths.sidebarWidth);
  const inspectorDragStartWidthRef = useRef<number>(widths.inspectorWidth);
  const [jumpToHeadingRequest, setJumpToHeadingRequest] = useState<{
    text: string;
    lineIndex: number;
    nonce: number;
  } | null>(null);

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-zinc-950 font-sans">
      <Sidebar
        isOpen={vault.isSidebarOpen} onToggleOpen={() => vault.setIsSidebarOpen(!vault.isSidebarOpen)}
        notebooks={vault.notebooks} tags={vault.tags} selectedNotebook={vault.selectedNotebook}
        setSelectedNotebook={vault.setSelectedNotebook} selectedTag={vault.setSelectedTag} selectedTagValue={vault.selectedTag}
        viewFilter={vault.viewFilter} setViewFilter={vault.setViewFilter}
        onCreateNote={(isTodo) => vault.createNote(undefined, undefined, '', Boolean(isTodo))}
        onCreateNotebook={vault.createNotebook} onRenameNotebook={vault.renameNotebook} onDeleteNotebook={vault.deleteNotebook}
        onEmptyTrash={vault.emptyTrash} onImportMarkdownFiles={vault.importMarkdownFiles}
        onOpenTaskModal={() => vault.setIsTaskModalOpen(true)}
        onOpenStatsModal={() => vault.setIsStatsModalOpen(true)} onOpenOptionsModal={vault.openOptionsModal}
        onOpenCommandPalette={() => vault.setIsCommandPaletteOpen(true)}
        onTriggerSync={() => void vault.triggerSync()} isSyncing={vault.isSyncing} syncProgress={vault.syncProgress}
        onDismissSyncProgress={vault.dismissSyncProgress} driveBackupStatus={vault.driveBackupStatus} syncConfig={vault.syncConfig}
        syncPaused={vault.syncPaused} onToggleSyncPaused={vault.toggleSyncPaused} shortcuts={vault.shortcuts} notes={vault.notes}
        profiles={vault.profiles} activeProfile={vault.activeProfile} onSelectProfile={handleSidebarSelectProfile}
        activeTheme={vault.editorPrefs.theme || 'dark'}
        onOpenProfileModal={() => vault.setIsProfileModalOpen(true)} onOpenQuickNote={handleOpenQuickNote}
        nextAutoSyncAt={vault.nextAutoSyncAt} lastNotebookPath={vault.lastNotebookForProfile} width={widths.sidebarWidth}
        onMoveNotesToFolder={async (ids, target) => {
          const moved = await vault.moveNotesBatch(ids, target);
          if (moved > 0) setSelectedNoteIds([]);
          return moved;
        }}
      />
      {vault.isSidebarOpen && (
        <ResizeHandle
          ariaLabel="Resize notebook sidebar"
          title="Drag to resize sidebar · Double-click to reset (240px)"
          onDragStart={() => { sidebarDragStartWidthRef.current = widths.sidebarWidth; }}
          onDrag={(deltaX) => setSidebarWidth(sidebarDragStartWidthRef.current + deltaX)}
          onDoubleClick={resetSidebarWidth}
        />
      )}
      <EditorArea
        profileId={vault.activeProfileId} notes={vault.notes} filteredNotes={vault.filteredNotes} notebooks={vault.notebooks}
        selectedNotebook={vault.selectedNotebook} selectedTag={vault.selectedTag} viewFilter={vault.viewFilter}
        includeSubnotebooks={vault.includeSubnotebooks} setIncludeSubnotebooks={vault.setIncludeSubnotebooks}
        activeNote={vault.activeNote} activeNoteId={vault.activeNoteId} setActiveNoteId={vault.setActiveNoteId}
        openTabs={vault.openTabs} setOpenTabs={vault.setOpenTabs}
        onCreateNote={(isTodo) => vault.createNote(undefined, undefined, '', Boolean(isTodo))}
        onUpdateNote={vault.updateNote} onDeleteNote={vault.deleteNote} onRestoreNote={vault.restoreNote}
        onEmptyTrash={vault.emptyTrash} onTogglePin={vault.togglePin} onToggleTodoType={vault.toggleTodoType}
        onToggleTodoCompleted={vault.toggleTodoCompleted} onToggleLock={vault.toggleLockNote}
        onDuplicateNote={vault.duplicateNote} onExportMarkdown={vault.exportSingleNoteMarkdown}
        onExportHtml={vault.exportSingleNoteHtml} onSelectNoteByTitle={handleSelectNoteByTitle}
        searchQuery={vault.searchQuery} setSearchQuery={vault.setSearchQuery}
        isNoteListOpen={vault.isNoteListOpen} onToggleNoteList={() => vault.setIsNoteListOpen(!vault.isNoteListOpen)}
        onToggleSidebar={() => vault.setIsSidebarOpen(!vault.isSidebarOpen)}
        isInspectorOpen={vault.isInspectorOpen} onToggleInspector={() => vault.setIsInspectorOpen(!vault.isInspectorOpen)}
        onToggleTask={vault.toggleTaskInNote} onOpenStatsModal={() => vault.setIsStatsModalOpen(true)}
        onOpenOptionsModal={vault.openOptionsModal}
        onOpenNoteProperties={() => vault.setIsNotePropertiesOpen(true)} onOpenHistoryDrawer={() => vault.setIsHistoryDrawerOpen(true)}
        onFlushVersionSnapshot={vault.flushEditSnapshotIfDirty} driveBackupStatus={vault.driveBackupStatus}
        syncConfig={vault.syncConfig} syncPaused={vault.syncPaused} onToggleSyncPaused={vault.toggleSyncPaused}
        activeProfileName={vault.activeProfile.slug || vault.activeProfile.name}
        activeProfileColor={vault.activeProfile.color}
        activeTheme={vault.editorPrefs.theme || 'dark'}
        primarySync={vault.primarySync} secondarySync={vault.secondarySync}
        nextAutoSyncAt={vault.nextAutoSyncAt} isSyncing={vault.isSyncing}
        onPushPrimarySync={() => void vault.pushPrimarySync()}
        onPushSecondarySync={() => void vault.pushSecondarySync()}
        onToggleSecondarySyncPaused={vault.toggleSecondarySyncPaused}
        editorMode={vault.editorMode} setEditorMode={vault.setEditorMode} jumpToHeadingRequest={jumpToHeadingRequest}
        isFindReplaceOpen={vault.isFindReplaceOpen} setIsFindReplaceOpen={vault.setIsFindReplaceOpen}
        editorPrefs={vault.editorPrefs} onUpdateEditorPrefs={vault.updateEditorPrefs} shortcuts={vault.shortcuts}
        hotstrings={vault.hotstrings} customHotstrings={vault.customHotstrings} onTriggerActionById={runActionById}
        noteListWidth={widths.noteListWidth} onResizeNoteList={setNoteListWidth} onResetNoteListWidth={resetNoteListWidth}
        splitRatio={widths.splitRatio} onResizeSplitRatio={setSplitRatio} onResetSplitRatio={resetSplitRatio}
        onTrashNotesBatch={vault.trashNotesBatch}
        selectedNoteIds={selectedNoteIds}
        onChangeSelectedNoteIds={setSelectedNoteIds}
        onOpenNoteMover={openNoteMover}
        onRunPluginEditorAction={key => void runPluginEditorAction(key)}
        onRunPluginNoteTransformer={(key, mode) => void runPluginNoteTransformer(key, mode)}
      />
      {vault.isInspectorOpen && vault.activeNote && (
        <ResizeHandle
          ariaLabel="Resize inspector panel"
          title="Drag to resize inspector · Double-click to reset (280px)"
          onDragStart={() => { inspectorDragStartWidthRef.current = widths.inspectorWidth; }}
          onDrag={(deltaX) => setInspectorWidth(inspectorDragStartWidthRef.current - deltaX)}
          onDoubleClick={resetInspectorWidth}
        />
      )}
      <Inspector
        isOpen={vault.isInspectorOpen} onToggleOpen={() => vault.setIsInspectorOpen(false)}
        activeNote={vault.activeNote} outgoingWikilinks={vault.outgoingWikilinks}
        incomingBacklinks={vault.incomingBacklinks} onSelectNoteByTitle={handleSelectNoteByTitle}
        onJumpToHeading={(text, lineIndex) => setJumpToHeadingRequest({ text, lineIndex, nonce: Date.now() })}
        onOpenStatsModal={() => vault.setIsStatsModalOpen(true)}
        onRunPluginEditorAction={key => void runPluginEditorAction(key)}
        width={widths.inspectorWidth}
      />
      <WorkspaceOverlays
        vault={vault} openNoteTab={openNoteTab} onOpenQuickNote={handleOpenQuickNote}
        isQuickNoteOverlayOpen={isQuickNoteOverlayOpen} onCloseQuickNoteOverlay={() => setIsQuickNoteOverlayOpen(false)}
        pinUnlockProfile={pinUnlockProfile} onClosePinUnlock={() => setPinUnlockProfile(null)}
        onClearSelectedNotes={() => setSelectedNoteIds([])}
        noteMoverTargetIds={noteMoverTargetIds}
        onOpenNoteMover={openNoteMover}
        onCloseNoteMover={closeNoteMover}
        onRunPluginEditorAction={key => void runPluginEditorAction(key)}
        onRunPluginNoteTransformer={(key, mode) => void runPluginNoteTransformer(key, mode)}
      />
    </div>
  );
}
