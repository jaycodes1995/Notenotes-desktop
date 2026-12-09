import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckSquare,
  ChevronDown,
  Layers,
  Menu,
  PanelLeft,
  Square,
  X,
  XCircle,
} from 'lucide-react';
import { Note, ShortcutMap } from '../types/note';
import { DEFAULT_UNTITLED_NOTE_TITLE } from '../utils/noteTitle';

export interface TabBarProps {
  notes: Note[];
  openTabs: string[];
  activeNoteId: string;
  isNoteListOpen: boolean;
  shortcuts: ShortcutMap;
  onSelectTab: (tabId: string) => void;
  onCloseTab: (tabId: string) => void;
  onCloseTabs?: (tabIds: string[]) => void;
  onCloseOtherTabs: (keepTabId: string) => void;
  onCloseAllTabs: () => void;
  onToggleSidebar: () => void;
  onToggleNoteList: () => void;
}

export const TabBar: React.FC<TabBarProps> = React.memo(({
  notes,
  openTabs,
  activeNoteId,
  isNoteListOpen,
  shortcuts,
  onSelectTab,
  onCloseTab,
  onCloseTabs,
  onCloseOtherTabs,
  onCloseAllTabs,
  onToggleSidebar,
  onToggleNoteList,
}) => {
  const [isAllTabsOpen, setIsAllTabsOpen] = useState(false);
  const [selectedTabIds, setSelectedTabIds] = useState<Set<string>>(() => new Set());
  const [tabContextMenu, setTabContextMenu] = useState<{
    tabId: string;
    x: number;
    y: number;
  } | null>(null);

  const dropdownContainerRef = useRef<HTMLDivElement | null>(null);

  const notesById = useMemo(() => {
    const map = new Map<string, Note>();
    for (const note of notes) {
      map.set(note.id, note);
    }
    return map;
  }, [notes]);

  const resolvedTabs = useMemo(() => {
    const list: Note[] = [];
    for (const id of openTabs) {
      const note = notesById.get(id);
      if (note) list.push(note);
    }
    return list;
  }, [openTabs, notesById]);

  const activeTabIsOpen = useMemo(
    () => Boolean(activeNoteId && resolvedTabs.some(t => t.id === activeNoteId)),
    [activeNoteId, resolvedTabs]
  );

  // Close dropdown or context menu on outside click, Escape, or scroll
  useEffect(() => {
    if (!isAllTabsOpen && !tabContextMenu) return;

    const handleMouseDown = (e: MouseEvent) => {
      if (
        isAllTabsOpen &&
        dropdownContainerRef.current &&
        !dropdownContainerRef.current.contains(e.target as Node)
      ) {
        setIsAllTabsOpen(false);
      }
      if (tabContextMenu) {
        setTabContextMenu(null);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsAllTabsOpen(false);
        setTabContextMenu(null);
      }
    };

    const handleScroll = () => {
      if (tabContextMenu) setTabContextMenu(null);
    };

    window.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('keydown', handleKeyDown);
    window.addEventListener('scroll', handleScroll, true);
    return () => {
      window.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('scroll', handleScroll, true);
    };
  }, [isAllTabsOpen, tabContextMenu]);

  // Auto-close dropdown if all tabs are closed externally
  useEffect(() => {
    if (resolvedTabs.length === 0) {
      setIsAllTabsOpen(false);
      setTabContextMenu(null);
      setSelectedTabIds(new Set());
    }
  }, [resolvedTabs.length]);

  // Reset checkbox selections whenever dropdown closes
  useEffect(() => {
    if (!isAllTabsOpen) {
      setSelectedTabIds(prev => (prev.size === 0 ? prev : new Set()));
    }
  }, [isAllTabsOpen]);

  // Prune checkbox selections if any selected tabs are closed individually or externally
  useEffect(() => {
    setSelectedTabIds(prev => {
      if (prev.size === 0) return prev;
      const openSet = new Set(resolvedTabs.map(t => t.id));
      let changed = false;
      const next = new Set<string>();
      for (const id of prev) {
        if (openSet.has(id)) {
          next.add(id);
        } else {
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [resolvedTabs]);

  const toggleTabSelection = (tabId: string) => {
    setSelectedTabIds(prev => {
      const next = new Set(prev);
      if (next.has(tabId)) {
        next.delete(tabId);
      } else {
        next.add(tabId);
      }
      return next;
    });
  };

  const handleCloseSelectedTabs = () => {
    if (selectedTabIds.size === 0) return;
    const targets = Array.from(selectedTabIds);
    setSelectedTabIds(new Set());
    if (targets.length >= resolvedTabs.length) {
      setIsAllTabsOpen(false);
    }
    if (onCloseTabs) {
      onCloseTabs(targets);
    } else {
      targets.forEach(id => onCloseTab(id));
    }
  };

  const handleTabContextMenu = (tabId: string, e: React.MouseEvent) => {
    e.preventDefault();
    e.stopPropagation();
    setIsAllTabsOpen(false);
    const x =
      typeof window !== 'undefined'
        ? Math.min(e.clientX, Math.max(8, window.innerWidth - 220))
        : e.clientX;
    const y =
      typeof window !== 'undefined'
        ? Math.min(e.clientY, Math.max(8, window.innerHeight - 160))
        : e.clientY;
    setTabContextMenu({ tabId, x, y });
  };

  const keepTabIdForDropdown = activeTabIsOpen
    ? activeNoteId
    : resolvedTabs[0]?.id || '';

  return (
    <div className="h-[44px] bg-zinc-900 border-b border-zinc-800 flex items-center px-2 gap-1 shrink-0 relative">
      <button
        type="button"
        onClick={onToggleSidebar}
        className="md:hidden p-1.5 rounded-lg shrink-0 text-zinc-400 hover:text-white hover:bg-zinc-800 transition"
        title="Open Notebooks Menu"
      >
        <Menu size={15} />
      </button>
      <button
        type="button"
        onClick={onToggleNoteList}
        className={`p-1.5 rounded-lg mr-1 shrink-0 transition ${
          isNoteListOpen ? 'text-zinc-400 hover:text-white hover:bg-zinc-800' : 'text-cyan-400 bg-zinc-800'
        }`}
        title={`Toggle Note List (${shortcuts['app.toggleNoteList'] || 'Alt+L'})`}
      >
        <PanelLeft size={14} />
      </button>

      {/* Scrollable Tabs Strip */}
      <div className="flex-1 min-w-0 flex items-center overflow-x-auto gap-1 h-full pt-1.5">
        {resolvedTabs.map(n => {
          const isActive = activeNoteId === n.id;
          const label = n.title || DEFAULT_UNTITLED_NOTE_TITLE;
          return (
            <div
              key={n.id}
              role="tab"
              aria-selected={isActive}
              onClick={() => onSelectTab(n.id)}
              onMouseDown={e => {
                if (e.button === 1) e.preventDefault();
              }}
              onAuxClick={e => {
                if (e.button === 1) {
                  e.preventDefault();
                  e.stopPropagation();
                  onCloseTab(n.id);
                }
              }}
              onContextMenu={e => handleTabContextMenu(n.id, e)}
              title={`${label} (middle-click to close, right-click for tab options)`}
              className={`flex items-center gap-2 px-3 py-1.5 rounded-t-lg text-xs cursor-pointer border-t-2 transition shrink-0 select-none ${
                isActive
                  ? 'bg-zinc-950 border-cyan-500 text-white font-medium'
                  : 'bg-zinc-900/60 border-transparent text-zinc-400 hover:bg-zinc-800/80 hover:text-zinc-200'
              }`}
            >
              {n.isTodo && (
                <span className="text-cyan-400 shrink-0">
                  {n.todoCompleted ? <CheckSquare size={11} /> : <Square size={11} />}
                </span>
              )}
              <span className="truncate max-w-[130px]">{label}</span>
              <button
                type="button"
                onClick={e => {
                  e.stopPropagation();
                  onCloseTab(n.id);
                }}
                onAuxClick={e => {
                  if (e.button === 1) {
                    e.preventDefault();
                    e.stopPropagation();
                  }
                }}
                className="p-0.5 hover:bg-zinc-800 rounded-full text-zinc-500 hover:text-zinc-200 shrink-0"
                title="Close tab"
                aria-label={`Close ${label}`}
              >
                <X size={12} />
              </button>
            </div>
          );
        })}
        {resolvedTabs.length === 0 && (
          <div className="text-xs text-zinc-500 px-2 pb-1.5 select-none">No open tabs</div>
        )}
      </div>

      {/* All Open Tabs Dropdown Trigger & Menu */}
      <div
        ref={dropdownContainerRef}
        className="shrink-0 relative pl-1.5 ml-1 border-l border-zinc-800/80 flex items-center"
      >
        <button
          type="button"
          onClick={() => {
            setTabContextMenu(null);
            setIsAllTabsOpen(prev => !prev);
          }}
          className={`inline-flex items-center gap-1.5 px-2 py-1 rounded-lg text-[11px] font-medium transition ${
            isAllTabsOpen
              ? 'bg-zinc-800 text-cyan-300 border border-cyan-500/40'
              : 'text-zinc-300 hover:text-white hover:bg-zinc-800 border border-transparent'
          }`}
          title="All Open Tabs"
          aria-label="All Open Tabs"
          aria-expanded={isAllTabsOpen}
          aria-haspopup="menu"
        >
          <Layers size={12} className="text-cyan-400 shrink-0" />
          <span className="hidden sm:inline">All Open Tabs</span>
          <span className="px-1.5 py-0.2 rounded-full bg-zinc-800 text-zinc-300 text-[10px] tabular-nums">
            {resolvedTabs.length}
          </span>
          <ChevronDown size={12} className="text-zinc-400 shrink-0" />
        </button>

        {isAllTabsOpen && (
          <div
            role="menu"
            aria-label="All Open Tabs menu"
            onMouseDown={e => e.stopPropagation()}
            className="absolute right-0 top-full mt-1.5 z-[85] w-72 bg-zinc-900 border border-zinc-700/90 rounded-xl shadow-2xl py-1.5 text-xs"
          >
            {/* Bulk Close Actions */}
            <div className="px-2 pb-1.5 border-b border-zinc-800 space-y-0.5">
              {selectedTabIds.size > 0 && (
                <button
                  type="button"
                  role="menuitem"
                  onClick={handleCloseSelectedTabs}
                  className="w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 bg-cyan-600/15 hover:bg-cyan-600/25 border border-cyan-500/35 text-cyan-300 font-medium transition"
                >
                  <span className="flex items-center gap-2">
                    <CheckSquare size={13} className="text-cyan-400 shrink-0" />
                    <span>Close Selected ({selectedTabIds.size})</span>
                  </span>
                  <span className="text-[10px] text-cyan-400/90 tabular-nums">
                    Tabs
                  </span>
                </button>
              )}
              <button
                type="button"
                role="menuitem"
                disabled={resolvedTabs.length <= 1 || !keepTabIdForDropdown}
                onClick={() => {
                  setIsAllTabsOpen(false);
                  if (keepTabIdForDropdown) {
                    onCloseOtherTabs(keepTabIdForDropdown);
                  }
                }}
                className="w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 text-zinc-200 hover:bg-zinc-800 disabled:opacity-40 disabled:pointer-events-none transition"
              >
                <span className="flex items-center gap-2">
                  <X size={13} className="text-cyan-400 shrink-0" />
                  <span>Close Other Tabs</span>
                </span>
                {resolvedTabs.length > 1 && (
                  <span className="text-[10px] text-zinc-500 tabular-nums">
                    Keep 1
                  </span>
                )}
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={resolvedTabs.length === 0}
                onClick={() => {
                  setIsAllTabsOpen(false);
                  onCloseAllTabs();
                }}
                className="w-full px-2.5 py-1.5 rounded-lg text-left flex items-center justify-between gap-2 text-red-300 hover:bg-red-500/15 disabled:opacity-40 disabled:pointer-events-none transition"
              >
                <span className="flex items-center gap-2">
                  <XCircle size={13} className="text-red-400 shrink-0" />
                  <span>Close All Tabs</span>
                </span>
                {resolvedTabs.length > 0 && (
                  <span className="text-[10px] text-zinc-500 tabular-nums">
                    {resolvedTabs.length}
                  </span>
                )}
              </button>
            </div>

            {/* Open Tabs List + Select All / Clear */}
            <div className="px-3 pt-1.5 pb-1 text-[10px] font-semibold uppercase tracking-wider text-zinc-500 flex items-center justify-between gap-2">
              <span className="flex items-center gap-1.5">
                <span>All Open Tabs</span>
                <span className="tabular-nums">({resolvedTabs.length})</span>
              </span>
              {resolvedTabs.length > 0 && (
                <div className="flex items-center gap-2 normal-case font-medium tracking-normal">
                  {selectedTabIds.size < resolvedTabs.length && (
                    <button
                      type="button"
                      onClick={() => setSelectedTabIds(new Set(resolvedTabs.map(t => t.id)))}
                      className="text-cyan-400 hover:text-cyan-300 transition"
                    >
                      Select All
                    </button>
                  )}
                  {selectedTabIds.size > 0 && (
                    <button
                      type="button"
                      onClick={() => setSelectedTabIds(new Set())}
                      className="text-zinc-400 hover:text-white transition"
                    >
                      Clear
                    </button>
                  )}
                </div>
              )}
            </div>
            {resolvedTabs.length === 0 ? (
              <div className="px-3 py-3 text-center text-zinc-500 text-[11px] italic">
                No tabs open
              </div>
            ) : (
              <div className="max-h-64 overflow-y-auto px-1 space-y-0.5">
                {resolvedTabs.map(tabNote => {
                  const isActive = tabNote.id === activeNoteId;
                  const isChecked = selectedTabIds.has(tabNote.id);
                  const title = tabNote.title || DEFAULT_UNTITLED_NOTE_TITLE;
                  return (
                    <div
                      key={tabNote.id}
                      onClick={() => {
                        setIsAllTabsOpen(false);
                        onSelectTab(tabNote.id);
                      }}
                      className={`group flex items-center justify-between gap-2 px-2 py-1.5 rounded-lg cursor-pointer transition ${
                        isChecked
                          ? 'bg-cyan-500/10 text-zinc-100'
                          : isActive
                          ? 'bg-cyan-600/15 text-cyan-300 font-medium'
                          : 'text-zinc-300 hover:bg-zinc-800 hover:text-white'
                      }`}
                    >
                      <div className="flex items-center gap-2 min-w-0 flex-1">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onClick={e => e.stopPropagation()}
                          onChange={() => toggleTabSelection(tabNote.id)}
                          aria-label={`Select tab ${title}`}
                          className="w-3.5 h-3.5 rounded accent-cyan-500 cursor-pointer shrink-0"
                        />
                        <span
                          className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                            isActive ? 'bg-cyan-400' : 'bg-zinc-600'
                          }`}
                        />
                        <span className="truncate">{title}</span>
                      </div>
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation();
                          onCloseTab(tabNote.id);
                        }}
                        className="p-0.5 rounded text-zinc-500 hover:text-white hover:bg-zinc-700 opacity-70 group-hover:opacity-100 shrink-0"
                        title={`Close ${title}`}
                        aria-label={`Close ${title}`}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* Tab Right-Click Context Menu */}
      {tabContextMenu && (
        <div
          role="menu"
          aria-label="Tab actions"
          onMouseDown={e => e.stopPropagation()}
          style={{ left: `${tabContextMenu.x}px`, top: `${tabContextMenu.y}px` }}
          className="fixed z-[85] w-48 bg-zinc-900 border border-zinc-700/90 rounded-xl shadow-2xl py-1 text-xs"
        >
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              const targetId = tabContextMenu.tabId;
              setTabContextMenu(null);
              onCloseTab(targetId);
            }}
            className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200"
          >
            <X size={13} className="text-zinc-400 shrink-0" />
            <span>Close Tab</span>
          </button>
          <button
            type="button"
            role="menuitem"
            disabled={resolvedTabs.length <= 1}
            onClick={() => {
              const targetId = tabContextMenu.tabId;
              setTabContextMenu(null);
              onCloseOtherTabs(targetId);
            }}
            className="w-full px-3 py-2 text-left hover:bg-zinc-800 flex items-center gap-2 text-zinc-200 disabled:opacity-40 disabled:pointer-events-none"
          >
            <Layers size={13} className="text-cyan-400 shrink-0" />
            <span>Close Other Tabs</span>
          </button>
          <div className="my-1 border-t border-zinc-800" />
          <button
            type="button"
            role="menuitem"
            onClick={() => {
              setTabContextMenu(null);
              onCloseAllTabs();
            }}
            className="w-full px-3 py-2 text-left hover:bg-red-500/15 flex items-center gap-2 text-red-300"
          >
            <XCircle size={13} className="text-red-400 shrink-0" />
            <span>Close All Tabs</span>
          </button>
        </div>
      )}
    </div>
  );
});
