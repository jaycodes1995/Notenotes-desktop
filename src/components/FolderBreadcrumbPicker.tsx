import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  Home,
  Search,
  X,
} from 'lucide-react';

interface FolderBreadcrumbPickerProps {
  notebooks: string[];
  currentNotebook: string;
  onSelectNotebook: (targetPath: string) => void;
  disabled?: boolean;
  popoverPlacement?: 'bottom' | 'top';
  popoverAlign?: 'left' | 'right';
  triggerPrefix?: string;
  emptyLabel?: string;
  triggerClassName?: string;
  maxTriggerWidthClass?: string;
  showParentInTrigger?: boolean;
  popoverAriaLabel?: string;
}

function normalizeFolderPath(raw: string): string {
  return raw
    .split('/')
    .map(part => part.trim())
    .filter(Boolean)
    .join('/');
}

function getLeafName(path: string): string {
  if (!path) return 'Root';
  const parts = path.split('/').filter(Boolean);
  return parts[parts.length - 1] || 'Root';
}

function getParentPath(path: string): string {
  const parts = path.split('/').filter(Boolean);
  if (parts.length <= 1) return '';
  return parts.slice(0, -1).join('/');
}

export const FolderBreadcrumbPicker: React.FC<FolderBreadcrumbPickerProps> = ({
  notebooks,
  currentNotebook,
  onSelectNotebook,
  disabled = false,
  popoverPlacement = 'bottom',
  popoverAlign = 'left',
  triggerPrefix,
  emptyLabel = 'All Notes (Root)',
  triggerClassName,
  maxTriggerWidthClass = 'max-w-[260px]',
  showParentInTrigger = true,
  popoverAriaLabel = 'Choose folder',
}) => {
  const normalizedCurrent = useMemo(() => normalizeFolderPath(currentNotebook || ''), [currentNotebook]);
  const [isOpen, setIsOpen] = useState(false);
  const [browsePath, setBrowsePath] = useState<string>(normalizedCurrent);
  const [filterQuery, setFilterQuery] = useState('');
  const containerRef = useRef<HTMLDivElement | null>(null);
  const filterInputRef = useRef<HTMLInputElement | null>(null);

  // Build normalized folder set including all intermediate ancestors so drill-down never skips a level
  const allFolderPaths = useMemo(() => {
    const set = new Set<string>();
    const addWithAncestors = (rawPath: string) => {
      const clean = normalizeFolderPath(rawPath);
      if (!clean) return;
      const parts = clean.split('/');
      let acc = '';
      for (const part of parts) {
        acc = acc ? `${acc}/${part}` : part;
        set.add(acc);
      }
    };
    for (const nb of notebooks) {
      addWithAncestors(nb);
    }
    if (normalizedCurrent) {
      addWithAncestors(normalizedCurrent);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [notebooks, normalizedCurrent]);

  // Direct children lookup map + child counts for O(1) drill-down rendering
  const { childrenByParent, childCountByPath } = useMemo(() => {
    const map = new Map<string, string[]>();
    const counts = new Map<string, number>();

    for (const folderPath of allFolderPaths) {
      const parent = getParentPath(folderPath);
      const existing = map.get(parent);
      if (existing) {
        existing.push(folderPath);
      } else {
        map.set(parent, [folderPath]);
      }
      counts.set(parent, (counts.get(parent) ?? 0) + 1);
    }

    return { childrenByParent: map, childCountByPath: counts };
  }, [allFolderPaths]);

  // Reset browse level to current note's folder each time popover opens
  useEffect(() => {
    if (!isOpen) return;
    setBrowsePath(normalizedCurrent);
    setFilterQuery('');
    const raf = requestAnimationFrame(() => {
      filterInputRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [isOpen, normalizedCurrent]);

  // Close on outside click or Escape
  useEffect(() => {
    if (!isOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [isOpen]);

  const breadcrumbItems = useMemo(() => {
    const items: { label: string; path: string }[] = [{ label: 'Root', path: '' }];
    if (!browsePath) return items;
    const parts = browsePath.split('/').filter(Boolean);
    let acc = '';
    for (const part of parts) {
      acc = acc ? `${acc}/${part}` : part;
      items.push({ label: part, path: acc });
    }
    return items;
  }, [browsePath]);

  const directChildren = useMemo(() => {
    return childrenByParent.get(browsePath) ?? [];
  }, [childrenByParent, browsePath]);

  const trimmedQuery = filterQuery.trim().toLowerCase();

  const filteredGlobalFolders = useMemo(() => {
    if (!trimmedQuery) return [];
    const results: { path: string; leaf: string; parent: string }[] = [];
    for (const path of allFolderPaths) {
      const leaf = getLeafName(path);
      if (leaf.toLowerCase().includes(trimmedQuery) || path.toLowerCase().includes(trimmedQuery)) {
        results.push({ path, leaf, parent: getParentPath(path) });
      }
    }
    // Prefer leaf matches first, then alphabetical
    results.sort((a, b) => {
      const aLeaf = a.leaf.toLowerCase().includes(trimmedQuery) ? 0 : 1;
      const bLeaf = b.leaf.toLowerCase().includes(trimmedQuery) ? 0 : 1;
      if (aLeaf !== bLeaf) return aLeaf - bLeaf;
      return a.leaf.localeCompare(b.leaf, undefined, { sensitivity: 'base' });
    });
    return results.slice(0, 40);
  }, [allFolderPaths, trimmedQuery]);

  const handleMoveAndClose = (targetPath: string) => {
    const normalizedTarget = normalizeFolderPath(targetPath);
    if (normalizedTarget !== normalizedCurrent) {
      onSelectNotebook(normalizedTarget);
    }
    setIsOpen(false);
  };

  // Compact trigger label: Root, or leaf folder name with subtle parent indicator if nested
  const triggerLeaf = normalizedCurrent ? getLeafName(normalizedCurrent) : emptyLabel;
  const isNested = showParentInTrigger && normalizedCurrent.includes('/');
  const triggerParentLeaf = isNested ? getLeafName(getParentPath(normalizedCurrent)) : '';

  const isAlreadyAtBrowsePath = normalizedCurrent === browsePath;
  const popoverPositionClass = `${
    popoverAlign === 'right' ? 'right-0' : 'left-0'
  } ${popoverPlacement === 'top' ? 'bottom-full mb-1.5' : 'top-full mt-1.5'}`;

  return (
    <div ref={containerRef} className="relative flex items-center min-w-0">
      <button
        type="button"
        disabled={disabled}
        onClick={() => setIsOpen(prev => !prev)}
        className={`flex items-center gap-1.5 focus:outline-none cursor-pointer min-w-0 ${maxTriggerWidthClass} transition ${
          triggerClassName || 'text-zinc-300 hover:text-white'
        } ${disabled ? 'opacity-60 cursor-not-allowed' : ''}`}
        title={
          normalizedCurrent
            ? `Saved in: ${normalizedCurrent.split('/').join(' › ')} (click to change folder)`
            : 'Saved in: Root / Inbox (click to move note)'
        }
        aria-haspopup="dialog"
        aria-expanded={isOpen}
      >
        <Folder size={12} className="text-cyan-400 shrink-0" />
        {triggerPrefix && (
          <span className="text-zinc-400 font-normal shrink-0">{triggerPrefix}</span>
        )}
        {isNested && (
          <span className="text-zinc-500 truncate max-w-[85px] shrink">{triggerParentLeaf} ›</span>
        )}
        <span className="truncate font-medium">{triggerLeaf}</span>
        <ChevronDown
          size={12}
          className={`text-zinc-500 shrink-0 transition-transform ${
            isOpen ? 'rotate-180 text-cyan-400' : ''
          }`}
        />
      </button>

      {isOpen && (
        <div
          role="dialog"
          aria-label={popoverAriaLabel}
          className={`absolute ${popoverPositionClass} w-[320px] max-w-[calc(100vw-2rem)] bg-zinc-950 border border-zinc-700/90 rounded-xl shadow-2xl z-50 overflow-hidden`}
        >
          {/* Clickable Breadcrumb Trail */}
          <div className="flex items-center justify-between gap-1.5 px-2.5 py-2 bg-zinc-900/90 border-b border-zinc-800">
            <nav
              aria-label="Folder breadcrumbs"
              className="flex items-center gap-0.5 overflow-x-auto min-w-0 py-0.5 scrollbar-thin"
            >
              {breadcrumbItems.map((item, idx) => {
                const isLast = idx === breadcrumbItems.length - 1;
                return (
                  <React.Fragment key={item.path || '__root__'}>
                    {idx > 0 && <ChevronRight size={11} className="text-zinc-600 shrink-0" />}
                    <button
                      type="button"
                      onClick={() => {
                        setBrowsePath(item.path);
                        setFilterQuery('');
                      }}
                      className={`px-1.5 py-0.5 rounded text-[11px] flex items-center gap-1 shrink-0 transition ${
                        isLast
                          ? 'bg-cyan-500/15 text-cyan-300 font-semibold border border-cyan-500/30'
                          : 'text-zinc-400 hover:text-white hover:bg-zinc-800 border border-transparent'
                      }`}
                      title={item.path || 'Vault Root'}
                    >
                      {idx === 0 && <Home size={10} className="shrink-0" />}
                      <span className="truncate max-w-[96px]">{item.label}</span>
                    </button>
                  </React.Fragment>
                );
              })}
            </nav>
            <button
              type="button"
              onClick={() => setIsOpen(false)}
              className="p-1 rounded text-zinc-500 hover:text-white hover:bg-zinc-800 shrink-0"
              aria-label="Close folder picker"
            >
              <X size={12} />
            </button>
          </div>

          {/* Quick Filter Input */}
          <div className="p-2 border-b border-zinc-800/80">
            <div className="relative flex items-center">
              <Search size={12} className="absolute left-2.5 text-zinc-500 pointer-events-none" />
              <input
                ref={filterInputRef}
                type="text"
                value={filterQuery}
                onChange={e => setFilterQuery(e.target.value)}
                onKeyDown={e => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    if (trimmedQuery && filteredGlobalFolders.length > 0) {
                      handleMoveAndClose(filteredGlobalFolders[0].path);
                    } else if (!trimmedQuery) {
                      handleMoveAndClose(browsePath);
                    }
                  }
                }}
                placeholder="Filter folders to jump directly…"
                className="w-full bg-zinc-900 border border-zinc-800 focus:border-cyan-500/70 rounded-lg pl-7 pr-7 py-1.5 text-[11px] text-zinc-100 placeholder:text-zinc-500 focus:outline-none"
              />
              {filterQuery && (
                <button
                  type="button"
                  onClick={() => setFilterQuery('')}
                  className="absolute right-2 text-zinc-500 hover:text-zinc-200"
                  aria-label="Clear filter"
                >
                  <X size={11} />
                </button>
              )}
            </div>
          </div>

          {/* Content Area: Global Filter Results OR Direct Children of Current Breadcrumb Level */}
          <div className={`${popoverPlacement === 'top' ? 'max-h-44' : 'max-h-64'} overflow-y-auto p-1.5 space-y-1`}>
            {trimmedQuery ? (
              filteredGlobalFolders.length > 0 ? (
                filteredGlobalFolders.map(item => {
                  const isCurrent = item.path === normalizedCurrent;
                  const subCount = childCountByPath.get(item.path) ?? 0;
                  return (
                    <div
                      key={item.path}
                      className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] transition ${
                        isCurrent
                          ? 'bg-cyan-500/15 text-cyan-200'
                          : 'hover:bg-zinc-900 text-zinc-200'
                      }`}
                    >
                      <button
                        type="button"
                        onClick={() => handleMoveAndClose(item.path)}
                        className="flex-1 min-w-0 flex items-center gap-2 text-left"
                        title={`Move note to ${item.path}`}
                      >
                        <Folder size={13} className="text-cyan-400 shrink-0" />
                        <div className="min-w-0 flex-1">
                          <div className="font-medium truncate">{item.leaf}</div>
                          {item.parent && (
                            <div className="text-[10px] text-zinc-500 truncate">
                              {item.parent.split('/').join(' › ')}
                            </div>
                          )}
                        </div>
                      </button>
                      {isCurrent ? (
                        <Check size={12} className="text-cyan-400 shrink-0" />
                      ) : subCount > 0 ? (
                        <button
                          type="button"
                          onClick={() => {
                            setBrowsePath(item.path);
                            setFilterQuery('');
                          }}
                          className="p-1 rounded text-zinc-500 hover:text-cyan-300 hover:bg-zinc-800 shrink-0"
                          title={`Browse subfolders of ${item.leaf}`}
                        >
                          <ChevronRight size={13} />
                        </button>
                      ) : null}
                    </div>
                  );
                })
              ) : (
                <div className="px-2.5 py-4 text-center text-[11px] text-zinc-500">
                  No folders matching &ldquo;{filterQuery.trim()}&rdquo;
                </div>
              )
            ) : (
              <>
                {/* Move Here Action */}
                <button
                  type="button"
                  onClick={() => handleMoveAndClose(browsePath)}
                  className={`w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg text-[11px] font-medium transition ${
                    isAlreadyAtBrowsePath
                      ? 'bg-cyan-500/15 text-cyan-300 border border-cyan-500/30'
                      : 'bg-cyan-600/20 hover:bg-cyan-600/30 text-cyan-200 border border-cyan-500/30'
                  }`}
                >
                  <span className="flex items-center gap-2 min-w-0">
                    <FolderOpen size={13} className="text-cyan-400 shrink-0" />
                    <span className="truncate">
                      {isAlreadyAtBrowsePath
                        ? `Current: ${browsePath ? getLeafName(browsePath) : 'Root'}`
                        : browsePath
                        ? `Move here (“${getLeafName(browsePath)}”)`
                        : 'Move to Root (Uncategorized)'}
                    </span>
                  </span>
                  {isAlreadyAtBrowsePath && <Check size={12} className="text-cyan-400 shrink-0" />}
                </button>

                {/* Direct Child Folders Only */}
                {directChildren.length > 0 ? (
                  <div className="pt-1 space-y-0.5">
                    {directChildren.map(childPath => {
                      const leaf = getLeafName(childPath);
                      const subCount = childCountByPath.get(childPath) ?? 0;
                      const isCurrent = normalizedCurrent === childPath;
                      const isAncestorOfCurrent =
                        Boolean(normalizedCurrent) && normalizedCurrent.startsWith(`${childPath}/`);

                      return (
                        <div
                          key={childPath}
                          className={`group flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] transition ${
                            isCurrent
                              ? 'bg-cyan-500/15 text-cyan-200'
                              : isAncestorOfCurrent
                              ? 'bg-zinc-900/90 text-cyan-200/90'
                              : 'hover:bg-zinc-900 text-zinc-200'
                          }`}
                        >
                          <button
                            type="button"
                            onClick={() => {
                              if (subCount > 0) {
                                setBrowsePath(childPath);
                              } else {
                                handleMoveAndClose(childPath);
                              }
                            }}
                            className="flex-1 min-w-0 flex items-center gap-2 text-left"
                            title={
                              subCount > 0
                                ? `Open ${leaf} (${subCount} subfolder${subCount === 1 ? '' : 's'})`
                                : `Move note to ${leaf}`
                            }
                          >
                            <Folder size={13} className="text-cyan-400/90 shrink-0" />
                            <span className="truncate flex-1">{leaf}</span>
                            {subCount > 0 && (
                              <span className="text-[10px] text-zinc-500 tabular-nums shrink-0">
                                {subCount}
                              </span>
                            )}
                          </button>

                          {!isCurrent && subCount > 0 && (
                            <button
                              type="button"
                              onClick={() => handleMoveAndClose(childPath)}
                              className="opacity-0 group-hover:opacity-100 focus:opacity-100 px-1.5 py-0.5 rounded bg-zinc-800 hover:bg-cyan-600/30 text-[10px] text-zinc-300 hover:text-cyan-200 shrink-0 transition"
                              title={`Move directly into "${leaf}"`}
                            >
                              Move
                            </button>
                          )}

                          {isCurrent ? (
                            <Check size={12} className="text-cyan-400 shrink-0" />
                          ) : subCount > 0 ? (
                            <button
                              type="button"
                              onClick={() => setBrowsePath(childPath)}
                              className="p-0.5 rounded text-zinc-500 hover:text-zinc-200 shrink-0"
                              aria-label={`Browse ${leaf}`}
                            >
                              <ChevronRight size={13} />
                            </button>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="px-2.5 py-2.5 text-[11px] text-zinc-500 italic">
                    No subfolders inside {browsePath ? `“${getLeafName(browsePath)}”` : 'Root'}.
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
