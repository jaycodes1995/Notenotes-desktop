import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Ban,
  Check,
  ChevronRight,
  CornerDownLeft,
  Folder,
  FolderInput,
  FolderUp,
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
  getFolderLeafName,
  getParentFolderPath,
  isDescendantOrSelf,
  normalizeFolderPath,
} from '../utils/folderSearch';

interface FolderMoverModalProps {
  isOpen: boolean;
  onClose: () => void;
  sourceFolderPath: string | null;
  notebooks: string[];
  allNotes: Note[];
  activeProfileColor?: ProfileColorValue;
  activeProfileName?: string;
  activeTheme?: AppThemePreset;
  onCreateNotebook?: (rawPath: string) => Promise<void> | void;
  onMoveFolder: (folderId: string, targetParentId: string | null) => Promise<void> | void;
}

interface SearchRowItem {
  key: string;
  folderPath: string;
  breadcrumb: string;
  directCount: number;
  isCurrentParent: boolean;
  isBlocked: boolean;
  isSelf: boolean;
  matchIndices: number[];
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
  return clean ? clean.split('/').join(' › ') : 'Vault Root';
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

export const FolderMoverModal: React.FC<FolderMoverModalProps> = ({
  isOpen,
  onClose,
  sourceFolderPath,
  notebooks,
  allNotes,
  activeProfileColor = 'cyan',
  activeProfileName = 'Vault',
  activeTheme = 'dark',
  onCreateNotebook,
  onMoveFolder,
}) => {
  const cleanSource = useMemo(
    () => (sourceFolderPath ? normalizeFolderPath(sourceFolderPath) : ''),
    [sourceFolderPath]
  );
  const currentParentPath = useMemo(() => getParentFolderPath(cleanSource), [cleanSource]);
  const sourceLeafName = useMemo(
    () => (cleanSource ? getFolderLeafName(cleanSource) : 'Folder'),
    [cleanSource]
  );

  const [browsePath, setBrowsePath] = useState<string>('');
  const [query, setQuery] = useState<string>('');
  const [selectedSearchIndex, setSelectedSearchIndex] = useState<number>(0);
  const [createdNotebooks, setCreatedNotebooks] = useState<string[]>([]);
  const [isCreatingSubfolder, setIsCreatingSubfolder] = useState<boolean>(false);
  const [newSubfolderName, setNewSubfolderName] = useState<string>('');
  const [isMoving, setIsMoving] = useState<boolean>(false);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const subfolderInputRef = useRef<HTMLInputElement | null>(null);
  const searchRowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setBrowsePath(currentParentPath);
    setQuery('');
    setSelectedSearchIndex(0);
    setIsCreatingSubfolder(false);
    setNewSubfolderName('');
    setCreatedNotebooks([]);
    setIsMoving(false);
    const timer = window.setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [isOpen, cleanSource, currentParentPath]);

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
    const items: { label: string; path: string }[] = [{ label: 'Vault Root', path: '' }];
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

    const scored: { row: SearchRowItem; score: number }[] = [];

    for (const path of allTargetPaths) {
      const res =
        path === ''
          ? fuzzyMatchFolder('', trimmed.toLowerCase() === 'vault root' ? 'root' : trimmed)
          : fuzzyMatchFolder(path, trimmed);
      const vaultRootMatch =
        path === '' && 'vault root (top-level)'.includes(trimmed.toLowerCase());
      if (!res.matched && !vaultRootMatch) continue;

      const isSelf = Boolean(cleanSource && path === cleanSource);
      const isBlocked = Boolean(cleanSource && path !== '' && isDescendantOrSelf(cleanSource, path));

      scored.push({
        score: (res.matched ? res.score : 320) - (isBlocked ? 500 : 0),
        row: {
          key: `folder-search:${path || '__root__'}`,
          folderPath: path,
          breadcrumb: path === '' ? 'Vault Root (Top-Level)' : formatFolderBreadcrumb(path),
          directCount: directCounts.get(path) || 0,
          isCurrentParent: path === currentParentPath,
          isBlocked,
          isSelf,
          matchIndices: res.matched ? res.breadcrumbIndices : [],
        },
      });
    }

    scored.sort((a, b) => b.score - a.score || a.row.breadcrumb.localeCompare(b.row.breadcrumb));
    return scored.map(s => s.row);
  }, [query, allTargetPaths, cleanSource, currentParentPath, directCounts]);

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

  const isTargetBlocked = Boolean(
    cleanSource && activeTargetPath && isDescendantOrSelf(cleanSource, activeTargetPath)
  );
  const isAlreadyAtTargetParent = Boolean(cleanSource && activeTargetPath === currentParentPath);
  const canConfirmMove =
    Boolean(cleanSource) && !isMoving && !isTargetBlocked && !isAlreadyAtTargetParent;

  const profileColorStyles = useMemo(
    () => resolveProfileColorStyles(activeProfileColor, activeTheme),
    [activeProfileColor, activeTheme]
  );

  const executeMove = useCallback(
    async (targetParentPath: string | null) => {
      if (!cleanSource || isMoving) return;
      const cleanTarget = targetParentPath ? normalizeFolderPath(targetParentPath) : '';
      if (cleanTarget && isDescendantOrSelf(cleanSource, cleanTarget)) {
        return;
      }
      if (cleanTarget === currentParentPath) {
        return;
      }
      setIsMoving(true);
      try {
        await onMoveFolder(cleanSource, cleanTarget || null);
        onClose();
      } finally {
        setIsMoving(false);
      }
    },
    [cleanSource, isMoving, currentParentPath, onMoveFolder, onClose]
  );

  const handleCreateSubfolder = useCallback(async () => {
    const cleanName = newSubfolderName.trim().replace(/\//g, '');
    if (!cleanName) return;
    const cleanBase = normalizeFolderPath(browsePath);
    if (cleanSource && cleanBase && isDescendantOrSelf(cleanSource, cleanBase)) return;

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
  }, [newSubfolderName, browsePath, cleanSource, onCreateNotebook]);

  const jumpToFolderLevel = useCallback(
    (nextPath: string) => {
      const cleanNext = normalizeFolderPath(nextPath);
      if (cleanSource && cleanNext && isDescendantOrSelf(cleanSource, cleanNext)) {
        return;
      }
      setBrowsePath(cleanNext);
      setQuery('');
      setIsCreatingSubfolder(false);
      window.setTimeout(() => {
        searchInputRef.current?.focus();
      }, 0);
    },
    [cleanSource]
  );

  if (!isOpen || !cleanSource) return null;

  const isAlreadyAtRoot = currentParentPath === '';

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
      if (e.key === 'Enter' && highlightedSearchRow && !highlightedSearchRow.isBlocked) {
        e.preventDefault();
        void executeMove(highlightedSearchRow.folderPath || null);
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

    if (e.key === 'Enter' && canConfirmMove) {
      const activeTag = document.activeElement?.tagName;
      if (activeTag === 'BUTTON' && document.activeElement !== searchInputRef.current) {
        return;
      }
      e.preventDefault();
      void executeMove(activeTargetPath || null);
    }
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Move folder ${sourceLeafName}`}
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
            <span className="font-semibold truncate">
              Move Folder &ldquo;{sourceLeafName}&rdquo;
            </span>
            <span className="text-zinc-600 shrink-0" aria-hidden="true">
              ·
            </span>
            <span className="text-zinc-400 truncate text-[11px]">
              in {formatDisplayPath(currentParentPath)}
            </span>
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
            placeholder="Search target folders or browse hierarchy below..."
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

        {/* One-Click Move to Vault Root + Interactive Breadcrumb Path Bar */}
        <div className="px-3.5 py-2.5 bg-zinc-900/50 border-b border-zinc-800/80 space-y-2">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              disabled={isAlreadyAtRoot || isMoving}
              onClick={() => void executeMove(null)}
              className="px-2.5 py-1.5 rounded-lg border text-[11px] font-medium flex items-center gap-1.5 transition whitespace-nowrap shrink-0 bg-zinc-950 hover:bg-zinc-800 border-zinc-700/80 text-zinc-200 hover:text-white disabled:opacity-45 disabled:cursor-not-allowed"
              title={
                isAlreadyAtRoot
                  ? 'This folder is already at Vault Root (top-level)'
                  : 'Promote this folder directly to top-level Vault Root'
              }
            >
              <FolderUp size={13} className="text-cyan-400 shrink-0" />
              <span>Move to Vault Root (Top-Level)</span>
              {isAlreadyAtRoot && (
                <span className="text-[10px] text-zinc-500">(Already at Root)</span>
              )}
            </button>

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
                  {idx > 0 && <span className="text-zinc-600 shrink-0">&gt;</span>}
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
                <code className="text-cyan-300">{browsePath || 'Vault Root'}</code> (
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

              <div className="space-y-1 max-h-60 overflow-y-auto">
                {childFolders.map(childPath => {
                  const folderName = childPath.split('/').pop() || childPath;
                  const count = directCounts.get(childPath) || 0;
                  const isSelf = childPath === cleanSource;
                  const isBlocked = isDescendantOrSelf(cleanSource, childPath);
                  const isCurrentParent = childPath === currentParentPath;

                  return (
                    <button
                      key={childPath}
                      type="button"
                      disabled={isBlocked}
                      onClick={() => {
                        if (!isBlocked) jumpToFolderLevel(childPath);
                      }}
                      onDoubleClick={() => {
                        if (!isBlocked && !isCurrentParent) {
                          void executeMove(childPath);
                        }
                      }}
                      className={`w-full text-left px-2.5 py-1.5 rounded text-xs transition flex items-center justify-between gap-2 ${
                        isBlocked
                          ? 'bg-zinc-900/40 text-zinc-500 opacity-45 cursor-not-allowed'
                          : 'bg-zinc-900 hover:bg-zinc-800 text-zinc-200'
                      }`}
                      title={
                        isSelf
                          ? 'Cannot move a folder into itself'
                          : isBlocked
                          ? 'Cannot move a folder into its own subfolder'
                          : `Open "${folderName}" (double-click to move directly)`
                      }
                    >
                      <span className="flex items-center gap-2 min-w-0 truncate">
                        {isBlocked ? (
                          <Ban size={13} className="text-zinc-500 shrink-0" />
                        ) : (
                          <Folder size={13} className="text-cyan-400 shrink-0" />
                        )}
                        <span className="truncate font-medium">{folderName}</span>
                        {isSelf && (
                          <span className="text-[10px] text-zinc-500 whitespace-nowrap shrink-0">
                            (Moving folder)
                          </span>
                        )}
                        {!isSelf && isBlocked && (
                          <span className="text-[10px] text-zinc-500 whitespace-nowrap shrink-0">
                            (Blocked)
                          </span>
                        )}
                        {isCurrentParent && (
                          <span className="inline-flex items-center gap-0.5 text-[10px] text-cyan-400 whitespace-nowrap shrink-0">
                            <Check size={10} /> Current parent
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
                    No subfolders inside &ldquo;{browsePath.split('/').pop() || 'Vault Root'}&rdquo;.
                    Click <strong>Move Folder Here</strong> below or create a subfolder above.
                  </div>
                )}
              </div>
            </div>
          ) : (
            <div className="bg-zinc-950 border border-zinc-800 rounded-lg p-2 space-y-1 max-h-64 overflow-y-auto">
              {searchResults.length === 0 ? (
                <div className="py-6 text-center text-xs text-zinc-500">
                  No matching folders found.
                </div>
              ) : (
                searchResults.map((row, idx) => {
                  const isHighlighted = idx === selectedSearchIndex && !row.isBlocked;
                  return (
                    <button
                      key={row.key}
                      ref={el => {
                        searchRowRefs.current[idx] = el;
                      }}
                      type="button"
                      disabled={row.isBlocked}
                      onMouseEnter={() => {
                        if (!row.isBlocked) setSelectedSearchIndex(idx);
                      }}
                      onClick={() => {
                        if (!row.isBlocked) jumpToFolderLevel(row.folderPath);
                      }}
                      onDoubleClick={() => {
                        if (!row.isBlocked && !row.isCurrentParent) {
                          void executeMove(row.folderPath || null);
                        }
                      }}
                      className={`w-full flex items-center justify-between gap-2.5 px-2.5 py-1.5 text-xs rounded text-left transition ${
                        row.isBlocked
                          ? 'opacity-45 text-zinc-500 bg-zinc-900/40 cursor-not-allowed border border-transparent'
                          : isHighlighted
                          ? 'bg-cyan-600/20 text-white border border-cyan-500/40'
                          : 'text-zinc-300 hover:bg-zinc-800/70 border border-transparent'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        {row.isBlocked ? (
                          <Ban size={13} className="text-zinc-500 shrink-0" />
                        ) : (
                          <Folder
                            size={13}
                            className={`shrink-0 ${isHighlighted ? 'text-cyan-400' : 'text-zinc-500'}`}
                          />
                        )}
                        <span className="truncate font-medium">
                          <HighlightedBreadcrumb text={row.breadcrumb} indices={row.matchIndices} />
                        </span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0">
                        {row.isSelf && (
                          <span className="text-[10px] text-zinc-500 whitespace-nowrap">
                            Moving folder
                          </span>
                        )}
                        {!row.isSelf && row.isBlocked && (
                          <span className="text-[10px] text-zinc-500 whitespace-nowrap">
                            Blocked
                          </span>
                        )}
                        {row.isCurrentParent && (
                          <span className="inline-flex items-center gap-1 text-[10px] text-cyan-400 whitespace-nowrap">
                            <Check size={10} /> Current parent
                          </span>
                        )}
                        <span className="text-[11px] text-zinc-500 font-mono tabular-nums">
                          {row.directCount}
                        </span>
                        {isHighlighted && !row.isCurrentParent && (
                          <CornerDownLeft
                            size={12}
                            className="text-cyan-400 shrink-0"
                            aria-hidden="true"
                          />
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
            <span className="text-[11px] text-zinc-400 whitespace-nowrap shrink-0">
              Target parent:
            </span>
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
              disabled={!canConfirmMove}
              onClick={() => void executeMove(activeTargetPath || null)}
              className="px-3.5 py-1.5 rounded-lg bg-cyan-600 hover:bg-cyan-500 disabled:opacity-50 disabled:cursor-not-allowed text-white font-semibold flex items-center gap-1.5 transition whitespace-nowrap shrink-0"
            >
              <CornerDownLeft size={13} />
              <span>{isMoving ? 'Moving…' : 'Move Folder Here'}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
