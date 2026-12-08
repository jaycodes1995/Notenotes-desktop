import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronRight,
  Clock,
  CornerDownLeft,
  Folder,
  FolderInput,
  FolderPlus,
  Plus,
  Search,
  X,
} from 'lucide-react';
import { AppThemePreset, Note, ProfileColorValue } from '../types/note';
import { resolveProfileColorStyles } from '../services/profileManager';
import {
  computeDirectFolderCounts,
  formatFolderBreadcrumb,
  fuzzyMatchFolder,
  normalizeFolderPath,
  readRecentTargetFolders,
  recordRecentTargetFolder,
} from '../utils/folderSearch';

interface NoteMoverModalProps {
  isOpen: boolean;
  onClose: () => void;
  profileId: string;
  activeProfileColor?: ProfileColorValue;
  activeProfileName?: string;
  activeTheme?: AppThemePreset;
  targetNotes: Note[];
  notebooks: string[];
  allNotes: Note[];
  currentNotebook?: string | null;
  onCreateNotebook?: (rawPath: string) => Promise<void> | void;
  onMoveNotes: (noteIds: string[], targetNotebook: string) => Promise<number> | number;
}

interface SearchRowItem {
  key: string;
  kind: 'folder' | 'create';
  folderPath: string;
  breadcrumb: string;
  directCount: number;
  isCurrentFolder: boolean;
  isRecent: boolean;
  matchIndices: number[];
  createLabel?: string;
}

function expandFolderHierarchy(paths: string[]): string[] {
  const set = new Set<string>();
  for (const raw of paths) {
    const clean = normalizeFolderPath(raw);
    if (!clean) continue;
    const parts = clean.split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      set.add(acc);
    }
  }
  return Array.from(set).sort((a, b) => a.localeCompare(b));
}

function formatDisplayPath(path: string): string {
  const clean = normalizeFolderPath(path);
  return clean ? clean.split('/').join(' › ') : 'Root / Inbox';
}

const HighlightedBreadcrumb: React.FC<{ text: string; indices: number[] }> = ({
  text,
  indices,
}) => {
  if (!indices || indices.length === 0) {
    return <span className="truncate">{text}</span>;
  }
  const indexSet = new Set(indices);
  return (
    <span className="truncate">
      {Array.from(text).map((ch, idx) =>
        indexSet.has(idx) ? (
          <mark
            key={idx}
            className="bg-cyan-500/25 text-cyan-300 rounded-[2px] px-[1px] font-semibold"
          >
            {ch}
          </mark>
        ) : (
          <React.Fragment key={idx}>{ch}</React.Fragment>
        )
      )}
    </span>
  );
};

export const NoteMoverModal: React.FC<NoteMoverModalProps> = ({
  isOpen,
  onClose,
  profileId,
  activeProfileColor = 'cyan',
  activeProfileName = 'Vault',
  activeTheme = 'dark',
  targetNotes,
  notebooks,
  allNotes,
  currentNotebook = null,
  onCreateNotebook,
  onMoveNotes,
}) => {
  const [browsePath, setBrowsePath] = useState<string>('');
  const [query, setQuery] = useState<string>('');
  const [selectedSearchIndex, setSelectedSearchIndex] = useState<number>(0);
  const [recentFolders, setRecentFolders] = useState<string[]>([]);
  const [createdNotebooks, setCreatedNotebooks] = useState<string[]>([]);
  const [isCreatingSubfolder, setIsCreatingSubfolder] = useState<boolean>(false);
  const [newSubfolderName, setNewSubfolderName] = useState<string>('');
  const [isMoving, setIsMoving] = useState<boolean>(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const subfolderInputRef = useRef<HTMLInputElement | null>(null);
  const searchRowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  const singleCurrentFolder = useMemo(() => {
    if (targetNotes.length !== 1) return null;
    return normalizeFolderPath(targetNotes[0]?.notebook || '');
  }, [targetNotes]);

  useEffect(() => {
    if (!isOpen) return;
    const initialPath = normalizeFolderPath(
      singleCurrentFolder !== null ? singleCurrentFolder : currentNotebook || ''
    );
    setBrowsePath(initialPath);
    setQuery('');
    setSelectedSearchIndex(0);
    setIsCreatingSubfolder(false);
    setNewSubfolderName('');
    setCreatedNotebooks([]);
    setIsMoving(false);
    setRecentFolders(readRecentTargetFolders(profileId));
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [isOpen, profileId, singleCurrentFolder, currentNotebook]);

  useEffect(() => {
    if (!isCreatingSubfolder) return;
    const timer = window.setTimeout(() => {
      subfolderInputRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [isCreatingSubfolder]);

  const directCounts = useMemo(() => computeDirectFolderCounts(allNotes), [allNotes]);

  const allNotebooks = useMemo(() => {
    const raw: string[] = [...notebooks, ...createdNotebooks];
    for (const n of allNotes) {
      if (!n.trash && !n.isTrashed && n.notebook) {
        raw.push(n.notebook);
      }
    }
    return expandFolderHierarchy(raw);
  }, [notebooks, createdNotebooks, allNotes]);

  const allTargetPaths = useMemo(() => ['', ...allNotebooks], [allNotebooks]);

  const getDirectChildren = useCallback(
    (parentPath: string): string[] => {
      const cleanParent = normalizeFolderPath(parentPath);
      if (!cleanParent) {
        return allNotebooks.filter(nb => !nb.includes('/'));
      }
      const prefix = `${cleanParent}/`;
      return allNotebooks.filter(nb => {
        if (!nb.startsWith(prefix)) return false;
        const remainder = nb.slice(prefix.length);
        return Boolean(remainder) && !remainder.includes('/');
      });
    },
    [allNotebooks]
  );

  const breadcrumbItems = useMemo(() => {
    const items: { label: string; path: string }[] = [{ label: 'Root / Inbox', path: '' }];
    const clean = normalizeFolderPath(browsePath);
    if (!clean) return items;
    const parts = clean.split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      items.push({ label: part, path: acc });
    }
    return items;
  }, [browsePath]);

  const childFolders = useMemo(() => getDirectChildren(browsePath), [getDirectChildren, browsePath]);

  const searchResults = useMemo((): SearchRowItem[] => {
    const trimmed = query.trim();
    if (!trimmed) return [];

    const recentSet = new Set(recentFolders);
    const scored: { row: SearchRowItem; score: number }[] = [];

    for (const path of allTargetPaths) {
      const res = fuzzyMatchFolder(path, trimmed);
      if (!res.matched) continue;
      const isRecent = recentSet.has(path);
      scored.push({
        score: res.score + (isRecent ? 18 : 0),
        row: {
          key: `search:${path || '__root__'}`,
          kind: 'folder',
          folderPath: path,
          breadcrumb: formatFolderBreadcrumb(path),
          directCount: directCounts.get(path) || 0,
          isCurrentFolder: singleCurrentFolder !== null && singleCurrentFolder === path,
          isRecent,
          matchIndices: res.breadcrumbIndices,
        },
      });
    }

    scored.sort((a, b) => b.score - a.score || a.row.breadcrumb.localeCompare(b.row.breadcrumb));
    const matchedRows = scored.map(s => s.row);

    const normalizedCreatePath = normalizeFolderPath(trimmed);
    const existingLower = new Set(allTargetPaths.map(p => p.toLowerCase()));
    const createCandidates: SearchRowItem[] = [];

    if (normalizedCreatePath && !existingLower.has(normalizedCreatePath.toLowerCase())) {
      const nestedTarget =
        browsePath && !normalizedCreatePath.includes('/')
          ? normalizeFolderPath(`${browsePath}/${normalizedCreatePath}`)
          : normalizedCreatePath;

      if (nestedTarget && !existingLower.has(nestedTarget.toLowerCase())) {
        createCandidates.push({
          key: `create-nested:${nestedTarget}`,
          kind: 'create',
          folderPath: nestedTarget,
          breadcrumb: formatFolderBreadcrumb(nestedTarget),
          directCount: 0,
          isCurrentFolder: false,
          isRecent: false,
          matchIndices: [],
          createLabel: `Create subfolder "${formatDisplayPath(nestedTarget)}" and move`,
        });
      }

      if (nestedTarget !== normalizedCreatePath) {
        createCandidates.push({
          key: `create:${normalizedCreatePath}`,
          kind: 'create',
          folderPath: normalizedCreatePath,
          breadcrumb: formatFolderBreadcrumb(normalizedCreatePath),
          directCount: 0,
          isCurrentFolder: false,
          isRecent: false,
          matchIndices: [],
          createLabel: `Create folder "${formatDisplayPath(normalizedCreatePath)}" and move`,
        });
      }
    }

    return [...matchedRows, ...createCandidates];
  }, [query, recentFolders, allTargetPaths, directCounts, singleCurrentFolder, browsePath]);

  useEffect(() => {
    setSelectedSearchIndex(0);
  }, [query]);

  useEffect(() => {
    if (selectedSearchIndex >= searchResults.length && searchResults.length > 0) {
      setSelectedSearchIndex(searchResults.length - 1);
    }
  }, [searchResults.length, selectedSearchIndex]);

  useEffect(() => {
    const activeEl = searchRowRefs.current[selectedSearchIndex];
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedSearchIndex]);

  const isSearching = query.trim().length > 0;
  const highlightedSearchRow =
    isSearching && searchResults.length > 0
      ? searchResults[Math.min(selectedSearchIndex, searchResults.length - 1)]
      : null;

  const activeTargetPath = highlightedSearchRow
    ? highlightedSearchRow.folderPath
    : normalizeFolderPath(browsePath);

  const profileColorStyles = useMemo(
    () => resolveProfileColorStyles(activeProfileColor, activeTheme),
    [activeProfileColor, activeTheme]
  );

  const executeMove = useCallback(
    async (targetPath: string) => {
      if (isMoving || targetNotes.length === 0) return;
      const cleanTarget = normalizeFolderPath(targetPath);
      setIsMoving(true);
      try {
        const ids = targetNotes.map(n => n.id);
        await onMoveNotes(ids, cleanTarget);
        const updatedRecents = recordRecentTargetFolder(profileId, cleanTarget);
        setRecentFolders(updatedRecents);
        onClose();
      } finally {
        setIsMoving(false);
      }
    },
    [isMoving, targetNotes, onMoveNotes, profileId, onClose]
  );

  const handleCreateSubfolder = useCallback(async () => {
    const cleanName = newSubfolderName.trim().replace(/\//g, '');
    if (!cleanName) return;
    const cleanBase = normalizeFolderPath(browsePath);
    const nextPath = cleanBase ? `${cleanBase}/${cleanName}` : cleanName;
    setCreatedNotebooks(prev => (prev.includes(nextPath) ? prev : [...prev, nextPath]));
    setBrowsePath(nextPath);
    setQuery('');
    setIsCreatingSubfolder(false);
    setNewSubfolderName('');

    try {
      await onCreateNotebook?.(nextPath);
    } catch (err) {
      console.warn('Could not persist new subfolder:', err);
    }

    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);
  }, [newSubfolderName, browsePath, onCreateNotebook]);

  const jumpToFolderLevel = useCallback((nextPath: string) => {
    setBrowsePath(normalizeFolderPath(nextPath));
    setQuery('');
    setIsCreatingSubfolder(false);
    window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 0);
  }, []);

  if (!isOpen) return null;

  const targetSummary =
    targetNotes.length === 1
      ? `Moving "${targetNotes[0].title || 'Untitled'}"`
      : `Moving ${targetNotes.length} selected notes`;

  const validRecentPaths = recentFolders.filter(path => {
    if (!path) return true;
    return allNotebooks.includes(path);
  });

  const handleModalKeyDown = (e: React.KeyboardEvent) => {
    if (isCreatingSubfolder) {
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }

    if (isSearching) {
      if (e.key === 'ArrowDown' && searchResults.length > 0) {
        e.preventDefault();
        setSelectedSearchIndex(prev => (prev + 1) % searchResults.length);
        return;
      }
      if (e.key === 'ArrowUp' && searchResults.length > 0) {
        e.preventDefault();
        setSelectedSearchIndex(prev => (prev - 1 + searchResults.length) % searchResults.length);
        return;
      }
      if (e.key === 'Enter' && highlightedSearchRow) {
        e.preventDefault();
        void executeMove(highlightedSearchRow.folderPath);
        return;
      }
      return;
    }

    if (e.key === 'Backspace' && !e.repeat && query === '' && browsePath !== '') {
      const parts = browsePath.split('/').filter(Boolean);
      parts.pop();
      e.preventDefault();
      jumpToFolderLevel(parts.join('/'));
      return;
    }

    if (e.key === 'Enter') {
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'BUTTON' && document.activeElement !== searchInputRef.current) {
        return;
      }
      e.preventDefault();
      void executeMove(activeTargetPath);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Move notes to folder"
      className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[90] flex items-start justify-center pt-14 sm:pt-20 p-4"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleModalKeyDown}
    >
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-lg overflow-hidden shadow-2xl flex flex-col">
        {/* Target Context Header */}
        <div className="px-3.5 py-2.5 border-b border-zinc-800 bg-zinc-950/60 flex items-center justify-between gap-3 text-xs">
          <div className="flex items-center gap-2 min-w-0 text-zinc-200">
            <FolderInput size={14} className="text-cyan-400 shrink-0" />
            <span className="font-semibold truncate">{targetSummary}</span>
            {singleCurrentFolder !== null && (
              <>
                <span className="text-zinc-600 shrink-0" aria-hidden="true">
                  ·
                </span>
                <span className="text-zinc-400 truncate text-[11px]">
                  in {formatDisplayPath(singleCurrentFolder)}
                </span>
              </>
            )}
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded hover:bg-zinc-800 text-zinc-400 hover:text-white transition shrink-0"
            aria-label="Close folder mover"
            title="Cancel (Esc)"
          >
            <X size={14} />
          </button>
        </div>

        {/* Search / Filter Input */}
        <div className="px-3.5 py-2.5 border-b border-zinc-800 flex items-center gap-2.5">
          <Search size={15} className="text-cyan-400 shrink-0" />
          <input
            ref={searchInputRef}
            type="text"
            autoFocus
            placeholder="Search folders or browse levels below..."
            value={query}
            onChange={e => setQuery(e.target.value)}
            className="w-full bg-transparent text-white placeholder-zinc-500 text-xs sm:text-sm focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                searchInputRef.current?.focus();
              }}
              className="text-[11px] text-zinc-400 hover:text-white px-1.5 py-0.5 rounded whitespace-nowrap shrink-0"
            >
              Clear
            </button>
          )}
        </div>

        {/* Quick-Note-Style Interactive Breadcrumb Path Bar + Subfolder Creator */}
        <div className="px-3.5 py-2.5 bg-zinc-900/50 border-b border-zinc-800/80 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5 text-[11px] text-zinc-400 min-w-0">
              <Folder size={13} className="text-cyan-400 shrink-0" />
              <span className="whitespace-nowrap shrink-0">Current level:</span>
              <span className="text-cyan-300 font-mono truncate">
                {formatDisplayPath(browsePath)}
              </span>
            </div>
            <button
              type="button"
              onClick={() => setIsCreatingSubfolder(prev => !prev)}
              className="px-2 py-1 bg-zinc-800 hover:bg-zinc-700 text-cyan-300 hover:text-white rounded text-[11px] font-medium flex items-center gap-1 transition whitespace-nowrap shrink-0"
              title="Create a new subfolder inside the current breadcrumb level"
            >
              <Plus size={12} /> New Subfolder
            </button>
          </div>

          <div
            aria-label="Folder breadcrumb trail"
            className="flex items-center gap-1 text-[11px] text-zinc-300 font-medium overflow-x-auto min-w-0 py-0.5"
          >
            {breadcrumbItems.map((item, idx) => {
              const isCurrentCrumb = normalizeFolderPath(browsePath) === item.path;
              return (
                <React.Fragment key={item.path || '__root__'}>
                  {idx > 0 && <span className="text-zinc-600 shrink-0">›</span>}
                  <button
                    type="button"
                    onClick={() => jumpToFolderLevel(item.path)}
                    className={`px-2 py-1 rounded text-xs font-mono transition flex items-center gap-1 whitespace-nowrap shrink-0 ${
                      isCurrentCrumb
                        ? 'bg-cyan-500/20 text-cyan-300 font-semibold border border-cyan-500/40'
                        : 'bg-zinc-950 hover:bg-zinc-800 text-zinc-200 border border-zinc-800'
                    }`}
                    title={`Jump to ${item.label}`}
                  >
                    <span className="truncate max-w-[140px]">{item.label}</span>
                    <ChevronRight size={11} className="text-zinc-500 shrink-0" />
                  </button>
                </React.Fragment>
              );
            })}
          </div>

          {isCreatingSubfolder && (
            <div className="bg-zinc-950 border border-cyan-500/40 rounded-lg p-2.5 space-y-2">
              <div className="text-[11px] text-zinc-300 font-medium">
                Create Subfolder inside{' '}
                <code className="text-cyan-300">{browsePath || 'Root / Inbox'}</code> (
                {activeProfileName}):
              </div>
              <div className="flex items-center gap-1.5">
                <input
                  ref={subfolderInputRef}
                  type="text"
                  autoFocus
                  placeholder="Subfolder name..."
                  value={newSubfolderName}
                  onChange={e => setNewSubfolderName(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.stopPropagation();
                      void handleCreateSubfolder();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      setIsCreatingSubfolder(false);
                      setNewSubfolderName('');
                      searchInputRef.current?.focus();
                    }
                  }}
                  className="flex-1 bg-zinc-900 border border-zinc-700 rounded px-2.5 py-1 text-xs text-white focus:outline-none focus:border-cyan-500"
                />
                <button
                  type="button"
                  onClick={() => void handleCreateSubfolder()}
                  disabled={!newSubfolderName.trim()}
                  className="px-2.5 py-1 bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white rounded text-xs font-semibold transition whitespace-nowrap shrink-0"
                >
                  Create
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setIsCreatingSubfolder(false);
                    setNewSubfolderName('');
                    searchInputRef.current?.focus();
                  }}
                  className="px-2.5 py-1 bg-zinc-800 hover:bg-zinc-700 text-zinc-300 rounded text-xs transition whitespace-nowrap shrink-0"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Interactive Child Subfolder Drill-Down OR Filtered Search List */}
        <div className="p-3 bg-zinc-950/60 space-y-2.5">
          {!isSearching ? (
            <>
              <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-2.5 space-y-2">
                <div className="flex items-center justify-between gap-2 text-[11px] border-b border-zinc-800 pb-1.5">
                  <span className="font-semibold text-cyan-300 truncate">
                    Subfolders of: {formatDisplayPath(browsePath)}
                  </span>
                  <span className="text-zinc-500 tabular-nums whitespace-nowrap shrink-0">
                    {directCounts.get(browsePath) || 0} direct note
                    {(directCounts.get(browsePath) || 0) === 1 ? '' : 's'}
                  </span>
                </div>

                <div className="space-y-1 max-h-56 overflow-y-auto">
                  {childFolders.map(childPath => {
                    const folderName = childPath.split('/').pop() || childPath;
                    const count = directCounts.get(childPath) || 0;
                    const isCurrent = singleCurrentFolder !== null && singleCurrentFolder === childPath;
                    return (
                      <button
                        key={childPath}
                        type="button"
                        onClick={() => jumpToFolderLevel(childPath)}
                        onDoubleClick={() => void executeMove(childPath)}
                        className="w-full text-left px-2.5 py-1.5 rounded text-xs transition flex items-center justify-between gap-2 bg-zinc-900 hover:bg-zinc-800 text-zinc-200"
                        title={`Open "${folderName}" (double-click to move directly)`}
                      >
                        <span className="flex items-center gap-2 min-w-0 truncate">
                          <Folder size={13} className="text-cyan-400 shrink-0" />
                          <span className="truncate font-medium">{folderName}</span>
                          {isCurrent && (
                            <span className="inline-flex items-center gap-0.5 text-[10px] text-cyan-400 shrink-0">
                              <Check size={10} /> Current
                            </span>
                          )}
                        </span>
                        <span className="flex items-center gap-2 shrink-0">
                          <span className="text-[11px] text-zinc-500 font-mono tabular-nums">
                            {count}
                          </span>
                          <ChevronRight size={13} className="text-zinc-500 shrink-0" />
                        </span>
                      </button>
                    );
                  })}

                  {childFolders.length === 0 && (
                    <div className="text-[11px] text-zinc-500 px-2.5 py-3 text-center">
                      No subfolders inside &ldquo;{browsePath.split('/').pop() || 'Root / Inbox'}&rdquo;.
                      Click <strong>Move Here</strong> below or create a subfolder above.
                    </div>
                  )}
                </div>
              </div>

              {validRecentPaths.length > 0 && (
                <div className="flex items-center gap-1.5 overflow-x-auto pt-0.5 text-[11px]">
                  <span className="inline-flex items-center gap-1 text-zinc-500 whitespace-nowrap shrink-0">
                    <Clock size={11} className="text-cyan-400" />
                    Recent:
                  </span>
                  {validRecentPaths.map(path => (
                    <button
                      key={`recent:${path || '__root__'}`}
                      type="button"
                      onClick={() => jumpToFolderLevel(path)}
                      className={`px-2 py-0.5 rounded border text-[11px] font-mono whitespace-nowrap shrink-0 transition ${
                        normalizeFolderPath(browsePath) === path
                          ? 'bg-cyan-500/20 border-cyan-500/40 text-cyan-300'
                          : 'bg-zinc-900 border-zinc-800 text-zinc-300 hover:bg-zinc-800 hover:text-white'
                      }`}
                    >
                      {path ? path.split('/').join(' › ') : 'Root / Inbox'}
                    </button>
                  ))}
                </div>
              )}
            </>
          ) : (
            <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-2 space-y-1 max-h-64 overflow-y-auto">
              {searchResults.length === 0 ? (
                <div className="py-6 text-center text-xs text-zinc-500">
                  No matching folders found.
                </div>
              ) : (
                searchResults.map((row, idx) => {
                  const isHighlighted = idx === selectedSearchIndex;
                  return (
                    <button
                      key={row.key}
                      ref={el => {
                        searchRowRefs.current[idx] = el;
                      }}
                      type="button"
                      onMouseEnter={() => setSelectedSearchIndex(idx)}
                      onClick={() => {
                        if (row.kind === 'create') {
                          void executeMove(row.folderPath);
                        } else {
                          jumpToFolderLevel(row.folderPath);
                        }
                      }}
                      onDoubleClick={() => void executeMove(row.folderPath)}
                      className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 text-xs rounded text-left transition ${
                        isHighlighted
                          ? 'bg-cyan-600/20 text-white border border-cyan-500/40'
                          : 'text-zinc-300 hover:bg-zinc-800/70 border border-transparent'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        {row.kind === 'create' ? (
                          <FolderPlus size={13} className="text-emerald-400 shrink-0" />
                        ) : (
                          <Folder
                            size={13}
                            className={`shrink-0 ${isHighlighted ? 'text-cyan-400' : 'text-zinc-500'}`}
                          />
                        )}
                        <span className="truncate font-medium">
                          {row.kind === 'create' ? (
                            <span className="text-emerald-300">{row.createLabel}</span>
                          ) : (
                            <HighlightedBreadcrumb text={row.breadcrumb} indices={row.matchIndices} />
                          )}
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {row.isCurrentFolder && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-cyan-400 whitespace-nowrap">
                            <Check size={10} /> Current
                          </span>
                        )}
                        {row.kind === 'folder' && (
                          <span className="text-[11px] text-zinc-500 font-mono tabular-nums">
                            {row.directCount}
                          </span>
                        )}
                        {isHighlighted && (
                          <CornerDownLeft size={12} className="text-cyan-400 shrink-0" aria-hidden="true" />
                        )}
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          )}
        </div>

        {/* Clear Target Confirmation Bar */}
        <div className="px-3.5 py-2.5 border-t border-zinc-800 bg-zinc-900 flex flex-wrap items-center justify-between gap-2.5 text-xs">
          <div className="flex items-center gap-2 min-w-0 flex-1">
            <span className="text-[11px] text-zinc-400 whitespace-nowrap shrink-0">Moving to:</span>
            <span
              style={profileColorStyles.badgeStyle}
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md border text-[11px] font-medium min-w-0 max-w-full"
              title={formatDisplayPath(activeTargetPath)}
            >
              <span
                className="w-2 h-2 rounded-full shrink-0"
                style={profileColorStyles.dotStyle}
              />
              <span className="truncate font-mono">{formatDisplayPath(activeTargetPath)}</span>
            </span>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onClose}
              className="px-3 py-1.5 rounded-lg bg-zinc-800 hover:bg-zinc-700 text-zinc-300 font-medium transition whitespace-nowrap shrink-0"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={isMoving || targetNotes.length === 0}
              onClick={() => void executeMove(activeTargetPath)}
              className="px-3.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 text-white font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
            >
              <CornerDownLeft size={13} />
              <span>{isMoving ? 'Moving…' : 'Move Here'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
