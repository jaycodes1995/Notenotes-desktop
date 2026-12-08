import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Clock,
  CornerDownLeft,
  Folder,
  FolderInput,
  FolderPlus,
  Search,
} from 'lucide-react';
import { Note } from '../types/note';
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
  targetNotes: Note[];
  notebooks: string[];
  allNotes: Note[];
  currentNotebook?: string | null;
  onMoveNotes: (noteIds: string[], targetNotebook: string) => Promise<number> | number;
}

interface MoverRowItem {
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
  targetNotes,
  notebooks,
  allNotes,
  currentNotebook = null,
  onMoveNotes,
}) => {
  const [query, setQuery] = useState('');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [recentFolders, setRecentFolders] = useState<string[]>([]);
  const [isMoving, setIsMoving] = useState(false);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const rowRefs = useRef<(HTMLButtonElement | null)[]>([]);

  useEffect(() => {
    if (!isOpen) return;
    setQuery('');
    setSelectedIndex(0);
    setIsMoving(false);
    setRecentFolders(readRecentTargetFolders(profileId));
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
      inputRef.current?.select();
    }, 10);
    return () => window.clearTimeout(timer);
  }, [isOpen, profileId]);

  const directCounts = useMemo(() => computeDirectFolderCounts(allNotes), [allNotes]);

  const singleCurrentFolder = useMemo(() => {
    if (targetNotes.length !== 1) return null;
    return normalizeFolderPath(targetNotes[0]?.notebook || '');
  }, [targetNotes]);

  const allTargetPaths = useMemo(() => {
    const cleanNotebooks = Array.from(
      new Set(notebooks.map(nb => normalizeFolderPath(nb)).filter(Boolean))
    ).sort((a, b) => a.localeCompare(b));
    return ['', ...cleanNotebooks];
  }, [notebooks]);

  const { recentRows, mainRows, createRows, flattenedRows } = useMemo(() => {
    const trimmed = query.trim();
    const validPathSet = new Set(allTargetPaths);

    if (!trimmed) {
      const recents: MoverRowItem[] = recentFolders
        .filter(path => validPathSet.has(path))
        .map(path => ({
          key: `recent:${path || '__root__'}`,
          kind: 'folder',
          folderPath: path,
          breadcrumb: formatFolderBreadcrumb(path),
          directCount: directCounts.get(path) || 0,
          isCurrentFolder: singleCurrentFolder !== null && singleCurrentFolder === path,
          isRecent: true,
          matchIndices: [],
        }));

      const allItems: MoverRowItem[] = allTargetPaths.map(path => ({
        key: `all:${path || '__root__'}`,
        kind: 'folder',
        folderPath: path,
        breadcrumb: formatFolderBreadcrumb(path),
        directCount: directCounts.get(path) || 0,
        isCurrentFolder: singleCurrentFolder !== null && singleCurrentFolder === path,
        isRecent: false,
        matchIndices: [],
      }));

      return {
        recentRows: recents,
        mainRows: allItems,
        createRows: [] as MoverRowItem[],
        flattenedRows: [...recents, ...allItems],
      };
    }

    const recentSet = new Set(recentFolders);
    const scored: { row: MoverRowItem; score: number }[] = [];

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
    const createCandidates: MoverRowItem[] = [];

    if (normalizedCreatePath && !existingLower.has(normalizedCreatePath.toLowerCase())) {
      createCandidates.push({
        key: `create:${normalizedCreatePath}`,
        kind: 'create',
        folderPath: normalizedCreatePath,
        breadcrumb: formatFolderBreadcrumb(normalizedCreatePath),
        directCount: 0,
        isCurrentFolder: false,
        isRecent: false,
        matchIndices: [],
        createLabel: `Create folder "${formatFolderBreadcrumb(normalizedCreatePath)}" and move`,
      });
    }

    const cleanCurrentNb = normalizeFolderPath(currentNotebook || '');
    if (
      cleanCurrentNb &&
      normalizedCreatePath &&
      !normalizedCreatePath.includes('/')
    ) {
      const nestedPath = normalizeFolderPath(`${cleanCurrentNb}/${normalizedCreatePath}`);
      if (
        nestedPath !== normalizedCreatePath &&
        !existingLower.has(nestedPath.toLowerCase())
      ) {
        createCandidates.push({
          key: `create-nested:${nestedPath}`,
          kind: 'create',
          folderPath: nestedPath,
          breadcrumb: formatFolderBreadcrumb(nestedPath),
          directCount: 0,
          isCurrentFolder: false,
          isRecent: false,
          matchIndices: [],
          createLabel: `Create subfolder "${formatFolderBreadcrumb(nestedPath)}" and move`,
        });
      }
    }

    return {
      recentRows: [] as MoverRowItem[],
      mainRows: matchedRows,
      createRows: createCandidates,
      flattenedRows: [...matchedRows, ...createCandidates],
    };
  }, [allTargetPaths, recentFolders, query, directCounts, singleCurrentFolder, currentNotebook]);

  useEffect(() => {
    setSelectedIndex(0);
  }, [query]);

  useEffect(() => {
    if (selectedIndex >= flattenedRows.length && flattenedRows.length > 0) {
      setSelectedIndex(flattenedRows.length - 1);
    }
  }, [flattenedRows.length, selectedIndex]);

  useEffect(() => {
    const activeEl = rowRefs.current[selectedIndex];
    if (activeEl) {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [selectedIndex]);

  const executeMove = async (targetPath: string) => {
    if (isMoving || targetNotes.length === 0) return;
    setIsMoving(true);
    try {
      const ids = targetNotes.map(n => n.id);
      await onMoveNotes(ids, targetPath);
      const updatedRecents = recordRecentTargetFolder(profileId, targetPath);
      setRecentFolders(updatedRecents);
      onClose();
    } finally {
      setIsMoving(false);
    }
  };

  if (!isOpen) return null;

  const targetSummary =
    targetNotes.length === 1
      ? `Moving "${targetNotes[0].title || 'Untitled'}"`
      : `Moving ${targetNotes.length} selected notes`;

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (flattenedRows.length > 0) {
        setSelectedIndex(prev => (prev + 1) % flattenedRows.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (flattenedRows.length > 0) {
        setSelectedIndex(prev => (prev - 1 + flattenedRows.length) % flattenedRows.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = flattenedRows[Math.min(selectedIndex, flattenedRows.length - 1)];
      if (chosen) {
        void executeMove(chosen.folderPath);
      }
    }
  };

  let runningRowIdx = -1;

  const renderRow = (row: MoverRowItem) => {
    runningRowIdx += 1;
    const rowIdx = runningRowIdx;
    const isHighlighted = rowIdx === selectedIndex;

    return (
      <button
        key={row.key}
        ref={el => {
          rowRefs.current[rowIdx] = el;
        }}
        type="button"
        onMouseEnter={() => setSelectedIndex(rowIdx)}
        onClick={() => void executeMove(row.folderPath)}
        disabled={isMoving}
        className={`w-full flex items-center justify-between gap-3 px-3 py-2 text-xs rounded-lg text-left transition ${
          isHighlighted
            ? 'bg-cyan-600/20 text-white border border-cyan-500/40'
            : 'text-zinc-300 hover:bg-zinc-800/70 border border-transparent'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0 flex-1">
          {row.kind === 'create' ? (
            <FolderPlus size={14} className="text-emerald-400 shrink-0" />
          ) : row.isRecent && !query.trim() ? (
            <Clock size={13} className="text-cyan-400 shrink-0" />
          ) : (
            <Folder
              size={14}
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

        <div className="flex items-center gap-2.5 shrink-0">
          {row.isCurrentFolder && (
            <span className="inline-flex items-center gap-1 text-[10px] text-cyan-400 font-medium whitespace-nowrap">
              <Check size={11} /> Current
            </span>
          )}
          {row.kind === 'folder' && (
            <span
              className="text-[11px] text-zinc-500 font-mono tabular-nums"
              title={`${row.directCount} direct note${row.directCount === 1 ? '' : 's'}`}
            >
              {row.directCount}
            </span>
          )}
          {isHighlighted && (
            <CornerDownLeft size={12} className="text-cyan-400 shrink-0" aria-hidden="true" />
          )}
        </div>
      </button>
    );
  };

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Move notes to folder"
      className="fixed inset-0 bg-black/70 backdrop-blur-sm z-[90] flex items-start justify-center pt-16 sm:pt-20 p-4"
      onMouseDown={e => {
        if (e.target === e.currentTarget) onClose();
      }}
      onKeyDown={handleKeyDown}
    >
      <div className="bg-zinc-900 border border-zinc-700/80 rounded-xl w-full max-w-lg overflow-hidden shadow-2xl flex flex-col">
        {/* Target Context Header */}
        <div className="px-3.5 py-2 border-b border-zinc-800 bg-zinc-950/50 flex items-center justify-between gap-3 text-[11px]">
          <div className="flex items-center gap-2 min-w-0 text-zinc-300">
            <FolderInput size={13} className="text-cyan-400 shrink-0" />
            <span className="font-medium truncate">{targetSummary}</span>
            {singleCurrentFolder !== null && (
              <>
                <span className="text-zinc-600 shrink-0" aria-hidden="true">
                  ·
                </span>
                <span className="text-zinc-500 truncate">
                  in {formatFolderBreadcrumb(singleCurrentFolder)}
                </span>
              </>
            )}
          </div>
          <span className="text-[10px] text-zinc-500 whitespace-nowrap shrink-0">
            Esc to cancel
          </span>
        </div>

        {/* Fuzzy Search Input */}
        <div className="px-3.5 py-2.5 border-b border-zinc-800 flex items-center gap-2.5">
          <Search size={16} className="text-cyan-400 shrink-0" />
          <input
            ref={inputRef}
            type="text"
            autoFocus
            placeholder="Filter folders by name or path, or type a new folder name..."
            value={query}
            onChange={e => setQuery(e.target.value)}
            className="w-full bg-transparent text-white placeholder-zinc-500 text-sm focus:outline-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('');
                inputRef.current?.focus();
              }}
              className="text-[11px] text-zinc-500 hover:text-zinc-200 px-1.5 py-0.5 rounded whitespace-nowrap shrink-0"
            >
              Clear
            </button>
          )}
        </div>

        {/* Folder Candidates */}
        <div className="p-2 max-h-80 overflow-y-auto space-y-2">
          {flattenedRows.length === 0 ? (
            <div className="py-8 text-center text-xs text-zinc-500">
              Type a folder name to filter or create a new folder.
            </div>
          ) : (
            <>
              {recentRows.length > 0 && (
                <div className="space-y-0.5">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-500">
                    Recent Target Folders
                  </div>
                  {recentRows.map(renderRow)}
                </div>
              )}

              {mainRows.length > 0 && (
                <div className="space-y-0.5">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-500">
                    {query.trim() ? 'Matching Folders' : 'All Folders'}
                  </div>
                  {mainRows.map(renderRow)}
                </div>
              )}

              {createRows.length > 0 && (
                <div className="space-y-0.5 pt-1 border-t border-zinc-800/70">
                  <div className="px-2.5 py-1 text-[11px] font-medium text-zinc-500">
                    New Folder
                  </div>
                  {createRows.map(renderRow)}
                </div>
              )}
            </>
          )}
        </div>

        {/* Keyboard Navigation Legend */}
        <div className="px-3.5 py-2 border-t border-zinc-800 bg-zinc-950/40 flex items-center justify-between text-[10px] text-zinc-500">
          <span>Up/Down to navigate · Enter to move</span>
          <span className="tabular-nums">
            {notebooks.length} folder{notebooks.length === 1 ? '' : 's'}
          </span>
        </div>
      </div>
    </div>
  );
};
