import React, { useMemo, useState } from 'react';
import {
  Folder,
  FolderOpen,
  Hash,
  Pin,
  Trash2,
  FileText,
  Plus,
  Settings,
  RefreshCw,
  CheckSquare,
  Share2,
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
  Upload,
  FolderInput,
} from 'lucide-react';
import { Note, ShortcutMap, SyncProgress } from '../types/note';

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
  onEmptyInbox: () => Promise<number> | void;
  onEmptyTrash: () => Promise<number> | void;
  onImportMarkdownFiles: (files: FileList) => void;
  onOpenSyncModal: () => void;
  onOpenTaskModal: () => void;
  onOpenGraphModal: () => void;
  onOpenStatsModal: () => void;
  onOpenOptionsModal: () => void;
  onOpenImportAppsModal: () => void;
  onOpenCommandPalette: () => void;
  onTriggerSync: () => void;
  isSyncing: boolean;
  syncProgress: SyncProgress;
  shortcuts: ShortcutMap;
  notes: Note[];
}

interface NotebookTreeNode {
  name: string;
  fullPath: string;
  children: NotebookTreeNode[];
  noteCount: number;
}

function buildNotebookTree(notebooks: string[], notes: Note[]): NotebookTreeNode[] {
  const activeNotes = notes.filter(n => !n.trash);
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
        const count = activeNotes.filter(
          n => n.notebook === currentPath || n.notebook.startsWith(`${currentPath}/`)
        ).length;

        const node: NotebookTreeNode = {
          name: part,
          fullPath: currentPath,
          children: [],
          noteCount: count,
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

export const Sidebar: React.FC<SidebarProps> = ({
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
  onEmptyInbox,
  onEmptyTrash,
  onImportMarkdownFiles,
  onOpenSyncModal,
  onOpenTaskModal,
  onOpenGraphModal,
  onOpenStatsModal,
  onOpenOptionsModal,
  onOpenImportAppsModal,
  onOpenCommandPalette,
  onTriggerSync,
  isSyncing,
  syncProgress,
  shortcuts,
  notes,
}) => {
  const [expandedPaths, setExpandedPaths] = useState<Record<string, boolean>>({});
  const [creatingUnder, setCreatingUnder] = useState<string | null>(null); // '' for root, or parent path
  const [newFolderName, setNewFolderName] = useState<string>('');
  const [renamingPath, setRenamingPath] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState<string>('');
  const [confirmingEmpty, setConfirmingEmpty] = useState<'inbox' | 'trash' | null>(null);

  const notebookTree = useMemo(() => buildNotebookTree(notebooks, notes), [notebooks, notes]);

  if (!isOpen) {
    return (
      <div className="hidden md:flex w-14 bg-zinc-900 border-r border-zinc-800 flex-col items-center py-4 gap-4 text-zinc-400 shrink-0">
        <button onClick={onToggleOpen} className="p-2 hover:bg-zinc-800 rounded-lg" title={`Open Sidebar (${shortcuts['app.toggleSidebar']})`}>
          <PanelLeftOpen size={20} />
        </button>
        <button onClick={() => onCreateNote(false)} className="p-2 hover:bg-zinc-800 rounded-lg text-cyan-400" title={`New Note (${shortcuts['note.newNote']})`}>
          <Plus size={20} />
        </button>
        <button onClick={() => onCreateNote(true)} className="p-2 hover:bg-zinc-800 rounded-lg" title={`New To-do (${shortcuts['note.newTodo']})`}>
          <ListTodo size={20} />
        </button>
        <button onClick={onOpenCommandPalette} className="p-2 hover:bg-zinc-800 rounded-lg" title={`Command Palette (${shortcuts['app.commandPalette']})`}>
          <Search size={20} />
        </button>
        <button onClick={onOpenTaskModal} className="p-2 hover:bg-zinc-800 rounded-lg" title={`Tasks (${shortcuts['app.globalTasks']})`}>
          <CheckSquare size={20} />
        </button>
        <button onClick={onOpenGraphModal} className="p-2 hover:bg-zinc-800 rounded-lg" title={`Knowledge Graph (${shortcuts['app.knowledgeGraph']})`}>
          <Share2 size={20} />
        </button>
        <button onClick={onOpenStatsModal} className="p-2 hover:bg-zinc-800 rounded-lg" title={`Vault Statistics (${shortcuts['app.vaultStats']})`}>
          <BarChart3 size={20} />
        </button>
        <button onClick={onOpenOptionsModal} className="p-2 hover:bg-zinc-800 rounded-lg" title={`Options & Shortcuts (${shortcuts['app.openOptions']})`}>
          <Sliders size={20} />
        </button>
        <button onClick={onOpenImportAppsModal} className="p-2 hover:bg-zinc-800 rounded-lg" title="Import from Obsidian, Joplin & Other Apps">
          <FolderInput size={20} />
        </button>
        <button onClick={onOpenSyncModal} className="p-2 hover:bg-zinc-800 rounded-lg" title="Sync & Settings">
          <Settings size={20} />
        </button>
      </div>
    );
  }

  const trashCount = notes.filter(n => n.trash).length;
  const pinnedCount = notes.filter(n => n.pinned && !n.trash).length;
  const openTodosCount = notes.filter(n => n.isTodo && !n.todoCompleted && !n.trash).length;

  const isExpanded = (path: string) => expandedPaths[path] !== false; // default expanded like Joplin

  const toggleExpand = (path: string, e: React.MouseEvent) => {
    e.stopPropagation();
    setExpandedPaths(prev => ({ ...prev, [path]: !isExpanded(path) }));
  };

  const submitCreateFolder = () => {
    const trimmed = newFolderName.trim();
    if (trimmed) {
      const targetPath = creatingUnder ? `${creatingUnder}/${trimmed}` : trimmed;
      onCreateNotebook(targetPath);
      if (creatingUnder) {
        setExpandedPaths(prev => ({ ...prev, [creatingUnder]: true }));
      }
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

    return (
      <div key={node.fullPath}>
        <div
          onClick={() => {
            if (!isRenaming) {
              setSelectedNotebook(node.fullPath);
              setViewFilter('all');
              selectedTag(null);
              if (window.innerWidth < 768) onToggleOpen();
            }
          }}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          className={`group flex items-center justify-between pr-2 py-1.5 rounded-lg text-xs font-medium cursor-pointer transition ${
            isSelected ? 'bg-cyan-600/20 text-cyan-400' : 'hover:bg-zinc-800/60 text-zinc-400'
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
              {node.fullPath === 'Inbox' && confirmingEmpty === 'inbox' ? (
                <div
                  className="flex items-center gap-1"
                  onClick={e => e.stopPropagation()}
                >
                  <button
                    type="button"
                    onClick={() => {
                      setConfirmingEmpty(null);
                      void onEmptyInbox();
                    }}
                    className="px-1.5 py-0.5 bg-amber-500/20 hover:bg-amber-500/30 border border-amber-500/40 text-amber-300 rounded text-[10px] font-medium"
                    title="Move all Inbox notes to Trash"
                  >
                    Empty
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmingEmpty(null)}
                    className="p-0.5 hover:bg-zinc-700 rounded text-zinc-400 hover:text-white"
                    title="Cancel"
                  >
                    <X size={11} />
                  </button>
                </div>
              ) : (
                <>
                  <div className="hidden group-hover:flex items-center gap-0.5">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        setCreatingUnder(node.fullPath);
                        setNewFolderName('');
                        setExpandedPaths(prev => ({ ...prev, [node.fullPath]: true }));
                      }}
                      className="p-0.5 hover:bg-zinc-700 rounded text-zinc-400 hover:text-cyan-400"
                      title="New Sub-notebook"
                    >
                      <FolderPlus size={12} />
                    </button>
                    {node.fullPath === 'Inbox' && node.noteCount > 0 && (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmingEmpty('inbox');
                        }}
                        className="p-0.5 hover:bg-zinc-700 rounded text-zinc-400 hover:text-amber-400"
                        title="Empty Inbox (move notes to Trash)"
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                    {node.fullPath !== 'Inbox' && (
                      <>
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
                          title="Delete Notebook (moves notes to Inbox)"
                        >
                          <Trash2 size={11} />
                        </button>
                      </>
                    )}
                  </div>
                  <span className="text-[10px] bg-zinc-800 px-1.5 py-0.5 rounded-full text-zinc-500 group-hover:hidden">
                    {node.noteCount}
                  </span>
                </>
              )}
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
      <div className="fixed inset-y-0 left-0 z-40 md:static md:z-auto w-64 max-w-[85vw] bg-zinc-900 border-r border-zinc-800 flex flex-col h-full text-zinc-300 select-none shrink-0 shadow-2xl md:shadow-none">
      {/* App Header */}
      <div className="p-4 border-b border-zinc-800 flex items-center justify-between">
        <div className="flex items-center gap-2 font-bold text-white">
          <div className="w-7 h-7 bg-cyan-600 rounded-lg flex items-center justify-center text-white font-mono text-sm shadow-md">N</div>
          <span>NoteNotes</span>
        </div>
        <div className="flex items-center gap-1">
          <button onClick={onTriggerSync} disabled={isSyncing} className={`p-1.5 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white ${isSyncing ? 'animate-spin text-cyan-400' : ''}`} title="Sync Now">
            <RefreshCw size={16} />
          </button>
          <button onClick={onToggleOpen} className="p-1.5 hover:bg-zinc-800 rounded text-zinc-400 hover:text-white" title="Collapse Sidebar">
            <PanelLeftClose size={16} />
          </button>
        </div>
      </div>

      {/* Quick Actions */}
      <div className="p-3 border-b border-zinc-800 flex gap-1.5">
        <button
          onClick={() => onCreateNote(false)}
          className="flex-1 bg-cyan-600 hover:bg-cyan-500 text-white text-xs font-medium py-2 px-2.5 rounded-lg flex items-center justify-center gap-1 shadow-sm transition"
          title={`New Note (${shortcuts['note.newNote']})`}
        >
          <Plus size={14} /> Note
        </button>
        <button
          onClick={() => onCreateNote(true)}
          className="bg-zinc-800 hover:bg-zinc-700 text-zinc-200 text-xs font-medium py-2 px-2.5 rounded-lg flex items-center justify-center gap-1 transition"
          title={`New To-do (${shortcuts['note.newTodo']})`}
        >
          <ListTodo size={14} className="text-cyan-400" /> To-do
        </button>
        <button
          onClick={onOpenCommandPalette}
          className="bg-zinc-800 hover:bg-zinc-700 text-zinc-300 p-2 rounded-lg text-xs flex items-center justify-center"
          title={`Command Palette (${shortcuts['app.commandPalette']})`}
        >
          <Search size={14} />
        </button>
      </div>

      {/* Navigation Tree */}
      <div className="flex-1 overflow-y-auto p-3 space-y-6 text-sm">
        {/* Views */}
        <div className="space-y-1">
          <button
            onClick={() => { setViewFilter('all'); setSelectedNotebook(null); selectedTag(null); closeDrawerOnMobile(); }}
            className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium transition ${viewFilter === 'all' && !selectedNotebook && !selectedTagValue ? 'bg-cyan-600/20 text-cyan-400' : 'hover:bg-zinc-800/60 text-zinc-400'}`}
          >
            <div className="flex items-center gap-2">
              <FileText size={15} /> All Notes
            </div>
            <span className="text-[10px] bg-zinc-800 px-1.5 py-0.5 rounded-full text-zinc-500">{notes.filter(n => !n.trash).length}</span>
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
            onClick={onOpenGraphModal}
            className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium hover:bg-zinc-800/60 text-zinc-400 transition"
          >
            <div className="flex items-center gap-2">
              <Share2 size={15} /> Knowledge Graph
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
        </div>

        {/* Nested Notebooks Tree (Joplin-style) */}
        <div>
          <div className="flex items-center justify-between px-2.5 mb-2">
            <span className="text-[11px] font-semibold uppercase tracking-wider text-zinc-500">Notebooks</span>
            <div className="flex items-center gap-0.5">
              <button
                onClick={onOpenSyncModal}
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

      {/* Footer / Trash */}
      <div className="p-3 border-t border-zinc-800 space-y-2">
        {(syncProgress.active || syncProgress.phase === 'done' || syncProgress.phase === 'error') && (
          <div className="bg-zinc-950/80 border border-zinc-800 rounded-lg p-2 space-y-1.5">
            <div className="flex items-center justify-between text-[10px]">
              <span className="truncate text-zinc-300 pr-2">{syncProgress.message}</span>
              <span className="font-mono font-bold text-cyan-400 shrink-0">{syncProgress.percentage}%</span>
            </div>
            <div className="w-full h-1.5 bg-zinc-800 rounded-full overflow-hidden">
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
          </div>
        )}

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
                className="px-2 py-1.5 bg-zinc-800/80 hover:bg-red-500/20 hover:text-red-300 text-zinc-400 rounded-lg text-[11px] font-medium transition shrink-0"
                title="Empty Trash (permanently delete all trashed notes)"
              >
                Empty
              </button>
            )
          )}
        </div>

        <button
          onClick={onOpenImportAppsModal}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium hover:bg-zinc-800 text-zinc-300 transition"
        >
          <FolderInput size={15} className="text-cyan-400" /> Import Apps & Vaults
        </button>

        <label className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium hover:bg-zinc-800 text-zinc-400 cursor-pointer transition">
          <Upload size={15} /> Import .md Files
          <input
            type="file"
            multiple
            accept=".md,.txt"
            onChange={e => {
              if (e.target.files?.length) onImportMarkdownFiles(e.target.files);
              e.target.value = '';
            }}
            className="hidden"
          />
        </label>

        <button
          onClick={onOpenOptionsModal}
          className="w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-medium hover:bg-zinc-800 text-zinc-400 transition"
        >
          <span className="flex items-center gap-2"><Sliders size={15} /> Options & Shortcuts</span>
          <span className="text-[10px] text-zinc-500 font-mono">{shortcuts['app.openOptions']}</span>
        </button>

        <button
          onClick={onOpenSyncModal}
          className="w-full flex items-center gap-2 px-2.5 py-1.5 rounded-lg text-xs font-medium hover:bg-zinc-800 text-zinc-400 transition"
        >
          <Settings size={15} /> Sync & Settings
        </button>
      </div>
    </div>
    </>
  );
};
