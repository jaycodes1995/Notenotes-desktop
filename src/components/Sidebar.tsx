import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Folder,
  FolderOpen,
  FolderInput,
  FolderUp,
  Hash,
  Pin,
  Trash2,
  FileText,
  Plus,
  RefreshCw,
  CheckSquare,
  Search,
  PanelLeftClose,
  PanelLeftOpen,
  ChevronRight,
  ChevronDown,
  FolderPlus,
  Pencil,
  Check,
  X,
  CloudDownload,
  BarChart3,
  ListTodo,
  Sliders,
  Layers,
  Lock,
  ChevronsUpDown,
  ChevronsDownUp,
  Zap,
  Cloud,
  Settings,
  MoreVertical,
  HelpCircle,
} from 'lucide-react';
import {
  AppThemePreset,
  DriveBackupStatus,
  Note,
  OptionsModalTab,
  ShortcutMap,
  SyncConfig,
  SyncProgress,
  VaultProfile,
} from '../types/note';
import { resolveProfileColorStyles } from '../services/profileManager';
import { getEffectiveSyncMode, isSyncTargetConfigured, normalizeSyncIntervalMinutes } from '../services/sync/syncGuardrails';
import type { SidebarSummary } from '../hooks/useNotesVault';
import { AutoSyncCountdown } from './AutoSyncCountdown';
import { getParentFolderPath, isDescendantOrSelf } from '../utils/folderSearch';

interface SidebarProps {
  isOpen: boolean;
  onToggleOpen: () => void;
  notebooks: string[];
  tags: string[];
  selectedNotebook: string | null;
  setSelectedNotebook: (nb: string | null) => void;
  selectedTag: (t: string | null) => void;
  selectedTagValue: string | null;
  viewFilter: 'all' | 'pinned' | 'todos' | 'trash';
  setViewFilter: (f: 'all' | 'pinned' | 'todos' | 'trash') => void;
  onCreateNote: (isTodo?: boolean) => void;
  onCreateNotebook: (path: string) => void;
  onRenameNotebook: (oldPath: string, newPath: string) => void;
  onDeleteNotebook: (path: string) => void;
  onEmptyTrash: () => Promise<number> | void;
  onImportMarkdownFiles?: (files: FileList) => void;
  onOpenTaskModal: () => void;
  onOpenStatsModal: () => void;
  onOpenOptionsModal: (tab?: OptionsModalTab) => void;
  onOpenCommandPalette: () => void;
  onTriggerSync: () => void;
  isSyncing: boolean;
  syncProgress: SyncProgress;
  onDismissSyncProgress?: () => void;
  driveBackupStatus?: DriveBackupStatus;
  syncConfig?: SyncConfig;
  syncPaused?: boolean;
  onToggleSyncPaused?: () => void;
  shortcuts: ShortcutMap;
  notes?: Note[];
  sidebarSummary?: SidebarSummary;
  profiles?: VaultProfile[];
  activeProfile?: VaultProfile;
  activeTheme?: AppThemePreset;
  onSelectProfile?: (profile: VaultProfile) => void;
  onOpenProfileModal?: () => void;
  onOpenQuickNote?: () => void;
  nextAutoSyncAt?: number | null;
  lastNotebookPath?: string | null;
  width?: number;
  onMoveNotesToFolder?: (noteIds: string[], targetNotebook: string) => Promise<number> | void;
  onMoveFolder?: (folderId: string, targetParentId: string | null) => Promise<void> | void;
  onOpenFolderMover?: (folderPath: string) => void;
  onOpenGuide?: () => void;
}

interface NotebookTreeNode {
  name: string;
  fullPath: string;
  children: NotebookTreeNode[];
  noteCount: number;
}

function formatSyncTargetName(target?: string): string {
  switch (target) {
    case 'gdrive':
      return 'Google Drive';
    case 'dropbox':
      return 'Dropbox';
    case 'onedrive':
      return 'OneDrive';
    case 'webdav':
      return 'WebDAV';
    case 's3':
      return 'S3';
    case 'firebase':
      return 'Firebase';
    case 'local':
      return 'Local Folder';
    default:
      return '';
  }
}

function formatCountdownMmSs(remainingMs: number): string {
  const totalSec = Math.max(0, Math.ceil(remainingMs / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
}

function getNotebookAncestorChain(notebookPath?: string | null): Set<string> {
  const next = new Set<string>();
  const trimmed = notebookPath ? notebookPath.trim() : '';
  if (!trimmed) return next;
  const parts = trimmed.split('/').filter(Boolean);
  let current = '';
  for (let i = 0; i < parts.length; i++) {
    current = current ? `${current}/${parts[i]}` : parts[i];
    next.add(current);
  }
  return next;
}

function buildNotebookTree(
  notebooks: string[],
  notes: Note[] = [],
  folderCounts?: Record<string, number>
): NotebookTreeNode[] {
  const countsByPath = new Map<string, number>();
  if (folderCounts) {
    for (const [k, v] of Object.entries(folderCounts)) {
      countsByPath.set(k, v);
    }
  } else {
    for (const note of notes) {
      if (note.trash || !note.notebook) continue;
      const parts = note.notebook.split('/').filter(Boolean);
      let prefix = '';
      for (let i = 0; i < parts.length; i++) {
        prefix = prefix ? `${prefix}/${parts[i]}` : parts[i];
        countsByPath.set(prefix, (countsByPath.get(prefix) || 0) + 1);
      }
    }
  }

  const rootNodes: NotebookTreeNode[] = [];
  const nodeMap = new Map<string, NotebookTreeNode>();
  const sorted = [...notebooks].sort((a, b) => a.localeCompare(b));

  for (const fullPath of sorted) {
    const parts = fullPath.split('/').filter(Boolean);
    let currentPath = '';

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const parentPath = currentPath;
      currentPath = currentPath ? `${currentPath}/${part}` : part;

      if (!nodeMap.has(currentPath)) {
        const node: NotebookTreeNode = {
          name: part,
          fullPath: currentPath,
          children: [],
          noteCount: countsByPath.get(currentPath) || 0,
        };
        nodeMap.set(currentPath, node);

        if (parentPath && nodeMap.has(parentPath)) {
          nodeMap.get(parentPath)!.children.push(node);
        } else {
          rootNodes.push(node);
        }
      }
    }
  }

  return rootNodes;
}

export const Sidebar: React.FC<SidebarProps> = React.memo(({
  isOpen,
  onToggleOpen,
  notebooks,
  tags,
  selectedNotebook,
  setSelectedNotebook,
  selectedTag,
  selectedTagValue,
  viewFilter,
  setViewFilter,
  onCreateNote,
  onCreateNotebook,
  onRenameNotebook,
  onDeleteNotebook,
  onEmptyTrash,
  onOpenTaskModal,
  onOpenStatsModal,
  onOpenOptionsModal,
  onOpenCommandPalette,
  onTriggerSync,
  isSyncing,
  syncProgress,
  onDismissSyncProgress,
  driveBackupStatus,
  syncConfig,
  syncPaused = false,
  onToggleSyncPaused,
  shortcuts,
  notes = [],
  sidebarSummary,
  profiles = [],
  activeProfile,
  activeTheme = 'dark',
  onSelectProfile,
  onOpenProfileModal,
  onOpenQuickNote,
  nextAutoSyncAt = null,
  lastNotebookPath = null,
  width = 240,
  onMoveNotesToFolder,
  onMoveFolder,
  onOpenFolderMover,
  onOpenGuide,
}) => {
  const [expandedNotebooks, setExpandedNotebooks] = useState<Set<string>>(() =>
    getNotebookAncestorChain(selectedNotebook || lastNotebookPath)
  );
  const [creatingUnder, setCreatingUnder] = useState<string | null>(null); // '' for root, or parent path
  const [newFolderName, setNewFolderName] = useState<string>('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [confirmingEmpty, setConfirmingEmpty] = useState<'trash' | null>(null);
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState<boolean>(false);
  const [dragOverNotebook, setDragOverNotebook] = useState<string | null>(null);
  const [draggingFolderPath, setDraggingFolderPath] = useState<string | null>(null);
  const draggingFolderPathRef = useRef<string | null>(null);
  const [folderContextMenu, setFolderContextMenu] = useState<{
    folderPath: string;
    x: number;
    y: number;
  } | null>(null);

  const parseDraggedNoteIds = (dt: DataTransfer): string[] => {
    try {
      const raw = dt.getData('application/x-notenotes-note-ids');
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed)
        ? parsed.filter((id): id is string => typeof id === 'string')
        : [];
    } catch {
      return [];
    }
  };

  const parseDraggedFolderPath = (dt: DataTransfer): string => {
    try {
      const raw = dt.getData('application/x-notenotes-folder-path').trim();
      return raw || draggingFolderPathRef.current || '';
    } catch {
      return draggingFolderPathRef.current || '';
    }
  };

  const canDropFolderOnTarget = (sourcePath: string, targetParentPath: string | null): boolean => {
    if (!sourcePath || !onMoveFolder) return false;
    if (targetParentPath === null || targetParentPath === '') {
      return sourcePath.includes('/');
    }
    if (isDescendantOrSelf(sourcePath, targetParentPath)) return false;
    if (getParentFolderPath(sourcePath) === targetParentPath) return false;
    return true;
  };

  const openFolderMenuAt = (
    folderPath: string,
    clientX: number,
    clientY: number,
    e?: React.MouseEvent
  ) => {
    e?.preventDefault();
    e?.stopPropagation();
    const menuWidth = 196;
    const menuHeight = 176;
    const clampedX =
      typeof window !== 'undefined'
        ? Math.max(8, Math.min(clientX, window.innerWidth - menuWidth - 8))
        : clientX;
    const clampedY =
      typeof window !== 'undefined'
        ? Math.max(8, Math.min(clientY, window.innerHeight - menuHeight - 8))
        : clientY;
    setFolderContextMenu({ folderPath, x: clampedX, y: clampedY });
  };

  useEffect(() => {
    if (!folderContextMenu) return;
    const closeMenu = () => setFolderContextMenu(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setFolderContextMenu(null);
      }
    };
    window.addEventListener('mousedown', closeMenu);
    window.addEventListener('blur', closeMenu);
    window.addEventListener('scroll', closeMenu, true);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('mousedown', closeMenu);
      window.removeEventListener('blur', closeMenu);
      window.removeEventListener('scroll', closeMenu, true);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [folderContextMenu]);

  useEffect(() => {
    setExpandedNotebooks(getNotebookAncestorChain(lastNotebookPath));
  }, [activeProfile?.id, lastNotebookPath]);

  const folderCounts = sidebarSummary?.folderCounts;
  const notebookTree = useMemo(
    () => buildNotebookTree(notebooks, folderCounts ? undefined : notes, folderCounts),
    [notebooks, folderCounts, notes]
  );
  const derivedCounts = useMemo(() => {
    if (sidebarSummary) return sidebarSummary;
    let activeNotesCount = 0;
    let trashCount = 0;
    let pinnedCount = 0;
    let openTodosCount = 0;
    for (const n of notes) {
      if (n.trash) {
        trashCount++;
      } else {
        activeNotesCount++;
        if (n.pinned) pinnedCount++;
        if (n.isTodo && !n.todoCompleted) openTodosCount++;
      }
    }
    return { activeNotesCount, trashCount, pinnedCount, openTodosCount };
  }, [sidebarSummary, notes]);
  const activeNotesCount = derivedCounts.activeNotesCount;
  const activeColorStyles = resolveProfileColorStyles(activeProfile?.color, activeTheme);

  // Live sync status indicator dot derived from active sync / backup state
  const hasActiveCloudTarget =
    Boolean(syncConfig && syncConfig.target !== 'local' && syncConfig.target !== 'none') ||
    Boolean(
      syncConfig?.secondaryMirrorEnabled &&
        syncConfig.secondaryTarget &&
        syncConfig.secondaryTarget !== 'local' &&
        syncConfig.secondaryTarget !== 'none'
    );

  const syncDotClass =
    isSyncing || driveBackupStatus?.state === 'backing-up'
      ? 'bg-cyan-400 animate-pulse'
      : syncPaused || driveBackupStatus?.state === 'paused'
      ? 'bg-amber-400'
      : driveBackupStatus?.state === 'error' || syncProgress.phase === 'error'
      ? 'bg-red-400'
      : driveBackupStatus?.state === 'pending'
      ? 'bg-amber-400'
      : driveBackupStatus?.state === 'up-to-date' || hasActiveCloudTarget
      ? 'bg-emerald-400'
      : 'bg-zinc-500';

  const syncIntervalMinutes = normalizeSyncIntervalMinutes(
    syncConfig?.syncIntervalMinutes,
    syncConfig?.autoSync
  );
  const effectiveSyncMode = getEffectiveSyncMode(syncConfig);
  const isPrimaryConfigured = isSyncTargetConfigured(syncConfig, activeProfile?.id);
  const isCountingCollapsed = Boolean(
    !isOpen &&
      effectiveSyncMode === 'push' &&
      nextAutoSyncAt &&
      !syncPaused &&
      syncIntervalMinutes > 0 &&
      isPrimaryConfigured
  );
  const [collapsedNow, setCollapsedNow] = useState(() => Date.now());

  useEffect(() => {
    if (!isCountingCollapsed) return;
    setCollapsedNow(Date.now());
    const id = window.setInterval(() => {
      setCollapsedNow(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [isCountingCollapsed, nextAutoSyncAt]);

  const connectedTargetNames: string[] = [];
  const primaryDisplayName = formatSyncTargetName(syncConfig?.target);
  if (primaryDisplayName && syncConfig?.target !== 'none') {
    connectedTargetNames.push(primaryDisplayName);
  }
  if (
    syncConfig?.secondaryMirrorEnabled &&
    syncConfig.secondaryTarget &&
    syncConfig.secondaryTarget !== 'none' &&
    syncConfig.secondaryTarget !== syncConfig.target
  ) {
    const secondaryDisplayName = formatSyncTargetName(syncConfig.secondaryTarget);
    if (secondaryDisplayName) connectedTargetNames.push(secondaryDisplayName);
  }
  const syncTargetLabel = connectedTargetNames.join(' + ');

  const syncDotTitle =
    isSyncing || driveBackupStatus?.state === 'backing-up'
      ? 'Syncing...'
      : syncPaused
      ? 'Background sync paused (signed in)'
      : driveBackupStatus?.label || (syncTargetLabel ? `Sync target: ${syncTargetLabel}` : 'Sync settings');

  const collapsedCountdownText =
    isSyncing || driveBackupStatus?.state === 'backing-up'
      ? 'Syncing now...'
      : syncPaused || driveBackupStatus?.state === 'paused'
      ? 'Paused'
      : driveBackupStatus?.state === 'error' || syncProgress.phase === 'error'
      ? `Error: ${driveBackupStatus?.label || syncProgress.message || 'Sync failed'}`
      : isCountingCollapsed && nextAutoSyncAt
      ? `Next auto-push: ${formatCountdownMmSs(nextAutoSyncAt - collapsedNow)}`
      : driveBackupStatus?.label || 'Ready';

  const collapsedSyncTooltip = [
    `Sync & Backup — Profile: ${activeProfile?.name || 'Main Vault'}`,
    `Targets: ${syncTargetLabel || 'Not configured'}`,
    collapsedCountdownText,
  ].join(' · ');

  if (!isOpen) {
    return (
      <div className="hidden md:flex w-14 bg-zinc-900 border-r border-zinc-800 flex-col items-center py-4 gap-4 text-zinc-400 shrink-0">
        <button onClick={onToggleOpen} className="p-2 hover:bg-zinc-800 rounded-lg" title={`Open Sidebar (${shortcuts['app.toggleSidebar']})`}>
          <PanelLeftOpen size={20} />
        </button>
        {onOpenProfileModal && activeProfile && (
          <button
            onClick={onOpenProfileModal}
            style={activeColorStyles.surfaceTintStyle}
            className="p-2 border rounded-lg relative hover:brightness-110 transition"
            title={`Vault Profile: ${activeProfile.name} (${activeNotesCount} notes) — Switch or Manage Vaults`}
          >
            <Layers size={19} className="text-zinc-200" />
            <span
              className="w-2 h-2 rounded-full absolute top-1.5 right-1.5"
              style={activeColorStyles.dotStyle}
            />
          </button>
        )}
        <button onClick={() => onCreateNote(false)} className="p-2 hover:bg-zinc-800 rounded-lg text-cyan-400" title={`New Note (${shortcuts['note.newNote']})`}>
          <Plus size={20} />
        </button>
        <button onClick={() => onCreateNote(true)} className="p-2 hover:bg-zinc-800 rounded-lg" title={`New To-do (${shortcuts['note.newTodo']})`}>
          <ListTodo size={20} />
        </button>
        {onOpenQuickNote && (
          <button onClick={onOpenQuickNote} className="p-2 hover:bg-zinc-800 rounded-lg text-amber-400" title="Quick Note Mini Window (Ctrl+Alt+N)">
            <Zap size={20} />
          </button>
        )}
        <button onClick={onOpenCommandPalette} className="p-2 hover:bg-zinc-800 rounded-lg" title={`Command Palette (${shortcuts['app.commandPalette']})`}>
          <Search size={20} />
        </button>
        <button onClick={onOpenTaskModal} className="p-2 hover:bg-zinc-800 rounded-lg" title={`Tasks (${shortcuts['app.globalTasks']})`}>
          <CheckSquare size={20} />
        </button>
        <button onClick={onOpenStatsModal} className="p-2 hover:bg-zinc-800 rounded-lg" title={`Vault Statistics (${shortcuts['app.vaultStats']})`}>
          <BarChart3 size={20} />
        </button>

        <div className="mt-auto pt-3 border-t border-zinc-800/80 w-full flex flex-col items-center gap-2">
          <button
            type="button"
            onClick={() => onOpenOptionsModal('sync')}
            className={`p-2 hover:bg-zinc-800 rounded-lg relative transition ${
              syncPaused ? 'text-amber-300' : 'text-zinc-300 hover:text-cyan-300'
            }`}
            title={collapsedSyncTooltip}
            aria-label="Open Sync & Backup"
          >
            {isSyncing || driveBackupStatus?.state === 'backing-up' ? (
              <RefreshCw size={19} className="animate-spin text-cyan-400" />
            ) : (
              <Cloud size={19} />
            )}
            <span className={`w-2 h-2 rounded-full ${syncDotClass} absolute top-1.5 right-1.5`} />
          </button>
          {onOpenGuide && (
            <button
              type="button"
              onClick={onOpenGuide}
              className="p-2 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-cyan-300 transition"
              title="Guide — Shortcuts, Hotstrings & Tips (Local-only)"
              aria-label="Open NoteNotes Guide"
            >
              <HelpCircle size={19} />
            </button>
          )}
          <button
            type="button"
            onClick={() => onOpenOptionsModal('options')}
            className="p-2 hover:bg-zinc-800 rounded-lg text-zinc-400 hover:text-white transition"
            title={`Options & Preferences (${shortcuts['app.openOptions'] || 'Ctrl+,'})`}
            aria-label="Open Options & Preferences"
          >
            <Settings size={19} />
          </button>
        </div>
      </div>
    );
  }

  const { trashCount, pinnedCount, openTodosCount } = derivedCounts;

  const isExpanded = (path: string) => expandedNotebooks.has(path);

  const toggleExpand = (path: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedNotebooks(prev => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  };

  const submitCreateFolder = () => {
    const trimmed = newFolderName.trim();
    if (trimmed) {
      const targetPath = creatingUnder ? `${creatingUnder}/${trimmed}` : trimmed;
      onCreateNotebook(targetPath);
      setExpandedNotebooks(getNotebookAncestorChain(targetPath));
    }
    setCreatingUnder(null);
    setNewFolderName('');
  };

  const submitRename = (oldPath: string) => {
    const trimmed = renameValue.trim();
    if (trimmed) {
      const parent = oldPath.includes('/') ? oldPath.slice(0, oldPath.lastIndexOf('/')) : '';
      const nextPath = parent ? `${parent}/${trimmed}` : trimmed;
      onRenameNotebook(oldPath, nextPath);
    }
    setRenamingPath(null);
    setRenameValue('');
  };

  const renderNotebookNode = (node: NotebookTreeNode, depth = 0) => {
    const hasChildren = node.children.length > 0;
    const expanded = isExpanded(node.fullPath);
    const isSelected = selectedNotebook === node.fullPath;
    const isRenaming = renamingPath === node.fullPath;

    const isDragTarget = dragOverNotebook === node.fullPath;
    const isBeingDragged = draggingFolderPath === node.fullPath;
    const isFolderMenuOpen = folderContextMenu?.folderPath === node.fullPath;

    return (
      <div key={node.fullPath}>
        <div
          draggable={!isRenaming && Boolean(onMoveFolder)}
          onDragStart={e => {
            if (isRenaming || !onMoveFolder) return;
            e.stopPropagation();
            e.dataTransfer.effectAllowed = 'move';
            e.dataTransfer.setData('application/x-notenotes-folder-path', node.fullPath);
            e.dataTransfer.setData('text/plain', node.fullPath);
            draggingFolderPathRef.current = node.fullPath;
            setDraggingFolderPath(node.fullPath);
            setFolderContextMenu(null);
          }}
          onDragEnd={() => {
            draggingFolderPathRef.current = null;
            setDraggingFolderPath(null);
            setDragOverNotebook(null);
          }}
          onClick={() => {
            if (!isRenaming) {
              setExpandedNotebooks(getNotebookAncestorChain(node.fullPath));
              setSelectedNotebook(node.fullPath);
              setViewFilter('all');
              selectedTag(null);
              if (window.innerWidth < 768) onToggleOpen();
            }
          }}
          onContextMenu={e => {
            if (isRenaming) return;
            openFolderMenuAt(node.fullPath, e.clientX, e.clientY, e);
          }}
          onDragOver={e => {
            if (e.dataTransfer.types.includes('application/x-notenotes-note-ids')) {
              if (!onMoveNotesToFolder) return;
              e.preventDefault();
              e.dataTransfer.dropEffect = 'move';
              if (dragOverNotebook !== node.fullPath) {
                setDragOverNotebook(node.fullPath);
              }
              return;
            }
            const draggedFolder = draggingFolderPathRef.current;
            if (
              draggedFolder ||
              e.dataTransfer.types.includes('application/x-notenotes-folder-path')
            ) {
              if (draggedFolder && canDropFolderOnTarget(draggedFolder, node.fullPath)) {
                e.preventDefault();
                e.stopPropagation();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverNotebook !== node.fullPath) {
                  setDragOverNotebook(node.fullPath);
                }
              } else {
                e.dataTransfer.dropEffect = 'none';
                if (dragOverNotebook === node.fullPath) {
                  setDragOverNotebook(null);
                }
              }
            }
          }}
          onDragLeave={e => {
            if (
              dragOverNotebook === node.fullPath &&
              !e.currentTarget.contains(e.relatedTarget as Node)
            ) {
              setDragOverNotebook(null);
            }
          }}
          onDrop={e => {
            const noteIds = parseDraggedNoteIds(e.dataTransfer);
            if (noteIds.length > 0 && onMoveNotesToFolder) {
              setDragOverNotebook(null);
              e.preventDefault();
              void onMoveNotesToFolder(noteIds, node.fullPath);
              return;
            }
            const draggedFolder = parseDraggedFolderPath(e.dataTransfer);
            draggingFolderPathRef.current = null;
            setDraggingFolderPath(null);
            setDragOverNotebook(null);
            if (draggedFolder && canDropFolderOnTarget(draggedFolder, node.fullPath)) {
              e.preventDefault();
              e.stopPropagation();
              setExpandedNotebooks(prev => {
                const next = new Set(prev);
                for (const anc of getNotebookAncestorChain(node.fullPath)) {
                  next.add(anc);
                }
                return next;
              });
              void onMoveFolder?.(draggedFolder, node.fullPath);
            }
          }}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          className={`group flex items-center justify-between pr-2 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
            isDragTarget
              ? 'bg-cyan-600/30 text-cyan-200 ring-1 ring-cyan-400'
              : isBeingDragged
              ? 'opacity-45 bg-zinc-800/40 text-zinc-400'
              : isSelected
              ? 'bg-cyan-600/20 text-cyan-400'
              : 'hover:bg-zinc-800/60 text-zinc-400'
          }`}
        >
          <div className="flex items-center gap-1.5 min-w-0 flex-1">
            <button
              type="button"
              onClick={(e) => toggleExpand(node.fullPath, e)}
              className={`p-0.5 rounded hover:bg-zinc-700/60 shrink-0 ${hasChildren ? 'opacity-100' : 'opacity-0 pointer-events-none'}`}
              title={expanded ? 'Collapse' : 'Expand'}
            >
              {expanded ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
            </button>

            {isSelected || (hasChildren && expanded) ? (
              <FolderOpen size={14} className="text-cyan-500 shrink-0" />
            ) : (
              <Folder size={14} className="text-cyan-500/80 shrink-0" />
            )}

            {isRenaming ? (
              <input
                type="text"
                autoFocus
                value={renameValue}
                onChange={e => setRenameValue(e.target.value)}
                onClick={e => e.stopPropagation()}
                onKeyDown={e => {
                  if (e.key === 'Enter') submitRename(node.fullPath);
                  if (e.key === 'Escape') setRenamingPath(null);
                }}
                onBlur={() => submitRename(node.fullPath)}
                className="bg-zinc-950 border border-cyan-500 rounded px-1.5 py-0.5 text-xs text-white w-full focus:outline-none"
              />
            ) : (
              <span className="truncate">{node.name}</span>
            )}
          </div>

          {!isRenaming && (
            <div className="flex items-center gap-1 shrink-0">
              <div className={`${isFolderMenuOpen ? 'flex' : 'hidden group-hover:flex'} items-center gap-0.5`}>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setCreatingUnder(node.fullPath);
                    setNewFolderName('');
                    setExpandedNotebooks(prev => {
                      const next = new Set(prev);
                      for (const anc of getNotebookAncestorChain(node.fullPath)) {
                        next.add(anc);
                      }
                      return next;
                    });
                  }}
                  className="p-0.5 hover:bg-zinc-700 rounded text-zinc-400 hover:text-cyan-400"
                  title="New Sub-notebook"
                >
                  <FolderPlus size={12} />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setRenamingPath(node.fullPath);
                    setRenameValue(node.name);
                  }}
                  className="p-0.5 hover:bg-zinc-700 rounded text-zinc-400 hover:text-white"
                  title="Rename Notebook"
                >
                  <Pencil size={11} />
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    onDeleteNotebook(node.fullPath);
                  }}
                  className="p-0.5 hover:bg-zinc-700 rounded text-zinc-400 hover:text-red-400"
                  title="Delete Notebook (moves notes to All Notes)"
                >
                  <Trash2 size={11} />
                </button>
                <button
                  type="button"
                  onClick={e => {
                    const rect = e.currentTarget.getBoundingClientRect();
                    openFolderMenuAt(node.fullPath, rect.right, rect.bottom + 4, e);
                  }}
                  className={`p-0.5 hover:bg-zinc-700 rounded transition ${
                    isFolderMenuOpen ? 'bg-zinc-700 text-white' : 'text-zinc-400 hover:text-white'
                  }`}
                  title="Folder options (Move Folder...)"
                  aria-label={`Folder options for ${node.name}`}
                >
                  <MoreVertical size={12} />
                </button>
              </div>
              <span className={`text-[10px] bg-zinc-800 px-1.5 py-0.5 rounded-full text-zinc-500 ${isFolderMenuOpen ? 'hidden' : 'group-hover:hidden'}`}>
                {node.noteCount}
              </span>
            </div>
          )}
        </div>

        {/* Inline create sub-notebook input */}
        {creatingUnder === node.fullPath && (
          <div style={{ paddingLeft: `${22 + depth * 14}px` }} className="pr-2 py-1 flex items-center gap-1">
            <input
              type="text"
              autoFocus
              placeholder="Sub-notebook name..."
              value={newFolderName}
              onChange={e => setNewFolderName(e.target.value)}
              onKeyDown={e => {
                if (e.key === 'Enter') submitCreateFolder();
                if (e.key === 'Escape') setCreatingUnder(null);
              }}
              className="flex-1 bg-zinc-950 border border-cyan-500 rounded px-2 py-1 text-xs text-white focus:outline-none"
            />
            <button onClick={submitCreateFolder} className="p-1 text-emerald-400 hover:bg-zinc-800 rounded">
              <Check size={12} />
            </button>
            <button onClick={() => setCreatingUnder(null)} className="p-1 text-zinc-400 hover:bg-zinc-800 rounded">
              <X size={12} />
            </button>
          </div>
        )}

        {/* Children */}
        {hasChildren && expanded && (
          <div className="space-y-0.5 mt-0.5">
            {node.children.map(child => renderNotebookNode(child, depth + 1))}
          </div>
        )}
      </div>
    );
  };

  const closeDrawerOnMobile = () => {
    if (typeof window !== 'undefined' && window.innerWidth < 768) {
      onToggleOpen();
    }
  };

  return (
    <>
      <div
        onClick={onToggleOpen}
        className="md:hidden fixed inset-0 bg-black/60 z-30"
        aria-hidden="true"
      />
      <div
        style={{ '--sidebar-width': `${width}px` } as React.CSSProperties}
        className="fixed inset-y-0 left-0 z-40 md:static md:z-auto w-64 md:w-[var(--sidebar-width)] max-w-[85vw] md:max-w-none overflow-hidden bg-zinc-900 border-r border-zinc-800 flex flex-col h-full text-zinc-300 select-none shrink-0 shadow-2xl md:shadow-none"
      >
      {/* App Header — Exact 44px height matching Note List & Editor Tab Bar */}
      <div className="h-[44px] px-3 border-b border-zinc-800 flex items-center justify-between shrink-0">
        <div className="flex items-center gap-2 font-bold text-white text-sm">
          <div className="w-6 h-6 bg-cyan-600 rounded-md flex items-center justify-center text-white font-mono text-xs shadow-sm">N</div>
          <span>NoteNotes</span>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={() => onTriggerSync()} disabled={isSyncing} className={`p-1.5 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white ${isSyncing ? 'animate-spin text-cyan-400' : ''}`} title="Sync Now">
            <RefreshCw size={15} />
          </button>
          <button onClick={onToggleOpen} className="p-1.5 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white" title="Collapse Sidebar">
            <PanelLeftClose size={15} />
          </button>
        </div>
      </div>

      {/* Active Profile Switcher Pill & Quick Dropdown */}
      {activeProfile && (
        <div className="px-2.5 pt-2.5 pb-1 shrink-0 relative">
          <button
            type="button"
            onClick={() => setIsProfileMenuOpen(prev => !prev)}
            style={activeColorStyles.surfaceTintStyle}
            className="w-full flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs transition hover:brightness-110"
            title={`Active Vault: ${activeProfile.name} (${activeProfile.slug})`}
          >
            <div className="flex items-center gap-2 min-w-0">
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={activeColorStyles.dotStyle}
              />
              <span className="font-semibold text-zinc-100 truncate">{activeProfile.name}</span>
              {activeProfile.pinHash && <Lock size={10} className="text-amber-400 shrink-0" />}
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span
                style={activeColorStyles.badgeStyle}
                className="text-[10px] px-1.5 py-0.5 rounded-md border font-medium tabular-nums"
              >
                {activeNotesCount}
              </span>
              <ChevronsUpDown size={13} className="text-zinc-500" />
            </div>
          </button>

          {isProfileMenuOpen && (
            <div
              onMouseLeave={() => setIsProfileMenuOpen(false)}
              className="absolute left-2.5 right-2.5 top-full mt-1 bg-zinc-900 border border-zinc-700 rounded-xl shadow-2xl py-1.5 z-50 text-xs"
            >
              <div className="px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500">
                Switch Vault Profile
              </div>
              <div className="max-h-56 overflow-y-auto divide-y divide-zinc-800/40">
                {profiles.map(p => {
                  const pColorStyles = resolveProfileColorStyles(p.color, activeTheme);
                  const isCurrent = p.id === activeProfile.id;
                  const count = isCurrent ? activeNotesCount : p.noteCount;
                  return (
                    <button
                      key={p.id}
                      type="button"
                      onClick={() => {
                        setIsProfileMenuOpen(false);
                        if (isCurrent) return;
                        onSelectProfile?.(p);
                      }}
                      className={`w-full px-2.5 py-2 text-left flex items-center justify-between gap-2 transition ${
                        isCurrent ? 'bg-cyan-600/15 text-cyan-300' : 'hover:bg-zinc-800 text-zinc-200'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="w-2 h-2 rounded-full shrink-0"
                          style={pColorStyles.dotStyle}
                        />
                        <span className="truncate font-medium">{p.name}</span>
                        {p.pinHash && <Lock size={10} className="text-amber-400 shrink-0" />}
                      </div>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {typeof count === 'number' && (
                          <span className="text-[10px] text-zinc-400 tabular-nums">{count}</span>
                        )}
                        {isCurrent && <Check size={12} className="text-cyan-400" />}
                      </div>
                    </button>
                  );
                })}
              </div>
              {onOpenProfileModal && (
                <>
                  <div className="my-1 border-t border-zinc-800" />
                  <button
                    type="button"
                    onClick={() => {
                      setIsProfileMenuOpen(false);
                      onOpenProfileModal();
                    }}
                    className="w-full px-2.5 py-2 text-left hover:bg-zinc-800 text-cyan-400 font-medium flex items-center gap-2"
                  >
                    <Layers size={13} />
                    Manage Profiles / New Vault…
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}

      {/* Quick Actions */}
      <div className="p-2.5 border-b border-zinc-800 flex gap-1.5 shrink-0">
        <button
          onClick={() => onCreateNote(false)}
          className="flex-1 bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium py-1.5 px-2.5 rounded-lg flex items-center justify-center gap-1 shadow-sm transition"
          title={`New Note (${shortcuts['note.newNote']})`}
        >
          <Plus size={14} /> Note
        </button>
        <button
          onClick={() => onCreateNote(true)}
          className="bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium py-1.5 px-2.5 rounded-lg flex items-center justify-center gap-1 transition"
          title={`New To-do (${shortcuts['note.newTodo']})`}
        >
          <ListTodo size={14} className="text-cyan-400" /> To-do
        </button>
        {onOpenQuickNote && (
          <button
            onClick={onOpenQuickNote}
            className="bg-zinc-800 hover:bg-zinc-700 text-amber-300 p-1.5 rounded-lg text-xs flex items-center justify-center transition"
            title="Quick Note Mini Window (Ctrl+Alt+N)"
          >
            <Zap size={14} />
          </button>
        )}
        <button
          onClick={onOpenCommandPalette}
          className="bg-zinc-800 hover:bg-zinc-700 text-zinc-300 p-1.5 rounded-lg text-xs flex items-center justify-center"
          title={`Command Palette (${shortcuts['app.commandPalette']})`}
        >
          <Search size={14} />
        </button>
      </div>

      {/* Navigation Tree */}
      <div className="flex-1 overflow-y-auto p-3 space-y-5 text-sm">
        {/* Views + Trash directly beneath Vault Statistics */}
        <div className="space-y-0.5">
          <button
            onClick={() => { setViewFilter('all'); setSelectedNotebook(null); selectedTag(null); closeDrawerOnMobile(); }}
            onDragOver={e => {
              if (e.dataTransfer.types.includes('application/x-notenotes-note-ids')) {
                if (!onMoveNotesToFolder) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverNotebook !== '__ROOT__') {
                  setDragOverNotebook('__ROOT__');
                }
                return;
              }
              const draggedFolder = draggingFolderPathRef.current;
              if (
                draggedFolder ||
                e.dataTransfer.types.includes('application/x-notenotes-folder-path')
              ) {
                if (draggedFolder && canDropFolderOnTarget(draggedFolder, null)) {
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverNotebook !== '__ROOT__') {
                    setDragOverNotebook('__ROOT__');
                  }
                } else {
                  e.dataTransfer.dropEffect = 'none';
                  if (dragOverNotebook === '__ROOT__') {
                    setDragOverNotebook(null);
                  }
                }
              }
            }}
            onDragLeave={e => {
              if (
                dragOverNotebook === '__ROOT__' &&
                !e.currentTarget.contains(e.relatedTarget as Node)
              ) {
                setDragOverNotebook(null);
              }
            }}
            onDrop={e => {
              const ids = parseDraggedNoteIds(e.dataTransfer);
              if (ids.length > 0 && onMoveNotesToFolder) {
                setDragOverNotebook(null);
                e.preventDefault();
                void onMoveNotesToFolder(ids, '');
                return;
              }
              const draggedFolder = parseDraggedFolderPath(e.dataTransfer);
              draggingFolderPathRef.current = null;
              setDraggingFolderPath(null);
              setDragOverNotebook(null);
              if (draggedFolder && canDropFolderOnTarget(draggedFolder, null)) {
                e.preventDefault();
                void onMoveFolder?.(draggedFolder, null);
              }
            }}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition ${
              dragOverNotebook === '__ROOT__'
                ? 'bg-cyan-600/30 text-cyan-200 ring-1 ring-cyan-400'
                : viewFilter === 'all' && !selectedNotebook && !selectedTagValue
                ? 'bg-cyan-600/20 text-cyan-400'
                : 'hover:bg-zinc-800/60 text-zinc-400'
            }`}
          >
            <div className="flex items-center gap-2">
              <FileText size={15} /> All Notes
            </div>
            <span className="text-[10px] bg-zinc-800 px-1.5 py-0.5 rounded-full text-zinc-500">{activeNotesCount}</span>
          </button>

          <button
            onClick={() => { setViewFilter('todos'); setSelectedNotebook(null); selectedTag(null); closeDrawerOnMobile(); }}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition ${viewFilter === 'todos' ? 'bg-cyan-600/20 text-cyan-400' : 'hover:bg-zinc-800/60 text-zinc-400'}`}
          >
            <div className="flex items-center gap-2">
              <ListTodo size={15} /> To-dos
            </div>
            <span className="text-[10px] bg-zinc-800 px-1.5 py-0.5 rounded-full text-zinc-500">{openTodosCount}</span>
          </button>

          <button
            onClick={() => { setViewFilter('pinned'); setSelectedNotebook(null); selectedTag(null); closeDrawerOnMobile(); }}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition ${viewFilter === 'pinned' ? 'bg-cyan-600/20 text-cyan-400' : 'hover:bg-zinc-800/60 text-zinc-400'}`}
          >
            <div className="flex items-center gap-2">
              <Pin size={15} /> Pinned Notes
            </div>
            <span className="text-[10px] bg-zinc-800 px-1.5 py-0.5 rounded-full text-zinc-500">{pinnedCount}</span>
          </button>

          <button
            onClick={onOpenTaskModal}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium hover:bg-zinc-800/60 text-zinc-400 transition"
          >
            <div className="flex items-center gap-2">
              <CheckSquare size={15} /> Global Tasks
            </div>
          </button>

          <button
            onClick={onOpenStatsModal}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium hover:bg-zinc-800/60 text-zinc-400 transition"
          >
            <div className="flex items-center gap-2">
              <BarChart3 size={15} /> Vault Statistics
            </div>
          </button>

          {/* Trash moved directly beneath Vault Statistics */}
          <div className="flex items-center gap-1">
            <button
              onClick={() => { setViewFilter('trash'); setSelectedNotebook(null); selectedTag(null); closeDrawerOnMobile(); }}
              className={`flex-1 flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition ${viewFilter === 'trash' ? 'bg-red-500/20 text-red-400' : 'hover:bg-zinc-800/60 text-zinc-400'}`}
            >
              <div className="flex items-center gap-2">
                <Trash2 size={15} /> Trash
              </div>
              <span className="text-[10px] bg-zinc-800 px-1.5 py-0.5 rounded-full text-zinc-500">{trashCount}</span>
            </button>
            {trashCount > 0 && (
              confirmingEmpty === 'trash' ? (
                <div className="flex items-center gap-1 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingEmpty(null);
                      void onEmptyTrash();
                    }}
                    className="px-2 py-1 bg-red-500/25 hover:bg-red-500/40 border border-red-500/40 text-red-300 rounded-lg text-[10px] font-semibold transition"
                    title="Permanently delete all trashed notes"
                  >
                    Confirm
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingEmpty(null)}
                    className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white"
                    title="Cancel"
                  >
                    <X size={12} />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setConfirmingEmpty('trash')}
                  className="px-2 py-1 bg-zinc-800/80 hover:bg-red-500/20 hover:text-red-300 text-zinc-400 rounded-lg text-[10px] font-medium transition shrink-0"
                  title="Empty Trash (permanently delete all trashed notes)"
                >
                  Empty
                </button>
              )
            )}
          </div>
        </div>

        {/* Nested Notebooks Tree */}
        <div>
          <div className="flex items-center justify-between px-2.5 mb-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Notebooks</span>
            <div className="flex items-center gap-0.5">
              <button
                type="button"
                onClick={() => setExpandedNotebooks(new Set())}
                className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-cyan-400 transition"
                title="Collapse All Notebooks"
                aria-label="Collapse All Notebooks"
              >
                <ChevronsDownUp size={13} />
              </button>
              <button
                onClick={() => onOpenOptionsModal('sync')}
                className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-cyan-400 transition"
                title="Import Folder from Cloud Drive (.md)"
              >
                <CloudDownload size={13} />
              </button>
              <button
                onClick={() => {
                  setCreatingUnder('');
                  setNewFolderName('');
                }}
                className="p-1 hover:bg-zinc-800 rounded text-zinc-400 hover:text-cyan-400 transition"
                title="New Notebook"
              >
                <FolderPlus size={13} />
              </button>
            </div>
          </div>

          {creatingUnder === '' && (
            <div className="px-2 pb-2 flex items-center gap-1">
              <input
                type="text"
                autoFocus
                placeholder="Notebook (e.g. Work/Ideas)..."
                value={newFolderName}
                onChange={e => setNewFolderName(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') submitCreateFolder();
                  if (e.key === 'Escape') setCreatingUnder(null);
                }}
                className="flex-1 bg-zinc-950 border border-cyan-500 rounded px-2 py-1 text-xs text-white focus:outline-none"
              />
              <button onClick={submitCreateFolder} className="p-1 text-emerald-400 hover:bg-zinc-800 rounded">
                <Check size={12} />
              </button>
              <button onClick={() => setCreatingUnder(null)} className="p-1 text-zinc-400 hover:bg-zinc-800 rounded">
                <X size={12} />
              </button>
            </div>
          )}

          {/* Top-level Vault Root drop zone for un-nesting subfolders or moving notes to Root */}
          <div
            role="button"
            tabIndex={0}
            data-testid="vault-root-dropzone"
            onClick={() => {
              setViewFilter('all');
              setSelectedNotebook(null);
              selectedTag(null);
              closeDrawerOnMobile();
            }}
            onKeyDown={e => {
              if (e.key === 'Enter' || e.key === ' ') {
                e.preventDefault();
                setViewFilter('all');
                setSelectedNotebook(null);
                selectedTag(null);
                closeDrawerOnMobile();
              }
            }}
            onDragOver={e => {
              if (e.dataTransfer.types.includes('application/x-notenotes-note-ids')) {
                if (!onMoveNotesToFolder) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                if (dragOverNotebook !== '__VAULT_ROOT__') {
                  setDragOverNotebook('__VAULT_ROOT__');
                }
                return;
              }
              const draggedFolder = draggingFolderPathRef.current;
              if (
                draggedFolder ||
                e.dataTransfer.types.includes('application/x-notenotes-folder-path')
              ) {
                if (draggedFolder && canDropFolderOnTarget(draggedFolder, null)) {
                  e.preventDefault();
                  e.stopPropagation();
                  e.dataTransfer.dropEffect = 'move';
                  if (dragOverNotebook !== '__VAULT_ROOT__') {
                    setDragOverNotebook('__VAULT_ROOT__');
                  }
                } else {
                  e.dataTransfer.dropEffect = 'none';
                  if (dragOverNotebook === '__VAULT_ROOT__') {
                    setDragOverNotebook(null);
                  }
                }
              }
            }}
            onDragLeave={e => {
              if (
                dragOverNotebook === '__VAULT_ROOT__' &&
                !e.currentTarget.contains(e.relatedTarget as Node)
              ) {
                setDragOverNotebook(null);
              }
            }}
            onDrop={e => {
              const ids = parseDraggedNoteIds(e.dataTransfer);
              if (ids.length > 0 && onMoveNotesToFolder) {
                setDragOverNotebook(null);
                e.preventDefault();
                void onMoveNotesToFolder(ids, '');
                return;
              }
              const draggedFolder = parseDraggedFolderPath(e.dataTransfer);
              draggingFolderPathRef.current = null;
              setDraggingFolderPath(null);
              setDragOverNotebook(null);
              if (draggedFolder && canDropFolderOnTarget(draggedFolder, null)) {
                e.preventDefault();
                e.stopPropagation();
                void onMoveFolder?.(draggedFolder, null);
              }
            }}
            className={`mb-1 px-2.5 py-1 rounded-lg text-[11px] font-medium flex items-center justify-between gap-2 cursor-pointer transition border ${
              dragOverNotebook === '__VAULT_ROOT__'
                ? 'bg-cyan-600/30 text-cyan-200 border-cyan-400 ring-1 ring-cyan-400'
                : draggingFolderPath && draggingFolderPath.includes('/')
                ? 'border-dashed border-cyan-500/50 bg-cyan-500/10 text-cyan-300'
                : viewFilter === 'all' && !selectedNotebook && !selectedTagValue
                ? 'border-transparent text-zinc-300 bg-zinc-800/40'
                : 'border-transparent text-zinc-500 hover:bg-zinc-800/50 hover:text-zinc-300'
            }`}
            title="Vault Root — drop a subfolder here to move it to top-level"
          >
            <span className="flex items-center gap-1.5 truncate">
              <FolderUp size={12} className={dragOverNotebook === '__VAULT_ROOT__' || (draggingFolderPath && draggingFolderPath.includes('/')) ? 'text-cyan-400 shrink-0' : 'text-zinc-500 shrink-0'} />
              <span className="truncate">
                {draggingFolderPath && draggingFolderPath.includes('/')
                  ? 'Drop to move to Vault Root'
                  : 'Vault Root'}
              </span>
            </span>
          </div>

          <div className="space-y-0.5">
            {notebookTree.map(node => renderNotebookNode(node, 0))}
          </div>
        </div>

        {/* Tags */}
        <div>
          <div className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500 px-2.5 mb-2">Tags</div>
          <div className="flex flex-wrap gap-1 px-2">
            {tags.map(t => (
              <button
                key={t}
                onClick={() => { selectedTag(selectedTagValue === t ? null : t); setViewFilter('all'); setSelectedNotebook(null); }}
                className={`flex items-center gap-1 text-xs px-2 py-1 rounded-md transition ${selectedTagValue === t ? 'bg-cyan-600 text-white' : 'bg-zinc-800/80 hover:bg-zinc-800 text-zinc-400'}`}
              >
                <Hash size={12} /> {t}
              </button>
            ))}
          </div>
        </div>
      </div>

      {/* Single Clean Options Footer Button + Live Sync Progress */}
      <div className="p-2.5 border-t border-zinc-800 space-y-2 shrink-0">
        {(syncProgress.active || syncProgress.phase === 'done' || syncProgress.phase === 'error') && (
          <div className="bg-zinc-950/90 border border-zinc-800 rounded-lg p-2 space-y-1.5">
            <div className="flex items-center justify-between gap-1.5 text-[10px]">
              <div className="flex items-center gap-1.5 min-w-0">
                {syncProgress.active && (
                  <RefreshCw size={10} className="animate-spin text-cyan-400 shrink-0" />
                )}
                <span className="truncate font-semibold text-zinc-200">
                  {syncProgress.stage || syncProgress.message}
                </span>
              </div>
              <div className="flex items-center gap-1 shrink-0">
                <span className="font-mono font-bold text-cyan-400">{syncProgress.percentage}%</span>
                {!syncProgress.active && onDismissSyncProgress && (
                  <button
                    type="button"
                    onClick={onDismissSyncProgress}
                    className="p-0.5 hover:bg-zinc-800 rounded text-zinc-500 hover:text-zinc-200"
                    title="Dismiss status"
                  >
                    <X size={10} />
                  </button>
                )}
              </div>
            </div>
            <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
              <div
                className={`h-full transition-all duration-150 rounded-full ${
                  syncProgress.phase === 'error'
                    ? 'bg-red-500'
                    : syncProgress.phase === 'done'
                    ? 'bg-emerald-500'
                    : 'bg-cyan-500'
                }`}
                style={{ width: `${Math.max(0, Math.min(100, syncProgress.percentage))}%` }}
              />
            </div>
            <div className="flex items-center justify-between gap-2 text-[10px] text-zinc-400">
              <span className="truncate">{syncProgress.message}</span>
              {syncProgress.total > 0 && (
                <span className="font-mono shrink-0">
                  {syncProgress.current}/{syncProgress.total}
                </span>
              )}
            </div>
          </div>
        )}

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => onOpenOptionsModal('options')}
            className={`flex-1 min-w-0 flex items-center justify-between gap-2 px-3 py-2 rounded-lg text-xs font-medium transition ${
              syncPaused
                ? 'bg-amber-500/10 hover:bg-amber-500/20 text-zinc-100 border border-amber-500/30'
                : 'bg-zinc-800/70 hover:bg-zinc-800 text-zinc-200 border border-transparent hover:border-zinc-700/80'
            }`}
            title={`Options, Sync & Import (${shortcuts['app.openOptions'] || 'Ctrl+,'}) · ${syncDotTitle}`}
            aria-label="Open NoteNotes Options"
          >
            <span className="flex items-center gap-2 min-w-0">
              <Sliders size={14} className="text-cyan-400 shrink-0" />
              <span className="font-medium truncate">Options</span>
            </span>

            <span className="flex items-center gap-1.5 shrink-0">
              {!syncPaused && (
                <AutoSyncCountdown
                  compact
                  nextAutoSyncAt={nextAutoSyncAt}
                  intervalMinutes={normalizeSyncIntervalMinutes(
                    syncConfig?.syncIntervalMinutes,
                    syncConfig?.autoSync
                  )}
                  syncPaused={syncPaused}
                  isConfigured={isSyncTargetConfigured(syncConfig, activeProfile?.id)}
                  syncMode={getEffectiveSyncMode(syncConfig)}
                />
              )}
              {isSyncing || driveBackupStatus?.state === 'backing-up' ? (
                <RefreshCw size={12} className="animate-spin text-cyan-400 shrink-0" />
              ) : (
                <span
                  className={`w-2 h-2 rounded-full shrink-0 ${syncDotClass}`}
                  title={syncDotTitle}
                />
              )}
            </span>
          </button>

          {onOpenGuide && (
            <button
              type="button"
              onClick={onOpenGuide}
              className="px-2.5 py-2 rounded-lg text-xs font-medium bg-zinc-800/70 hover:bg-zinc-800 text-zinc-300 hover:text-cyan-300 border border-transparent hover:border-zinc-700/80 flex items-center gap-1 transition shrink-0"
              title="Open NoteNotes Interactive Guide (Local-only · Never synced)"
              aria-label="Open NoteNotes Guide"
            >
              <HelpCircle size={13} className="text-cyan-400 shrink-0" />
              <span>Guide</span>
            </button>
          )}
        </div>
      </div>

      {/* Folder Context Menu (⋮ or right-click) */}
      {folderContextMenu && (
        <div
          role="menu"
          aria-label="Folder context menu"
          onMouseDown={e => e.stopPropagation()}
          style={{ left: `${folderContextMenu.x}px`, top: `${folderContextMenu.y}px` }}
          className="fixed z-[80] w-48 bg-zinc-900 border border-zinc-700/90 rounded-xl shadow-2xl py-1 text-xs"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = folderContextMenu.folderPath;
              setFolderContextMenu(null);
              onOpenFolderMover?.(target);
            }}
            className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200"
          >
            <FolderInput size={13} className="text-cyan-400 shrink-0" />
            <span>Move Folder…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = folderContextMenu.folderPath;
              setFolderContextMenu(null);
              setCreatingUnder(target);
              setNewFolderName('');
              setExpandedNotebooks(prev => {
                const next = new Set(prev);
                for (const anc of getNotebookAncestorChain(target)) {
                  next.add(anc);
                }
                return next;
              });
            }}
            className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200"
          >
            <FolderPlus size={13} className="text-zinc-400 shrink-0" />
            <span>New Sub-notebook</span>
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = folderContextMenu.folderPath;
              const leaf = target.split('/').pop() || target;
              setFolderContextMenu(null);
              setRenamingPath(target);
              setRenameValue(leaf);
            }}
            className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200"
          >
            <Pencil size={13} className="text-zinc-400 shrink-0" />
            <span>Rename Notebook</span>
          </button>
          <div className="my-1 border-t border-zinc-800" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const target = folderContextMenu.folderPath;
              setFolderContextMenu(null);
              onDeleteNotebook(target);
            }}
            className="w-full px-3 py-2 text-left hover:bg-red-500/15 flex items-center gap-2 text-red-400"
          >
            <Trash2 size={13} className="shrink-0" />
            <span>Delete Notebook</span>
          </button>
        </div>
      )}
    </div>
    </>
  );
});

