import React, { useCallback, useRef, useState } from 'react';
import { useNotesVault } from './hooks/useNotesVault';
import { usePaneWidths } from './hooks/usePaneWidths';
import { useWorkspaceEffects } from './hooks/useWorkspaceEffects';
import { useLowPerformanceMode } from './services/performanceMode';
import { Sidebar } from './components/Sidebar';
import { EditorArea } from './components/EditorArea';
import { Inspector } from './components/Inspector';
import { ResizeHandle } from './components/ResizeHandle';
import { WorkspaceOverlays } from './components/WorkspaceOverlays';

export default function App() {
  const vault = useNotesVault();
  const [lowPerformanceMode] = useLowPerformanceMode();
  const {
    widths, setSidebarWidth, setNoteListWidth, setInspectorWidth, setSplitRatio,
    resetSidebarWidth, resetNoteListWidth, resetInspectorWidth, resetSplitRatio,
  } = usePaneWidths();
  const {
    pinUnlockProfile, setPinUnlockProfile, isQuickNoteOverlayOpen, setIsQuickNoteOverlayOpen,
    selectedNoteIds, setSelectedNoteIds, noteMoverTargetIds, openNoteMover, closeNoteMover,
    folderMoverSourcePath, openFolderMover, closeFolderMover,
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
  const [isGuideModalOpen, setIsGuideModalOpen] = useState(false);

  const {
    setIsSidebarOpen,
    setIsNoteListOpen,
    setIsInspectorOpen,
    createNote,
    setIsTaskModalOpen,
    setIsStatsModalOpen,
    setIsCommandPaletteOpen,
    triggerSync,
    setIsProfileModalOpen,
    moveNotesBatch,
  } = vault;

  const handleToggleSidebar = useCallback(() => setIsSidebarOpen(prev => !prev), [setIsSidebarOpen]);
  const handleToggleNoteList = useCallback(() => setIsNoteListOpen(prev => !prev), [setIsNoteListOpen]);
  const handleToggleInspector = useCallback(() => setIsInspectorOpen(prev => !prev), [setIsInspectorOpen]);
  const handleCloseInspector = useCallback(() => setIsInspectorOpen(false), [setIsInspectorOpen]);
  const handleCreateNote = useCallback(
    (isTodo?: boolean) => createNote(undefined, undefined, '', Boolean(isTodo)),
    [createNote]
  );
  const handleOpenTaskModal = useCallback(() => setIsTaskModalOpen(true), [setIsTaskModalOpen]);
  const handleOpenStatsModal = useCallback(() => setIsStatsModalOpen(true), [setIsStatsModalOpen]);
  const handleOpenCommandPalette = useCallback(() => setIsCommandPaletteOpen(true), [setIsCommandPaletteOpen]);
  const handleTriggerSync = useCallback(() => {
    void triggerSync();
  }, [triggerSync]);
  const handleOpenProfileModal = useCallback(() => setIsProfileModalOpen(true), [setIsProfileModalOpen]);
  const handleMoveNotesToFolder = useCallback(
    async (ids: string[], target: string) => {
      const moved = await moveNotesBatch(ids, target);
      if (moved > 0) setSelectedNoteIds([]);
      return moved;
    },
    [moveNotesBatch, setSelectedNoteIds]
  );
  const handleJumpToHeading = useCallback(
    (text: string, lineIndex: number) => setJumpToHeadingRequest({ text, lineIndex, nonce: Date.now() }),
    []
  );
  const handleRunPluginAction = useCallback(
    (key: string) => {
      void runPluginEditorAction(key);
    },
    [runPluginEditorAction]
  );
  const handleRunPluginTransformer = useCallback(
    (key: string, mode: 'apply' | 'export') => {
      void runPluginNoteTransformer(key, mode);
    },
    [runPluginNoteTransformer]
  );

  return (
    <div className={`flex h-screen w-screen overflow-hidden bg-zinc-950 font-sans${lowPerformanceMode ? ' low-perf-mode' : ''}`}>
      <Sidebar
        isOpen={vault.isSidebarOpen} onToggleOpen={handleToggleSidebar}
        notebooks={vault.notebooks} tags={vault.tags} selectedNotebook={vault.selectedNotebook}
        setSelectedNotebook={vault.setSelectedNotebook} selectedTag={vault.setSelectedTag} selectedTagValue={vault.selectedTag}
        viewFilter={vault.viewFilter} setViewFilter={vault.setViewFilter}
        onCreateNote={handleCreateNote}
        onCreateNotebook={vault.createNotebook} onRenameNotebook={vault.renameNotebook} onDeleteNotebook={vault.deleteNotebook}
        onEmptyTrash={vault.emptyTrash} onImportMarkdownFiles={vault.importMarkdownFiles}
        onOpenTaskModal={handleOpenTaskModal}
        onOpenStatsModal={handleOpenStatsModal} onOpenOptionsModal={vault.openOptionsModal}
        onOpenCommandPalette={handleOpenCommandPalette}
        onTriggerSync={handleTriggerSync} isSyncing={vault.isSyncing} syncProgress={vault.syncProgress}
        onDismissSyncProgress={vault.dismissSyncProgress} driveBackupStatus={vault.driveBackupStatus} syncConfig={vault.syncConfig}
        syncPaused={vault.syncPaused} onToggleSyncPaused={vault.toggleSyncPaused} shortcuts={vault.shortcuts}
        sidebarSummary={vault.sidebarSummary}
        profiles={vault.profiles} activeProfile={vault.activeProfile} onSelectProfile={handleSidebarSelectProfile}
        activeTheme={vault.editorPrefs.theme || 'dark'}
        onOpenProfileModal={handleOpenProfileModal} onOpenQuickNote={handleOpenQuickNote}
        nextAutoSyncAt={vault.nextAutoSyncAt} lastNotebookPath={vault.lastNotebookForProfile} width={widths.sidebarWidth}
        onMoveNotesToFolder={handleMoveNotesToFolder}
        onMoveFolder={vault.moveFolder}
        onOpenFolderMover={openFolderMover}
        onOpenGuide={() => setIsGuideModalOpen(true)}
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
        onCreateNote={handleCreateNote}
        onUpdateNote={vault.updateNote} onDeleteNote={vault.deleteNote} onRestoreNote={vault.restoreNote}
        onEmptyTrash={vault.emptyTrash} onTogglePin={vault.togglePin} onToggleTodoType={vault.toggleTodoType}
        onToggleTodoCompleted={vault.toggleTodoCompleted} onToggleLock={vault.toggleLockNote}
        onDuplicateNote={vault.duplicateNote} onExportMarkdown={vault.exportSingleNoteMarkdown}
        onExportHtml={vault.exportSingleNoteHtml} onSelectNoteByTitle={handleSelectNoteByTitle}
        searchQuery={vault.searchQuery} setSearchQuery={vault.setSearchQuery}
        isNoteListOpen={vault.isNoteListOpen} onToggleNoteList={handleToggleNoteList}
        onToggleSidebar={handleToggleSidebar}
        isInspectorOpen={vault.isInspectorOpen} onToggleInspector={handleToggleInspector}
        onToggleTask={vault.toggleTaskInNote} onOpenStatsModal={handleOpenStatsModal}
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
        onRunPluginEditorAction={handleRunPluginAction}
        onRunPluginNoteTransformer={handleRunPluginTransformer}
        lowPerformanceMode={lowPerformanceMode}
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
        isOpen={vault.isInspectorOpen} onToggleOpen={handleCloseInspector}
        activeNote={vault.activeNote} outgoingWikilinks={vault.outgoingWikilinks}
        incomingBacklinks={vault.incomingBacklinks} onSelectNoteByTitle={handleSelectNoteByTitle}
        onJumpToHeading={handleJumpToHeading}
        onOpenStatsModal={handleOpenStatsModal}
        onRunPluginEditorAction={handleRunPluginAction}
        lowPerformanceMode={lowPerformanceMode}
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
        folderMoverSourcePath={folderMoverSourcePath}
        onCloseFolderMover={closeFolderMover}
        onRunPluginEditorAction={handleRunPluginAction}
        onRunPluginNoteTransformer={handleRunPluginTransformer}
        isGuideModalOpen={isGuideModalOpen}
        onCloseGuideModal={() => setIsGuideModalOpen(false)}
      />
    </div>
  );
}
